/**
 * `xenon-cms/presence/redis` — Redis & Upstash REST `PresenceStore` (#21).
 *
 * Executes every heartbeat atomically inside Redis via a single Lua script (prune expired tabs,
 * resolve soft edit locks and takeovers, refresh TTL, and return the snapshot in one round-trip).
 *
 * Works with:
 * - Upstash Redis REST API directly via `{ url, token }` (zero dependencies, Workers/Edge/Deno/Bun/Node).
 * - An `@upstash/redis` client via `{ client }`.
 * - An `ioredis` or `node-redis` client via `{ client }`.
 */
import type { PresenceBeat, PresencePeer, PresenceSnapshot, PresenceStore } from "../adapters/types";
import { PRESENCE_TTL_MS } from "../server/presence";

const DEFAULT_PREFIX = "xenon:presence";

/**
 * Atomic heartbeat script.
 * KEYS[1]: Hash of active tabs (`userId\0tab` -> JSON entry)
 * KEYS[2]: ZSET of `seenAt` ms scores (`userId\0tab` -> seenAt)
 * ARGV[1]: now (ms)
 * ARGV[2]: ttlMs
 * ARGV[3]: self key (`userId\0tab`)
 * ARGV[4]: JSON beat (`{ tab, user, location, intent, version }`)
 */
export const REDIS_BEAT_SCRIPT = `
local tabsKey = KEYS[1]
local expKey = KEYS[2]
local now = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local selfKey = ARGV[3]
local beat = cjson.decode(ARGV[4])

local function cleanNull(v)
  if v == cjson.null then return nil end
  return v
end

local function docKeyOf(loc)
  loc = cleanNull(loc)
  if not loc then return nil end
  local id = cleanNull(loc.id)
  if not id or id == "" then return nil end
  return tostring(loc.collection) .. "/" .. tostring(id)
end

local function sameLoc(a, b)
  a = cleanNull(a)
  b = cleanNull(b)
  local ac = a and cleanNull(a.collection) or nil
  local bc = b and cleanNull(b.collection) or nil
  local ai = a and cleanNull(a.id) or nil
  local bi = b and cleanNull(b.id) or nil
  return ac == bc and ai == bi
end

-- 1. Prune expired tabs (strictly older than ttl: now - seenAt > ttl).
local cutoff = "(" .. tostring(now - ttl)
local expired = redis.call("ZRANGEBYSCORE", expKey, "-inf", cutoff)
for i = 1, #expired do
  redis.call("HDEL", tabsKey, expired[i])
  redis.call("ZREM", expKey, expired[i])
end

-- 2. Load active tabs.
local raw = redis.call("HGETALL", tabsKey)
local entries = {}
local order = {}
for i = 1, #raw, 2 do
  local k = raw[i]
  entries[k] = cjson.decode(raw[i + 1])
  order[#order + 1] = k
end

local prev = entries[selfKey]
local beatLoc = cleanNull(beat.location)
local moved = (prev == nil) or (not sameLoc(prev.location, beatLoc))

local editing = false
local version = cleanNull(beat.version)
local since = now
local takenOverBy = nil

if not moved and prev ~= nil then
  editing = prev.editing == true
  if version == nil then version = cleanNull(prev.version) end
  since = tonumber(prev.since) or now
  takenOverBy = cleanNull(prev.takenOverBy)
end

local doc = docKeyOf(beatLoc)
local intent = beat.intent

if not doc or intent == "view" then
  editing = false
  takenOverBy = nil
elseif intent == "takeover" then
  for i = 1, #order do
    local k = order[i]
    if k ~= selfKey then
      local e = entries[k]
      if e.editing == true and docKeyOf(e.location) == doc then
        e.editing = false
        e.takenOverBy = { user = beat.user, at = now }
        redis.call("HSET", tabsKey, k, cjson.encode(e))
      end
    end
  end
  editing = true
  takenOverBy = nil
  since = now
elseif takenOverBy == nil then
  local held = false
  for i = 1, #order do
    local k = order[i]
    if k ~= selfKey then
      local e = entries[k]
      if e.editing == true and docKeyOf(e.location) == doc then
        held = true
        break
      end
    end
  end
  if not held then
    if not editing then since = now end
    editing = true
  else
    editing = false
  end
end

local entry = {
  tab = beat.tab,
  user = beat.user,
  location = beatLoc == nil and cjson.null or beatLoc,
  editing = editing,
  version = version == nil and cjson.null or version,
  since = since,
  seenAt = now,
  takenOverBy = takenOverBy == nil and cjson.null or takenOverBy,
}

redis.call("HSET", tabsKey, selfKey, cjson.encode(entry))
redis.call("ZADD", expKey, now, selfKey)
local expireMs = math.max(ttl * 2, 1000)
redis.call("PEXPIRE", tabsKey, expireMs)
redis.call("PEXPIRE", expKey, expireMs)

local peers = {}
for i = 1, #order do
  local k = order[i]
  if k ~= selfKey then
    local e = entries[k]
    peers[#peers + 1] = {
      tab = e.tab,
      user = e.user,
      location = e.location == nil and cjson.null or e.location,
      editing = e.editing == true,
      version = e.version == nil and cjson.null or e.version,
      since = tonumber(e.since) or now,
    }
  end
end

return cjson.encode({
  you = {
    editing = editing,
    takenOverBy = takenOverBy == nil and cjson.null or takenOverBy,
  },
  peers = peers,
})
`.trim();

/** Atomic leave script: removes a tab from both the hash and expiry zset. */
export const REDIS_LEAVE_SCRIPT = `
redis.call("HDEL", KEYS[1], ARGV[1])
redis.call("ZREM", KEYS[2], ARGV[1])
return 1
`.trim();

/** Minimal duck-typed Redis client supporting `@upstash/redis`, `ioredis`, or `node-redis`. */
export type RedisEvalClient =
  | {
      /** `@upstash/redis`: `eval(script, keys, args)` */
      eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
    }
  | {
      /** `ioredis`: `eval(script, numKeys, ...keysAndArgs)` */
      eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    }
  | {
      /** `node-redis` v4+: `eval(script, { keys, arguments })` */
      eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    };

export type RedisClientDialect = "auto" | "upstash" | "ioredis" | "node-redis";

interface RedisPresenceBaseOptions {
  /** Key prefix for the Redis hash and expiry sorted set. Default `"xenon:presence"`. */
  keyPrefix?: string;
  /** Heartbeat TTL in ms. Default `PRESENCE_TTL_MS` (90_000). */
  ttlMs?: number;
  /** Clock override for tests. Default `Date.now`. */
  now?: () => number;
}

export interface UpstashRestPresenceOptions extends RedisPresenceBaseOptions {
  /** Upstash Redis REST URL (e.g. `process.env.UPSTASH_REDIS_REST_URL`). */
  url: string;
  /** Upstash Redis REST token (e.g. `process.env.UPSTASH_REDIS_REST_TOKEN`). */
  token: string;
  /** Custom `fetch` implementation (tests / instrumentation). */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface RedisClientPresenceOptions extends RedisPresenceBaseOptions {
  /** Existing `@upstash/redis`, `ioredis`, or `node-redis` client instance. */
  client: RedisEvalClient;
  /** Override automatic client `eval` signature detection. Default `"auto"`. */
  dialect?: RedisClientDialect;
}

export type RedisPresenceOptions = UpstashRestPresenceOptions | RedisClientPresenceOptions;

export interface RedisPresenceStore extends PresenceStore {
  beat(beat: PresenceBeat): Promise<PresenceSnapshot>;
  leave(userId: string, tab: string): Promise<void>;
}

function detectDialect(client: RedisEvalClient, override: RedisClientDialect = "auto"): Exclude<RedisClientDialect, "auto"> {
  if (override !== "auto") return override;
  const obj = client as Record<string, unknown>;
  if ("isOpen" in obj || "isReady" in obj || "sendCommand" in obj) return "node-redis";
  if ("status" in obj || "connector" in obj || "disconnect" in obj) return "ioredis";
  return "upstash";
}

function parseSnapshot(raw: unknown): PresenceSnapshot {
  const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    you?: { editing?: boolean; takenOverBy?: PresenceSnapshot["you"]["takenOverBy"] };
    peers?: unknown;
  };
  const peers: PresencePeer[] = Array.isArray(parsed?.peers)
    ? (parsed.peers as PresencePeer[]).map((peer) => ({
        tab: peer.tab,
        user: peer.user,
        location: peer.location ?? null,
        editing: Boolean(peer.editing),
        version: peer.version ?? null,
        since: Number(peer.since),
      }))
    : [];
  peers.sort((a, b) => a.since - b.since || (a.user.id < b.user.id ? -1 : a.user.id > b.user.id ? 1 : a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0));
  return {
    you: {
      editing: Boolean(parsed?.you?.editing),
      takenOverBy: parsed?.you?.takenOverBy ?? null,
    },
    peers,
  };
}

function createEvalRunner(options: RedisPresenceOptions): (script: string, keys: string[], args: string[]) => Promise<unknown> {
  if ("url" in options) {
    const endpoint = options.url.replace(/\/+$/, "");
    const token = options.token;
    const fetchFn = options.fetch ?? globalThis.fetch;
    return async (script, keys, args) => {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(["EVAL", script, String(keys.length), ...keys, ...args]),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`[xenon] Upstash Redis presence request failed (${response.status}): ${text.slice(0, 200)}`);
      }
      const data = (await response.json()) as { result?: unknown; error?: string };
      if (data.error) throw new Error(`[xenon] Upstash Redis presence error: ${data.error}`);
      return data.result;
    };
  }

  const dialect = detectDialect(options.client, options.dialect);
  const client = options.client;
  return async (script, keys, args) => {
    if (dialect === "ioredis") {
      return (client as { eval(s: string, n: number, ...a: string[]): Promise<unknown> }).eval(
        script,
        keys.length,
        ...keys,
        ...args,
      );
    }
    if (dialect === "node-redis") {
      return (client as { eval(s: string, o: { keys: string[]; arguments: string[] }): Promise<unknown> }).eval(
        script,
        { keys, arguments: args },
      );
    }
    return (client as { eval(s: string, k: string[], a: string[]): Promise<unknown> }).eval(script, keys, args);
  };
}

/**
 * Redis / Upstash-backed `PresenceStore` using an atomic Lua script for lock resolution & TTL cleanup.
 */
export function redisPresence(options: RedisPresenceOptions): RedisPresenceStore {
  const prefix = (options.keyPrefix ?? DEFAULT_PREFIX).replace(/:+$/, "");
  const ttl = options.ttlMs ?? PRESENCE_TTL_MS;
  const clock = options.now ?? Date.now;
  const runEval = createEvalRunner(options);
  const keys = [`${prefix}:tabs`, `${prefix}:exp`];
  const entryKey = (userId: string, tab: string) => `${userId}\u0000${tab}`;

  return {
    name: "redis",

    async beat(beat: PresenceBeat): Promise<PresenceSnapshot> {
      const now = clock();
      const raw = await runEval(REDIS_BEAT_SCRIPT, keys, [
        String(now),
        String(ttl),
        entryKey(beat.user.id, beat.tab),
        JSON.stringify({
          tab: beat.tab,
          user: beat.user,
          location: beat.location ?? null,
          intent: beat.intent,
          version: beat.version ?? null,
        }),
      ]);
      return parseSnapshot(raw);
    },

    async leave(userId: string, tab: string): Promise<void> {
      await runEval(REDIS_LEAVE_SCRIPT, keys, [entryKey(userId, tab)]);
    },
  };
}
