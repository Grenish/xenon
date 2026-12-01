import { describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import { xenonPresence } from "../../src/adapters/postgres/platform-schema";
import { postgresPresence } from "../../src/adapters/postgres/presence";
import type { PresenceStore } from "../../src/adapters/types";
import { REDIS_BEAT_SCRIPT, REDIS_LEAVE_SCRIPT, redisPresence } from "../../src/presence/redis";
import { memoryPresence } from "../../src/server/presence";

const maya = { id: "u-maya", name: "Maya Okafor", email: "maya@example.com" };
const tom = { id: "u-tom", name: "Tom Lee", email: "tom@example.com" };
const doc = { collection: "posts", id: "p1", title: "Hello" };

function createClock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

/**
 * In-memory Redis EVAL simulator mirroring the exact `REDIS_BEAT_SCRIPT` and `REDIS_LEAVE_SCRIPT`
 * contract (Hash + ZSET + PEXPIRE) so we can verify every transport dialect & Upstash REST framing.
 */
function createFakeRedisEngine() {
  const hashes = new Map<string, Map<string, string>>();
  const zsets = new Map<string, Map<string, number>>();
  const ttls = new Map<string, number>();

  function runScript(script: string, keys: string[], args: string[]): unknown {
    const [tabsKey, expKey] = keys as [string, string];
    const hash = hashes.get(tabsKey) ?? new Map<string, string>();
    const zset = zsets.get(expKey) ?? new Map<string, number>();
    hashes.set(tabsKey, hash);
    zsets.set(expKey, zset);

    if (script === REDIS_LEAVE_SCRIPT) {
      const selfKey = args[0]!;
      hash.delete(selfKey);
      zset.delete(selfKey);
      return 1;
    }

    expect(script).toBe(REDIS_BEAT_SCRIPT);
    const now = Number(args[0]);
    const ttl = Number(args[1]);
    const selfKey = args[2]!;
    const beat = JSON.parse(args[3]!) as {
      tab: string;
      user: { id: string; name: string | null; email: string };
      location: { collection: string; id?: string; title?: string } | null;
      intent: "view" | "edit" | "takeover";
      version: string | null;
    };

    const cutoff = now - ttl;
    for (const [k, score] of [...zset.entries()]) {
      if (score < cutoff) {
        hash.delete(k);
        zset.delete(k);
      }
    }

    const docKeyOf = (l: typeof beat.location) => (l?.id ? `${l.collection}/${l.id}` : null);
    const sameLoc = (a: typeof beat.location, b: typeof beat.location) =>
      (a?.collection ?? null) === (b?.collection ?? null) && (a?.id ?? null) === (b?.id ?? null);

    type Stored = {
      tab: string;
      user: typeof beat.user;
      location: typeof beat.location;
      editing: boolean;
      version: string | null;
      since: number;
      seenAt: number;
      takenOverBy: { user: typeof beat.user; at: number } | null;
    };

    const entries = new Map<string, Stored>();
    for (const [k, v] of hash.entries()) entries.set(k, JSON.parse(v) as Stored);

    const prev = entries.get(selfKey);
    const moved = !prev || !sameLoc(prev.location, beat.location);
    let editing = moved ? false : prev.editing;
    const version = beat.version ?? (moved ? null : prev.version);
    let since = moved ? now : prev.since;
    let takenOverBy = moved ? null : prev.takenOverBy;
    const d = docKeyOf(beat.location);

    if (!d || beat.intent === "view") {
      editing = false;
      takenOverBy = null;
    } else if (beat.intent === "takeover") {
      for (const [k, e] of entries) {
        if (k !== selfKey && e.editing && docKeyOf(e.location) === d) {
          e.editing = false;
          e.takenOverBy = { user: beat.user, at: now };
          hash.set(k, JSON.stringify(e));
        }
      }
      editing = true;
      takenOverBy = null;
      since = now;
    } else if (!takenOverBy) {
      const held = [...entries.entries()].some(([k, e]) => k !== selfKey && e.editing && docKeyOf(e.location) === d);
      if (!held) {
        if (!editing) since = now;
        editing = true;
      } else {
        editing = false;
      }
    }

    hash.set(
      selfKey,
      JSON.stringify({
        tab: beat.tab,
        user: beat.user,
        location: beat.location,
        editing,
        version,
        since,
        seenAt: now,
        takenOverBy,
      }),
    );
    zset.set(selfKey, now);
    ttls.set(tabsKey, Math.max(ttl * 2, 1000));
    ttls.set(expKey, Math.max(ttl * 2, 1000));

    const peers = [...entries.entries()]
      .filter(([k]) => k !== selfKey)
      .map(([, e]) => ({
        tab: e.tab,
        user: e.user,
        location: e.location,
        editing: e.editing,
        version: e.version,
        since: e.since,
      }));
    return JSON.stringify({ you: { editing, takenOverBy }, peers });
  }

  return { runScript, ttls };
}

function runPresenceSuite(
  name: string,
  factory: (opts: { now: () => number; ttlMs?: number }) => Promise<{ store: PresenceStore; cleanup?: () => Promise<void> }>,
) {
  describe(`PresenceStore conformance: ${name}`, () => {
    test("first editor gets lock, takeover notifies previous holder, leave/move/TTL release lock, tabs scoped per user", async () => {
      const c = createClock();
      const { store, cleanup } = await factory({ now: c.now, ttlMs: 10_000 });
      try {
        // First tab gets lock
        expect(await store.beat({ tab: "a", user: maya, location: doc, intent: "edit", version: "v1" })).toMatchObject({
          you: { editing: true, takenOverBy: null },
          peers: [],
        });

        // Second tab waits and sees Maya's version
        const tomWait = await store.beat({ tab: "b", user: tom, location: doc, intent: "edit" });
        expect(tomWait.you.editing).toBe(false);
        expect(tomWait.peers).toHaveLength(1);
        expect(tomWait.peers[0]).toMatchObject({ user: maya, editing: true, location: doc, version: "v1" });

        // Same tab id for another user doesn't overwrite Maya's tab
        const tomSameTab = await store.beat({ tab: "a", user: tom, location: doc, intent: "edit" });
        expect(tomSameTab.you.editing).toBe(false);
        await store.leave(tom.id, "a");

        // Atomic takeover moves lock and marks previous holder takenOverBy
        c.advance(1_000);
        const takenAt = c.now();
        expect((await store.beat({ tab: "b", user: tom, location: doc, intent: "takeover" })).you).toEqual({
          editing: true,
          takenOverBy: null,
        });

        const mayaNotified = await store.beat({ tab: "a", user: maya, location: doc, intent: "edit" });
        expect(mayaNotified.you).toEqual({ editing: false, takenOverBy: { user: tom, at: takenAt } });

        // Switching to view clears takenOverBy
        expect((await store.beat({ tab: "a", user: maya, location: doc, intent: "view" })).you).toEqual({
          editing: false,
          takenOverBy: null,
        });

        // Leave releases lock
        await store.leave(tom.id, "b");
        expect((await store.beat({ tab: "a", user: maya, location: doc, intent: "edit" })).you.editing).toBe(true);

        // Moving away releases lock
        await store.beat({ tab: "a", user: maya, location: { collection: "posts" }, intent: "view" });
        expect((await store.beat({ tab: "b", user: tom, location: doc, intent: "edit" })).you.editing).toBe(true);

        // TTL expiry prunes silent holder and lets another tab acquire lock
        c.advance(10_001);
        expect(await store.beat({ tab: "a", user: maya, location: doc, intent: "edit" })).toMatchObject({
          you: { editing: true, takenOverBy: null },
          peers: [],
        });
      } finally {
        await cleanup?.();
      }
    });
  });
}

runPresenceSuite("memoryPresence", async (opts) => ({
  store: memoryPresence(opts),
}));

runPresenceSuite("postgresPresence (pgliteAdapter)", async (opts) => {
  const adapter = pgliteAdapter();
  return {
    store: postgresPresence({ db: adapter, ...opts }),
    cleanup: () => adapter.close?.() ?? Promise.resolve(),
  };
});

runPresenceSuite("postgresPresence (standalone Drizzle PGlite)", async (opts) => {
  const client = new PGlite();
  await client.waitReady;
  const db = drizzle(client);
  return {
    store: postgresPresence({ db, ...opts }),
    cleanup: () => client.close(),
  };
});

runPresenceSuite("redisPresence (Upstash REST transport)", async (opts) => {
  const engine = createFakeRedisEngine();
  const fakeFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    expect(auth).toBe("Bearer test-upstash-token");
    const cmd = JSON.parse(String(init?.body)) as string[];
    expect(cmd[0]).toBe("EVAL");
    const script = cmd[1]!;
    const numKeys = Number(cmd[2]);
    const keys = cmd.slice(3, 3 + numKeys);
    const args = cmd.slice(3 + numKeys);
    return Response.json({ result: engine.runScript(script, keys, args) });
  };

  return {
    store: redisPresence({
      url: "https://example.upstash.io",
      token: "test-upstash-token",
      fetch: fakeFetch,
      ...opts,
    }),
  };
});

describe("postgresPresence DB invariants & concurrency", () => {
  test("concurrent edit beats grant the lock to exactly one tab and partial unique index enforces single editor", async () => {
    const adapter = pgliteAdapter();
    const store = postgresPresence({ db: adapter });
    try {
      const [r1, r2] = await Promise.all([
        store.beat({ tab: "t1", user: maya, location: doc, intent: "edit" }),
        store.beat({ tab: "t2", user: tom, location: doc, intent: "edit" }),
      ]);
      expect(Number(r1.you.editing) + Number(r2.you.editing)).toBe(1);

      // Direct insert violating xenon_presence_one_editor_per_doc_idx must fail
      await expect(
        (async () => {
          await adapter.db.insert(xenonPresence).values({
            userId: "u-intruder",
            tab: "t-bad",
            userData: { id: "u-intruder", name: "Eve", email: "eve@example.com" },
            collection: "posts",
            docId: "p1",
            docTitle: "Hello",
            docKey: "posts/p1",
            editing: true,
            version: null,
            sinceMs: Date.now(),
            seenAtMs: Date.now(),
            takenOverBy: null,
          });
        })(),
      ).rejects.toThrow();
    } finally {
      await adapter.close?.();
    }
  });
});

describe("redisPresence client dialects", () => {
  test("supports @upstash/redis, ioredis, and node-redis eval signatures", async () => {
    const upstashEngine = createFakeRedisEngine();
    const upstashClient = {
      eval: async (script: string, keys: string[], args: (string | number)[]) =>
        upstashEngine.runScript(script, keys, args.map(String)),
    };
    const s1 = redisPresence({ client: upstashClient, keyPrefix: "custom" });
    expect((await s1.beat({ tab: "a", user: maya, location: doc, intent: "edit" })).you.editing).toBe(true);
    expect(upstashEngine.ttls.get("custom:tabs")).toBe(180_000);

    const ioredisEngine = createFakeRedisEngine();
    const ioredisClient = {
      status: "ready",
      eval: async (script: string, numKeys: number, ...rest: (string | number)[]) => {
        const keys = rest.slice(0, numKeys).map(String);
        const args = rest.slice(numKeys).map(String);
        return ioredisEngine.runScript(script, keys, args);
      },
    };
    const s2 = redisPresence({ client: ioredisClient });
    expect((await s2.beat({ tab: "a", user: maya, location: doc, intent: "edit" })).you.editing).toBe(true);

    const nodeRedisEngine = createFakeRedisEngine();
    const nodeRedisClient = {
      isOpen: true,
      eval: async (script: string, opts: { keys: string[]; arguments: string[] }) =>
        nodeRedisEngine.runScript(script, opts.keys, opts.arguments),
    };
    const s3 = redisPresence({ client: nodeRedisClient });
    expect((await s3.beat({ tab: "a", user: maya, location: doc, intent: "edit" })).you.editing).toBe(true);
    await s3.leave(maya.id, "a");
    expect((await s3.beat({ tab: "b", user: tom, location: doc, intent: "edit" })).you.editing).toBe(true);
  });
});
