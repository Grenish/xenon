/** Database-backed API keys (#19): hashed, scoped, expiring, revocable. */
import type { ApiKeyRecord, DatabaseAdapter } from "../adapters/types";
import { generateApiKey, isApiKeyActive, toRole } from "../auth";
import { XenonError } from "../core/errors";
import { isKnownRole } from "../core/roles";
import type { ApiKeyOperation, ApiKeyScopes, XenonConfig } from "../core/types";
import type { ApiKeyInfo, CreateApiKeyOptions, XenonInstance } from "./types";

type ApiKeyStore = Required<Pick<DatabaseAdapter, "createApiKey" | "findApiKeyByHash" | "listApiKeys" | "updateApiKey" | "deleteApiKey">>;

const COLLECTION_OPS: readonly ApiKeyOperation[] = ["read", "create", "update", "delete"];
const GLOBAL_OPS = ["read", "update"] as const;
const MAX_NAME = 100;

export function hasApiKeyStore(db: DatabaseAdapter | undefined): db is DatabaseAdapter & ApiKeyStore {
  return !!(db?.createApiKey && db.findApiKeyByHash && db.listApiKeys && db.updateApiKey && db.deleteApiKey);
}

export function toApiKeyInfo(config: XenonConfig, record: ApiKeyRecord, now = new Date()): ApiKeyInfo {
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    role: toRole(record.role, config),
    scopes: record.scopes ?? null,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt?.toISOString() ?? null,
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    revokedAt: record.revokedAt?.toISOString() ?? null,
    status: record.revokedAt ? "revoked" : isApiKeyActive(record, now) ? "active" : "expired",
  };
}

function invalid(path: string, message: string): XenonError {
  return new XenonError("VALIDATION", "The submitted data is invalid.", [{ path: [path], message }]);
}

/** Checks scopes against the config: known slugs, valid operations, no duplicates. */
export function normalizeScopes(config: XenonConfig, scopes: unknown): ApiKeyScopes | null {
  if (scopes === undefined || scopes === null) return null;
  if (typeof scopes !== "object" || Array.isArray(scopes)) throw invalid("scopes", "Expected an object");
  const out: { collections?: Record<string, ApiKeyOperation[]>; globals?: Record<string, ("read" | "update")[]> } = {};
  const { collections, globals, ...rest } = scopes as Record<string, unknown>;
  if (Object.keys(rest).length) throw invalid("scopes", `Unknown scope "${Object.keys(rest)[0]}"`);
  const section = <Op extends string>(value: unknown, kind: "collections" | "globals", known: Set<string>, ops: readonly Op[]) => {
    if (value === undefined) return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid("scopes", `Expected "${kind}" to be an object`);
    const map: Record<string, Op[]> = {};
    for (const [slug, list] of Object.entries(value)) {
      if (!known.has(slug)) throw invalid("scopes", `Unknown ${kind === "collections" ? "collection" : "global"} "${slug}"`);
      if (!Array.isArray(list) || list.some((op) => !ops.includes(op as Op))) {
        throw invalid("scopes", `Operations for "${slug}" must be some of: ${ops.join(", ")}`);
      }
      const unique = [...new Set(list as Op[])];
      if (unique.length) map[slug] = ops.filter((op) => unique.includes(op));
    }
    return map;
  };
  const c = section(collections, "collections", new Set(config.collections.map((x) => x.slug)), COLLECTION_OPS);
  const g = section(globals, "globals", new Set((config.globals ?? []).map((x) => x.slug)), GLOBAL_OPS);
  if (c) out.collections = c;
  if (g) out.globals = g;
  return out;
}

export function createApiKeyMethods(rt: {
  config: XenonConfig;
  init: () => Promise<void>;
  requireDb: () => DatabaseAdapter;
}): Pick<XenonInstance<XenonConfig>, "supportsApiKeys" | "createApiKey" | "listApiKeys" | "revokeApiKey" | "deleteApiKey"> {
  async function store(): Promise<ApiKeyStore> {
    await rt.init();
    const db = rt.requireDb();
    if (!hasApiKeyStore(db)) throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not store API keys.");
    return db;
  }

  async function find(db: ApiKeyStore, id: string): Promise<ApiKeyRecord> {
    const record = (await db.listApiKeys()).find((k) => k.id === id);
    if (!record) throw new XenonError("NOT_FOUND", `API key "${id}" not found.`);
    return record;
  }

  return {
    get supportsApiKeys() {
      return hasApiKeyStore(rt.config.db);
    },

    async createApiKey(o: CreateApiKeyOptions) {
      const db = await store();
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (!name) throw invalid("name", "Enter a name");
      if (name.length > MAX_NAME) throw invalid("name", `Use at most ${MAX_NAME} characters`);
      if (!isKnownRole(rt.config, o.role)) throw invalid("role", "Unknown role");
      let expiresAt: Date | null = null;
      if (o.expiresAt !== undefined && o.expiresAt !== null) {
        expiresAt = o.expiresAt instanceof Date ? o.expiresAt : new Date(o.expiresAt);
        if (Number.isNaN(expiresAt.getTime())) throw invalid("expiresAt", "Expected an ISO date");
        if (expiresAt.getTime() <= Date.now()) throw invalid("expiresAt", "Pick a time in the future");
      }
      const scopes = normalizeScopes(rt.config, o.scopes);
      const { key, hash, prefix } = generateApiKey();
      const record = await db.createApiKey({
        name,
        prefix,
        hash,
        role: o.role,
        scopes,
        createdBy: o.user && !o.user.apiKey ? o.user.id : null,
        expiresAt,
      });
      return { key, apiKey: toApiKeyInfo(rt.config, record) };
    },

    async listApiKeys() {
      const db = await store();
      const now = new Date();
      return (await db.listApiKeys()).map((k) => toApiKeyInfo(rt.config, k, now));
    },

    async revokeApiKey(id: string) {
      const db = await store();
      const existing = await find(db, id);
      if (existing.revokedAt) return toApiKeyInfo(rt.config, existing);
      const record = await db.updateApiKey(id, { revokedAt: new Date() });
      if (!record) throw new XenonError("NOT_FOUND", `API key "${id}" not found.`);
      return toApiKeyInfo(rt.config, record);
    },

    async deleteApiKey(id: string) {
      const db = await store();
      if (!(await db.deleteApiKey(id))) throw new XenonError("NOT_FOUND", `API key "${id}" not found.`);
    },
  };
}
