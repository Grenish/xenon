import type { BetterAuthPlugin } from "better-auth";
import { matchesOperators, matchesWhere } from "../adapters/match";
import type { DatabaseAdapter, DocumentRecord, StorageAdapter, Where, WhereOperators } from "../adapters/types";
import { SlugConflictError, UniqueConflictError, UpdateConflictError } from "../adapters/types";
import { createXenonAuth, resolveSecret, resolveUser } from "../auth";
import { pruneToFields } from "../core/defaults";
import { localeChain, localesOf, localePatch, mergeLocalePatch, projectLocales, storageContainer, storageFields, type LocaleOptions } from "../core/localization";
import { localeBoundary, localeQuery } from "../adapters/locale-query";
import { readFields, storedFields } from "./localized-data";
import { slugify } from "../core/slug";

export { slugify };
import { XenonError } from "../core/errors";
import { type AnyGlobal, GLOBALS_COLLECTION } from "../core/global";
import type { HookBaseArgs, HookContext, HookOperation } from "../core/hooks";
import type { AccessArgs, AnyCollection, Field, XenonConfig, XenonUser } from "../core/types";
import { UPLOAD_KEYS } from "../core/types";
import { type ValidationMode, validateCollectionData } from "../core/validation";
import { andWhere, evaluateAccess } from "./access";
import { createApiKeyMethods } from "./api-keys";
import { emitCmsEvent, resolveCallSource, type CmsWriteEvent, type TaggedCallContext } from "./events";
import { assertQueryable, deniedFields, hasFieldAccess, restoreDenied, stripFields, withoutDenied } from "./field-access";
import { createGlobalMethods, type GlobalEventMeta } from "./globals";
import { createScheduleMethods, isLive } from "./schedule";
import { assertVersionSupport, createVersionMethods, RESTORE_VERSION, snapshotVersion } from "./versions";
import { createPlatformMethods } from "./webhooks";
import {
  hasHooks,
  MAX_HOOK_DEPTH,
  runChainHooks,
  runEffectHooks,
  runFieldHooks,
} from "./hooks";
import {
  applySelect,
  extractFieldIndexes,
  populateDocs,
  resolveFieldAtPath,
  validatePopulate,
  validateSelect,
} from "./populate";
import { resolveRichTextRefs } from "./rich-text-refs";
import { createSearchInput, searchTextFor, updateSearchInput } from "./search";
import {
  extractUploadMetaOverrides,
  PRESIGN_DEFAULT_EXPIRES_IN,
  type PreparedUpload,
  prepareUpload,
  resolveUploadMetaValues,
  signPresignToken,
  validatePresignRequest,
  verifyPresignedObject,
  verifyPresignToken,
} from "./uploads";
import { findMediaReferences } from "./media-refs";
import type { CallContext, CreateXenonOptions, PresignUploadOutput, UploadFile, XenonAuth, XenonInstance } from "./types";

type AnyDoc = Record<string, unknown>;
type Op = "read" | "create" | "update" | "delete";
/** The document an access check is about: an existing one (`record` if already loaded) or create data. */
type AccessTarget = { id: string; record?: DocumentRecord | null } | { data: unknown };

/** Internal call option: how many hook-initiated Local API calls deep this call is. */
const RAW_INPUT = Symbol("xenon.rawTranslationInput");
const HOOK_DEPTH = Symbol("xenon.hookDepth");
type HookCall = CallContext & { [HOOK_DEPTH]?: number };

/** Local API methods that the `xenon` handed to hooks forwards `context` and depth through. */
const SCOPED_METHODS = [
  "find",
  "findById",
  "findBySlug",
  "create",
  "update",
  "unpublish",
  "delete",
  "restore",
  "purge",
  "duplicate",
  "presignUpload",
  "completeUpload",
  "findVersions",
  "findVersionById",
  "restoreVersion",
  "getSchedule",
  "schedule",
] as const;

/** Per-call hook state: one shared `context`, and a lazily built hook-facing `xenon`. */
interface OpScope extends LocaleOptions {
  user: XenonUser | null;
  /** Access rules apply (`overrideAccess: false`): field-level read access strips returned docs. */
  enforce: boolean;
  context: HookContext;
  depth: number;
  readonly xenon: XenonInstance;
}

const isRecord = (v: unknown): v is AnyDoc => typeof v === "object" && v !== null && !Array.isArray(v);

function cloneInput(data: unknown): unknown {
  try {
    return structuredClone(data);
  } catch {
    return data;
  }
}

/** Internal (never returned) storage metadata kept inside `data` of upload documents. */
const FILE_KEY = "_file";

/**
 * Internal slug state kept inside the written data (never returned): `manual` — the slug was set by
 * hand and no longer follows `slugFrom`; `pending` (working copy of a published document only) — a
 * slug change saved as a draft, applied on the next publish (`null` = back to automatic).
 */
const SLUG_KEY = "_slug";
interface SlugMeta { manual?: boolean; pending?: string | null }

function slugMetaOf(source: AnyDoc | null | undefined): SlugMeta {
  const meta = source?.[SLUG_KEY];
  return typeof meta === "object" && meta !== null ? (meta as SlugMeta) : {};
}

function withSlugMeta(data: AnyDoc, meta: SlugMeta): AnyDoc {
  const clean: SlugMeta = {};
  if (meta.manual) clean.manual = true;
  if (meta.pending !== undefined) clean.pending = meta.pending;
  if (Object.keys(clean).length) data[SLUG_KEY] = clean;
  else delete data[SLUG_KEY];
  return data;
}

export interface CreateXenonInternalOptions extends CreateXenonOptions {
  /** Extra BetterAuth plugins (e.g. `nextCookies()` from the Next.js integration). */
  authPlugins?: BetterAuthPlugin[];
}

/** `base`, `base-2`, `base-3`, …: the suffix a slug takes in its collection, or `null` if unrelated. */
function slugSuffix(slug: string, base: string): number | null {
  if (slug === base) return 1;
  if (!slug.startsWith(`${base}-`)) return null;
  const rest = slug.slice(base.length + 1);
  return /^[1-9][0-9]{0,8}$/.test(rest) ? Number(rest) : null;
}

const isUpload = (c: AnyCollection) => c.upload !== undefined && c.upload !== false;
const draftsEnabled = (c: AnyCollection) => c.drafts !== false && !isUpload(c);
const fieldsOf = (c: AnyCollection) => c.fields as Record<string, Field>;

function pickUploadMeta(data: AnyDoc): AnyDoc {
  const out: AnyDoc = {};
  for (const key of UPLOAD_KEYS) if (key in data) out[key] = data[key];
  if (FILE_KEY in data) out[FILE_KEY] = data[FILE_KEY];
  return out;
}

function storageKeyOf(record: DocumentRecord): string | null {
  const file = record.data[FILE_KEY] as { key?: unknown } | undefined;
  return typeof file?.key === "string" ? file.key : null;
}

/** Ever published → slug frozen. Unpublished docs keep their last live data in `data`. */
function wasPublished(record: DocumentRecord): boolean {
  return record.status === "published" || Object.keys(record.data).length > 0;
}

/** A copy of `data` without values of `unique: true` fields (top level and inside groups). */
function withoutUniqueValues(fields: Record<string, Field>, data: AnyDoc): AnyDoc {
  const out: AnyDoc = { ...data };
  for (const [key, field] of Object.entries(fields)) {
    if ((field as { unique?: boolean }).unique) delete out[key];
    else if (field.type === "group" && isRecord(out[key])) {
      out[key] = withoutUniqueValues(field.fields as Record<string, Field>, out[key] as AnyDoc);
    }
  }
  return out;
}

/**
 * Schedule columns a publish resets: the pending publish it fulfils, and an unpublish time that
 * has already passed (it would hide the document again at once).
 */
function clearedOnPublish(existing: DocumentRecord): { publishAt?: null; unpublishAt?: null } {
  const out: { publishAt?: null; unpublishAt?: null } = {};
  if (existing.publishAt) out.publishAt = null;
  if (existing.unpublishAt && existing.unpublishAt.getTime() <= Date.now()) out.unpublishAt = null;
  return out;
}

export function createXenon<Cfg extends XenonConfig>(
  config: Cfg,
  options: CreateXenonInternalOptions = {},
): XenonInstance<Cfg> {
  const loc = localesOf(config.localization);
  const collections = new Map<string, AnyCollection>(config.collections.map((c) => [c.slug, c]));
  const globals = new Map<string, AnyGlobal>((config.globals ?? []).map((g) => [g.slug, g]));
  let initPromise: Promise<void> | null = null;
  let authPromise: Promise<XenonAuth> | null = null;

  function requireDb(): DatabaseAdapter {
    if (!config.db) throw new Error("[xenon] No database configured: set `db` in defineConfig().");
    return config.db;
  }

  function requireStorage(): StorageAdapter {
    if (!config.storage) throw new Error("[xenon] Upload collections need `storage` in defineConfig().");
    return config.storage;
  }

  function hasPresignedStorage(storage: StorageAdapter | undefined): storage is StorageAdapter & Required<Pick<StorageAdapter, "createPresignedUpload" | "head" | "readRange">> {
    return Boolean(storage?.createPresignedUpload && storage?.head && storage?.readRange);
  }

  function requirePresignedStorage() {
    if (!hasPresignedStorage(config.storage)) {
      throw new XenonError("NOT_IMPLEMENTED", "Configured storage adapter does not support presigned uploads.");
    }
    return config.storage;
  }

  const fieldIndexes = extractFieldIndexes(config.collections);

  async function init(): Promise<void> {
    initPromise ??= (async () => {
      assertVersionSupport(config);
      await requireDb().init(fieldIndexes.length ? { indexes: fieldIndexes } : undefined);
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
    return initPromise;
  }

  function requireCollection(slug: string): AnyCollection {
    const c = collections.get(slug);
    if (!c) throw new XenonError("NOT_FOUND", `Unknown collection "${slug}".`);
    return c;
  }

  function notFound(collection: AnyCollection, id: string): XenonError {
    return new XenonError("NOT_FOUND", `Document "${id}" not found in "${collection.slug}".`);
  }

  /**
   * Collection access for `op` (when `overrideAccess` is `false`). Throws when denied. With a
   * `Where` result: for a single document (`target.id`) the row must match (else `NOT_FOUND`); for
   * `target.data` (create) the caller checks the data; otherwise the filter is returned for lists.
   */
  async function checkAccess(
    collection: AnyCollection,
    op: Op,
    ctx: CallContext,
    draft = false,
    target?: AccessTarget,
  ): Promise<Where | null> {
    localeChain(loc, ctx);
    if (ctx.overrideAccess !== false) return null;
    const user = ctx.user ?? null;
    const fn = collection.access?.[op];
    const args: AccessArgs = { user };
    let record: DocumentRecord | null | undefined;
    if (target && "id" in target) {
      args.id = target.id;
      if (fn) {
        record = target.record !== undefined ? target.record : await requireDb().findById(collection.slug, target.id);
        if (record) args.doc = toDoc(collection, record, true, ctx);
      }
    } else if (target && "data" in target && isRecord(target.data)) {
      args.data = target.data;
    }
    const result = await evaluateAccess("collections", collection.slug, fn, op, args, draft);
    if (result === true) return null;
    if (!target || !("id" in target)) return result;
    if (!record) throw notFound(collection, target.id);
    const { docs } = await requireDb().find({
      collection: collection.slug,
      source: op === "read" && !draft ? "published" : "draft",
      where: andWhere({ id: { equals: target.id } }, withFieldDefaults(collection, result, ctx)),
      localization: localeQuery(collection.fields, loc, ctx),
      limit: 1,
      trash: "include",
    });
    if (!docs.length) throw notFound(collection, target.id);
    return null;
  }

  /** A create's `Where` access result must match the data being stored. */
  function assertCreateMatches(collection: AnyCollection, filter: Where | null, data: AnyDoc, ctx: CallContext) {
    if (!filter) return;
    const now = new Date();
    const record: DocumentRecord = {
      id: "",
      collection: collection.slug,
      slug: null,
      status: "draft",
      data: readFields(collection.fields, data, loc, ctx.locale === "all" ? { locale: loc?.defaultLocale, fallbackLocale: false } : ctx),
      draftData: null,
      createdAt: now,
      updatedAt: now,
    };
    if (!matchesWhere(record, filter, "published")) {
      throw ctx.user
        ? new XenonError("FORBIDDEN", `You are not allowed to create this document in "${collection.slug}".`)
        : new XenonError("UNAUTHORIZED", "Authentication required.");
    }
  }

  /** Submitted data without fields the user may not set on create (field-level access). */
  async function createInput(collection: AnyCollection, ctx: CallContext, input: unknown): Promise<unknown> {
    if (!isRecord(input)) return input;
    const encoded = localePatch(collection.fields, input, {}, loc, (ctx as { [RAW_INPUT]?: boolean })[RAW_INPUT] ? { locale: "all" } : ctx);
    collection = storageContainer(collection, loc);
    if (ctx.overrideAccess !== false || !hasFieldAccess(collection.fields)) return encoded;
    const denied = await deniedFields(collection.fields, "create", { user: ctx.user ?? null, data: input });
    return withoutDenied(collection.fields, encoded, denied);
  }

  /** The merged update with fields the user may not update put back to their stored values. */
  async function updateInput(collection: AnyCollection, ctx: CallContext, merged: AnyDoc, stored: AnyDoc, existing: DocumentRecord, patch: AnyDoc): Promise<AnyDoc> {
    if (ctx.overrideAccess !== false || !hasFieldAccess(collection.fields)) return merged;
    const doc = toDoc(collection, existing, true, ctx);
    collection = storageContainer(collection, loc);
    const user = ctx.user ?? null;
    const [denied, unreadable] = await Promise.all([
      deniedFields(collection.fields, "update", { user, id: existing.id, doc, data: patch }),
      deniedFields(collection.fields, "read", { user, id: existing.id, doc }),
    ]);
    return restoreDenied(collection.fields, merged, stored, denied, unreadable);
  }

  /** Removes fields the user can't read from a returned document (field-level access). */
  async function stripUnreadable(collection: { fields: AnyCollection["fields"] }, doc: AnyDoc, scope: OpScope): Promise<AnyDoc> {
    if (!scope.enforce || !hasFieldAccess(collection.fields)) return doc;
    if (scope.locale === "all") collection = storageContainer(collection, loc);
    const denied = await deniedFields(collection.fields, "read", {
      user: scope.user,
      id: typeof doc.id === "string" ? doc.id : undefined,
      doc,
    });
    // A copy: the document may also feed webhooks and the audit log.
    return denied.size ? stripFields(collection.fields, structuredClone(doc), denied) : doc;
  }

  /** `where` / `sort` may not reference fields the user can't read. */
  async function assertQueryAllowed(collection: AnyCollection, ctx: CallContext, where: Where | undefined, sort: string | undefined) {
    if (ctx.overrideAccess !== false || (!where && !sort) || !hasFieldAccess(collection.fields)) return;
    const denied = await deniedFields(collection.fields, "read", { user: ctx.user ?? null });
    assertQueryable(collection.fields, denied, where, sort);
  }

  /** A Local API whose calls carry `context` and count one level deeper (cycle guard for hooks). */
  function scopedXenon(depth: number, context: HookContext): XenonInstance {
    const scoped = Object.create(api) as Record<string, unknown>;
    for (const name of SCOPED_METHODS) {
      const fn = api[name] as unknown as (o: AnyDoc) => unknown;
      scoped[name] = (o: AnyDoc) => fn({ context, ...o, [HOOK_DEPTH]: depth });
    }
    return scoped as unknown as XenonInstance;
  }

  function scopeOf(o: CallContext): OpScope {
    localeChain(loc, o);
    const depth = (o as HookCall)[HOOK_DEPTH] ?? 0;
    if (depth > MAX_HOOK_DEPTH) {
      throw new Error(
        `[xenon] Hooks nested Local API calls more than ${MAX_HOOK_DEPTH} levels deep: a hook is probably re-triggering itself. Use \`context\` to break the cycle.`,
      );
    }
    const context = o.context ?? {};
    let scoped: XenonInstance | undefined;
    return {
      user: o.user ?? null,
      enforce: o.overrideAccess === false,
      locale: o.locale,
      fallbackLocale: o.fallbackLocale,
      context,
      depth,
      get xenon() {
        scoped ??= scopedXenon(depth + 1, context);
        return scoped;
      },
    };
  }

  function hookBase(collection: AnyCollection, scope: OpScope): HookBaseArgs {
    return { collection, user: scope.user, context: scope.context, xenon: scope.xenon, locale: scope.locale ?? loc?.defaultLocale, fallbackLocale: scope.fallbackLocale };
  }

  /** Field `afterRead` then collection `afterRead`, then field-level read access. */
  async function afterRead(collection: AnyCollection, doc: AnyDoc, draft: boolean, scope: OpScope): Promise<AnyDoc> {
    if (!hasHooks(collection, "afterRead")) return stripUnreadable(collection, doc, scope);
    const base = hookBase(collection, scope);
    await runFieldHooks("afterRead", scope.locale === "all" ? storageFields(collection.fields, loc) : collection.fields, { base, data: doc, draft, originalDoc: null });
    return stripUnreadable(collection, await runChainHooks(collection, "afterRead", "doc", doc, { ...base, draft }), scope);
  }

  /**
   * `beforeValidate` hooks → validation → `beforeChange` hooks. Returns the data to store
   * (trimmed to the schema when a `beforeChange` hook ran).
   */
  async function prepareWrite(
    collection: AnyCollection,
    scope: OpScope,
    p: { operation: HookOperation; draft: boolean; input: unknown; originalDoc: AnyDoc | null; mode: ValidationMode },
  ): Promise<AnyDoc> {
    const storage = storageContainer(collection, loc);
    let input = p.input;
    const run = { operation: p.operation, draft: p.draft, originalDoc: p.originalDoc };
    if (hasHooks(collection, "beforeValidate") && isRecord(input)) {
      const base = hookBase(collection, scope);
      let data = cloneInput(input) as AnyDoc;
      await runFieldHooks("beforeValidate", storage.fields, { base, data, ...run });
      data = await runChainHooks(collection, "beforeValidate", "data", data, { ...base, ...run });
      input = data;
    }
    let data = validate(storage, input, p.mode);
    if (hasHooks(collection, "beforeChange")) {
      const base = hookBase(collection, scope);
      await runFieldHooks("beforeChange", storage.fields, { base, data, ...run });
      data = await runChainHooks(collection, "beforeChange", "data", data, { ...base, ...run });
      data = pruneToFields(storage.fields, data);
    }
    return data;
  }

  /** After a committed write (and `onChange`): `afterChange` hooks, then `afterRead` on the returned doc. */
  async function finishWrite(
    collection: AnyCollection,
    scope: OpScope,
    record: DocumentRecord,
    p: { operation: HookOperation | "unpublish" | "restore"; draft: boolean; previousDoc: AnyDoc | null },
  ): Promise<AnyDoc> {
    let doc = toDoc(collection, record, p.draft, scope);
    if (hasHooks(collection, "afterChange")) {
      const base = hookBase(collection, scope);
      const run = { operation: p.operation, draft: p.draft };
      const full = loc ? toDoc(collection, record, p.draft, { locale: "all" }) : doc;
      await runFieldHooks("afterChange", storageFields(collection.fields, loc), { base, data: full, originalDoc: p.previousDoc, ...run });
      await runEffectHooks(collection, "afterChange", { ...base, ...run, doc: full, previousDoc: p.previousDoc });
      doc = projectLocales(collection.fields, full, loc, scope);
    }
    await resolveRichText(collection, [doc], p.draft, scope);
    return afterRead(collection, doc, p.draft, scope);
  }

  /** Working-copy view of `record` for hooks, built only when some write hook will use it. */
  function originalDocFor(collection: AnyCollection, record: DocumentRecord): AnyDoc | null {
    const used = hasHooks(collection, "beforeValidate") || hasHooks(collection, "beforeChange") || hasHooks(collection, "afterChange");
    return used ? toDoc(collection, record, true, { locale: "all" }) : null;
  }

  function toDoc(collection: AnyCollection, record: DocumentRecord, draft: boolean, ctx: LocaleOptions = {}): AnyDoc {
    const source = draft ? (record.draftData ?? record.data) : record.data;
    const fields = readFields(collection.fields, source, loc, ctx);
    const pending = draft && record.draftData ? slugMetaOf(record.draftData).pending : undefined;
    const doc: AnyDoc = {
      id: record.id,
      slug: typeof pending === "string" ? pending : record.slug,
      status: record.status,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      ...fields,
    };
    if (isUpload(collection)) {
      for (const key of UPLOAD_KEYS) {
        doc[key] =
          record.data[key] ??
          (key === "width" || key === "height" || key === "focalX" || key === "focalY" || key === "blurDataURL"
            ? null
            : undefined);
      }
      const storageKey = storageKeyOf(record);
      if (storageKey && config.storage) doc.url = config.storage.getUrl(storageKey);
    }
    return doc;
  }

  function validate(collection: AnyCollection, data: unknown, mode: ValidationMode): AnyDoc {
    const result = validateCollectionData(collection, data, { mode });
    if (!result.success) {
      throw new XenonError("VALIDATION", "The submitted data is invalid.", result.issues);
    }
    return result.data as AnyDoc;
  }

  async function uniqueSlug(collection: AnyCollection, data: AnyDoc, selfId?: string): Promise<string | null> {
    if (!collection.slugFrom) return null;
    const raw = data[collection.slugFrom];
    const value = loc && collection.fields[collection.slugFrom]?.localized && isRecord(raw) ? raw[loc.defaultLocale] : raw;
    const base = typeof value === "string" ? slugify(value) : "";
    if (!base) return null;
    // One query for every `base` / `base-N` slug in the collection (`contains` over-matches; filtered below).
    const where: Where = { or: [{ slug: { equals: base } }, { slug: { contains: `${base}-` } }] };
    if (selfId) where.id = { not_equals: selfId };
    // Trashed documents keep their slugs.
    const { docs } = await requireDb().find({ collection: collection.slug, source: "draft", where, limit: 0, trash: "include" });
    const taken = new Set<number>();
    for (const doc of docs) {
      const n = doc.slug === null ? null : slugSuffix(doc.slug, base);
      if (n !== null) taken.add(n);
    }
    let n = 1;
    while (taken.has(n)) n++;
    return n === 1 ? base : `${base}-${n}`;
  }

  /** A hand-set slug: normalized, and refused when empty or used by another document. */
  async function manualSlug(collection: AnyCollection, input: unknown, selfId?: string): Promise<string> {
    if (typeof input !== "string") {
      throw new XenonError("VALIDATION", "The submitted data is invalid.", [{ path: ["slug"], message: "Expected a string" }]);
    }
    const slug = slugify(input);
    if (!slug) {
      throw new XenonError("VALIDATION", "The submitted data is invalid.", [{ path: ["slug"], message: "Use at least one letter or number" }]);
    }
    const where: Where = { slug: { equals: slug } };
    if (selfId) where.id = { not_equals: selfId };
    const { docs } = await requireDb().find({ collection: collection.slug, source: "draft", where, limit: 1, trash: "include" });
    if (docs.length) {
      const message = `The slug "${slug}" is already used by another document.`;
      throw new XenonError("CONFLICT", message, [{ path: ["slug"], message }]);
    }
    return slug;
  }

  /**
   * Runs a write whose slug was generated by `uniqueSlug`; when a concurrent write claims the same
   * slug first, recomputes it and retries (twice) instead of failing with 409.
   */
  async function withSlugRetry<T>(generated: boolean, nextSlug: () => Promise<string | null>, write: (slug: string | null) => Promise<T>, slug: string | null): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await write(slug);
      } catch (err) {
        if (!generated || attempt >= 2 || !(err instanceof SlugConflictError)) throw err;
        slug = await nextSlug();
      }
    }
  }

  /**
   * Fields with a `defaultValue` read as that default when the stored key is missing or null (see
   * `toDoc`). Rewrites filters on those fields so `where` agrees with what reads return: a missing
   * value matches exactly when the default itself satisfies the operators.
   */
  function withFieldDefaults(collection: AnyCollection, where: Where | undefined, ctx: LocaleOptions = {}): Where | undefined {
    if (!where) return where;
    const fields = fieldsOf(collection);
    const out: Where = {};
    const rewritten: Where[] = [];
    const query = localeQuery(collection.fields, loc, ctx);
    for (const [key, value] of Object.entries(where)) {
      if (value === undefined) continue;
      if (key === "and" || key === "or") {
        out[key] = (value as Where[]).map((part) => withFieldDefaults(collection, part, ctx) ?? {});
        continue;
      }
      const field = resolveFieldAtPath(fields, key);
      if (field?.defaultValue === undefined || field.defaultValue === null || (query && localeBoundary(key, query) && !query.chain.includes(query.defaultLocale))) {
        out[key] = value;
        continue;
      }
      const ops = value as WhereOperators;
      const stored: Where = { and: [{ [key]: ops }, { [key]: { exists: true } }] };
      rewritten.push(matchesOperators(field.defaultValue, ops) ? { or: [stored, { [key]: { exists: false } }] } : stored);
    }
    if (rewritten.length) out.and = [...(out.and ?? []), ...rewritten];
    return out;
  }

  async function storeFile(collection: AnyCollection, file: UploadFile): Promise<PreparedUpload & { url: string }> {
    const prepared = await prepareUpload(collection, file);
    const { url } = await requireStorage().upload({
      key: prepared.key,
      body: prepared.body,
      contentType: prepared.meta.mimeType,
      size: prepared.meta.filesize,
    });
    return { ...prepared, url };
  }

  async function notify(collection: string, id: string, op: "create" | "update" | "delete" | "unpublish", draft = false) {
    try {
      await options.onChange?.({ collection, id, op, draft });
    } catch (err) {
      console.warn("[xenon] onChange handler failed:", err);
    }
  }

  async function emitEvent(event: CmsWriteEvent) {
    await emitCmsEvent(config, config.db, event);
  }

  function staleError(): XenonError {
    const message = "This document was saved by someone else after you opened it.";
    // `updatedAt` in the issue path tells clients "stale version" apart from a slug conflict.
    return new XenonError("CONFLICT", message, [{ path: ["updatedAt"], message }]);
  }

  function expectedVersion(value: string | Date | undefined): Date | undefined {
    if (value === undefined) return undefined;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new XenonError("BAD_REQUEST", "expectedUpdatedAt must be an ISO date.");
    return date;
  }

  function conflict(err: unknown): never {
    if (err instanceof SlugConflictError) throw new XenonError("CONFLICT", err.message);
    if (err instanceof UniqueConflictError) {
      const message = `The value for "${err.path.join(".")}" is already used by another document.`;
      throw new XenonError("CONFLICT", message, [{ path: [...err.path], message }]);
    }
    if (err instanceof UpdateConflictError) throw staleError();
    throw err;
  }

  /**
   * Loads a live (non-trashed) document and checks `op` access on it. Access is decided before
   * "not found", so callers without permission get 401/403 whether or not the id exists.
   */
  async function accessRecord(collection: AnyCollection, op: Op, ctx: CallContext, id: string, draft = false): Promise<DocumentRecord> {
    const found = await requireDb().findById(collection.slug, id);
    const record = found && !found.deletedAt ? found : null;
    await checkAccess(collection, op, ctx, draft, { id, record });
    if (!record) throw notFound(collection, id);
    return record;
  }

  async function getRecord(collection: AnyCollection, id: string): Promise<DocumentRecord> {
    const record = await requireDb().findById(collection.slug, id);
    // A trashed document can only be read with `trash: true`, restored or purged.
    if (!record || record.deletedAt) throw new XenonError("NOT_FOUND", `Document "${id}" not found in "${collection.slug}".`);
    return record;
  }

  /**
   * Removes a document: to the trash (collections with `trash`, unless `permanent`), or for good.
   * Delete hooks and `onChange` run when it leaves the site, not again when a trashed one is purged.
   */
  async function removeDocument(
    collection: AnyCollection,
    scope: OpScope,
    existing: DocumentRecord,
    permanent: boolean,
    opts: { isPurge?: boolean; source?: CmsWriteEvent["source"] } = {},
  ): Promise<AnyDoc> {
    const db = requireDb();
    const doc = toDoc(collection, existing, true, scope);
    const leaving = !existing.deletedAt;
    const hookArgs = { ...hookBase(collection, scope), id: existing.id, doc, permanent };
    if (leaving && hasHooks(collection, "beforeDelete")) await runEffectHooks(collection, "beforeDelete", hookArgs);
    if (permanent) {
      const deleted = await db.delete(collection.slug, existing.id);
      if (!deleted) throw new XenonError("NOT_FOUND", `Document "${existing.id}" not found in "${collection.slug}".`);
      const key = storageKeyOf(existing);
      if (key && config.storage) await config.storage.delete(key).catch(() => {});
      await db.deleteVersions?.(collection.slug, existing.id);
    } else {
      const trashed = await db.update(collection.slug, existing.id, {
        deletedAt: new Date(),
        // A trashed document is never published or unpublished on schedule.
        ...(existing.publishAt ? { publishAt: null } : {}),
        ...(existing.unpublishAt ? { unpublishAt: null } : {}),
      });
      if (!trashed) throw new XenonError("NOT_FOUND", `Document "${existing.id}" not found in "${collection.slug}".`);
    }
    if (leaving) {
      await notify(collection.slug, existing.id, "delete");
      if (hasHooks(collection, "afterDelete")) await runEffectHooks(collection, "afterDelete", hookArgs);
    }
    await emitEvent({
      auditAction: opts.isPurge ? "purge" : "delete",
      webhookEvents: opts.isPurge ? (leaving ? ["document.deleted", "document.purged"] : ["document.purged"]) : ["document.deleted"],
      collection: collection.slug,
      documentId: existing.id,
      slug: existing.slug,
      titleField: collection.admin?.useAsTitle,
      status: existing.status,
      user: scope.user,
      source: opts.source ?? "local",
      previousDoc: doc,
      doc: null,
      meta: { permanent },
    });
    return afterRead(collection, doc, true, scope);
  }

  async function prepareReadModifiers(
    collection: AnyCollection,
    o: CallContext & { select?: unknown; populate?: unknown },
    draft: boolean,
  ) {
    const select = o.select !== undefined ? validateSelect(collection, o.select) : undefined;
    const pop = o.populate !== undefined ? validatePopulate(collection, o.populate, (s) => collections.get(s)) : undefined;
    const filters = new Map<string, Where>();
    if (pop) {
      for (const target of pop.targets) {
        const filter = await checkAccess(target, "read", o, draft);
        if (filter) filters.set(target.slug, withFieldDefaults(target, filter, o)!);
      }
    }
    return { select, populate: pop?.spec, filters };
  }

  /** Refreshes library images and internal links in rich text (#24); see `resolveRichTextRefs`. */
  function resolveRichText(container: { fields: AnyCollection["fields"] }, docs: AnyDoc[], draft: boolean, ctx: LocaleOptions = {}): Promise<void> {
    const targetLocale = ctx.locale === "all" ? { ...ctx, locale: loc?.defaultLocale } : ctx;
    return resolveRichTextRefs(
      { db: requireDb(), getCollection: (s) => collections.get(s), collections: [...collections.values()], toDoc: (c, r, d) => toDoc(c, r, d, targetLocale) },
      container,
      docs,
      draft,
      ctx.locale === "all",
    );
  }

  async function finalizeDocs(
    collection: AnyCollection,
    docs: AnyDoc[],
    draft: boolean,
    modifiers: { select?: ReturnType<typeof validateSelect>; populate?: ReturnType<typeof validatePopulate>["spec"]; filters?: Map<string, Where> },
    scope: OpScope,
  ): Promise<AnyDoc[]> {
    if (modifiers.populate && docs.length) {
      await populateDocs({
        collection,
        docs,
        spec: modifiers.populate,
        rawLocales: scope.locale === "all",
        draft,
        filters: modifiers.filters,
        db: requireDb(),
        getCollection: (s) => collections.get(s),
        localization: c => localeQuery(c.fields, loc, scope),
        toDoc: (c, r, d) => toDoc(c, r, d, scope),
        afterRead: (c, doc) => afterRead(c, doc, draft, scope),
      });
    }
    await resolveRichText(collection, docs, draft, scope);
    const read = hasHooks(collection, "afterRead") || (scope.enforce && hasFieldAccess(collection.fields))
      ? await Promise.all(docs.map((d) => afterRead(collection, d, draft, scope)))
      : docs;
    return modifiers.select ? read.map((d) => applySelect(d, modifiers.select!, modifiers.populate, true, scope.locale === "all" ? collection.fields : undefined)) : read;
  }

  async function notifyGlobal(
    slug: string,
    id: string,
    op: "update" | "unpublish",
    draft = false,
    eventMeta?: GlobalEventMeta,
  ) {
    try {
      await options.onChange?.({ collection: GLOBALS_COLLECTION, global: slug, id, op, draft });
    } catch (err) {
      console.warn("[xenon] onChange handler failed:", err);
    }
    if (eventMeta) {
      await emitEvent({
        auditAction: op === "unpublish" ? "unpublish" : draft ? "update" : "publish",
        webhookEvents: op === "unpublish" ? ["global.unpublished"] : draft ? ["global.updated"] : ["global.published"],
        collection: GLOBALS_COLLECTION,
        global: slug,
        documentId: id,
        slug,
        status: op === "unpublish" || draft ? "draft" : "published",
        draft: op === "unpublish" ? true : draft,
        user: eventMeta.user,
        source: eventMeta.source,
        previousDoc: eventMeta.previousDoc,
        doc: eventMeta.doc,
        meta: { global: slug, draft: op === "unpublish" ? true : draft },
      });
    }
  }

  const globalMethods = createGlobalMethods({
    config,
    globals,
    init,
    requireDb,
    getCollection: (slug) => collections.get(slug),
    checkCollectionReadAccess: async (collection, ctx, draft) => {
      const filter = await checkAccess(collection, "read", ctx, draft);
      return filter ? (withFieldDefaults(collection, filter, ctx) ?? null) : null;
    },
    toCollectionDoc: toDoc,
    notifyGlobal,
    readCollectionDoc: (collection, doc, ctx, draft) => afterRead(collection, doc, draft, scopeOf(ctx)),
    resolveRichText,
  });

  const versionMethods = createVersionMethods({
    init,
    requireDb,
    requireCollection,
    checkAccess,
    toDoc,
    versionData: (c, data) => storedFields(c.fields, data, loc),
    afterRead: (collection, doc, ctx) => afterRead(collection, doc, true, scopeOf(ctx)),
    draftsEnabled,
    update: (o) => api.update(o as never) as Promise<AnyDoc>,
  });

  const scheduleMethods = createScheduleMethods({
    init,
    requireDb,
    requireCollection,
    getCollection: (slug) => collections.get(slug),
    checkAccess,
    draftsEnabled,
    update: (o) => api.update(o as never),
    unpublish: (o) => api.unpublish(o as never),
  });

  const apiKeyMethods = createApiKeyMethods({ config, init, requireDb });
  const platformMethods = createPlatformMethods({
    config,
    init,
    requireDb,
  });

  const api: XenonInstance<XenonConfig> = {
    config,
    init,
    ...apiKeyMethods,
    ...globalMethods,
    ...versionMethods,
    ...scheduleMethods,
    ...platformMethods,

    get supportsScheduling() {
      return typeof config.db?.findDue === "function";
    },

    async find(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      // The trash is read as working copies.
      const draft = o.draft === true || o.trash === true;
      const filter = await checkAccess(collection, "read", o, draft);
      await assertQueryAllowed(collection, o, o.where, o.sort);
      const modifiers = await prepareReadModifiers(collection, o, draft);
      const result = await requireDb().find({
        collection: collection.slug,
        source: draft ? "draft" : "published",
        ...(o.trash === true ? { trash: "only" as const } : {}),
        where: withFieldDefaults(collection, andWhere(o.where, filter), o),
        localization: localeQuery(collection.fields, loc, o),
        search: o.search,
        sort: o.sort,
        limit: o.limit,
        page: o.page,
      });
      const docs = await finalizeDocs(
        collection,
        result.docs.map((r) => toDoc(collection, r, draft, o)),
        draft,
        modifiers,
        scope,
      );
      return { ...result, docs } as never;
    },

    async findById(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const draft = o.draft === true;
      const found = await requireDb().findById(collection.slug, o.id);
      const record = !found || (found.deletedAt && o.trash !== true) || (!draft && !isLive(found)) ? null : found;
      try {
        await checkAccess(collection, "read", o, draft, { id: o.id, record });
      } catch (err) {
        // A row-level rule that doesn't match reads as "not found".
        if (err instanceof XenonError && err.code === "NOT_FOUND") return null;
        throw err;
      }
      const modifiers = await prepareReadModifiers(collection, o, draft);
      if (!record) return null;
      const [doc] = await finalizeDocs(collection, [toDoc(collection, record, draft, o)], draft, modifiers, scope);
      return (doc ?? null) as never;
    },

    async findBySlug(o) {
      const { docs } = await api.find({
        locale: o.locale,
        fallbackLocale: o.fallbackLocale,
        collection: o.collection,
        where: { slug: { equals: o.slug } },
        limit: 1,
        draft: o.draft,
        select: o.select as never,
        populate: o.populate as never,
        user: o.user,
        overrideAccess: o.overrideAccess,
        context: o.context,
        [HOOK_DEPTH]: (o as HookCall)[HOOK_DEPTH],
      } as never);
      return (docs[0] ?? null) as never;
    },

    async create(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const createFilter = await checkAccess(collection, "create", o, false, { data: o.data });
      const { overrides: uploadOverrides, fieldData: createFieldData } = isUpload(collection)
        ? extractUploadMetaOverrides(o.data)
        : { overrides: {}, fieldData: o.data };
      const asDraft = draftsEnabled(collection) && o.draft === true;
      const data = await prepareWrite(collection, scope, {
        operation: "create",
        draft: asDraft,
        input: await createInput(collection, o, createFieldData),
        originalDoc: null,
        mode: asDraft ? "draft" : "create",
      });
      assertCreateMatches(collection, createFilter, data, o);

      let stored: (PreparedUpload & { url: string }) | null = null;
      if (isUpload(collection)) {
        if (!o.file) throw new XenonError("BAD_REQUEST", `A file is required for "${collection.slug}".`);
        stored = await storeFile(collection, o.file);
        const mediaMeta = resolveUploadMetaValues({
          mimeType: stored.meta.mimeType,
          overrides: uploadOverrides,
          replacedFile: true,
        });
        Object.assign(data, stored.meta, mediaMeta, { url: stored.url, [FILE_KEY]: { key: stored.key } });
      }

      let record: DocumentRecord;
      try {
        const nextSlug = () => uniqueSlug(collection, data);
        const manual = o.slug !== undefined && o.slug !== null;
        const slug = manual ? await manualSlug(collection, o.slug, undefined) : await nextSlug();
        withSlugMeta(data, { manual });
        record = await withSlugRetry(!manual && slug !== null, nextSlug, (slug) => requireDb().create({
          collection: collection.slug,
          slug,
          status: asDraft ? "draft" : "published",
          data: asDraft ? {} : data,
          draftData: asDraft ? data : null,
          ...createSearchInput(storageContainer(collection, loc), data, slug, asDraft),
        }), slug).catch(conflict);
      } catch (err) {
        if (stored) await requireStorage().delete(stored.key).catch(() => {});
        throw err;
      }
      await snapshotVersion(requireDb(), collection, record, asDraft ? "draft" : "publish", scope.user);
      await notify(collection.slug, record.id, "create", asDraft);
      await emitEvent({
        auditAction: "create",
        webhookEvents: asDraft ? ["document.created"] : ["document.created", "document.published"],
        collection: collection.slug,
        documentId: record.id,
        slug: record.slug,
        titleField: collection.admin?.useAsTitle,
        status: record.status,
        draft: asDraft,
        user: scope.user,
        source: resolveCallSource(o as TaggedCallContext),
        previousDoc: null,
        doc: toDoc(collection, record, asDraft),
        meta: { draft: asDraft, published: !asDraft },
      });
      return (await finishWrite(collection, scope, record, { operation: "create", draft: asDraft, previousDoc: null })) as never;
    },

    async update(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const existing = await accessRecord(collection, "update", o, o.id);
      const asDraft = draftsEnabled(collection) && o.draft === true;
      // Fail fast on a stale edit (the row was already read for the merge); the write re-checks atomically.
      const ifUpdatedAt = expectedVersion(o.expectedUpdatedAt);
      if (ifUpdatedAt && existing.updatedAt.getTime() !== ifUpdatedAt.getTime()) throw staleError();

      const working = existing.draftData ?? existing.data;
      if (typeof o.data !== "object" || o.data === null || Array.isArray(o.data)) {
        throw new XenonError("VALIDATION", "The submitted data is invalid.", [
          { path: [], message: "Expected an object" },
        ]);
      }
      const { overrides: uploadOverrides, fieldData: updateFieldData } = isUpload(collection)
        ? extractUploadMetaOverrides(o.data)
        : { overrides: {}, fieldData: o.data };
      // Validate the merged document so required-field rules see the whole picture. Groups merge
      // recursively; stored data is first trimmed to the current schema (fields may have been removed).
      const storedData = storedFields(collection.fields, working, loc);
      const merged = await updateInput(collection, o, mergeLocalePatch(collection.fields, storedData, updateFieldData as AnyDoc, loc, (o as { [RESTORE_VERSION]?: boolean })[RESTORE_VERSION] ? { locale: "all" } : o), storedData, existing, updateFieldData as AnyDoc);
      const originalDoc = originalDocFor(collection, existing);
      const data = await prepareWrite(collection, scope, {
        operation: "update",
        draft: asDraft,
        input: merged,
        originalDoc,
        mode: asDraft ? "draft" : "create",
      });

      let stored: (PreparedUpload & { url: string }) | null = null;
      if (isUpload(collection)) {
        if (o.file) {
          stored = await storeFile(collection, o.file);
          const mediaMeta = resolveUploadMetaValues({
            mimeType: stored.meta.mimeType,
            overrides: uploadOverrides,
            existing: existing.data,
            replacedFile: true,
          });
          Object.assign(data, stored.meta, mediaMeta, { url: stored.url, [FILE_KEY]: { key: stored.key } });
        } else {
          const preserved = pickUploadMeta(existing.data);
          const existingMime = typeof preserved.mimeType === "string" ? preserved.mimeType : "";
          const mediaMeta = resolveUploadMetaValues({
            mimeType: existingMime,
            overrides: uploadOverrides,
            existing: preserved,
            replacedFile: false,
          });
          Object.assign(data, preserved, mediaMeta);
        }
      }

      const published = wasPublished(existing);
      const frozen = published && existing.slug !== null;
      const nextSlug = () => uniqueSlug(collection, data, existing.id);
      const before = slugMetaOf(existing.draftData ?? existing.data);
      // A slug change saved as a draft of a published document waits for the next publish.
      let requested = o.slug;
      if (!asDraft && requested === undefined && before.pending !== undefined) requested = before.pending;
      let slug: string | null;
      let generated = false;
      if (asDraft && published && requested !== undefined) {
        const pending = requested === null ? null : await manualSlug(collection, requested, existing.id);
        slug = existing.slug;
        withSlugMeta(data, { manual: before.manual, pending });
      } else if (requested !== undefined && requested !== null) {
        slug = await manualSlug(collection, requested, existing.id);
        withSlugMeta(data, { manual: true });
      } else if (requested === null) {
        // Back to automatic: follows `slugFrom` again (even on a published document — an explicit choice).
        slug = await nextSlug();
        generated = slug !== null;
        withSlugMeta(data, {});
      } else if (before.manual) {
        slug = existing.slug;
        withSlugMeta(data, { manual: true, pending: asDraft ? before.pending : undefined });
      } else {
        slug = frozen ? existing.slug : await nextSlug();
        generated = !frozen && slug !== null;
        withSlugMeta(data, { pending: asDraft ? before.pending : undefined });
      }
      let record: DocumentRecord;
      try {
        const written = await withSlugRetry(generated, nextSlug, (slug) => requireDb().update(
          collection.slug,
          existing.id,
          asDraft
            ? { slug, draftData: data, ...updateSearchInput(storageContainer(collection, loc), data, slug, true) }
            : { slug, data, draftData: null, status: "published", ...clearedOnPublish(existing), ...updateSearchInput(storageContainer(collection, loc), data, slug, false) },
          ifUpdatedAt || loc ? { ifUpdatedAt: ifUpdatedAt ?? existing.updatedAt } : undefined,
        ), slug).catch(conflict);
        if (!written) throw new XenonError("NOT_FOUND", `Document "${o.id}" not found in "${collection.slug}".`);
        record = written;
      } catch (err) {
        if (stored) await requireStorage().delete(stored.key).catch(() => {});
        throw err;
      }
      if (stored) {
        const oldKey = storageKeyOf(existing);
        if (oldKey) await requireStorage().delete(oldKey).catch(() => {});
      }
      const kind = (o as { [RESTORE_VERSION]?: boolean })[RESTORE_VERSION] ? "restore" : asDraft ? (o.autosave ? null : "draft") : "publish";
      if (kind) await snapshotVersion(requireDb(), collection, record, kind, scope.user);
      await notify(collection.slug, record.id, "update", asDraft);
      if (o.autosave !== true) {
        const isDrafts = draftsEnabled(collection);
        const restored = Boolean((o as { [RESTORE_VERSION]?: boolean })[RESTORE_VERSION]);
        await emitEvent({
          auditAction: isDrafts && !asDraft ? "publish" : "update",
          webhookEvents: !isDrafts
            ? ["document.updated", "document.published"]
            : asDraft
              ? ["document.updated"]
              : ["document.published"],
          collection: collection.slug,
          documentId: record.id,
          slug: record.slug,
          titleField: collection.admin?.useAsTitle,
          status: record.status,
          draft: asDraft,
          user: scope.user,
          source: resolveCallSource(o as TaggedCallContext),
          previousDoc: originalDoc ?? toDoc(collection, existing, true),
          doc: toDoc(collection, record, asDraft),
          meta: { draft: asDraft, ...(restored ? { restoredVersion: true } : {}) },
        });
      }
      return (await finishWrite(collection, scope, record, { operation: "update", draft: asDraft, previousDoc: originalDoc })) as never;
    },

    async unpublish(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      if (!draftsEnabled(collection)) {
        throw new XenonError("BAD_REQUEST", `"${collection.slug}" does not use drafts.`);
      }
      const existing = await accessRecord(collection, "update", o, o.id);
      const previousDoc = originalDocFor(collection, existing);
      const record = await requireDb().update(collection.slug, existing.id, {
        status: "draft",
        draftData: existing.draftData ?? existing.data,
        ...(existing.unpublishAt ? { unpublishAt: null } : {}),
        draftSearchText: searchTextFor(storageContainer(collection, loc), storedFields(collection.fields, existing.draftData ?? existing.data, loc), existing.slug),
      }, loc ? { ifUpdatedAt: existing.updatedAt } : undefined).catch(conflict);
      if (!record) throw new XenonError("NOT_FOUND", `Document "${o.id}" not found in "${collection.slug}".`);
      await notify(collection.slug, record.id, "unpublish");
      await emitEvent({
        auditAction: "unpublish",
        webhookEvents: ["document.unpublished"],
        collection: collection.slug,
        documentId: record.id,
        slug: record.slug,
        titleField: collection.admin?.useAsTitle,
        status: record.status,
        draft: true,
        user: scope.user,
        source: resolveCallSource(o as TaggedCallContext),
        previousDoc: previousDoc ?? toDoc(collection, existing, true),
        doc: toDoc(collection, record, true),
        meta: { draft: true },
      });
      return (await finishWrite(collection, scope, record, { operation: "unpublish", draft: true, previousDoc })) as never;
    },

    async delete(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const existing = await accessRecord(collection, "delete", o, o.id);
      return (await removeDocument(collection, scope, existing, collection.trash !== true, {
        isPurge: false,
        source: resolveCallSource(o as TaggedCallContext),
      })) as never;
    },

    async purge(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const existing = await requireDb().findById(collection.slug, o.id);
      await checkAccess(collection, "delete", o, false, { id: o.id, record: existing });
      if (!existing) throw notFound(collection, o.id);
      return (await removeDocument(collection, scope, existing, true, {
        isPurge: true,
        source: resolveCallSource(o as TaggedCallContext),
      })) as never;
    },

    async restore(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      const existing = await requireDb().findById(collection.slug, o.id);
      await checkAccess(collection, "update", o, false, { id: o.id, record: existing });
      if (!existing?.deletedAt) throw new XenonError("NOT_FOUND", `Document "${o.id}" is not in the trash of "${collection.slug}".`);
      const record = await requireDb().update(collection.slug, existing.id, { deletedAt: null });
      if (!record) throw new XenonError("NOT_FOUND", `Document "${o.id}" not found in "${collection.slug}".`);
      // Back on the site when it is published.
      await notify(collection.slug, record.id, "update", record.status !== "published");
      await emitEvent({
        auditAction: "restore",
        webhookEvents: ["document.restored"],
        collection: collection.slug,
        documentId: record.id,
        slug: record.slug,
        titleField: collection.admin?.useAsTitle,
        status: record.status,
        draft: record.status !== "published",
        user: scope.user,
        source: resolveCallSource(o as TaggedCallContext),
        previousDoc: null,
        doc: toDoc(collection, record, true),
        meta: { status: record.status },
      });
      return (await finishWrite(collection, scope, record, { operation: "restore", draft: true, previousDoc: null })) as never;
    },

    async duplicate(o) {
      await init();
      const collection = requireCollection(o.collection);
      if (isUpload(collection)) throw new XenonError("BAD_REQUEST", `Documents of "${collection.slug}" can't be duplicated (they hold a file).`);
      const source = await accessRecord(collection, "read", o, o.id, true);
      const copy = withoutUniqueValues(fieldsOf(collection), storedFields(collection.fields, source.draftData ?? source.data, loc));
      const data = isRecord(o.data) ? mergeLocalePatch(collection.fields, copy, o.data as AnyDoc, loc, o) : copy;
      const { id: _id, data: _data, ...ctx } = o;
      return (await api.create({ ...ctx, [RAW_INPUT]: true, collection: collection.slug, data, draft: draftsEnabled(collection) } as never)) as never;
    },

    getCollection: (slug) => collections.get(slug),

    async getAuth() {
      if (!config.db) return null;
      await init();
      // Lazy: content reads (e.g. during `next build`) never need auth or its secret.
      authPromise ??= createXenonAuth(config, config.db, options.authPlugins).catch((err) => {
        authPromise = null;
        throw err;
      });
      return authPromise;
    },

    async getUser(headers: Headers): Promise<XenonUser | null> {
      return resolveUser(config, await api.getAuth(), headers, { db: config.db });
    },

    async handleAuthRequest(request: Request) {
      const a = await api.getAuth();
      if (!a) return Response.json({ errors: [{ message: "Auth is not configured." }] }, { status: 404 });
      return a.handler(request);
    },

    async readFile(key: string) {
      return config.storage?.read ? config.storage.read(key) : null;
    },

    get supportsPresignedUploads() {
      return hasPresignedStorage(config.storage);
    },

    async presignUpload(o): Promise<PresignUploadOutput> {
      await init();
      const collection = requireCollection(o.collection);
      if (!isUpload(collection)) {
        throw new XenonError("BAD_REQUEST", `Collection "${collection.slug}" does not support uploads.`);
      }
      const storage = requirePresignedStorage();
      if (o.id === undefined) await checkAccess(collection, "create", o);

      if (o.id !== undefined) {
        const existing = await accessRecord(collection, "update", o, o.id);
        const ifUpdatedAt = expectedVersion(o.expectedUpdatedAt);
        if (ifUpdatedAt && existing.updatedAt.getTime() !== ifUpdatedAt.getTime()) throw staleError();
      }

      const plan = validatePresignRequest(collection, {
        filename: o.filename,
        mimeType: o.mimeType,
        size: o.size,
      });
      const expiresIn = o.expiresIn ?? PRESIGN_DEFAULT_EXPIRES_IN;
      const presigned = await storage.createPresignedUpload({
        key: plan.key,
        contentType: plan.mimeType,
        size: o.size,
        expiresIn,
      });
      const parsedExp = Date.parse(presigned.expiresAt);
      const exp = Number.isFinite(parsedExp) ? parsedExp : Date.now() + expiresIn * 1000;
      const token = await signPresignToken(resolveSecret(config), {
        collection: collection.slug,
        key: presigned.key,
        filename: plan.filename,
        mimeType: plan.mimeType,
        size: o.size,
        userId: o.user?.id ?? null,
        ...(o.id !== undefined ? { id: o.id } : {}),
        exp,
      });

      return {
        key: presigned.key,
        token,
        upload: {
          url: presigned.url,
          method: presigned.method,
          headers: presigned.headers,
          expiresAt: presigned.expiresAt,
        },
        url: storage.getUrl(presigned.key),
      };
    },

    async completeUpload(o) {
      await init();
      const collection = requireCollection(o.collection);
      const scope = scopeOf(o);
      if (!isUpload(collection)) {
        throw new XenonError("BAD_REQUEST", `Collection "${collection.slug}" does not support uploads.`);
      }
      const storage = requirePresignedStorage();

      const payload = await verifyPresignToken(resolveSecret(config), o.token);
      if (!payload) {
        throw new XenonError("BAD_REQUEST", "Invalid or expired upload token.");
      }
      if (payload.collection !== collection.slug) {
        throw new XenonError("BAD_REQUEST", "Upload token does not match this collection.");
      }
      if (o.key !== undefined && o.key !== payload.key) {
        throw new XenonError("BAD_REQUEST", "Upload key does not match the signed upload token.");
      }

      let targetId: string | undefined;
      if (payload.id !== undefined) {
        if (o.id !== undefined && o.id !== payload.id) {
          throw new XenonError("BAD_REQUEST", "Upload token does not match the target document.");
        }
        targetId = payload.id;
      } else if (o.id !== undefined) {
        throw new XenonError("BAD_REQUEST", "Upload token was not issued for updating a document.");
      }

      const uploadFilter = targetId !== undefined
        ? await checkAccess(collection, "update", o, false, { id: targetId })
        : await checkAccess(collection, "create", o, false, { data: o.data });
      if (o.overrideAccess === false && payload.userId !== (o.user?.id ?? null)) {
        throw new XenonError("FORBIDDEN", "Upload token does not belong to the current user.");
      }

      // Replay guard BEFORE object cleanup: never delete an already-completed document's live object.
      const finalUrl = storage.getUrl(payload.key);
      const completed = await requireDb().find({
        collection: collection.slug,
        source: "draft",
        where: { url: { equals: finalUrl } },
        limit: 1,
        trash: "include",
      });
      if (completed.docs.length > 0) {
        throw new XenonError("CONFLICT", "This upload has already been completed.");
      }

      const { overrides: uploadOverrides, fieldData: completeFieldData } = extractUploadMetaOverrides(o.data);

      // Critical #2 guardrail: HEAD + Range GET (magic bytes, active-content block, maxFileSize, image-size).
      // Deletes the object from storage immediately if any check fails.
      const verified = await verifyPresignedObject(
        collection,
        storage,
        payload.key,
        payload.filename,
        payload.mimeType,
      );
      const mediaMeta = resolveUploadMetaValues({
        mimeType: verified.meta.mimeType,
        overrides: uploadOverrides,
        replacedFile: true,
      });

      let record: DocumentRecord;
      let previousDoc: AnyDoc | null = null;
      try {
        if (targetId === undefined) {
          const data = await prepareWrite(collection, scope, {
            operation: "create",
            draft: false,
            input: await createInput(collection, o, completeFieldData),
            originalDoc: null,
            mode: "create",
          });
          assertCreateMatches(collection, uploadFilter, data, o);
          Object.assign(data, verified.meta, mediaMeta, { url: verified.url, [FILE_KEY]: { key: verified.key } });
          const nextSlug = () => uniqueSlug(collection, data);
          const slug = await nextSlug();
          record = await withSlugRetry(
            slug !== null,
            nextSlug,
            (s) => requireDb().create({
              collection: collection.slug,
              slug: s,
              status: "published",
              data,
              draftData: null,
              ...createSearchInput(storageContainer(collection, loc), data, s, false),
            }),
            slug,
          ).catch(conflict);
        } else {
          const existing = await getRecord(collection, targetId);
          const ifUpdatedAt = expectedVersion(o.expectedUpdatedAt);
          if (ifUpdatedAt && existing.updatedAt.getTime() !== ifUpdatedAt.getTime()) throw staleError();
          if (typeof o.data !== "object" || o.data === null || Array.isArray(o.data)) {
            throw new XenonError("VALIDATION", "The submitted data is invalid.", [
              { path: [], message: "Expected an object" },
            ]);
          }
          const storedData = storedFields(collection.fields, existing.draftData ?? existing.data, loc);
          const merged = await updateInput(collection, o, mergeLocalePatch(collection.fields, storedData, completeFieldData as AnyDoc, loc, o), storedData, existing, completeFieldData as AnyDoc);
          previousDoc = originalDocFor(collection, existing);
          const data = await prepareWrite(collection, scope, {
            operation: "update",
            draft: false,
            input: merged,
            originalDoc: previousDoc,
            mode: "create",
          });
          Object.assign(data, verified.meta, mediaMeta, { url: verified.url, [FILE_KEY]: { key: verified.key } });
          const before = slugMetaOf(existing.draftData ?? existing.data);
          const frozen = (wasPublished(existing) && existing.slug !== null) || before.manual;
          if (before.manual) withSlugMeta(data, { manual: true });
          const nextSlug = () => uniqueSlug(collection, data, existing.id);
          const slug = frozen ? existing.slug : await nextSlug();
          const written = await withSlugRetry(
            !frozen && slug !== null,
            nextSlug,
            (s) => requireDb().update(
              collection.slug,
              existing.id,
              { slug: s, data, draftData: null, status: "published", ...updateSearchInput(storageContainer(collection, loc), data, s, false) },
              ifUpdatedAt || loc ? { ifUpdatedAt: ifUpdatedAt ?? existing.updatedAt } : undefined,
            ),
            slug,
          ).catch(conflict);
          if (!written) throw new XenonError("NOT_FOUND", `Document "${targetId}" not found in "${collection.slug}".`);
          record = written;
          const oldKey = storageKeyOf(existing);
          if (oldKey && oldKey !== verified.key) await storage.delete(oldKey).catch(() => {});
        }
      } catch (err) {
        await storage.delete(verified.key).catch(() => {});
        throw err;
      }
      const operation = targetId === undefined ? "create" : "update";
      await notify(collection.slug, record.id, operation, false);
      await emitEvent({
        auditAction: operation,
        webhookEvents:
          operation === "create"
            ? ["document.created", "document.published"]
            : ["document.updated", "document.published"],
        collection: collection.slug,
        documentId: record.id,
        slug: record.slug,
        titleField: collection.admin?.useAsTitle,
        status: record.status,
        draft: false,
        user: scope.user,
        source: resolveCallSource(o as TaggedCallContext),
        previousDoc,
        doc: toDoc(collection, record, false),
        meta: { draft: false, upload: true },
      });
      return (await finishWrite(collection, scope, record, { operation, draft: false, previousDoc })) as never;
    },

    async mediaReferences(collection, id, options) {
      await init();
      return findMediaReferences({
        config,
        db: requireDb(),
        collection: requireCollection(collection),
        id,
        options,
      });
    },
  };

  return api as unknown as XenonInstance<Cfg>;
}
