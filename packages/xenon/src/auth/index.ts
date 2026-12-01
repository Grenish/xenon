import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import type { ApiKeyRecord, DatabaseAdapter } from "../adapters/types";
import { isKnownRole } from "../core/roles";
import type { XenonConfig, XenonRole, XenonUser } from "../core/types";
import type { XenonAuth } from "../server/types";

const DEV_SECRET = "xenon-dev-secret-do-not-use-in-production-0000";

export const AUTH_MODELS = {
  user: "xenon_users",
  session: "xenon_sessions",
  account: "xenon_accounts",
  verification: "xenon_verifications",
} as const;

/** The app secret (config, XENON_SECRET or BETTER_AUTH_SECRET; a fixed dev secret outside production). */
export function resolveSecret(config: XenonConfig): string {
  const secret = config.auth?.secret ?? process.env.XENON_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("[xenon] Missing auth secret. Set XENON_SECRET (or config.auth.secret) in production.");
  }
  return DEV_SECRET;
}

/** BetterAuth options for a Xenon config (without `database`). */
export function xenonAuthOptions(config: XenonConfig, extraPlugins: BetterAuthPlugin[] = []): BetterAuthOptions {
  return {
    appName: "XenonCMS",
    secret: resolveSecret(config),
    baseURL: config.auth?.baseURL ?? process.env.XENON_URL ?? process.env.BETTER_AUTH_URL,
    basePath: `${config.api.path}/auth`,
    trustedOrigins: config.auth?.trustedOrigins ? [...config.auth.trustedOrigins] : undefined,
    // Public sign-up is off: users are created by admins (or the first-run bootstrap).
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    user: { modelName: AUTH_MODELS.user },
    session: { modelName: AUTH_MODELS.session },
    account: { modelName: AUTH_MODELS.account },
    verification: { modelName: AUTH_MODELS.verification },
    plugins: [admin({ defaultRole: "editor", adminRoles: ["admin"] }), ...extraPlugins],
  };
}

export async function createXenonAuth(
  config: XenonConfig,
  db: DatabaseAdapter,
  extraPlugins: BetterAuthPlugin[] = [],
): Promise<XenonAuth> {
  const options = xenonAuthOptions(config, extraPlugins);
  options.database = await db.getAuthDatabase(options);
  return betterAuth(options) as unknown as XenonAuth;
}

/**
 * The Xenon role for a stored BetterAuth `role` value (comma-separated). `admin` wins; otherwise the
 * first of `editor` / the config's `auth.roles`; anything else (e.g. a role removed from the config)
 * reads as `editor`.
 */
export function toRole(role: string | null | undefined, config?: Pick<XenonConfig, "auth">): XenonRole {
  const parts = role?.split(",").map((r) => r.trim()).filter(Boolean) ?? [];
  if (parts.includes("admin")) return "admin";
  if (config) for (const part of parts) if (isKnownRole(config, part)) return part;
  return "editor";
}

/* --------------------------------- API keys -------------------------------- */

const API_KEY_PREFIX = "xe_";
/** How many leading characters of a key are stored in clear, to tell keys apart in the admin. */
const API_KEY_VISIBLE = 10;
/** `lastUsedAt` is written at most this often per key (no database write on every request). */
const LAST_USED_RESOLUTION_MS = 60_000;

/** Hex SHA-256 of an API key (keys are 256-bit random, so a fast hash is the right tool). */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A new random API key (`xe_` + 43 base64url characters) with its hash and display prefix. */
export function generateApiKey(): { key: string; hash: string; prefix: string } {
  const key = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, hash: hashApiKey(key), prefix: key.slice(0, API_KEY_VISIBLE) };
}

/** Whether a stored key can authenticate at `now` (not revoked, not expired). */
export function isApiKeyActive(record: Pick<ApiKeyRecord, "revokedAt" | "expiresAt">, now = new Date()): boolean {
  return !record.revokedAt && (!record.expiresAt || record.expiresAt.getTime() > now.getTime());
}

async function resolveDbApiKey(config: XenonConfig, db: DatabaseAdapter, bearer: string): Promise<XenonUser | null> {
  if (!db.findApiKeyByHash || !bearer.startsWith(API_KEY_PREFIX)) return null;
  const record = await db.findApiKeyByHash(hashApiKey(bearer));
  const now = new Date();
  if (!record || !isApiKeyActive(record, now)) return null;
  if (db.updateApiKey && (!record.lastUsedAt || now.getTime() - record.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS)) {
    await db.updateApiKey(record.id, { lastUsedAt: now }).catch(() => {});
  }
  return {
    id: `apikey:${record.id}`,
    email: "",
    name: record.name,
    role: toRole(record.role, config),
    apiKey: { id: record.id, name: record.name, scopes: record.scopes ?? null },
  };
}

// Created on first use: Workers forbids random generation while modules load.
let compareKey: Buffer | undefined;

/**
 * Constant-time string comparison that hides length differences by comparing fixed-size HMAC
 * digests keyed with a per-process random secret.
 */
export function safeEqual(a: string, b: string): boolean {
  const key = (compareKey ??= randomBytes(32));
  const ha = createHmac("sha256", key).update(a).digest();
  const hb = createHmac("sha256", key).update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Resolve a user from `Authorization: Bearer <apiKey>` (static `auth.apiKeys`, then keys stored in
 * `db`) or the BetterAuth session cookie.
 */
export async function resolveUser(
  config: XenonConfig,
  auth: XenonAuth | null,
  headers: Headers,
  options: { db?: DatabaseAdapter } = {},
): Promise<XenonUser | null> {
  const authorization = headers.get("authorization");
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (bearer) {
    const keys = config.auth?.apiKeys ?? [];
    let matchIndex = -1;
    for (let i = 0; i < keys.length; i++) {
      if (safeEqual(keys[i]!.key, bearer) && matchIndex === -1) matchIndex = i;
    }
    if (matchIndex !== -1) {
      const match = keys[matchIndex]!;
      const name = match.name ?? `key-${matchIndex}`;
      return {
        id: `apikey:${name}`,
        email: "",
        name,
        role: match.role,
        apiKey: { id: `static:${name}`, name, scopes: match.scopes ?? null },
      };
    }
    // An invalid API key is never silently downgraded to cookie auth.
    return options.db ? resolveDbApiKey(config, options.db, bearer) : null;
  }
  if (!auth) return null;
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name ?? null,
    role: toRole(session.user.role, config),
  };
}
