import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import type { DatabaseAdapter } from "../../src/adapters/types";
import { defineCollection, defineConfig, defineGlobal, text } from "../../src";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_ATTEMPT_HEADER,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "../../src/core/webhook-signature";
import { createXenon } from "../../src/server/xenon";
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  webhookSecretHint,
} from "../../src/server/webhook-crypto";
import {
  computeWebhookBackoffMs,
  validateWebhookHeaders,
  validateWebhookUrl,
} from "../../src/server/webhooks";

const TEST_SECRET = "test-app-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

describe("webhook HMAC signing and verification", () => {
  test("signs and verifies payloads with timestamp and supports secret rotation", async () => {
    const payload = JSON.stringify({ event: "document.published", id: "d1" });
    const oldSecret = "whsec_old_secret_value_1234567890";
    const newSecret = "whsec_new_secret_value_0987654321";
    const ts = 1_760_000_000;

    const signed = await signWebhookPayload(payload, oldSecret, ts);
    expect(signed.header).toBe(`t=${ts},v1=${signed.signature}`);
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);

    // Exact match within tolerance
    expect(await verifyWebhookSignature(payload, signed.header, oldSecret, { now: ts + 60 })).toBe(true);
    // Secret rotation: array of candidate secrets
    expect(await verifyWebhookSignature(payload, signed.header, [newSecret, oldSecret], { now: ts + 60 })).toBe(true);
    // Wrong secret
    expect(await verifyWebhookSignature(payload, signed.header, newSecret, { now: ts + 60 })).toBe(false);
    // Tampered body
    expect(await verifyWebhookSignature(`${payload} `, signed.header, oldSecret, { now: ts + 60 })).toBe(false);
    // Expired beyond tolerance (default 300s)
    expect(await verifyWebhookSignature(payload, signed.header, oldSecret, { now: ts + 301 })).toBe(false);
    // Tolerance disabled (`0`)
    expect(await verifyWebhookSignature(payload, signed.header, oldSecret, { now: ts + 99_999, toleranceSeconds: 0 })).toBe(true);
    // Multiple v1 signatures in header
    const multiHeader = `t=${ts},v1=${"0".repeat(64)},v1=${signed.signature}`;
    expect(await verifyWebhookSignature(payload, multiHeader, oldSecret, { now: ts })).toBe(true);
    // Malformed headers
    expect(await verifyWebhookSignature(payload, null, oldSecret)).toBe(false);
    expect(await verifyWebhookSignature(payload, "v1=abc", oldSecret)).toBe(false);
    expect(await verifyWebhookSignature(payload, "t=notanumber,v1=abcd", oldSecret)).toBe(false);
  });
});

describe("webhook secret encryption at rest (HKDF + AES-256-GCM)", () => {
  test("encrypts with unique IVs, round-trips, and rejects a rotated app secret", async () => {
    const raw = generateWebhookSecret();
    expect(raw.startsWith("whsec_")).toBe(true);
    expect(webhookSecretHint(raw)).toBe(`whsec_••••${raw.slice(-4)}`);

    const c1 = await encryptWebhookSecret(raw, TEST_SECRET);
    const c2 = await encryptWebhookSecret(raw, TEST_SECRET);
    expect(c1.startsWith("enc:v1:")).toBe(true);
    expect(c1).not.toBe(c2);
    expect(c1).not.toContain(raw);

    expect(await decryptWebhookSecret(c1, TEST_SECRET)).toBe(raw);
    expect(await decryptWebhookSecret(c2, TEST_SECRET)).toBe(raw);
    await expect(decryptWebhookSecret(c1, "rotated-different-app-secret-9999")).rejects.toThrow(/XENON_SECRET/);
  });
});

describe("webhook URL SSRF and header validation", () => {
  test("blocks non-HTTPS and private/loopback/metadata URLs by default", () => {
    expect(validateWebhookUrl("https://hooks.example.com/xenon")).toBe("https://hooks.example.com/xenon");

    for (const bad of [
      "http://hooks.example.com/xenon",
      "https://localhost/hook",
      "https://sub.localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/hook",
      "https://172.16.5.4/hook",
      "https://192.168.1.10/hook",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[fc00::1]/hook",
      "https://2130706433/hook",
      "https://user:pass@hooks.example.com/hook",
      "ftp://hooks.example.com/hook",
    ]) {
      expect(() => validateWebhookUrl(bad)).toThrow();
    }

    expect(validateWebhookUrl("http://127.0.0.1:9999/hook", { allowPrivateUrls: true })).toBe(
      "http://127.0.0.1:9999/hook",
    );
  });

  test("rejects reserved X-Xenon-* headers and CRLF injection", () => {
    expect(validateWebhookHeaders({ "X-Custom": "ok" })).toEqual({ "X-Custom": "ok" });
    expect(() => validateWebhookHeaders({ "X-Xenon-Signature": "forged" })).toThrow();
    expect(() => validateWebhookHeaders({ "Content-Type": "text/plain" })).toThrow();
    expect(() => validateWebhookHeaders({ "X-Bad": "a\r\nb" })).toThrow();
  });

  test("computes exponential backoff and honors Retry-After", () => {
    expect(computeWebhookBackoffMs(1)).toBe(60_000);
    expect(computeWebhookBackoffMs(2)).toBe(300_000);
    expect(computeWebhookBackoffMs(3)).toBe(1_800_000);
    expect(computeWebhookBackoffMs(4)).toBe(7_200_000);
    const res429 = new Response("slow down", { status: 429, headers: { "retry-after": "120" } });
    expect(computeWebhookBackoffMs(1, res429)).toBe(120_000);
  });
});

interface RecordedCall {
  url: string;
  headers: Headers;
  body: string;
}

const adapters: { label: string; create: () => DatabaseAdapter }[] = [
  { label: "memory", create: () => memoryAdapter() },
  { label: "pglite", create: () => pgliteAdapter() },
];

for (const { label, create: createDb } of adapters) {
  describe(`webhooks end-to-end (${label})`, () => {
    test("inline delivery, HMAC verification, autosave skip, retry backoff, manual retry, test ping, CRUD & pruning", async () => {
      const db = createDb();
      const calls: RecordedCall[] = [];
      let failNextCount = 0;

      const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        const body = typeof init?.body === "string" ? init.body : "";
        calls.push({ url, headers, body });
        if (failNextCount > 0) {
          failNextCount--;
          return new Response("upstream error", { status: 502 });
        }
        return new Response("ok", { status: 200 });
      };

      const configSecret = "whsec_config_endpoint_secret_1234";
      const posts = defineCollection({
        slug: "posts",
        slugFrom: "title",
        drafts: true,
        trash: true,
        fields: { title: text({ required: true }) },
      });
      const notes = defineCollection({
        slug: "notes",
        drafts: false,
        fields: { body: text({ required: true }) },
      });
      const site = defineGlobal({
        slug: "site",
        fields: { name: text({ required: true }) },
      });

      const config = defineConfig({
        collections: [posts, notes],
        globals: [site],
        db,
        auth: { secret: TEST_SECRET },
        webhooks: {
          maxAttempts: 3,
          allowPrivateUrls: true,
          fetch: fakeFetch,
          endpoints: [
            {
              id: "rebuild",
              name: "Site Rebuild",
              url: "https://hooks.example.com/rebuild",
              secret: configSecret,
              events: ["document.published", "document.unpublished", "document.deleted", "global.published"],
              collections: ["posts", "site"],
              headers: { "X-Env": "prod" },
            },
          ],
        },
      });

      const xenon = createXenon(config);
      try {
        await xenon.init();

        // Admin-managed webhook via Local API (secret returned once, encrypted in DB)
        const adminHook = await xenon.createWebhook({
          name: "All Events",
          url: "https://hooks.example.com/all",
          events: ["*"],
        });
        expect(adminHook.secret.startsWith("whsec_")).toBe(true);
        expect(adminHook.source).toBe("admin");

        const listed = await xenon.listWebhooks();
        expect(listed).toHaveLength(2);
        expect("secret" in listed[1]!).toBe(false);
        expect(listed[0]?.source).toBe("config");
        expect(listed[1]?.secretHint).toBe(webhookSecretHint(adminHook.secret));

        // Code-defined endpoint is read-only
        await expect(xenon.updateWebhook({ id: "rebuild", name: "Hack" })).rejects.toThrow(/read-only/i);
        await expect(xenon.deleteWebhook({ id: "rebuild" })).rejects.toThrow(/cannot be deleted/i);
        await expect(xenon.rotateWebhookSecret({ id: "rebuild" })).rejects.toThrow(/xenon\.config/i);

        // 1. Draft create fires document.created ONLY to adminHook (rebuild ignores drafts)
        const actor = { id: "u1", email: "ada@example.com", name: "Ada", role: "admin" as const };
        const post = await xenon.create({ collection: "posts", data: { title: "Hello" }, draft: true, user: actor });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.headers.get(WEBHOOK_EVENT_HEADER)).toBe("document.created");
        expect(
          await verifyWebhookSignature(calls[0]!.body, calls[0]!.headers.get(WEBHOOK_SIGNATURE_HEADER), adminHook.secret),
        ).toBe(true);

        // 2. Autosave must NOT dispatch any webhook
        calls.length = 0;
        await xenon.update({ collection: "posts", id: post.id, data: { title: "Hello typing" }, draft: true, autosave: true, user: actor });
        expect(calls).toHaveLength(0);

        // 3. Publish fires document.published to BOTH endpoints with valid HMAC signatures
        await xenon.update({ collection: "posts", id: post.id, data: { title: "Hello World" }, draft: false, user: actor });
        expect(calls).toHaveLength(2);
        const rebuildCall = calls.find((c) => c.url.endsWith("/rebuild"))!;
        expect(rebuildCall.headers.get("x-env")).toBe("prod");
        expect(rebuildCall.headers.get(WEBHOOK_EVENT_HEADER)).toBe("document.published");
        expect(rebuildCall.headers.get(WEBHOOK_ATTEMPT_HEADER)).toBe("1");
        expect(
          await verifyWebhookSignature(rebuildCall.body, rebuildCall.headers.get(WEBHOOK_SIGNATURE_HEADER), configSecret),
        ).toBe(true);
        const parsedPayload = JSON.parse(rebuildCall.body) as { actor: { role: string }; slug: string };
        expect(parsedPayload.actor.role).toBe("admin");
        expect(parsedPayload.slug).toBe("hello-world");

        // 4. Global publish fires global.published
        calls.length = 0;
        await xenon.updateGlobal({ slug: "site", data: { name: "Xenon" }, draft: false, user: actor });
        expect(calls.map((c) => c.headers.get(WEBHOOK_EVENT_HEADER))).toEqual(["global.published", "global.published"]);

        // 5. Retry backoff & cron delivery: fail first 2 attempts on notes create (only adminHook matches)
        calls.length = 0;
        failNextCount = 2;
        await xenon.create({ collection: "notes", data: { body: "Retry me" }, user: actor });
        // Non-draft create emits document.created + document.published to adminHook (2 failures, both pending retry)
        const pendingBefore = await xenon.findWebhookDeliveries({ endpointId: adminHook.id, status: "pending" });
        expect(pendingBefore.totalDocs).toBe(2);
        const firstPending = pendingBefore.docs[0]!;
        expect(firstPending.attempts).toBe(1);
        expect(firstPending.responseStatus).toBe(502);
        expect(firstPending.nextAttemptAt).not.toBeNull();

        // Before backoff elapses, cron claims 0
        const tooEarly = await xenon.deliverWebhooks({ now: new Date(Date.now() + 10_000) });
        expect(tooEarly.attempted).toBe(0);

        // After +61s backoff, cron delivers both and preserves X-Xenon-Delivery idempotency header
        calls.length = 0;
        const retried = await xenon.deliverWebhooks({ now: new Date(Date.now() + 65_000) });
        expect(retried).toEqual({ attempted: 2, delivered: 2, rescheduled: 0, failed: 0 });
        expect(calls.every((c) => c.headers.get(WEBHOOK_ATTEMPT_HEADER) === "2")).toBe(true);
        expect(calls.some((c) => c.headers.get(WEBHOOK_DELIVERY_HEADER) === firstPending.id)).toBe(true);

        // 6. Exhaust retries -> failed, then manual retry succeeds
        failNextCount = 10;
        const testFailed = await xenon.testWebhook({ id: "rebuild", user: actor });
        expect(testFailed.status).toBe("failed");
        expect(testFailed.event).toBe("webhook.test");
        expect(testFailed.responseStatus).toBe(502);

        failNextCount = 0;
        const manualRetried = await xenon.retryWebhookDelivery({ id: testFailed.id, user: actor });
        expect(manualRetried.status).toBe("delivered");
        expect(manualRetried.attempts).toBe(2);

        // 7. Rotate secret on admin webhook
        const rotated = await xenon.rotateWebhookSecret({ id: adminHook.id });
        expect(rotated.secret).not.toBe(adminHook.secret);
        calls.length = 0;
        const ping = await xenon.testWebhook({ id: adminHook.id });
        expect(ping.status).toBe("delivered");
        expect(
          await verifyWebhookSignature(calls[0]!.body, calls[0]!.headers.get(WEBHOOK_SIGNATURE_HEADER), rotated.secret),
        ).toBe(true);
        expect(
          await verifyWebhookSignature(calls[0]!.body, calls[0]!.headers.get(WEBHOOK_SIGNATURE_HEADER), adminHook.secret),
        ).toBe(false);

        // 8. Prune old finished deliveries while keeping pending rows
        const pruned = await xenon.pruneWebhookDeliveries({ before: new Date(Date.now() + 60_000) });
        expect(pruned).toBeGreaterThan(0);

        // 9. Delete admin webhook
        await xenon.deleteWebhook({ id: adminHook.id });
        expect(await xenon.listWebhooks()).toHaveLength(1);
      } finally {
        await db.close?.();
      }
    });

    test("queue deliveryMode defers attempt 1 until deliverWebhooks()", async () => {
      const db = createDb();
      let sent = 0;
      const fakeFetch = async () => {
        sent++;
        return new Response("ok", { status: 200 });
      };

      const config = defineConfig({
        collections: [defineCollection({ slug: "posts", fields: { title: text({ required: true }) } })],
        db,
        auth: { secret: TEST_SECRET },
        webhooks: {
          deliveryMode: "queue",
          fetch: fakeFetch,
          endpoints: [{ id: "q", url: "https://hooks.example.com/q", secret: "whsec_queue_secret_123456", events: ["document.created"] }],
        },
      });
      const xenon = createXenon(config);
      try {
        await xenon.init();
        await xenon.create({ collection: "posts", data: { title: "Queued" } });
        expect(sent).toBe(0);
        const queued = await xenon.findWebhookDeliveries({ status: "pending" });
        expect(queued.totalDocs).toBe(1);
        expect(queued.docs[0]?.attempts).toBe(0);

        const run = await xenon.deliverWebhooks({ now: new Date(Date.now() + 1_000) });
        expect(run).toEqual({ attempted: 1, delivered: 1, rescheduled: 0, failed: 0 });
        expect(sent).toBe(1);
      } finally {
        await db.close?.();
      }
    });
  });
}
