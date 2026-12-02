import { isXenonError, XenonError } from "../core/errors";
import { localesOf } from "../core/localization";
import { getGlobal } from "../core/global";
import { isKnownRole } from "../core/roles";
import {
  adminAuthOptions,
  completePasswordReset,
  inviteUser,
  pendingInvites,
  resendInvite,
  resetTwoFactor,
  startProviderSignIn,
} from "./auth-flows";
import type { AiTask, AnyCollection, ApiKeyScopes, AuditAction, WebhookDeliveryStatus, WebhookEvent, XenonConfig, XenonRole, XenonUser } from "../core/types";
import { type DocumentRecord, SlugConflictError, type Where } from "../adapters/types";
import { resolveSecret, toRole } from "../auth";
import { runAiFieldAction } from "../server/ai";
import { evaluateAccess, matchesCreateFilter } from "../server/access";
import { CALL_SOURCE } from "../server/events";
import { findGlobalRecord } from "../server/globals";
import { signPresenceToken } from "../server/presence";
import { createPreviewSession } from "../server/preview";
import type { XenonInstance } from "../server/types";
import { createXenon } from "../server/xenon";
import {
  documentSummaryTitle,
  type AccountSession, type ActionResult, type AdminDoc, type AdminUserInfo, type AdminVersionPage, type BulkAction, type BulkResult,
  type DocSummary, type PreviewInfo, type SearchInput, type SearchResult,
} from "../ui/shared/services";

/**
 * Framework-agnostic admin action contract and dispatcher.
 * Inputs are plain JSON. The session is re-validated on every call.
 * Used by both Next.js Server Actions (`runAdminAction`) and HTTP `POST /{api}/_admin/action`.
 */
export type AdminActionInput =
  | { type: "auth.login"; email: string; password: string }
  | { type: "auth.logout" }
  | { type: "auth.verifyTwoFactor"; code: string; method?: "totp" | "backup"; trustDevice?: boolean }
  | { type: "auth.forgotPassword"; email: string }
  | { type: "auth.resetPassword"; token: string; password: string }
  | { type: "auth.provider"; provider: string }
  | { type: "account.twoFactor.enable"; password: string }
  | { type: "account.twoFactor.confirm"; code: string }
  | { type: "account.twoFactor.disable"; password: string }
  | { type: "account.twoFactor.backupCodes"; password: string }
  | { type: "users.invite"; name: string; email: string; role: XenonRole }
  | { type: "users.resendInvite"; userId: string }
  | { type: "users.resetTwoFactor"; userId: string }
  | { type: "auth.setup"; name: string; email: string; password: string }
  | { type: "doc.get"; collection: string; id: string }
  | { type: "doc.save"; collection: string; id?: string; data: Record<string, unknown>; draft: boolean; expectedUpdatedAt?: string; slug?: string | null; autosave?: boolean }
  | { type: "doc.unpublish"; collection: string; id: string }
  | { type: "doc.versions"; collection: string; id: string; page?: number }
  | { type: "doc.restoreVersion"; collection: string; id: string; versionId: string; expectedUpdatedAt?: string }
  | { type: "doc.schedule"; collection: string; id: string; publishAt?: string | null; unpublishAt?: string | null }
  | { type: "doc.remove"; collection: string; id: string }
  | { type: "doc.references"; collection: string; id: string; limit?: number }
  | { type: "ai.generate"; kind: "collection" | "global"; collection: string; documentId?: string; field: string; task: AiTask; document?: Record<string, unknown>; input?: string; locale?: string }
  | { type: "doc.duplicate"; collection: string; id: string }
  | { type: "doc.bulk"; collection: string; ids: string[]; action: BulkAction }
  | ({ type: "doc.search" } & SearchInput)
  | { type: "global.get"; slug: string }
  | { type: "global.save"; slug: string; data: Record<string, unknown>; draft: boolean; expectedUpdatedAt?: string }
  | { type: "global.unpublish"; slug: string }
  | { type: "users.list" }
  | { type: "users.create"; name: string; email: string; password: string; role: XenonRole }
  | { type: "users.setRole"; userId: string; role: XenonRole }
  | { type: "users.setPassword"; userId: string; password: string }
  | { type: "users.remove"; userId: string }
  | { type: "apiKeys.list" }
  | { type: "apiKeys.create"; name: string; role: XenonRole; scopes?: ApiKeyScopes | null; expiresAt?: string | null }
  | { type: "apiKeys.revoke"; id: string }
  | { type: "apiKeys.delete"; id: string }
  | { type: "account.update"; name: string }
  | { type: "account.changePassword"; currentPassword: string; newPassword: string }
  | { type: "account.sessions" }
  | { type: "account.revokeSession"; sessionId: string }
  | { type: "account.revokeOtherSessions" }
  | { type: "presence.token" }
  | { type: "preview.url"; kind: "collection" | "global"; slug: string; id?: string; data?: Record<string, unknown>; docSlug?: string | null }
  | { type: "webhooks.list" }
  | { type: "webhooks.create"; name: string; url: string; secret?: string; events: WebhookEvent[]; collections?: string[] | null; headers?: Record<string, string> | null; enabled?: boolean }
  | { type: "webhooks.update"; id: string; name?: string; url?: string; events?: WebhookEvent[]; collections?: string[] | null; headers?: Record<string, string> | null; enabled?: boolean }
  | { type: "webhooks.delete"; id: string }
  | { type: "webhooks.rotateSecret"; id: string; secret?: string }
  | { type: "webhooks.test"; id: string }
  | { type: "webhooks.deliveries"; endpointId?: string; status?: WebhookDeliveryStatus; event?: WebhookEvent; page?: number; limit?: number }
  | { type: "webhooks.retryDelivery"; deliveryId: string }
  | { type: "audit.list"; collection?: string; documentId?: string; actorId?: string; action?: AuditAction; page?: number; limit?: number };

export type AdminActionResult = ActionResult<unknown>;

export interface AdminActionExecution {
  result: AdminActionResult;
  /** Response headers emitted by BetterAuth (e.g. `Set-Cookie`) when dispatched over HTTP. */
  headers?: Headers;
}

export interface DispatchAdminActionOptions {
  /** Reuse a specific Local API instance (e.g. `getXenon(config)` in Next.js). */
  xenon?: XenonInstance;
  /** Capture `Set-Cookie` headers from BetterAuth calls (enabled for HTTP `/_admin/action`). */
  captureHeaders?: boolean;
  /** Whether API key principals are allowed. Default `true` for internal callers; `false` on HTTP `/_admin/action`. */
  allowApiKey?: boolean;
}

interface RawSession {
  id: string;
  token: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

type AnyApi = Record<string, (args: Record<string, unknown>) => Promise<any>>;

const defaultInstances = new WeakMap<XenonConfig, XenonInstance<XenonConfig>>();

/** Framework-agnostic memoized Local API instance (no `nextCookies` or `revalidateTag`). */
export function getHttpXenon<Cfg extends XenonConfig>(config: Cfg): XenonInstance<Cfg> {
  let xenon = defaultInstances.get(config);
  if (!xenon) {
    xenon = createXenon(config);
    defaultInstances.set(config, xenon);
  }
  return xenon as XenonInstance<Cfg>;
}

function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

function fail(error: unknown): ActionResult<never> {
  if (isXenonError(error)) {
    return { ok: false, error: { code: error.code, message: error.message, issues: error.issues } };
  }
  const e = error as { status?: unknown; body?: { message?: string; code?: string }; message?: string };
  // BetterAuth APIError
  if (e?.body?.message) {
    return { ok: false, error: { code: e.body.code ?? "BAD_REQUEST", message: e.body.message } };
  }
  console.error("[xenon] admin action failed:", error);
  return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Please try again." } };
}

/** Maps an `ActionResult` error code to an HTTP status for `POST /{api}/_admin/action`. */
export function actionErrorStatus(code: string): number {
  switch (code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
      return 409;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "UNSUPPORTED_MEDIA_TYPE":
      return 415;
    case "NOT_IMPLEMENTED":
      return 501;
    case "INTERNAL":
      return 500;
    default:
      return 400;
  }
}

export function titleFieldKey(collection: AnyCollection): string | undefined {
  return collection.admin?.useAsTitle ?? Object.entries(collection.fields).find(([, f]) => f.type === "text")?.[0];
}

/** A picker can suggest creation only for a title the current user can write. The save rechecks access. */
async function canCreateFromPicker(config: XenonConfig, collection: AnyCollection, user: XenonUser, data: Record<string, unknown>): Promise<boolean> {
  const key = titleFieldKey(collection);
  const field = key && collection.fields[key];
  if (!field || field.type !== "text" || collection.upload) return false;
  const args = { user, data };
  try {
    const access = await evaluateAccess("collections", collection.slug, collection.access?.create, "create", args, false);
    if (access !== true && !matchesCreateFilter(collection, access, data, localesOf(config.localization), { locale: "all" })) return false;
    if (field.access?.read && !await field.access.read({ user, doc: data })) return false;
    return !field.access?.create || await field.access.create(args);
  } catch (error) {
    if (isXenonError(error) && (error.code === "FORBIDDEN" || error.code === "UNAUTHORIZED")) return false;
    throw error;
  }
}

export function summaryTitle(collection: AnyCollection, data: Record<string, unknown>): string {
  return documentSummaryTitle(data, titleFieldKey(collection));
}

/** Converts a working-copy document from the Local API into the admin shape. */
/** Only a string (set by hand) or `null` (automatic) reaches the Local API; anything else is ignored. */
function slugInput(slug: unknown): { slug?: string | null } {
  return typeof slug === "string" || slug === null ? { slug } : {};
}

export function toAdminDoc(doc: Record<string, unknown>, record: DocumentRecord | null): AdminDoc {
  const { id, slug, status, createdAt, updatedAt, ...data } = doc;
  const meta = (record?.draftData ?? record?.data)?._slug as { manual?: boolean } | undefined;
  return {
    id: id as string,
    slug: (slug as string | null) ?? null,
    liveSlug: record?.slug ?? null,
    slugManual: meta?.manual === true,
    status: status as AdminDoc["status"],
    createdAt: createdAt as string,
    updatedAt: updatedAt as string,
    hasUnpublishedChanges: record ? record.status === "published" && record.draftData !== null : false,
    data,
    publishAt: record?.publishAt ? record.publishAt.toISOString() : null,
    unpublishAt: record?.unpublishAt ? record.unpublishAt.toISOString() : null,
  };
}

/** Only an ISO string (set) or `null` (clear) reaches the Local API; anything else leaves it unchanged. */
function scheduleInput(value: unknown): string | null | undefined {
  return typeof value === "string" || value === null ? value : undefined;
}

export function toSummary(collection: AnyCollection, doc: Record<string, unknown>): DocSummary {
  return {
    id: doc.id as string,
    title: summaryTitle(collection, doc),
    status: doc.status as DocSummary["status"],
    updatedAt: doc.updatedAt as string,
    url: typeof doc.url === "string" ? doc.url : null,
    mimeType: typeof doc.mimeType === "string" ? doc.mimeType : null,
    filename: typeof doc.filename === "string" ? doc.filename : null,
    ...(typeof collection.url === "function" ? { href: publicUrl(collection, doc) } : {}),
    ...(collection.upload
      ? {
          width: typeof doc.width === "number" ? doc.width : null,
          height: typeof doc.height === "number" ? doc.height : null,
          alt: typeof doc.alt === "string" ? doc.alt : null,
          blurDataURL: typeof doc.blurDataURL === "string" ? doc.blurDataURL : null,
          focalX: typeof doc.focalX === "number" ? doc.focalX : null,
          focalY: typeof doc.focalY === "number" ? doc.focalY : null,
        }
      : {}),
  };
}

/** `collection.url(doc)`, or `null` when it returns nothing usable or throws. */
function publicUrl(collection: AnyCollection, doc: Record<string, unknown>): string | null {
  try {
    const href = collection.url?.(doc);
    return typeof href === "string" && href ? href : null;
  } catch (err) {
    console.warn(`[xenon] ${collection.slug}.url() threw for document ${String(doc.id)}:`, err);
    return null;
  }
}

function editorLocales(config: XenonConfig) {
  return config.localization ? { locale: "all", fallbackLocale: false } as const : {};
}

export async function loadAdminDoc(xenon: XenonInstance, config: XenonConfig, collection: string, id: string, user: XenonUser) {
  const doc = await xenon.findById({ ...editorLocales(config), collection, id, draft: true, user, overrideAccess: false });
  if (!doc) return null;
  const record = (await config.db?.findById(collection, id)) ?? null;
  return toAdminDoc(doc as Record<string, unknown>, record);
}

export async function loadAdminGlobal(xenon: XenonInstance, config: XenonConfig, slug: string, user: XenonUser) {
  const doc = await xenon.getGlobal({ ...editorLocales(config), slug, draft: true, user, overrideAccess: false });
  if (!doc) return null;
  const record = config.db ? await findGlobalRecord(config.db, slug) : null;
  return toAdminDoc(doc as Record<string, unknown>, record);
}

const SETUP_COLLECTION = "_xenon_setup";
const SETUP_LOCK_SLUG = "lock";
/** A lock older than this with still no users is left behind by a crashed setup and may be taken over. */
const SETUP_LOCK_STALE_MS = 5 * 60_000;

/**
 * Claims the first-run setup. Returns a `release` callback that removes the lock so setup can be retried.
 * The row is `(collection "_xenon_setup", slug "lock")`: user collections can't start with `_`, so it can't collide.
 */
export async function claimSetup(config: XenonConfig, xenon?: XenonInstance): Promise<() => Promise<void>> {
  const db = config.db;
  if (!db) throw new XenonError("BAD_REQUEST", "Auth is not configured (no database).");
  const claim = () =>
    db.create({
      collection: SETUP_COLLECTION,
      slug: SETUP_LOCK_SLUG,
      status: "published",
      data: { claimedAt: new Date().toISOString() },
      draftData: null,
    });
  const lockFailed = () => new XenonError("FORBIDDEN", "Setup has already been completed.");

  let lock: Awaited<ReturnType<typeof claim>>;
  try {
    lock = await claim();
  } catch (err) {
    if (!(err instanceof SlugConflictError)) throw err;
    // Someone else holds the lock. Take it over only if it's stale and no user exists (a crashed setup).
    const { docs } = await db.find({
      collection: SETUP_COLLECTION,
      source: "published",
      where: { slug: { equals: SETUP_LOCK_SLUG } },
      limit: 1,
    });
    const existing = docs[0];
    if (!existing || Date.now() - existing.createdAt.getTime() <= SETUP_LOCK_STALE_MS) throw lockFailed();
    if ((await countUsers(xenon ?? getHttpXenon(config))) > 0) throw lockFailed();
    await db.delete(SETUP_COLLECTION, existing.id);
    try {
      lock = await claim();
    } catch (retryErr) {
      if (retryErr instanceof SlugConflictError) throw lockFailed();
      throw retryErr;
    }
  }
  return async () => {
    await db.delete(SETUP_COLLECTION, lock.id);
  };
}

export async function countUsers(xenon: XenonInstance): Promise<number> {
  const auth = await xenon.getAuth();
  if (!auth) return 0;
  return (await auth.$context).internalAdapter.countTotalUsers();
}

function requireString(value: unknown, field: string, min = 1): string {
  if (typeof value !== "string" || value.trim().length < min) {
    throw new XenonError("VALIDATION", `Please check the ${field}.`, [{ path: [field], message: `${field} is required` }]);
  }
  return value.trim();
}

/** Two-factor endpoints exist unless `auth.twoFactor: false`. */
function requireTwoFactor(api: AnyApi): void {
  if (!api.enableTwoFactor) throw new XenonError("BAD_REQUEST", "Two-factor authentication is turned off for this site.");
}

function requireRole(config: XenonConfig, value: unknown): XenonRole {
  if (!isKnownRole(config, value)) throw new XenonError("BAD_REQUEST", "Unknown role.");
  return value;
}

/**
 * Merges the current cookie jar into the request headers.
 * When a Server Action rotates or clears the session cookie (e.g. changing password or signing out),
 * `headers()` still holds the incoming request while `cookies()` reflects the updated cookies.
 */
export function mergeSessionHeaders(headers: Headers, cookieHeader: string): Headers {
  const merged = new Headers(headers);
  if (cookieHeader) merged.set("cookie", cookieHeader);
  else merged.delete("cookie");
  return merged;
}

const USER_LIST_PAGE_SIZE = 200;
const USER_LIST_MAX = 10_000;

interface RawAdminUser {
  id: string;
  email: string;
  name?: string | null;
  role?: string | null;
  twoFactorEnabled?: boolean | null;
  createdAt: Date | string;
}

/** Page through BetterAuth `listUsers` so large teams aren't silently truncated at 200. */
export async function listAllUsers(
  listUsers: (args: { query: { limit: number; offset: number; sortBy: string; sortDirection: string }; headers: Headers }) => Promise<{ users?: RawAdminUser[]; total?: number }>,
  headers: Headers,
  pageSize = USER_LIST_PAGE_SIZE,
  maxUsers = USER_LIST_MAX,
  config?: Pick<XenonConfig, "auth">,
): Promise<(AdminUserInfo & { createdAt: string })[]> {
  const step = Math.max(1, pageSize);
  const byId = new Map<string, AdminUserInfo & { createdAt: string }>();
  let offset = 0;
  let truncated = false;
  while (byId.size < maxUsers) {
    const limit = Math.min(step, maxUsers - byId.size);
    const res = await listUsers({ query: { limit, offset, sortBy: "createdAt", sortDirection: "asc" }, headers });
    const batch = res.users ?? [];
    for (const u of batch) {
      if (byId.size >= maxUsers && !byId.has(u.id)) {
        truncated = true;
        break;
      }
      byId.set(u.id, {
        id: u.id,
        email: u.email,
        name: u.name ?? null,
        role: toRole(u.role, config),
        twoFactorEnabled: u.twoFactorEnabled === true,
        createdAt: new Date(u.createdAt).toISOString(),
      });
    }
    const total = typeof res.total === "number" ? res.total : undefined;
    const moreRemaining = total !== undefined ? offset + batch.length < total : batch.length === limit;
    if (batch.length === 0 || !moreRemaining) break;
    offset += batch.length;
    if (byId.size >= maxUsers) {
      truncated = true;
      break;
    }
  }
  if (truncated) {
    console.warn(`[xenon] users.list reached maximum safety limit (${maxUsers}); remaining users were omitted.`);
  }
  return [...byId.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

function requestOriginFromHeaders(headers: Headers): string | undefined {
  const origin = headers.get("origin");
  if (origin) return origin;
  const referer = headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      // Ignore malformed Referer headers.
    }
  }
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (host) {
    const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "http";
    return `${proto}://${host}`;
  }
  return undefined;
}

function copySetCookies(source: Headers | undefined, target: Headers): void {
  if (!source) return;
  const cookies = typeof source.getSetCookie === "function" ? source.getSetCookie() : [];
  if (cookies.length) {
    for (const cookie of cookies) target.append("set-cookie", cookie);
    return;
  }
  const single = source.get("set-cookie");
  if (single) target.append("set-cookie", single);
}

/**
 * Framework-agnostic admin action dispatcher that optionally captures `Set-Cookie` headers
 * emitted by BetterAuth (used by HTTP `POST /{api}/_admin/action`).
 */
export async function dispatchAdminActionWithHeaders(
  config: XenonConfig,
  input: AdminActionInput,
  headers: Headers,
  options: DispatchAdminActionOptions = {},
): Promise<AdminActionExecution> {
  const responseHeaders = options.captureHeaders ? new Headers() : undefined;
  const callAuth = async (fn: (args: Record<string, unknown>) => Promise<any>, args: Record<string, unknown>) => {
    if (!options.captureHeaders) return fn(args);
    const res = (await fn({ ...args, returnHeaders: true })) as { headers?: Headers; response?: unknown };
    if (res && typeof res === "object" && "headers" in res && res.headers instanceof Headers) {
      copySetCookies(res.headers, responseHeaders!);
      return res.response;
    }
    return res;
  };

  try {
    const xenon = options.xenon ?? getHttpXenon(config);
    const auth = await xenon.getAuth();
    if (!auth) throw new XenonError("BAD_REQUEST", "Auth is not configured (no database).");
    const api = auth.api as unknown as AnyApi;

    // ---- unauthenticated actions -------------------------------------------------------------
    if (input.type === "auth.login") {
      const res = await callAuth(api.signInEmail!, {
        body: { email: requireString(input.email, "email"), password: requireString(input.password, "password") },
        headers,
      });
      // Users with two-factor authentication get a second step (BetterAuth sets a short-lived 2FA cookie).
      return { result: ok({ twoFactor: (res as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect === true }), headers: responseHeaders };
    }
    if (input.type === "auth.verifyTwoFactor") {
      requireTwoFactor(api);
      const code = requireString(input.code, "code").replace(/\s+/g, "");
      if (input.method === "backup") {
        await callAuth(api.verifyBackupCode!, { body: { code, trustDevice: input.trustDevice === true }, headers });
      } else {
        await callAuth(api.verifyTOTP!, { body: { code, trustDevice: input.trustDevice === true }, headers });
      }
      return { result: ok(null), headers: responseHeaders };
    }
    if (input.type === "auth.forgotPassword") {
      if (!adminAuthOptions(config).passwordReset) throw new XenonError("BAD_REQUEST", "Password reset isn't available: no mailer is configured.");
      await api.requestPasswordReset!({ body: { email: requireString(input.email, "email"), redirectTo: `${config.admin.path}/reset-password` }, headers });
      // Same answer whether or not the address exists.
      return { result: ok(null), headers: responseHeaders };
    }
    if (input.type === "auth.resetPassword") {
      const password = requireString(input.password, "password", 8);
      const email = await completePasswordReset(auth, requireString(input.token, "token"), password);
      const res = await callAuth(api.signInEmail!, { body: { email, password }, headers });
      return { result: ok({ twoFactor: (res as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect === true }), headers: responseHeaders };
    }
    if (input.type === "auth.provider") {
      const url = await startProviderSignIn({ config, auth, headers, provider: requireString(input.provider, "provider"), call: callAuth });
      return { result: ok({ url }), headers: responseHeaders };
    }
    if (input.type === "auth.setup") {
      if ((await countUsers(xenon)) > 0) throw new XenonError("FORBIDDEN", "Setup has already been completed.");
      const email = requireString(input.email, "email");
      const password = requireString(input.password, "password", 8);
      const name = requireString(input.name, "name");
      // Only one request may create the first admin. The lock row is a unique (collection, slug) insert, so
      // concurrent setups (any process, any adapter) can't both claim it. It stays after success, which keeps setup closed.
      const release = await claimSetup(config, xenon);
      try {
        // Re-check after claiming: a user created out of band between the first check and the claim must still fail closed.
        if ((await countUsers(xenon)) > 0) throw new XenonError("FORBIDDEN", "Setup has already been completed.");
        // Server-side call without a session: allowed by BetterAuth's admin plugin.
        await api.createUser!({ body: { email, password, name, role: "admin" } });
      } catch (err) {
        await release();
        throw err;
      }
      await callAuth(api.signInEmail!, { body: { email, password }, headers });
      return { result: ok(null), headers: responseHeaders };
    }

    const user = await xenon.getUser(headers);
    if (!user) throw new XenonError("UNAUTHORIZED", "Your session has expired. Please sign in again.");
    if (options.allowApiKey === false && user.id.startsWith("apikey:")) {
      throw new XenonError("FORBIDDEN", "Admin actions require a signed-in user session.");
    }
    const ctx = { user, overrideAccess: false, [CALL_SOURCE]: "admin" as const } as const;
    const requireAdmin = (message = "Only admins can manage users.") => {
      if (String(user.role) !== "admin") throw new XenonError("FORBIDDEN", message);
      if (user.apiKey?.scopes) throw new XenonError("FORBIDDEN", "This API key is scoped to content and can't use admin actions.");
    };
    /** Admin, signed in with a session: a key never manages the team or other keys (no privilege persistence through a leaked key). */
    const requireAdminSession = (what: string) => {
      requireAdmin(`Only admins can manage ${what}.`);
      if (user.apiKey) throw new XenonError("FORBIDDEN", `Managing ${what} requires a signed-in user session.`);
    };
    const collectionOf = (slug: string) => {
      const c = xenon.getCollection(slug);
      if (!c) throw new XenonError("NOT_FOUND", `Unknown collection "${slug}".`);
      return c;
    };

    switch (input.type) {
      case "auth.logout":
        await callAuth(api.signOut!, { headers });
        return { result: ok(null), headers: responseHeaders };

      case "doc.get": {
        const doc = await loadAdminDoc(xenon, config, input.collection, input.id, user);
        if (!doc) throw new XenonError("NOT_FOUND", "This document no longer exists.");
        return { result: ok(doc), headers: responseHeaders };
      }

      case "doc.save": {
        collectionOf(input.collection);
        const doc = input.id
          ? await xenon.update({
              ...ctx, ...editorLocales(config), collection: input.collection, id: input.id, data: input.data as never, draft: input.draft,
              expectedUpdatedAt: typeof input.expectedUpdatedAt === "string" ? input.expectedUpdatedAt : undefined,
              autosave: input.autosave === true,
              ...slugInput(input.slug),
            })
          : await xenon.create({ ...ctx, ...editorLocales(config), collection: input.collection, data: input.data as never, draft: input.draft, ...slugInput(input.slug) });
        const id = (doc as { id: string }).id;
        return { result: ok(await loadAdminDoc(xenon, config, input.collection, id, user)), headers: responseHeaders };
      }

      case "presence.token": {
        if (config.presence === false || user.id.startsWith("apikey:")) throw new XenonError("NOT_FOUND", "Presence is turned off.");
        return { result: ok(await signPresenceToken(resolveSecret(config), { id: user.id, name: user.name ?? null, email: user.email })), headers: responseHeaders };
      }

      case "preview.url": {
        if (input.kind !== "collection" && input.kind !== "global") {
          throw new XenonError("BAD_REQUEST", "Invalid preview target kind.");
        }
        const session = await createPreviewSession(config, xenon, {
          kind: input.kind,
          slug: requireString(input.slug, "slug"),
          id: typeof input.id === "string" && input.id ? input.id : undefined,
          data: input.data && typeof input.data === "object" && !Array.isArray(input.data) ? input.data : undefined,
          docSlug: input.docSlug === null || typeof input.docSlug === "string" ? input.docSlug : undefined,
          user,
          requestUrl: requestOriginFromHeaders(headers),
        });
        const info: PreviewInfo | null = session
          ? { url: session.url, enterUrl: session.enterUrl, targetOrigin: session.targetOrigin }
          : null;
        return { result: ok(info), headers: responseHeaders };
      }

      case "doc.unpublish": {
        await xenon.unpublish({ ...ctx, collection: input.collection, id: input.id });
        return { result: ok(await loadAdminDoc(xenon, config, input.collection, input.id, user)), headers: responseHeaders };
      }

      case "doc.versions": {
        collectionOf(input.collection);
        const page = typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
        const result = await xenon.findVersions({ ...ctx, ...editorLocales(config), collection: input.collection, id: input.id, page, limit: 20 });
        const data: AdminVersionPage = {
          docs: result.docs.map((v) => {
            const { id: _id, slug: _slug, status: _status, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = v.doc as Record<string, unknown>;
            return { id: v.id, kind: v.kind, createdAt: v.createdAt, author: v.author, data: fields };
          }),
          totalDocs: result.totalDocs,
          page: result.page,
          hasNextPage: result.hasNextPage,
        };
        return { result: ok(data), headers: responseHeaders };
      }

      case "doc.restoreVersion": {
        collectionOf(input.collection);
        const version = await xenon.findVersionById({ ...ctx, collection: input.collection, id: input.versionId });
        if (!version || version.documentId !== input.id) throw new XenonError("NOT_FOUND", "This version no longer exists.");
        await xenon.restoreVersion({
          ...ctx, collection: input.collection, id: input.versionId,
          expectedUpdatedAt: typeof input.expectedUpdatedAt === "string" ? input.expectedUpdatedAt : undefined,
        });
        return { result: ok(await loadAdminDoc(xenon, config, input.collection, input.id, user)), headers: responseHeaders };
      }

      case "doc.schedule": {
        collectionOf(input.collection);
        await xenon.schedule({
          ...ctx, collection: input.collection, id: input.id,
          publishAt: scheduleInput(input.publishAt), unpublishAt: scheduleInput(input.unpublishAt),
        });
        return { result: ok(await loadAdminDoc(xenon, config, input.collection, input.id, user)), headers: responseHeaders };
      }

      case "doc.duplicate": {
        const collection = collectionOf(input.collection);
        const source = await xenon.findById({ ...ctx, collection: input.collection, id: input.id, draft: true });
        if (!source) throw new XenonError("NOT_FOUND", "This document no longer exists.");
        const titleKey = titleFieldKey(collection);
        const title = titleKey ? (source as Record<string, unknown>)[titleKey] : undefined;
        const copy = await xenon.duplicate({
          ...ctx, collection: input.collection, id: input.id,
          ...(titleKey && typeof title === "string" && title.trim() ? { data: { [titleKey]: `${title} (copy)` } as never } : {}),
        });
        return { result: ok(await loadAdminDoc(xenon, config, input.collection, (copy as { id: string }).id, user)), headers: responseHeaders };
      }

      case "doc.bulk": {
        collectionOf(input.collection);
        const actions: Record<BulkAction, (id: string) => Promise<unknown>> = {
          publish: (id) => xenon.update({ ...ctx, collection: input.collection, id, data: {} as never, draft: false }),
          unpublish: (id) => xenon.unpublish({ ...ctx, collection: input.collection, id }),
          delete: (id) => xenon.delete({ ...ctx, collection: input.collection, id }),
          restore: (id) => xenon.restore({ ...ctx, collection: input.collection, id }),
          purge: (id) => xenon.purge({ ...ctx, collection: input.collection, id }),
        };
        const run = actions[input.action];
        if (!run) throw new XenonError("BAD_REQUEST", "Unknown bulk action.");
        if (!Array.isArray(input.ids) || input.ids.length > 100) throw new XenonError("BAD_REQUEST", "Select between 1 and 100 documents.");
        const ids = [...new Set(input.ids.filter((id): id is string => typeof id === "string"))];
        const data: BulkResult = { done: [], failed: [] };
        // One at a time: each runs the full write path (hooks, versions, onChange).
        for (const id of ids) {
          try {
            await run(id);
            data.done.push(id);
          } catch (err) {
            data.failed.push({ id, message: err instanceof Error ? err.message : String(err) });
          }
        }
        return { result: ok(data), headers: responseHeaders };
      }

      case "doc.remove": {
        await xenon.delete({ ...ctx, collection: input.collection, id: input.id });
        return { result: ok({ id: input.id }), headers: responseHeaders };
      }

      case "doc.references": {
        collectionOf(input.collection);
        const refs = await xenon.mediaReferences(input.collection, input.id, {
          ...ctx,
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
        });
        return { result: ok(refs), headers: responseHeaders };
      }

      case "ai.generate": {
        const res = await runAiFieldAction(config, xenon, input, user);
        return { result: ok(res), headers: responseHeaders };
      }

      case "global.get": {
        if (!getGlobal(config, input.slug)) throw new XenonError("NOT_FOUND", `Unknown global "${input.slug}".`);
        return { result: ok(await loadAdminGlobal(xenon, config, input.slug, user)), headers: responseHeaders };
      }

      case "global.save": {
        if (!getGlobal(config, input.slug)) throw new XenonError("NOT_FOUND", `Unknown global "${input.slug}".`);
        await xenon.updateGlobal({
          ...ctx, ...editorLocales(config),
          slug: input.slug,
          data: input.data as never,
          draft: input.draft,
          expectedUpdatedAt: typeof input.expectedUpdatedAt === "string" ? input.expectedUpdatedAt : undefined,
        });
        return { result: ok(await loadAdminGlobal(xenon, config, input.slug, user)), headers: responseHeaders };
      }

      case "global.unpublish": {
        if (!getGlobal(config, input.slug)) throw new XenonError("NOT_FOUND", `Unknown global "${input.slug}".`);
        await xenon.unpublishGlobal({ ...ctx, slug: input.slug });
        return { result: ok(await loadAdminGlobal(xenon, config, input.slug, user)), headers: responseHeaders };
      }

      case "doc.search": {
        const collection = collectionOf(input.collection);
        const limit = Math.min(Math.max(1, input.limit ?? 24), 100);
        // '/' immediately precedes '0' in binary string order. This range matches the image/ prefix.
        const where: Where = input.imagesOnly === true ? { mimeType: { gte: "image/", lt: "image0" } } : {};
        if (input.ids) {
          const ids = input.ids.filter((v) => typeof v === "string").slice(0, 200);
          if (ids.length === 0) return { result: ok<SearchResult>({ docs: [], totalDocs: 0, page: 1, hasNextPage: false }), headers: responseHeaders };
          const res = await xenon.find({ ...ctx, collection: input.collection, draft: true, where: { ...where, id: { in: ids } }, limit: ids.length });
          const byId = new Map(res.docs.map((d) => [(d as { id: string }).id, d]));
          const docs = ids.flatMap((id) => (byId.has(id) ? [toSummary(collection, byId.get(id) as Record<string, unknown>)] : []));
          return { result: ok<SearchResult>({ docs, totalDocs: docs.length, page: 1, hasNextPage: false }), headers: responseHeaders };
        }
        const q = input.query?.trim().slice(0, 500);
        const res = await xenon.find({
          ...ctx,
          collection: input.collection,
          draft: true,
          where: Object.keys(where).length ? where : undefined,
          search: q || undefined,
          sort: q ? undefined : "-updatedAt",
          limit,
          page: input.page ?? 1,
        });
        return {
          result: ok<SearchResult>({
            docs: res.docs.map((d) => toSummary(collection, d as Record<string, unknown>)),
            ...(input.createData ? { canCreate: await canCreateFromPicker(config, collection, user, input.createData) } : {}),
            totalDocs: res.totalDocs,
            page: res.page,
            hasNextPage: res.hasNextPage,
          }),
          headers: responseHeaders,
        };
      }

      case "users.list": {
        requireAdminSession("users");
        const [users, invited] = await Promise.all([
          listAllUsers(api.listUsers! as Parameters<typeof listAllUsers>[0], headers, undefined, undefined, config),
          pendingInvites(auth),
        ]);
        return { result: ok(users.map((u) => ({ ...u, invited: invited.has(u.id) }))), headers: responseHeaders };
      }

      case "users.create": {
        requireAdminSession("users");
        await api.createUser!({
          body: {
            name: requireString(input.name, "name"),
            email: requireString(input.email, "email"),
            password: requireString(input.password, "password", 8),
            role: requireRole(config, input.role),
          },
          headers,
        });
        return { result: ok(null), headers: responseHeaders };
      }

      case "users.setRole": {
        requireAdminSession("users");
        if (input.userId === user.id) throw new XenonError("BAD_REQUEST", "You can't change your own role.");
        await api.setRole!({ body: { userId: input.userId, role: requireRole(config, input.role) as "admin" }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "users.setPassword": {
        requireAdminSession("users");
        await api.setUserPassword!({
          body: { userId: input.userId, newPassword: requireString(input.password, "password", 8) },
          headers,
        });
        return { result: ok(null), headers: responseHeaders };
      }

      case "users.remove": {
        requireAdminSession("users");
        if (input.userId === user.id) throw new XenonError("BAD_REQUEST", "You can't remove your own account.");
        await api.removeUser!({ body: { userId: input.userId }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "apiKeys.list": {
        requireAdminSession("API keys");
        return { result: ok(await xenon.listApiKeys()), headers: responseHeaders };
      }

      case "apiKeys.create": {
        requireAdminSession("API keys");
        const created = await xenon.createApiKey({
          name: requireString(input.name, "name"),
          role: requireRole(config, input.role),
          scopes: input.scopes ?? null,
          expiresAt: input.expiresAt ?? null,
          user,
        });
        return { result: ok(created), headers: responseHeaders };
      }

      case "apiKeys.revoke": {
        requireAdminSession("API keys");
        return { result: ok(await xenon.revokeApiKey(requireString(input.id, "id"))), headers: responseHeaders };
      }

      case "apiKeys.delete": {
        requireAdminSession("API keys");
        await xenon.deleteApiKey(requireString(input.id, "id"));
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.twoFactor.enable": {
        requireTwoFactor(api);
        const res = await callAuth(api.enableTwoFactor!, { body: { password: requireString(input.password, "password") }, headers });
        const { totpURI, backupCodes } = res as { totpURI: string; backupCodes: string[] };
        return { result: ok({ totpURI, backupCodes }), headers: responseHeaders };
      }

      case "account.twoFactor.confirm": {
        requireTwoFactor(api);
        await callAuth(api.verifyTOTP!, { body: { code: requireString(input.code, "code").replace(/\s+/g, "") }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.twoFactor.disable": {
        requireTwoFactor(api);
        await callAuth(api.disableTwoFactor!, { body: { password: requireString(input.password, "password") }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.twoFactor.backupCodes": {
        requireTwoFactor(api);
        const res = await callAuth(api.generateBackupCodes!, { body: { password: requireString(input.password, "password") }, headers });
        return { result: ok({ backupCodes: (res as { backupCodes: string[] }).backupCodes }), headers: responseHeaders };
      }

      case "users.invite": {
        requireAdminSession("users");
        await inviteUser({
          config,
          auth,
          headers,
          inviter: user,
          origin: requestOriginFromHeaders(headers),
          input: { name: requireString(input.name, "name"), email: requireString(input.email, "email"), role: requireRole(config, input.role) },
        });
        return { result: ok(null), headers: responseHeaders };
      }

      case "users.resendInvite": {
        requireAdminSession("users");
        const target = (await listAllUsers(api.listUsers! as Parameters<typeof listAllUsers>[0], headers, undefined, undefined, config))
          .find((u) => u.id === input.userId);
        if (!target) throw new XenonError("NOT_FOUND", "This person is no longer on the team.");
        await resendInvite({ config, auth, inviter: user, origin: requestOriginFromHeaders(headers), userId: target.id, role: target.role });
        return { result: ok(null), headers: responseHeaders };
      }

      case "users.resetTwoFactor": {
        requireAdminSession("users");
        if (input.userId === user.id) throw new XenonError("BAD_REQUEST", "Turn off your own two-factor authentication in Profile & security.");
        await resetTwoFactor(auth, requireString(input.userId, "userId"));
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.update": {
        await api.updateUser!({ body: { name: requireString(input.name, "name") }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.changePassword": {
        await callAuth(api.changePassword!, {
          body: {
            currentPassword: requireString(input.currentPassword, "currentPassword"),
            newPassword: requireString(input.newPassword, "newPassword", 8),
            revokeOtherSessions: true,
          },
          headers,
        });
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.sessions": {
        const [current, sessions] = await Promise.all([api.getSession!({ headers }), api.listSessions!({ headers })]);
        const currentId = (current as { session?: { id?: string } } | null)?.session?.id;
        const list = (sessions as RawSession[])
          .map((s): AccountSession => ({
            id: s.id,
            current: s.id === currentId,
            userAgent: s.userAgent ?? null,
            ipAddress: s.ipAddress ?? null,
            createdAt: new Date(s.createdAt).toISOString(),
            updatedAt: new Date(s.updatedAt).toISOString(),
          }))
          .sort((a, b) => Number(b.current) - Number(a.current) || b.updatedAt.localeCompare(a.updatedAt));
        return { result: ok(list), headers: responseHeaders };
      }

      case "account.revokeSession": {
        // Tokens never leave the server: resolve the id against the caller's own sessions.
        const sessions = (await api.listSessions!({ headers })) as RawSession[];
        const target = sessions.find((s) => s.id === input.sessionId);
        if (!target) throw new XenonError("NOT_FOUND", "That session has already ended.");
        await callAuth(api.revokeSession!, { body: { token: target.token }, headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "account.revokeOtherSessions": {
        await callAuth(api.revokeOtherSessions!, { headers });
        return { result: ok(null), headers: responseHeaders };
      }

      case "webhooks.list": {
        requireAdmin("Only admins can manage webhooks.");
        return { result: ok(await xenon.listWebhooks(ctx)), headers: responseHeaders };
      }

      case "webhooks.create": {
        requireAdmin("Only admins can manage webhooks.");
        return {
          result: ok(
            await xenon.createWebhook({
              ...ctx,
              name: input.name,
              url: input.url,
              secret: input.secret,
              events: input.events,
              collections: input.collections,
              headers: input.headers,
              enabled: input.enabled,
            }),
          ),
          headers: responseHeaders,
        };
      }

      case "webhooks.update": {
        requireAdmin("Only admins can manage webhooks.");
        return {
          result: ok(
            await xenon.updateWebhook({
              ...ctx,
              id: input.id,
              name: input.name,
              url: input.url,
              events: input.events,
              collections: input.collections,
              headers: input.headers,
              enabled: input.enabled,
            }),
          ),
          headers: responseHeaders,
        };
      }

      case "webhooks.delete": {
        requireAdmin("Only admins can manage webhooks.");
        return { result: ok(await xenon.deleteWebhook({ ...ctx, id: input.id })), headers: responseHeaders };
      }

      case "webhooks.rotateSecret": {
        requireAdmin("Only admins can manage webhooks.");
        return {
          result: ok(await xenon.rotateWebhookSecret({ ...ctx, id: input.id, secret: input.secret })),
          headers: responseHeaders,
        };
      }

      case "webhooks.test": {
        requireAdmin("Only admins can manage webhooks.");
        return { result: ok(await xenon.testWebhook({ ...ctx, id: input.id })), headers: responseHeaders };
      }

      case "webhooks.deliveries": {
        requireAdmin("Only admins can view webhook deliveries.");
        const page = typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
        const limit = typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0 ? input.limit : 20;
        return {
          result: ok(
            await xenon.findWebhookDeliveries({
              ...ctx,
              endpointId: input.endpointId || undefined,
              status: input.status || undefined,
              event: input.event || undefined,
              page,
              limit,
            }),
          ),
          headers: responseHeaders,
        };
      }

      case "webhooks.retryDelivery": {
        requireAdmin("Only admins can retry webhook deliveries.");
        return {
          result: ok(await xenon.retryWebhookDelivery({ ...ctx, id: input.deliveryId })),
          headers: responseHeaders,
        };
      }

      case "audit.list": {
        requireAdmin("Only admins can view the audit log.");
        const page = typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
        const limit = typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0 ? input.limit : 25;
        return {
          result: ok(
            await xenon.findAuditLogs({
              ...ctx,
              collection: input.collection || undefined,
              documentId: input.documentId || undefined,
              actorId: input.actorId || undefined,
              action: input.action || undefined,
              page,
              limit,
            }),
          ),
          headers: responseHeaders,
        };
      }

      default:
        throw new XenonError("BAD_REQUEST", "Unknown action.");
    }
  } catch (error) {
    return { result: fail(error), headers: responseHeaders };
  }
}

/** Dispatches an admin action with explicit headers (framework-agnostic). */
export async function dispatchAdminAction(
  config: XenonConfig,
  input: AdminActionInput,
  headers: Headers,
  options?: DispatchAdminActionOptions,
): Promise<AdminActionResult> {
  const { result } = await dispatchAdminActionWithHeaders(config, input, headers, options);
  return result;
}
