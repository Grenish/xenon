import { matchesWhere } from "../adapters/match";
import type { DatabaseAdapter, DocumentRecord, Where } from "../adapters/types";
import { SlugConflictError, UpdateConflictError } from "../adapters/types";
import { localeChain, localesOf, mergeLocalePatch, localePatch, storageContainer, type LocaleOptions } from "../core/localization";
import { readFields, storedFields } from "./localized-data";
import { localeQuery } from "../adapters/locale-query";
import { XenonError } from "../core/errors";
import { type AnyGlobal, GLOBALS_COLLECTION, validateGlobalData } from "../core/global";
import type { AnyCollection, AuditSource, XenonConfig, XenonUser } from "../core/types";
import type { ValidationMode } from "../core/validation";
import { denied, evaluateAccess } from "./access";
import { deniedFields, hasFieldAccess, restoreDenied, stripFields } from "./field-access";
import { resolveCallSource, type TaggedCallContext } from "./events";
import { applySelect, populateDocs, validatePopulate, validateSelect } from "./populate";
import type { CallContext, XenonInstance } from "./types";

type AnyDoc = Record<string, unknown>;

export interface GlobalEventMeta {
  user: XenonUser | null;
  source: AuditSource;
  doc: AnyDoc;
  previousDoc: AnyDoc | null;
}

export interface GlobalRuntime {
  config: XenonConfig;
  globals: Map<string, AnyGlobal>;
  init: () => Promise<void>;
  requireDb: () => DatabaseAdapter;
  getCollection: (slug: string) => AnyCollection | undefined;
  /** Throws when denied; returns a row-level filter for populated documents, if any. */
  checkCollectionReadAccess: (collection: AnyCollection, ctx: CallContext, draft: boolean) => Promise<Where | null>;
  toCollectionDoc: (collection: AnyCollection, record: DocumentRecord, draft: boolean, ctx: LocaleOptions) => AnyDoc;
  notifyGlobal: (slug: string, id: string, op: "update" | "unpublish", draft: boolean, eventMeta?: GlobalEventMeta) => Promise<void>;
  /** `afterRead` hooks + field-level read access for a populated collection document. */
  readCollectionDoc?: (collection: AnyCollection, doc: AnyDoc, ctx: CallContext, draft: boolean) => Promise<AnyDoc>;
  /** Refreshes library images and internal links in rich text (#24). */
  resolveRichText?: (container: { fields: AnyGlobal["fields"] }, docs: AnyDoc[], draft: boolean, ctx: LocaleOptions) => Promise<void>;
}

/** Looks up the singleton row for a global in `xenon_documents` (`collection = "_xenon_globals"`, `slug`). */
export async function findGlobalRecord(db: DatabaseAdapter, slug: string): Promise<DocumentRecord | null> {
  const { docs } = await db.find({
    collection: GLOBALS_COLLECTION,
    source: "draft",
    where: { slug: { equals: slug } },
    limit: 1,
  });
  return docs[0] ?? null;
}

function staleError(): XenonError {
  const message = "This global was saved by someone else after you opened it.";
  return new XenonError("CONFLICT", message, [{ path: ["updatedAt"], message }]);
}

function expectedVersion(value: string | Date | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new XenonError("BAD_REQUEST", "expectedUpdatedAt must be an ISO date.");
  return date;
}

function toGlobalDoc(global: AnyGlobal, record: DocumentRecord, draft: boolean, config: XenonConfig, ctx: LocaleOptions): AnyDoc {
  const source = draft ? (record.draftData ?? record.data) : record.data;
  const fields = readFields(global.fields, source, localesOf(config.localization), ctx);
  return {
    id: record.id,
    slug: global.slug,
    status: record.status,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    ...fields,
  };
}

function validate(global: AnyGlobal, data: unknown, mode: ValidationMode): AnyDoc {
  const result = validateGlobalData(global, data, { mode });
  if (!result.success) {
    throw new XenonError("VALIDATION", "The submitted data is invalid.", result.issues);
  }
  return result.data as AnyDoc;
}

export function createGlobalMethods(
  rt: GlobalRuntime,
): Pick<XenonInstance<XenonConfig>, "getGlobal" | "updateGlobal" | "unpublishGlobal"> {
  const loc = localesOf(rt.config.localization);
  function requireGlobal(slug: string): AnyGlobal {
    const g = rt.globals.get(slug);
    if (!g) throw new XenonError("NOT_FOUND", `Unknown global "${slug}".`);
    return g;
  }

  /**
   * Global access for `op` (when `overrideAccess` is `false`). A `Where` result is checked against
   * the stored global (working copy for drafts and updates); no match denies.
   */
  async function checkGlobalAccess(global: AnyGlobal, op: "read" | "update", ctx: CallContext, draft = false, record?: DocumentRecord | null) {
    localeChain(loc, ctx);
    if (ctx.overrideAccess !== false) return;
    const user = ctx.user ?? null;
    const fn = global.access?.[op];
    const doc = fn && record ? toGlobalDoc(global, record, true, rt.config, ctx) : undefined;
    const result = await evaluateAccess("globals", global.slug, fn, op, { user, ...(doc ? { doc } : {}) }, draft);
    if (result === true) return;
    const source = op === "read" && !draft ? "published" : "draft";
    if (!record || !matchesWhere(record, result, source, localeQuery(global.fields, loc, ctx))) throw denied(user, op, global.slug);
  }

  /** Removes fields the user can't read (field-level access). */
  async function readable(global: AnyGlobal, doc: AnyDoc, ctx: CallContext): Promise<AnyDoc> {
    if (ctx.overrideAccess !== false || !hasFieldAccess(global.fields)) return doc;
    if (ctx.locale === "all") global = storageContainer(global, loc);
    const deniedSet = await deniedFields(global.fields, "read", { user: ctx.user ?? null, id: doc.id as string, doc });
    // A copy: the document may also feed webhooks and the audit log.
    return deniedSet.size ? stripFields(global.fields, structuredClone(doc), deniedSet) : doc;
  }

  /** The merged update with fields the user may not update put back to their stored values. */
  async function writable(global: AnyGlobal, ctx: CallContext, merged: AnyDoc, stored: AnyDoc, existing: DocumentRecord | null, patch: AnyDoc): Promise<AnyDoc> {
    if (ctx.overrideAccess !== false || !hasFieldAccess(global.fields)) return merged;
    const user = ctx.user ?? null;
    const target = existing ? { id: existing.id, doc: toGlobalDoc(global, existing, true, rt.config, ctx) } : {};
    global = storageContainer(global, loc);
    const [deniedSet, unreadable] = await Promise.all([
      deniedFields(global.fields, "update", { user, ...target, data: patch }),
      deniedFields(global.fields, "read", { user, ...target }),
    ]);
    return restoreDenied(global.fields, merged, stored, deniedSet, unreadable);
  }

  return {
    async getGlobal(o) {
      await rt.init();
      const global = requireGlobal(o.slug);
      const draft = o.draft === true;
      const db = rt.requireDb();
      const found = global.access?.read && o.overrideAccess === false ? await findGlobalRecord(db, global.slug) : undefined;
      await checkGlobalAccess(global, "read", o, draft, found);

      const select = o.select !== undefined ? validateSelect(global, o.select) : undefined;
      const pop = o.populate !== undefined ? validatePopulate(global, o.populate, rt.getCollection) : undefined;
      const filters = new Map<string, Where>();
      if (pop) {
        for (const target of pop.targets) {
          const filter = await rt.checkCollectionReadAccess(target, o, draft);
          if (filter) filters.set(target.slug, filter);
        }
      }

      const record = found !== undefined ? found : await findGlobalRecord(db, global.slug);
      if (!record || (!draft && record.status !== "published")) return null;

      let doc = await readable(global, toGlobalDoc(global, record, draft, rt.config, o), o);
      if (pop?.spec) {
        await populateDocs({
          collection: global,
          docs: [doc],
          spec: pop.spec,
          rawLocales: o.locale === "all",
          draft,
          db,
          getCollection: rt.getCollection,
          toDoc: (c, r, d) => rt.toCollectionDoc(c, r, d, o),
          localization: c => localeQuery(c.fields, loc, o),
          filters,
          ...(rt.readCollectionDoc ? { afterRead: (c: AnyCollection, d: AnyDoc) => rt.readCollectionDoc!(c, d, o, draft) } : {}),
        });
      }
      await rt.resolveRichText?.(global, [doc], draft, o);
      if (select) {
        doc = applySelect(doc, select, pop?.spec, true, o.locale === "all" ? global.fields : undefined);
      }
      return doc as never;
    },

    async updateGlobal(o) {
      await rt.init();
      const global = requireGlobal(o.slug);
      const db = rt.requireDb();
      let existing = await findGlobalRecord(db, global.slug);
      await checkGlobalAccess(global, "update", o, false, existing);
      if (typeof o.data !== "object" || o.data === null || Array.isArray(o.data)) {
        throw new XenonError("VALIDATION", "The submitted data is invalid.", [
          { path: [], message: "Expected an object" },
        ]);
      }

      const asDraft = global.drafts !== false && o.draft === true;
      const ifUpdatedAt = expectedVersion(o.expectedUpdatedAt);

      if (!existing) {
        if (ifUpdatedAt) throw staleError();
        const input = await writable(global, o, localePatch(global.fields, o.data as AnyDoc, {}, loc, o), {}, null, o.data as AnyDoc);
        const data = validate(storageContainer(global, loc), input, asDraft ? "draft" : "create");
        try {
          const created = await db.create({
            collection: GLOBALS_COLLECTION,
            slug: global.slug,
            status: asDraft ? "draft" : "published",
            data: asDraft ? {} : data,
            draftData: asDraft ? data : null,
          });
          const doc = toGlobalDoc(global, created, asDraft, rt.config, o);
          await rt.notifyGlobal(global.slug, created.id, "update", asDraft, {
            user: o.user ?? null,
            source: resolveCallSource(o as TaggedCallContext),
            doc,
            previousDoc: null,
          });
          return (await readable(global, doc, o)) as never;
        } catch (err) {
          if (!(err instanceof SlugConflictError)) throw err;
          // Another concurrent first-time write created the singleton row first; re-read and merge into it.
          existing = await findGlobalRecord(db, global.slug);
          if (!existing) throw staleError();
        }
      }

      if (ifUpdatedAt && existing.updatedAt.getTime() !== ifUpdatedAt.getTime()) throw staleError();
      const working = existing.draftData ?? existing.data;
      const stored = storedFields(global.fields, working, loc);
      const merged = await writable(global, o, mergeLocalePatch(global.fields, stored, o.data as AnyDoc, loc, o), stored, existing, o.data as AnyDoc);
      const data = validate(storageContainer(global, loc), merged, asDraft ? "draft" : "create");

      let record: DocumentRecord | null;
      try {
        record = await db.update(
          GLOBALS_COLLECTION,
          existing.id,
          asDraft
            ? { draftData: data }
            : { data, draftData: null, status: "published" },
          ifUpdatedAt || loc ? { ifUpdatedAt: ifUpdatedAt ?? existing.updatedAt } : undefined,
        );
      } catch (err) {
        if (err instanceof UpdateConflictError) throw staleError();
        throw err;
      }
      if (!record) throw new XenonError("NOT_FOUND", `Global "${global.slug}" not found.`);
      const doc = toGlobalDoc(global, record, asDraft, rt.config, o);
      await rt.notifyGlobal(global.slug, record.id, "update", asDraft, {
        user: o.user ?? null,
        source: resolveCallSource(o as TaggedCallContext),
        doc,
        previousDoc: toGlobalDoc(global, existing, true, rt.config, o),
      });
      return (await readable(global, doc, o)) as never;
    },

    async unpublishGlobal(o) {
      await rt.init();
      const global = requireGlobal(o.slug);
      const db = rt.requireDb();
      const existing = await findGlobalRecord(db, global.slug);
      await checkGlobalAccess(global, "update", o, false, existing);
      if (global.drafts === false) {
        throw new XenonError("BAD_REQUEST", `"${global.slug}" does not use drafts.`);
      }
      if (!existing) throw new XenonError("NOT_FOUND", `Global "${global.slug}" has not been saved yet.`);
      const record = await db.update(GLOBALS_COLLECTION, existing.id, {
        status: "draft",
        draftData: existing.draftData ?? existing.data,
      }, loc ? { ifUpdatedAt: existing.updatedAt } : undefined).catch(err => {
        if (err instanceof UpdateConflictError) throw staleError();
        throw err;
      });
      if (!record) throw new XenonError("NOT_FOUND", `Global "${global.slug}" not found.`);
      const doc = toGlobalDoc(global, record, true, rt.config, o);
      await rt.notifyGlobal(global.slug, record.id, "unpublish", false, {
        user: o.user ?? null,
        source: resolveCallSource(o as TaggedCallContext),
        doc,
        previousDoc: toGlobalDoc(global, existing, true, rt.config, o),
      });
      return (await readable(global, doc, o)) as never;
    },
  };
}
