/**
 * Media reference tracking (#25): scans collections and globals (published + draft copies)
 * for usages of an upload document across `media`, `relation` (pointing at the upload collection),
 * and `richText` nodes (`attrs.mediaId === id`), including inside `group`, `array`, and `blocks`.
 */
import { localesOf, projectLocales, storageFields, type Locales } from "../core/localization";
import { localeQuery } from "../adapters/locale-query";
import type { DatabaseAdapter, DocumentRecord, Where } from "../adapters/types";
import { isXenonError, XenonError } from "../core/errors";
import type { AnyGlobal } from "../core/global";
import type { AccessFn, AnyCollection, DocumentStatus, Field, FieldsMap, XenonConfig } from "../core/types";
import { evaluateAccess } from "./access";
import { findGlobalRecord } from "./globals";
import type { CallContext } from "./types";

const PAGE_SIZE = 200;
const DEFAULT_REFERENCE_LIMIT = 50;
const MAX_REFERENCE_LIMIT = 500;

export interface MediaReference {
  /** Whether the referencing document is a collection document or a global singleton. */
  kind: "collection" | "global";
  /** Collection slug or global slug. */
  collection: string;
  /** Human-readable label of the collection or global. */
  collectionLabel: string;
  /** Document ID of the referencing document. */
  id: string;
  /** Display title of the referencing document. */
  title: string;
  /** Current publication status of the referencing document. */
  status: DocumentStatus;
  /** Schema field paths where the asset is referenced (e.g. `["cover", "body", "layout.hero.image"]`). */
  fields: string[];
}

export interface MediaReferencesResult {
  /** Upload collection slug. */
  collection: string;
  /** Upload document ID. */
  id: string;
  /** Total referencing documents found (respecting read access when `overrideAccess: false`). */
  total: number;
  /** Matching references (bounded by `limit`, default `50`). */
  references: MediaReference[];
}

export interface MediaReferencesOptions extends CallContext {
  /** Maximum reference entries returned in `references` (default `50`, max `500`). `total` still reflects all matches. */
  limit?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether `fields` (at any depth) contains a field that could reference an asset in `targetCollection`. */
export function fieldsCanReferenceMedia(fields: FieldsMap, targetCollection: string): boolean {
  for (const field of Object.values(fields) as Field[]) {
    if (field.type === "richText") return true;
    if ((field.type === "media" || field.type === "relation") && field.relationTo === targetCollection) return true;
    if (field.type === "group" || field.type === "array") {
      if (fieldsCanReferenceMedia(field.fields, targetCollection)) return true;
    } else if (field.type === "blocks") {
      for (const block of field.blocks) {
        if (fieldsCanReferenceMedia(block.fields, targetCollection)) return true;
      }
    }
  }
  return false;
}

/** Recursively checks a ProseMirror / Tiptap JSON node tree for `attrs.mediaId === targetId`. */
export function richTextReferencesMedia(
  node: unknown,
  targetCollection: string,
  targetId: string,
): boolean {
  if (!isRecord(node)) return false;
  const attrs = node.attrs;
  if (isRecord(attrs) && attrs.mediaId === targetId) {
    const col = attrs.mediaCollection;
    if (col === undefined || col === null || col === "" || col === targetCollection) {
      return true;
    }
  }
  const content = node.content;
  if (Array.isArray(content)) {
    for (const child of content) {
      if (richTextReferencesMedia(child, targetCollection, targetId)) return true;
    }
  }
  return false;
}

/** Walks `data` according to `fields` and adds matching schema paths into `out`. */
export function collectMediaFieldPaths(
  fields: FieldsMap,
  data: Record<string, unknown> | null | undefined,
  targetCollection: string,
  targetId: string,
  out: Set<string>,
  prefix = "",
): void {
  if (!isRecord(data)) return;
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    const value = data[key];
    if (value === undefined || value === null) continue;
    const path = prefix ? `${prefix}.${key}` : key;

    if ((field.type === "media" || field.type === "relation") && field.relationTo === targetCollection) {
      if (typeof value === "string") {
        if (value === targetId) out.add(path);
      } else if (Array.isArray(value)) {
        if (value.includes(targetId)) out.add(path);
      }
      continue;
    }

    if (field.type === "richText") {
      if (richTextReferencesMedia(value, targetCollection, targetId)) out.add(path);
      continue;
    }

    if (field.type === "group") {
      if (isRecord(value)) collectMediaFieldPaths(field.fields, value, targetCollection, targetId, out, path);
      continue;
    }

    if (field.type === "array") {
      if (Array.isArray(value)) {
        for (const row of value) {
          if (isRecord(row)) collectMediaFieldPaths(field.fields, row, targetCollection, targetId, out, path);
        }
      }
      continue;
    }

    if (field.type === "blocks") {
      if (Array.isArray(value)) {
        for (const row of value) {
          if (!isRecord(row) || typeof row.blockType !== "string") continue;
          const block = field.blocks.find((b) => b.slug === row.blockType);
          if (block) {
            collectMediaFieldPaths(block.fields, row, targetCollection, targetId, out, `${path}.${block.slug}`);
          }
        }
      }
    }
  }
}

function docDisplayTitle(collection: AnyCollection, record: DocumentRecord, loc?: Locales): string {
  const source = projectLocales(collection.fields, record.draftData ?? record.data, loc, {});
  const key = collection.admin?.useAsTitle ?? Object.entries(collection.fields).find(([, f]) => f.type === "text")?.[0];
  const raw = key ? source[key] : undefined;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (typeof source.filename === "string" && source.filename.trim()) return source.filename.trim();
  return record.slug ?? record.id;
}

function recordMatchFields(
  fields: FieldsMap,
  record: DocumentRecord,
  targetCollection: string,
  targetId: string,
  loc?: Locales,
): string[] {
  const matched = new Set<string>();
  const translated = loc && storageFields(fields, loc) !== fields;
  for (const source of [record.data, record.draftData]) {
    if (!source) continue;
    if (translated) {
      for (const { code } of loc.locales) {
        collectMediaFieldPaths(fields, projectLocales(fields, source, loc, { locale: code, fallbackLocale: false }), targetCollection, targetId, matched);
      }
    } else collectMediaFieldPaths(fields, source, targetCollection, targetId, matched);
  }
  return [...matched];
}

async function readableFilter(
  kind: "collections" | "globals",
  slug: string,
  accessRead: AccessFn | undefined,
  ctx: CallContext,
): Promise<{ allowed: true; where?: Where } | { allowed: false }> {
  if (ctx.overrideAccess !== false) return { allowed: true };
  try {
    const res = await evaluateAccess(kind, slug, accessRead, "read", { user: ctx.user ?? null }, true);
    return res === true ? { allowed: true } : { allowed: true, where: res };
  } catch (err) {
    if (isXenonError(err) && (err.code === "FORBIDDEN" || err.code === "UNAUTHORIZED")) {
      return { allowed: false };
    }
    throw err;
  }
}

export interface FindMediaReferencesRuntime {
  config: XenonConfig;
  db: DatabaseAdapter;
  collection: AnyCollection;
  id: string;
  options?: MediaReferencesOptions;
}

/** Finds all non-trashed collection documents and globals referencing `(collection.slug, id)`. */
export async function findMediaReferences(rt: FindMediaReferencesRuntime): Promise<MediaReferencesResult> {
  const { config, db, collection, id, options = {} } = rt;
  if (!collection.upload) {
    throw new XenonError("BAD_REQUEST", `Collection "${collection.slug}" is not an upload collection.`);
  }
  if (!id || typeof id !== "string") {
    throw new XenonError("BAD_REQUEST", "Media document id is required.");
  }

  // Verify the caller can read the upload collection itself.
  if (options.overrideAccess === false) {
    await evaluateAccess("collections", collection.slug, collection.access?.read, "read", {
      user: options.user ?? null,
      id,
    }, true);
  }

  const limit =
    options.limit !== undefined
      ? Math.min(MAX_REFERENCE_LIMIT, Math.max(1, Math.floor(options.limit)))
      : DEFAULT_REFERENCE_LIMIT;

  const loc = localesOf(config.localization);
  const references: MediaReference[] = [];
  let total = 0;

  for (const col of config.collections) {
    if (!fieldsCanReferenceMedia(col.fields, collection.slug)) continue;
    const access = await readableFilter("collections", col.slug, col.access?.read, options);
    if (!access.allowed) continue;

    let page = 1;
    for (;;) {
      const res = await db.find({
        collection: col.slug,
        source: "draft",
        where: access.where,
        localization: localeQuery(col.fields, loc, options),
        limit: PAGE_SIZE,
        page,
        trash: "exclude",
      });
      for (const record of res.docs) {
        // An upload document never counts as referencing itself via upload metadata.
        if (col.slug === collection.slug && record.id === id) continue;
        const fields = recordMatchFields(col.fields, record, collection.slug, id, loc);
        if (!fields.length) continue;
        total++;
        if (references.length < limit) {
          references.push({
            kind: "collection",
            collection: col.slug,
            collectionLabel: col.labels?.plural ?? col.slug,
            id: record.id,
            title: docDisplayTitle(col, record, loc),
            status: record.status,
            fields,
          });
        }
      }
      if (!res.hasNextPage) break;
      page++;
    }
  }

  for (const global of (config.globals ?? []) as readonly AnyGlobal[]) {
    if (!fieldsCanReferenceMedia(global.fields, collection.slug)) continue;
    const access = await readableFilter("globals", global.slug, global.access?.read, options);
    if (!access.allowed) continue;

    const record = await findGlobalRecord(db, global.slug);
    if (!record) continue;
    const fields = recordMatchFields(global.fields, record, collection.slug, id, loc);
    if (!fields.length) continue;
    total++;
    if (references.length < limit) {
      references.push({
        kind: "global",
        collection: global.slug,
        collectionLabel: global.label ?? global.slug,
        id: record.id,
        title: global.label ?? global.slug,
        status: record.status,
        fields,
      });
    }
  }

  return {
    collection: collection.slug,
    id,
    total,
    references,
  };
}
