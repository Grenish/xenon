import { describe, expect, test } from "bun:test";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import { postgresPresence } from "../../src/adapters/postgres/presence";
import { defineCollection, defineConfig, text } from "../../src";
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from "../../src/core/webhook-signature";
import { dispatchAdminAction } from "../../src/http/admin-action";
import { loadAdminData } from "../../src/http/admin-loader";
import { createHandler } from "../../src/http/handler";
import { signPresenceToken } from "../../src/server/presence";
import { createXenon } from "../../src/server/xenon";

const ORIGIN = "http://localhost:3000";
const APP_SECRET = "rest-platform-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
const CRON_SECRET = "cron-secret-0123456789";

describe("REST _webhooks, _audit, _cron, and unbound postgresPresence() routes", () => {
  test("enforces admin role, runs webhook CRUD/test/retry, queries audit log, runs combined cron, and binds postgresPresence()", async () => {
    const db = pgliteAdapter();
    let failDelivery = false;
    const received: { body: string; sig: string | null }[] = [];

    const fakeFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      received.push({ body: String(init?.body ?? ""), sig: headers.get(WEBHOOK_SIGNATURE_HEADER) });
      if (failDelivery) return new Response("down", { status: 503 });
      return new Response("ok", { status: 200 });
    };

    const config = defineConfig({
      collections: [
        defineCollection({
          slug: "posts",
          slugFrom: "title",
          drafts: true,
          fields: { title: text({ required: true }) },
        }),
      ],
      db,
      presence: postgresPresence(), // Zero-arg: automatically binds to `config.db`
      cron: { secret: CRON_SECRET },
      auth: {
        secret: APP_SECRET,
        baseURL: ORIGIN,
        apiKeys: [
          { key: "admin-key", role: "admin", name: "admin-bot" },
          { key: "editor-key", role: "editor", name: "editor-bot" },
        ],
      },
      webhooks: {
        allowPrivateUrls: true,
        deliveryMode: "queue",
        fetch: fakeFetch,
      },
    });

    const xenon = createXenon(config);
    const handler = createHandler(config, { xenon });

    const req = (path: string, init: RequestInit = {}, key?: string) => {
      const headers = new Headers(init.headers);
      if (key) headers.set("authorization", `Bearer ${key}`);
      return handler(new Request(`${ORIGIN}/api/xenon${path}`, { ...init, headers }));
    };

    try {
      // 1. Access control: 401 unauthenticated, 403 editor
      expect((await req("/_webhooks")).status).toBe(401);
      expect((await req("/_webhooks", {}, "editor-key")).status).toBe(403);
      expect((await req("/_audit")).status).toBe(401);
      expect((await req("/_audit", {}, "editor-key")).status).toBe(403);

      // 2. Admin creates webhook via REST
      const createRes = await req(
        "/_webhooks",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "CI Hook",
            url: "https://hooks.example.com/ci",
            events: ["document.published", "document.created"],
          }),
        },
        "admin-key",
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string; secret: string; secretHint: string };
      expect(created.secret.startsWith("whsec_")).toBe(true);

      // GET /_webhooks never exposes raw secret
      const listRes = await req("/_webhooks", {}, "admin-key");
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { docs: { id: string; secret?: string; secretHint: string }[] };
      expect(listed.docs).toHaveLength(1);
      expect(listed.docs[0]?.secret).toBeUndefined();

      // 3. Create post via REST API (records audit entry with source: "api" + queues webhooks)
      const postRes = await req(
        "/posts",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "REST Post" }),
        },
        "editor-key",
      );
      expect(postRes.status).toBe(201);

      // 4. GET /_audit returns the entry with API key actor and source "api"
      const auditRes = await req("/_audit?collection=posts", {}, "admin-key");
      expect(auditRes.status).toBe(200);
      const audit = (await auditRes.json()) as { docs: { action: string; source: string; actor: { id: string; email: string } }[] };
      expect(audit.docs).toHaveLength(1);
      expect(audit.docs[0]?.action).toBe("create");
      expect(audit.docs[0]?.source).toBe("api");
      expect(audit.docs[0]?.actor.id).toBe("apikey:editor-bot");
      expect(audit.docs[0]?.actor.email).toBe("");

      // 5. Cron routes:
      // _cron/publish stays backward-compatible
      const cronPubRes = await req("/_cron/publish", { method: "POST" }, CRON_SECRET);
      expect(cronPubRes.status).toBe(200);
      expect(await cronPubRes.json()).toEqual({ published: [], unpublished: [], failed: [] });

      // _cron/webhooks delivers the queued events
      const cronWhRes = await req("/_cron/webhooks", { method: "POST" }, CRON_SECRET);
      expect(cronWhRes.status).toBe(200);
      const cronWh = (await cronWhRes.json()) as { webhooks: { attempted: number; delivered: number } };
      expect(cronWh.webhooks.attempted).toBe(2);
      expect(cronWh.webhooks.delivered).toBe(2);
      expect(await verifyWebhookSignature(received[0]!.body, received[0]!.sig, created.secret)).toBe(true);

      // Combined /_cron endpoint runs both
      const cronAllRes = await req("/_cron", { method: "POST" }, CRON_SECRET);
      expect(cronAllRes.status).toBe(200);
      const cronAll = (await cronAllRes.json()) as { scheduled: unknown; webhooks: unknown; pruned: unknown };
      expect(cronAll.scheduled).toEqual({ published: [], unpublished: [], failed: [] });
      expect(cronAll.webhooks).toEqual({ attempted: 0, delivered: 0, rescheduled: 0, failed: 0 });

      // 6. Test webhook failure -> manual retry via REST
      failDelivery = true;
      const testRes = await req(`/_webhooks/${created.id}/test`, { method: "POST" }, "admin-key");
      expect(testRes.status).toBe(200);
      const testDelivery = (await testRes.json()) as { id: string; status: string };
      expect(testDelivery.status).toBe("failed");

      failDelivery = false;
      const retryRes = await req(`/_webhooks/deliveries/${testDelivery.id}/retry`, { method: "POST" }, "admin-key");
      expect(retryRes.status).toBe(200);
      expect(((await retryRes.json()) as { status: string }).status).toBe("delivered");

      // 7. Rotate secret + PATCH + DELETE via REST
      const rotRes = await req(`/_webhooks/${created.id}/rotate`, { method: "POST" }, "admin-key");
      expect(rotRes.status).toBe(200);
      expect(((await rotRes.json()) as { secret: string }).secret).not.toBe(created.secret);

      const patchRes = await req(
        `/_webhooks/${created.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        },
        "admin-key",
      );
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as { enabled: boolean }).enabled).toBe(false);

      const delRes = await req(`/_webhooks/${created.id}`, { method: "DELETE" }, "admin-key");
      expect(delRes.status).toBe(200);

      // 8. Unbound postgresPresence() works seamlessly through POST /_presence
      const tokenA = await signPresenceToken(APP_SECRET, { id: "u1", name: "Ada", email: "ada@example.com" });
      const tokenB = await signPresenceToken(APP_SECRET, { id: "u2", name: "Bob", email: "bob@example.com" });
      const p1 = await req("/_presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: tokenA, tab: "t1", location: { collection: "posts", id: "doc1" }, intent: "edit" }),
      });
      expect(p1.status).toBe(200);
      expect(((await p1.json()) as { you: { editing: boolean } }).you.editing).toBe(true);

      const p2 = await req("/_presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: tokenB, tab: "t2", location: { collection: "posts", id: "doc1" }, intent: "edit" }),
      });
      expect(p2.status).toBe(200);
      const p2Json = (await p2.json()) as { you: { editing: boolean }; peers: { user: { id: string } }[] };
      expect(p2Json.you.editing).toBe(false);
      expect(p2Json.peers[0]?.user.id).toBe("u1");

      // 9. Admin actions & loader enforce admin role on webhooks & audit tabs
      const adminHeaders = new Headers({ authorization: "Bearer admin-key" });
      const editorHeaders = new Headers({ authorization: "Bearer editor-key" });
      expect((await dispatchAdminAction(config, { type: "webhooks.list" }, adminHeaders, { xenon })).ok).toBe(true);
      expect((await dispatchAdminAction(config, { type: "webhooks.list" }, editorHeaders, { xenon })).ok).toBe(false);
      expect((await dispatchAdminAction(config, { type: "audit.list" }, adminHeaders, { xenon })).ok).toBe(true);
      expect((await dispatchAdminAction(config, { type: "audit.list" }, editorHeaders, { xenon })).ok).toBe(false);

      // Create a real BetterAuth admin user to test loadAdminData settings tabs
      const auth = await xenon.getAuth();
      const api = auth!.api as Record<string, (args: Record<string, unknown>) => Promise<any>>;
      await api.createUser!({ body: { email: "root@example.com", password: "password123", name: "Root", role: "admin" } });
      await api.createUser!({ body: { email: "ed@example.com", password: "password123", name: "Ed", role: "editor" } });
      const signInAdmin = await api.signInEmail!({ body: { email: "root@example.com", password: "password123" }, returnHeaders: true });
      const signInEditor = await api.signInEmail!({ body: { email: "ed@example.com", password: "password123" }, returnHeaders: true });
      const adminCookie = new Headers({ cookie: signInAdmin.headers.get("set-cookie")!.split(";")[0]! });
      const editorCookie = new Headers({ cookie: signInEditor.headers.get("set-cookie")!.split(";")[0]! });

      const whRoute = await loadAdminData({ config, xenon, segments: ["settings", "webhooks"], headers: adminCookie });
      expect(whRoute.kind).toBe("settings");
      if (whRoute.kind === "settings") expect(whRoute.tab).toBe("webhooks");

      const auditRoute = await loadAdminData({ config, xenon, segments: ["settings", "audit"], headers: adminCookie });
      expect(auditRoute.kind).toBe("settings");
      if (auditRoute.kind === "settings") {
        expect(auditRoute.tab).toBe("audit");
        expect(auditRoute.auditLogs?.totalDocs).toBeGreaterThanOrEqual(1);
      }

      const edWh = await loadAdminData({ config, xenon, segments: ["settings", "webhooks"], headers: editorCookie });
      expect(edWh.kind).toBe("redirect");
      const edAudit = await loadAdminData({ config, xenon, segments: ["settings", "audit"], headers: editorCookie });
      expect(edAudit.kind).toBe("redirect");
    } finally {
      await db.close?.();
    }
  });
});
