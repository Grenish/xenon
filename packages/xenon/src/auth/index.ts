import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { twoFactor } from "better-auth/plugins/two-factor";
import type { ApiKeyRecord, DatabaseAdapter } from "../adapters/types";
import { isKnownRole } from "../core/roles";
import { passwordResetEmail, resolveMailer } from "./mailer";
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

/** Identifier of the BetterAuth verification row that marks a pending team invite (#22). */
export const inviteMarker = (userId: string) => `xenon-invite:${userId}`;

/** Ids of the configured sign-in providers (`github`, `google`, then OIDC ids), with button labels. */
export function authProviders(config: Pick<XenonConfig, "auth">): { id: string; name: string; kind: "social" | "oidc" }[] {
  const p = config.auth?.providers;
  if (!p) return [];
  return [
    ...(p.github ? [{ id: "github", name: "GitHub", kind: "social" as const }] : []),
    ...(p.google ? [{ id: "google", name: "Google", kind: "social" as const }] : []),
    ...(p.oidc ?? []).map((o) => ({ id: o.id, name: o.name, kind: "oidc" as const })),
  ];
}

/** The email's domain, lowercased (`""` when there is none). */
function emailDomain(email: unknown): string {
  return typeof email === "string" ? (email.split("@")[1] ?? "").trim().toLowerCase() : "";
}

/** BetterAuth options for a Xenon config (without `database`). */
export function xenonAuthOptions(config: XenonConfig, extraPlugins: BetterAuthPlugin[] = []): BetterAuthOptions {
  const mailer = resolveMailer(config);
  const providers = config.auth?.providers;
  const autoProvision = config.auth?.autoProvision;
  const allowedDomains = new Set((autoProvision?.domains ?? []).map((d) => d.trim().toLowerCase().replace(/^@/, "")));
  const twoFactorOptions = config.auth?.twoFactor;
  const plugins: BetterAuthPlugin[] = [admin({ defaultRole: "editor", adminRoles: ["admin"] })];
  if (twoFactorOptions !== false) {
    plugins.push(twoFactor({ issuer: twoFactorOptions?.issuer ?? "Xenon" }) as unknown as BetterAuthPlugin);
  }
  if (providers?.oidc?.length) {
    plugins.push(
      genericOAuth({
        config: providers.oidc.map((o) => ({
          providerId: o.id,
          name: o.name,
          discoveryUrl: o.discoveryUrl,
          clientId: o.clientId,
          clientSecret: o.clientSecret,
          scopes: [...(o.scopes ?? ["openid", "email", "profile"])],
          pkce: true,
        })),
      }) as unknown as BetterAuthPlugin,
    );
  }
  const social = (c: { clientId: string; clientSecret: string } | undefined) =>
    c ? { clientId: c.clientId, clientSecret: c.clientSecret, disableImplicitSignUp: allowedDomains.size === 0 } : undefined;
  const socialProviders = providers && (providers.github || providers.google)
    ? {
        ...(providers.github ? { github: social(providers.github)! } : {}),
        ...(providers.google ? { google: social(providers.google)! } : {}),
      }
    : undefined;
  return {
    appName: "XenonCMS",
    secret: resolveSecret(config),
    baseURL: config.auth?.baseURL ?? process.env.XENON_URL ?? process.env.BETTER_AUTH_URL,
    basePath: `${config.api.path}/auth`,
    trustedOrigins: config.auth?.trustedOrigins ? [...config.auth.trustedOrigins] : undefined,
    // Public sign-up is off: users are created by admins (or the first-run bootstrap), or join through
    // a sign-in provider when `auth.autoProvision` allows their email domain.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      ...(mailer
        ? {
            sendResetPassword: async ({ user, url, token }: { user: { email: string; name?: string | null }; url: string; token: string }) => {
              const origin = new URL(url).origin;
              const link = `${origin}${config.admin.path}/reset-password?token=${encodeURIComponent(token)}`;
              await mailer.send(passwordResetEmail({ to: user.email, name: user.name, url: link, site: new URL(url).host }));
            },
          }
        : {}),
    },
    ...(socialProviders ? { socialProviders } : {}),
    user: {
      modelName: AUTH_MODELS.user,
      // Sign-in providers may only create accounts on the auto-provision domains, for provider-verified emails.
      validateUserInfo: ({ user, source }) => {
        if (source.action !== "create-user" || source.method !== "oauth") return;
        if (!allowedDomains.size) return { error: "signup_disabled", errorDescription: "Ask an admin to add you to the team first." };
        if (user.emailVerified !== true || !allowedDomains.has(emailDomain(user.email))) {
          return { error: "signup_disabled", errorDescription: "Your email can't be used to join this workspace." };
        }
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Admins and the first-run setup always pass a role; provider sign-ups get the auto-provision role.
          before: async (user) => (user.role ? undefined : { data: { ...user, role: autoProvision?.role ?? "editor" } }),
        },
      },
    },
    session: { modelName: AUTH_MODELS.session },
    account: { modelName: AUTH_MODELS.account, accountLinking: { enabled: true } },
    verification: { modelName: AUTH_MODELS.verification },
    plugins: [...plugins, ...extraPlugins],
  };
}

/** The part of BetterAuth's internal context Xenon uses. */
export interface AuthInternals {
  internalAdapter: {
    createVerificationValue(data: { identifier: string; value: string; expiresAt: Date }): Promise<unknown>;
    findVerificationValue(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
    deleteVerificationByIdentifier(identifier: string): Promise<void>;
    findUserById(id: string): Promise<{ id: string; email: string; name?: string | null } | null>;
    updateUser(id: string, data: Record<string, unknown>): Promise<unknown>;
  };
  adapter: { deleteMany(args: { model: string; where: { field: string; value: unknown }[] }): Promise<unknown> };
}

/** BetterAuth's internal context of an auth instance (verification rows, users). */
export function authInternals(auth: XenonAuth): Promise<AuthInternals> {
  return (auth as unknown as { $context: Promise<AuthInternals> }).$context;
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
    ...((session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled === true ? { twoFactorEnabled: true } : {}),
  };
}
