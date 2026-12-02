import { localesOf } from "../core/localization";
import type { ClientLocalization } from "../ui/shared/client-config";
import type { Where } from "../adapters/types";
import { resolveSecret } from "../auth";
import { AI_TASKS } from "../core/ai";
import { isXenonError } from "../core/errors";
import { type AnyGlobal, getGlobal } from "../core/global";
import {
  type AccessFn,
  type AiTask,
  type AnyCollection,
  type FieldsMap,
  SYSTEM_KEYS,
  type SystemFields,
  UPLOAD_KEYS,
  type XenonConfig,
  type XenonUser,
} from "../core/types";
import { roleOptions, type RoleOption } from "../core/roles";
import { type AdminAuthOptions, adminAuthOptions, tokenOwner, twoFactorSettings } from "./auth-flows";

/** Admin sections reachable without a session (#22), and the auth screen each shows. */
const PUBLIC_AUTH_SECTIONS = new Map<string, "login" | "forgot" | "reset" | "invite">([
  ["login", "login"],
  ["forgot-password", "forgot"],
  ["reset-password", "reset"],
  ["accept-invite", "invite"],
]);
import { type AccessOp, evaluateAccess } from "../server/access";
import { deniedFields, deniedPaths, hasFieldAccess } from "../server/field-access";
import { signPresenceToken } from "../server/presence";
import type { ApiKeyInfo, XenonInstance } from "../server/types";
import { type AdminBranding, type ClientCollection, type ClientGlobal, toAdminBranding, toClientCollection, toClientGlobal } from "../ui/shared/client-config";
import { type ListFilter, listFiltersToWhere, parseListFilters } from "../ui/shared/list-filters";
import {
  type AccountSession,
  type AdminAuditLogPage,
  type AdminDoc,
  type AdminListRow,
  adminRoutes,
  type AdminTeamMember,
  type AdminTheme,
  type AdminUserInfo,
  type AdminWebhookDeliveryPage,
  type AdminWebhookEndpoint,
  type DashboardData,
  type SettingsTab,
} from "../ui/shared/services";
import {
  countUsers,
  dispatchAdminAction,
  getHttpXenon,
  loadAdminDoc,
  loadAdminGlobal,
  toSummary,
} from "./admin-action";
import { loadDashboard } from "./dashboard-data";

/**
 * Shared server-side admin route loader.
 * Used identically by both Next.js RSC (`AdminPage`) and HTTP `GET /{api}/_admin/data`
 * so both transports return the exact same payloads and enforce identical access checks.
 */

const PAGE_SIZE = 25;
const SYSTEM_SORT_KEYS = new Set<string>(SYSTEM_KEYS);
const UPLOAD_SORT_KEYS = new Set<string>(UPLOAD_KEYS);

export interface AdminShellPayload {
  localization?: ClientLocalization;
  translations?: Record<string, Record<string, string>>;
  theme: AdminTheme;
  basePath: string;
  apiPath: string;
  collections: ClientCollection[];
  globals?: ClientGlobal[];
  user: AdminUserInfo | null;
  presenceToken: string | null;
  /** `true` when the configured storage adapter supports direct presigned uploads. */
  presignedUploads?: boolean;
  /** Roles users and API keys can have (`admin`, `editor`, then `auth.roles`). */
  roles?: RoleOption[];
  /** `true` when the database adapter stores API keys (Settings → API keys). */
  apiKeys?: boolean;
  /** Auth features (#22): email (invites), two-factor and its reminder cadence. */
  auth?: { email: boolean; twoFactor: boolean; remindEveryDays: number | false };
  /** White-label branding from `config.admin` (#27); `null` = Xenon's own. */
  branding?: AdminBranding | null;
  /** Enabled AI field action tasks (#28) when `config.ai` is configured; omitted otherwise. */
  ai?: { tasks: AiTask[] } | null;
}

/** Field-level access for the current user on one document, as schema paths (`seo.title`, `items.caption`). */
export interface AdminFieldAccess {
  /** Fields the user can't read: not shown. */
  hidden: string[];
  /** Fields the user can't set on this document: shown read-only. */
  readOnly: string[];
}

export type AdminRouteData =
  | { kind: "redirect"; to: string; status: 302 }
  | { kind: "not-found"; shell?: AdminShellPayload }
  | {
      kind: "auth";
      /** `forgot`: request a reset email; `reset` / `invite`: choose a password from an emailed link (#22). */
      mode: "setup" | "login" | "forgot" | "reset" | "invite";
      /** Sign-in providers and whether password reset is available. */
      options?: AdminAuthOptions;
      /** The emailed token (`reset` / `invite`). */
      token?: string;
      /** Whose token it is; `null` when it's expired or unknown. */
      account?: { email: string; name: string | null } | null;
      /** An error code from a provider sign-in (`?error=`), shown on the login screen. */
      error?: string;
      shell: AdminShellPayload;
    }
  | { kind: "access-denied"; label: string; shell: AdminShellPayload }
  | { kind: "dashboard"; data: DashboardData; shell: AdminShellPayload }
  | {
      kind: "collection-list";
      collection: ClientCollection;
      rows: AdminListRow[];
      totalDocs: number;
      page: number;
      totalPages: number;
      /** `status`: `all`, `published`, `draft` or `trash`; `filter`: the applied list filters (#18). */
      query: { q: string; status: string; sort: string; filter: ListFilter[] };
      /** `false` when the user may not create documents here (the "New" button is hidden). */
      canCreate?: boolean;
      shell: AdminShellPayload;
    }
  | {
      kind: "document-new";
      collection: ClientCollection;
      fieldAccess?: AdminFieldAccess;
      shell: AdminShellPayload;
    }
  | {
      kind: "document-edit";
      collection: ClientCollection;
      doc: AdminDoc;
      fieldAccess?: AdminFieldAccess;
      shell: AdminShellPayload;
    }
  | {
      kind: "global-edit";
      global: ClientGlobal;
      doc: AdminDoc | null;
      fieldAccess?: AdminFieldAccess;
      shell: AdminShellPayload;
    }
  | {
      kind: "settings";
      tab: SettingsTab;
      users: AdminTeamMember[];
      sessions: AccountSession[];
      /** Settings → API keys (admins only). */
      apiKeys?: ApiKeyInfo[];
      webhooks?: AdminWebhookEndpoint[];
      webhookDeliveries?: AdminWebhookDeliveryPage | null;
      auditLogs?: AdminAuditLogPage | null;
      shell: AdminShellPayload;
    };

/** Field-level access of `user` on a document (`doc`: stored values, read with full access), or `undefined` when no field declares any. */
async function fieldAccessFor(
  fields: FieldsMap,
  user: XenonUser,
  mode: "create" | "update",
  doc?: Record<string, unknown> | null,
): Promise<AdminFieldAccess | undefined> {
  if (!hasFieldAccess(fields)) return undefined;
  const args = doc ? { user, id: doc.id as string, doc } : { user };
  const [read, write] = await Promise.all([deniedFields(fields, "read", args), deniedFields(fields, mode, args)]);
  return { hidden: deniedPaths(fields, read), readOnly: deniedPaths(fields, write) };
}

export interface LoadAdminDataOptions {
  config: XenonConfig;
  /** Reuse a specific Local API instance (e.g. `getXenon(config)` in Next.js). */
  xenon?: XenonInstance;
  /** Path segments relative to `config.admin.path`. */
  segments: readonly string[];
  /** Query string parameters for the route (e.g. `q`, `status`, `page`, `sort`). */
  query?: URLSearchParams | Record<string, string | string[] | undefined>;
  /** Incoming request headers (for session authentication and theme cookie). */
  headers: Headers;
  /** Explicit theme override (used when the host already parsed cookies). */
  theme?: AdminTheme;
  /** Public URL of the HTTP handler sent to the client (`shell.apiPath`). Defaults to `config.api.path`. */
  apiPath?: string;
}

function queryValue(
  query: LoadAdminDataOptions["query"],
  key: string,
): string | undefined {
  if (!query) return undefined;
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const raw = query[key];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Parses `xenon-theme` from a raw `Cookie` header. */
export function parseThemeCookie(cookieHeader: string | null): AdminTheme {
  if (!cookieHeader) return "system";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== "xenon-theme") continue;
    const value = part.slice(eq + 1).trim();
    if (value === "light" || value === "dark" || value === "system") return value;
  }
  return "system";
}

/** Validate a collection list sort parameter against declared fields (including hyphenated names) and system/upload keys. */
export function resolveAdminSort(collection: AnyCollection, sort: string | undefined): string {
  const raw = sort?.trim();
  if (!raw) return "-updatedAt";
  const key = raw.startsWith("-") ? raw.slice(1) : raw;
  if (!key) return "-updatedAt";
  if (SYSTEM_SORT_KEYS.has(key) || (collection.upload && UPLOAD_SORT_KEYS.has(key)) || Object.hasOwn(collection.fields, key)) {
    return raw;
  }
  return "-updatedAt";
}

/** Whether an access rule lets `user` do `op` on at least some documents (`true` or a `Where`). */
async function allows(kind: "collections" | "globals", slug: string, fn: AccessFn | undefined, op: AccessOp, user: XenonUser): Promise<boolean> {
  try {
    await evaluateAccess(kind, slug, fn, op, { user }, false);
    return true;
  } catch (err) {
    if (isXenonError(err) && (err.code === "FORBIDDEN" || err.code === "UNAUTHORIZED")) return false;
    throw err;
  }
}

export async function canReadCollection(collection: AnyCollection, user: XenonUser): Promise<boolean> {
  return allows("collections", collection.slug, collection.access?.read, "read", user);
}

export async function filterReadableCollections(config: XenonConfig, user: XenonUser): Promise<AnyCollection[]> {
  const checked = await Promise.all(config.collections.map(async (c) => ((await canReadCollection(c, user)) ? c : null)));
  return checked.filter((c): c is AnyCollection => c !== null);
}

export async function canReadGlobal(global: AnyGlobal, user: XenonUser): Promise<boolean> {
  return allows("globals", global.slug, global.access?.read, "read", user);
}

export async function filterReadableGlobals(config: XenonConfig, user: XenonUser): Promise<AnyGlobal[]> {
  const checked = await Promise.all((config.globals ?? []).map(async (g) => ((await canReadGlobal(g, user)) ? g : null)));
  return checked.filter((g): g is AnyGlobal => g !== null);
}

/** Look up working copies only for published documents on this access-checked page. */
export async function unpublishedChangesOnPage(db: XenonConfig["db"], collection: string, docs: readonly Pick<SystemFields, "id" | "status">[]) {
  const ids = docs.filter((doc) => doc.status === "published").map((doc) => doc.id);
  if (!db || !ids.length) return new Set<string>();
  const records = await db.find({ collection, source: "draft", where: { id: { in: ids } }, limit: ids.length });
  return new Set(records.docs.filter((doc) => doc.status === "published" && doc.draftData !== null).map((doc) => doc.id));
}

/** When each trashed document on this page was moved to the trash (ISO), by id. */
async function trashedAtOnPage(db: XenonConfig["db"], collection: string, docs: readonly Pick<SystemFields, "id">[]) {
  const out = new Map<string, string>();
  if (!db || !docs.length) return out;
  const ids = docs.map((doc) => doc.id);
  const records = await db.find({ collection, source: "draft", trash: "only", where: { id: { in: ids } }, limit: ids.length });
  for (const record of records.docs) if (record.deletedAt) out.set(record.id, record.deletedAt.toISOString());
  return out;
}

function normalizePathPrefix(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Resolves an admin path string (e.g. `"/admin/collections/posts?page=2"` or `"collections/posts"`)
 * into decoded route segments and optional inline query params.
 */
export function parseAdminPath(
  rawPath: string | null,
  basePath: string,
): { segments: string[]; query: URLSearchParams } | null {
  if (!rawPath) return { segments: [], query: new URLSearchParams() };
  const trimmed = rawPath.trim();
  // Reject scheme URLs or protocol-relative paths.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//") || trimmed.includes("\\")) return null;

  const qIndex = trimmed.indexOf("?");
  const pathnameRaw = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed;
  const inlineQuery = new URLSearchParams(qIndex >= 0 ? trimmed.slice(qIndex + 1) : "");
  const normalizedBase = normalizePathPrefix(basePath);

  let relative = pathnameRaw.startsWith("/") ? pathnameRaw : `/${pathnameRaw}`;
  if (normalizedBase && (relative === normalizedBase || relative.startsWith(`${normalizedBase}/`))) {
    relative = relative.slice(normalizedBase.length);
  }
  const parts = relative.split("/").filter(Boolean);
  const segments: string[] = [];
  for (const part of parts) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === "..") return null;
    segments.push(decoded);
  }
  return { segments, query: inlineQuery };
}

/**
 * Loads the complete data payload for any admin route.
 * Re-verifies the user's session on every call; API-key principals are treated as unauthenticated.
 */
export async function loadAdminData(options: LoadAdminDataOptions): Promise<AdminRouteData> {
  const { config, segments, query, headers } = options;
  const xenon = options.xenon ?? getHttpXenon(config);
  await xenon.init();

  const base = config.admin.path;
  const theme = options.theme ?? parseThemeCookie(headers.get("cookie"));
  const scheduling = typeof config.db?.findDue === "function";
  const loc = localesOf(config.localization);
  const languageOptions = {
    ...(loc ? { localization: { defaultLocale: loc.defaultLocale, locales: loc.locales } } : {}),
    ...(config.admin.translations ? { translations: config.admin.translations } : {}),
  };
  const allCollections = config.collections.map(c => toClientCollection(c, { scheduling, defaultLocale: loc?.defaultLocale }));
  const allGlobals = (config.globals ?? []).map(g => toClientGlobal(g, { defaultLocale: loc?.defaultLocale }));
  const [section, slug, id, ...rest] = segments;

  const user = await xenon.getUser(headers);

  // ------------------------------------------------------------------ auth screens
  if (!user || user.id.startsWith("apikey:")) {
    const needsSetup = (await countUsers(xenon)) === 0;
    if (needsSetup && section !== "setup") return { kind: "redirect", to: adminRoutes.setup(base), status: 302 };
    const authOptions = adminAuthOptions(config);
    const publicMode = section ? PUBLIC_AUTH_SECTIONS.get(section) : undefined;
    const mode = needsSetup ? "setup" : publicMode === "forgot" && !authOptions.passwordReset ? undefined : publicMode;
    if (!mode) return { kind: "redirect", to: adminRoutes.login(base), status: 302 };
    const token = mode === "reset" || mode === "invite" ? (queryValue(query, "token") ?? "") : undefined;
    const auth = token !== undefined ? await xenon.getAuth() : null;
    const owner = token && auth ? await tokenOwner(auth, token) : null;
    const error = mode === "login" ? queryValue(query, "error")?.slice(0, 100) : undefined;
    return {
      kind: "auth",
      mode,
      options: authOptions,
      ...(token !== undefined ? { token, account: owner ? { email: owner.email, name: owner.name } : null } : {}),
      ...(error ? { error } : {}),
      shell: {
        ...languageOptions,
        theme,
        basePath: base,
        apiPath: options.apiPath ?? config.api.path,
        collections: [],
        globals: [],
        user: null,
        presenceToken: null,
        presignedUploads: false,
        branding: toAdminBranding(config.admin),
      },
    };
  }
  if (section === "setup" || (section && PUBLIC_AUTH_SECTIONS.has(section))) {
    return { kind: "redirect", to: adminRoutes.dashboard(base), status: 302 };
  }

  const userInfo: AdminUserInfo = {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    role: user.role,
    ...(user.twoFactorEnabled ? { twoFactorEnabled: true } : {}),
  };
  const ctx = { user, overrideAccess: false } as const;
  const [readable, readableGlobals] = await Promise.all([
    filterReadableCollections(config, user),
    filterReadableGlobals(config, user),
  ]);
  const readableSlugs = new Set(readable.map((c) => c.slug));
  const readableGlobalSlugs = new Set(readableGlobals.map((g) => g.slug));
  const visibleCollections = allCollections.filter((c) => readableSlugs.has(c.slug));
  const visibleGlobals = allGlobals.filter((g) => readableGlobalSlugs.has(g.slug));
  const presenceToken = config.presence === false
    ? null
    : await signPresenceToken(resolveSecret(config), { id: user.id, name: user.name ?? null, email: user.email });
  const shell: AdminShellPayload = {
    ...languageOptions,
    theme,
    basePath: base,
    apiPath: options.apiPath ?? config.api.path,
    collections: visibleCollections,
    globals: visibleGlobals,
    user: userInfo,
    presenceToken,
    presignedUploads: xenon.supportsPresignedUploads,
    roles: roleOptions(config),
    apiKeys: xenon.supportsApiKeys,
    auth: { email: adminAuthOptions(config).passwordReset, twoFactor: twoFactorSettings(config).enabled, remindEveryDays: twoFactorSettings(config).remindEveryDays },
    branding: toAdminBranding(config.admin),
    ...(config.ai?.generate ? { ai: { tasks: [...(config.ai.tasks ?? AI_TASKS)] } } : {}),
  };

  // ------------------------------------------------------------------ dashboard
  if (!section) {
    return { kind: "dashboard", data: await loadDashboard(xenon, config, user), shell };
  }

  // ------------------------------------------------------------------ collections
  if (section === "collections" && slug) {
    const collection = xenon.getCollection(slug);
    const client = allCollections.find((c) => c.slug === slug);
    if (!collection || !client || rest.length > 0) return { kind: "not-found", shell };
    if (!readableSlugs.has(slug)) {
      return { kind: "access-denied", label: client.labels.plural.toLowerCase(), shell };
    }

    if (id === "new") {
      const canCreate = await allows("collections", collection.slug, collection.access?.create, "create", user);
      if (!canCreate) {
        return { kind: "access-denied", label: `new ${client.labels.plural.toLowerCase()}`, shell };
      }
      return { kind: "document-new", collection: client, fieldAccess: await fieldAccessFor(collection.fields, user, "create"), shell };
    }
    if (id) {
      try {
        const doc = await loadAdminDoc(xenon, config, slug, id, user);
        if (!doc) return { kind: "not-found", shell };
        const stored = hasFieldAccess(collection.fields) ? await xenon.findById({ collection: slug, id, draft: true }) : null;
        const fieldAccess = await fieldAccessFor(collection.fields, user, "update", stored as Record<string, unknown> | null);
        return { kind: "document-edit", collection: client, doc, fieldAccess, shell };
      } catch (err) {
        if (isXenonError(err) && err.code === "FORBIDDEN") {
          return { kind: "access-denied", label: client.labels.plural.toLowerCase(), shell };
        }
        throw err;
      }
    }

    const q = (queryValue(query, "q")?.trim() ?? "").slice(0, 500);
    const rawStatus = queryValue(query, "status");
    const trash = rawStatus === "trash" && client.trash === true;
    const status = trash ? undefined : rawStatus;
    const filter = parseListFilters(queryValue(query, "filter"), client.fields);
    const page = Math.max(1, Number.parseInt(queryValue(query, "page") ?? "1", 10) || 1);
    const rawSort = queryValue(query, "sort");
    const sort = resolveAdminSort(collection, rawSort);
    const and: Where[] = [];
    if (status === "draft" || status === "published") and.push({ status: { equals: status } });
    and.push(...listFiltersToWhere(filter));
    try {
      const res = await xenon.find({
        ...ctx,
        collection: slug,
        draft: true,
        ...(trash ? { trash: true } : {}),
        where: and.length ? { and } : undefined,
        search: q || undefined,
        sort: q && !rawSort ? undefined : sort,
        limit: PAGE_SIZE,
        page,
      });
      const changed = client.drafts && !trash ? await unpublishedChangesOnPage(config.db, slug, res.docs) : undefined;
      const deleted = trash ? await trashedAtOnPage(config.db, slug, res.docs) : undefined;
      const rows: AdminListRow[] = res.docs.map((d) => {
        const doc = d as Record<string, unknown>;
        return {
          ...toSummary(collection, doc),
          changed: changed?.has(d.id),
          ...(deleted?.has(d.id) ? { deletedAt: deleted.get(d.id) } : {}),
          values: Object.fromEntries(client.fields.map((f) => [f.name, doc[f.name] ?? null])),
        };
      });
      return {
        kind: "collection-list",
        collection: client,
        rows,
        totalDocs: res.totalDocs,
        page: res.page,
        totalPages: res.totalPages,
        query: { q, status: trash ? "trash" : (status ?? "all"), sort: q && !rawSort ? "" : sort, filter },
        canCreate: await allows("collections", collection.slug, collection.access?.create, "create", user),
        shell,
      };
    } catch (err) {
      if (isXenonError(err) && err.code === "FORBIDDEN") {
        return { kind: "access-denied", label: client.labels.plural.toLowerCase(), shell };
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ globals
  if (section === "globals" && slug) {
    const global = getGlobal(config, slug);
    const clientGlobal = allGlobals.find((g) => g.slug === slug);
    if (!global || !clientGlobal || id !== undefined) return { kind: "not-found", shell };
    if (!readableGlobalSlugs.has(slug)) {
      return { kind: "access-denied", label: clientGlobal.label.toLowerCase(), shell };
    }
    try {
      const doc = await loadAdminGlobal(xenon, config, slug, user);
      const stored = hasFieldAccess(global.fields) ? await xenon.getGlobal({ slug, draft: true }) : null;
      const fieldAccess = await fieldAccessFor(global.fields, user, "update", stored as Record<string, unknown> | null);
      return { kind: "global-edit", global: clientGlobal, doc, fieldAccess, shell };
    } catch (err) {
      if (isXenonError(err) && err.code === "FORBIDDEN") {
        return { kind: "access-denied", label: clientGlobal.label.toLowerCase(), shell };
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ settings
  if (section === "account" && !slug) return { kind: "redirect", to: adminRoutes.settings(base), status: 302 };
  if (section === "users" && !slug) return { kind: "redirect", to: adminRoutes.settings(base, "team"), status: 302 };
  if (section === "settings" && !id) {
    const tab = (slug ?? "profile") as SettingsTab;
    if (!["profile", "appearance", "team", "api-keys", "webhooks", "audit"].includes(tab)) return { kind: "not-found", shell };
    if ((tab === "team" || tab === "api-keys" || tab === "webhooks" || tab === "audit") && String(user.role) !== "admin") {
      return { kind: "redirect", to: adminRoutes.settings(base), status: 302 };
    }
    if (tab === "api-keys" && !xenon.supportsApiKeys) return { kind: "not-found", shell };
    const [users, sessions, apiKeys, webhooks, webhookDeliveries, auditLogs] = await Promise.all([
      tab === "team" ? dispatchAdminAction(config, { type: "users.list" }, headers, { xenon }) : null,
      tab === "profile" ? dispatchAdminAction(config, { type: "account.sessions" }, headers, { xenon }) : null,
      tab === "api-keys" ? dispatchAdminAction(config, { type: "apiKeys.list" }, headers, { xenon }) : null,
      tab === "webhooks" ? dispatchAdminAction(config, { type: "webhooks.list" }, headers, { xenon }) : null,
      tab === "webhooks" ? dispatchAdminAction(config, { type: "webhooks.deliveries", page: 1, limit: 20 }, headers, { xenon }) : null,
      tab === "audit" ? dispatchAdminAction(config, { type: "audit.list", page: 1, limit: 25 }, headers, { xenon }) : null,
    ]);
    return {
      kind: "settings",
      tab,
      users: users?.ok ? (users.data as AdminTeamMember[]) : [],
      sessions: sessions?.ok ? (sessions.data as AccountSession[]) : [],
      ...(tab === "api-keys" ? { apiKeys: apiKeys?.ok ? (apiKeys.data as ApiKeyInfo[]) : [] } : {}),
      ...(tab === "webhooks"
        ? {
            webhooks: webhooks?.ok ? (webhooks.data as AdminWebhookEndpoint[]) : [],
            webhookDeliveries: webhookDeliveries?.ok ? (webhookDeliveries.data as AdminWebhookDeliveryPage) : null,
          }
        : {}),
      ...(tab === "audit"
        ? { auditLogs: auditLogs?.ok ? (auditLogs.data as AdminAuditLogPage) : null }
        : {}),
      shell,
    };
  }

  return { kind: "not-found", shell };
}
