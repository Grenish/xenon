/**
 * Programmatic data export, import, seed, and JSONB field rename/move backfill helpers (#28).
 * Operates directly on raw stored adapter records (`data` and `draftData`) so drafts,
 * internal metadata, and localization maps (#26) round-trip without loss.
 */
import type { DatabaseAdapter, DocumentRecord, FieldIndexSpec } from "../adapters/types";
import { XenonError } from "../core/errors";
import { getGlobal, GLOBALS_COLLECTION } from "../core/global";
import type { AnyCollection, Field, FieldsMap, XenonConfig } from "../core/types";
import { searchTextFor } from "./search";
import { createXenon } from "./xenon";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_BATCH_SIZE = 200;

/* -------------------------------------------------------------------------- */
/*                               Export / Import                              */
/* -------------------------------------------------------------------------- */

export interface XenonExportDocument {
  id: string;
  slug: string | null;
  status: "draft" | "published";
  data: Record<string, unknown>;
  draftData: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  publishAt?: string | null;
  unpublishAt?: string | null;
  deletedAt?: string | null;
}

export interface XenonExportBundle {
  version: 1;
  exportedAt: string;
  collections: Record<string, XenonExportDocument[]>;
  globals: Record<string, XenonExportDocument | null>;
}

export interface ExportDataOptions {
  /** Subset of collection slugs to export (defaults to all collections in `config`). */
  collections?: readonly string[];
  /** Subset of global slugs to export (defaults to all globals in `config`). */
  globals?: readonly string[];
  /** Set `false` to skip exporting globals. Default `true`. */
  includeGlobals?: boolean;
  /** Include soft-deleted (trashed) documents. Default `false`. */
  includeTrash?: boolean;
  /** Pagination batch size (default `200`). */
  batchSize?: number;
}

export type ImportMode = "upsert" | "skip" | "replace";

export interface ImportDataOptions {
  /**
   * How to handle existing documents:
   * - `"upsert"` (default): update matching IDs/slugs in-place, create missing rows preserving IDs.
   * - `"skip"`: skip rows whose ID or slug already exists.
   * - `"replace"`: delete existing rows in the targeted collections before importing.
   */
  mode?: ImportMode;
  /** Subset of collection slugs from the bundle to import. */
  collections?: readonly string[];
  /** Subset of global slugs from the bundle to import. */
  globals?: readonly string[];
  /** Set `false` to skip importing globals. Default `true`. */
  includeGlobals?: boolean;
  /** Compute counts without modifying the database. */
  dryRun?: boolean;
}

export interface ImportCollectionStats {
  created: number;
  updated: number;
  skipped: number;
}

export interface ImportDataResult {
  dryRun: boolean;
  created: number;
  updated: number;
  skipped: number;
  /** Non-zero only if a custom database adapter ignored explicit `input.id` and required reference remapping. */
  remapped: number;
  collections: Record<string, ImportCollectionStats>;
  globals: Record<string, "created" | "updated" | "skipped">;
}

function requireDb(config: XenonConfig): DatabaseAdapter {
  if (!config.db) {
    throw new XenonError("NOT_IMPLEMENTED", "No database adapter configured on `config.db`.");
  }
  return config.db;
}

function collectIndexes(config: XenonConfig): FieldIndexSpec[] {
  const specs: FieldIndexSpec[] = [];
  const walk = (collection: string, fields: FieldsMap, prefix: string[]) => {
    for (const [key, field] of Object.entries(fields) as [string, Field][]) {
      const path = [...prefix, key];
      if (field.type === "group") {
        walk(collection, field.fields, path);
        continue;
      }
      const idx = field as { index?: boolean; unique?: boolean };
      if (idx.index || idx.unique) {
        const type = field.type === "number" ? "number" : field.type === "boolean" ? "boolean" : "text";
        specs.push({ collection, path, type, ...(idx.unique ? { unique: true } : {}) });
      }
    }
  };
  for (const c of config.collections) walk(c.slug, c.fields, []);
  return specs;
}

function serializeRecord(rec: DocumentRecord): XenonExportDocument {
  return {
    id: rec.id,
    slug: rec.slug,
    status: rec.status,
    data: structuredClone(rec.data),
    draftData: rec.draftData ? structuredClone(rec.draftData) : null,
    createdAt: rec.createdAt.toISOString(),
    updatedAt: rec.updatedAt.toISOString(),
    ...(rec.publishAt ? { publishAt: rec.publishAt.toISOString() } : {}),
    ...(rec.unpublishAt ? { unpublishAt: rec.unpublishAt.toISOString() } : {}),
    ...(rec.deletedAt ? { deletedAt: rec.deletedAt.toISOString() } : {}),
  };
}

async function listAllRecords(
  db: DatabaseAdapter,
  collection: string,
  includeTrash: boolean,
  batchSize: number,
): Promise<DocumentRecord[]> {
  const out: DocumentRecord[] = [];
  let page = 1;
  while (true) {
    const res = await db.find({
      collection,
      source: "draft",
      trash: includeTrash ? "include" : "exclude",
      sort: "createdAt",
      limit: batchSize,
      page,
    });
    out.push(...res.docs);
    if (!res.hasNextPage) break;
    page++;
  }
  return out;
}

/** Exports collections and globals from `config.db` into a portable JSON bundle. */
export async function exportXenonData(
  config: XenonConfig,
  options: ExportDataOptions = {},
): Promise<XenonExportBundle> {
  const db = requireDb(config);
  await db.init({ indexes: collectIndexes(config) });

  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const includeTrash = options.includeTrash === true;
  const targetCollections = options.collections
    ? options.collections.map((slug) => {
        const col = config.collections.find((c) => c.slug === slug);
        if (!col) throw new XenonError("BAD_REQUEST", `Unknown collection "${slug}".`);
        return col;
      })
    : [...config.collections];

  const collections: Record<string, XenonExportDocument[]> = {};
  for (const col of targetCollections) {
    const records = await listAllRecords(db, col.slug, includeTrash, batchSize);
    collections[col.slug] = records.map(serializeRecord);
  }

  const globals: Record<string, XenonExportDocument | null> = {};
  if (options.includeGlobals !== false && (config.globals?.length ?? 0) > 0) {
    const targetGlobals = options.globals
      ? options.globals.map((slug) => {
          const g = getGlobal(config, slug);
          if (!g) throw new XenonError("BAD_REQUEST", `Unknown global "${slug}".`);
          return g;
        })
      : [...(config.globals ?? [])];

    const allGlobals = await listAllRecords(db, GLOBALS_COLLECTION, false, batchSize);
    const bySlug = new Map(allGlobals.map((rec) => [rec.slug, rec] as const));
    for (const g of targetGlobals) {
      const rec = bySlug.get(g.slug);
      globals[g.slug] = rec ? serializeRecord(rec) : null;
    }
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    collections,
    globals,
  };
}

function remapRichTextNodeIds(node: unknown, idMap: Map<string, string>): boolean {
  if (!node || typeof node !== "object") return false;
  let changed = false;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (remapRichTextNodeIds(item, idMap)) changed = true;
    }
    return changed;
  }
  const obj = node as Record<string, unknown>;
  if (obj.attrs && typeof obj.attrs === "object" && !Array.isArray(obj.attrs)) {
    const attrs = obj.attrs as Record<string, unknown>;
    if (typeof attrs.mediaId === "string") {
      const col = typeof attrs.mediaCollection === "string" ? attrs.mediaCollection : "";
      const next = col ? idMap.get(`${col}:${attrs.mediaId}`) : findRemappedByIdOnly(idMap, attrs.mediaId);
      if (next && next !== attrs.mediaId) {
        attrs.mediaId = next;
        changed = true;
      }
    }
    if (typeof attrs.docId === "string" && typeof attrs.docCollection === "string") {
      const next = idMap.get(`${attrs.docCollection}:${attrs.docId}`);
      if (next && next !== attrs.docId) {
        attrs.docId = next;
        changed = true;
      }
    }
  }
  if (Array.isArray(obj.marks)) {
    for (const mark of obj.marks) {
      if (remapRichTextNodeIds(mark, idMap)) changed = true;
    }
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) {
      if (remapRichTextNodeIds(child, idMap)) changed = true;
    }
  }
  return changed;
}

function findRemappedByIdOnly(idMap: Map<string, string>, oldId: string): string | undefined {
  for (const [k, v] of idMap) {
    if (k.endsWith(`:${oldId}`)) return v;
  }
  return undefined;
}

function remapFieldsIds(fields: FieldsMap, data: Record<string, unknown>, idMap: Map<string, string>): boolean {
  let changed = false;
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    if (!Object.hasOwn(data, key)) continue;
    const val = data[key];
    if (val === null || val === undefined) continue;
    if (field.type === "media" || field.type === "relation") {
      if (field.hasMany && Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
          if (typeof val[i] === "string") {
            const next = idMap.get(`${field.relationTo}:${val[i]}`);
            if (next && next !== val[i]) {
              val[i] = next;
              changed = true;
            }
          }
        }
      } else if (typeof val === "string") {
        const next = idMap.get(`${field.relationTo}:${val}`);
        if (next && next !== val) {
          data[key] = next;
          changed = true;
        }
      }
    } else if (field.type === "richText") {
      if (remapRichTextNodeIds(val, idMap)) changed = true;
    } else if (field.type === "group" && typeof val === "object" && !Array.isArray(val)) {
      if (remapFieldsIds(field.fields, val as Record<string, unknown>, idMap)) changed = true;
    } else if (field.type === "array" && Array.isArray(val)) {
      for (const row of val) {
        if (row && typeof row === "object" && !Array.isArray(row)) {
          if (remapFieldsIds(field.fields, row as Record<string, unknown>, idMap)) changed = true;
        }
      }
    } else if (field.type === "blocks" && Array.isArray(val)) {
      const bySlug = new Map(field.blocks.map((b) => [b.slug, b] as const));
      for (const row of val) {
        if (row && typeof row === "object" && !Array.isArray(row)) {
          const block = bySlug.get(String((row as Record<string, unknown>).blockType));
          if (block && remapFieldsIds(block.fields, row as Record<string, unknown>, idMap)) changed = true;
        }
      }
    }
  }
  return changed;
}

function parseOptionalDate(iso: string | null | undefined): Date | null | undefined {
  if (iso === undefined) return undefined;
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new XenonError("BAD_REQUEST", `Invalid ISO date "${iso}" in export bundle.`);
  return d;
}

function validateBundle(bundle: unknown): XenonExportBundle {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new XenonError("BAD_REQUEST", "Import bundle must be a JSON object.");
  }
  const b = bundle as Record<string, unknown>;
  if (b.version !== 1) {
    throw new XenonError("BAD_REQUEST", `Unsupported export bundle version "${String(b.version)}" (expected 1).`);
  }
  if (!b.collections || typeof b.collections !== "object" || Array.isArray(b.collections)) {
    throw new XenonError("BAD_REQUEST", "Import bundle is missing a `collections` map.");
  }
  return {
    version: 1,
    exportedAt: typeof b.exportedAt === "string" ? b.exportedAt : new Date().toISOString(),
    collections: b.collections as Record<string, XenonExportDocument[]>,
    globals:
      b.globals && typeof b.globals === "object" && !Array.isArray(b.globals)
        ? (b.globals as Record<string, XenonExportDocument | null>)
        : {},
  };
}

/**
 * Imports a `XenonExportBundle` into `config.db`, preserving exported document IDs whenever
 * the adapter supports `CreateRecordInput.id` (built-in Postgres, PGlite, Drizzle, and Memory do).
 * Falls back to remapping `media`, `relation`, and `richText` IDs only if an adapter returns a different ID.
 */
export async function importXenonData(
  config: XenonConfig,
  rawBundle: unknown,
  options: ImportDataOptions = {},
): Promise<ImportDataResult> {
  const bundle = validateBundle(rawBundle);
  const db = requireDb(config);
  const dryRun = options.dryRun === true;
  const mode: ImportMode = options.mode ?? "upsert";

  await db.init({ indexes: collectIndexes(config) });

  const colBySlug = new Map(config.collections.map((c) => [c.slug, c] as const));
  const selectedCollections = options.collections
    ? options.collections.map((slug) => {
        const col = colBySlug.get(slug);
        if (!col) throw new XenonError("BAD_REQUEST", `Unknown collection "${slug}".`);
        return col;
      })
    : Object.keys(bundle.collections).map((slug) => {
        const col = colBySlug.get(slug);
        if (!col) throw new XenonError("BAD_REQUEST", `Bundle contains unknown collection "${slug}".`);
        return col;
      });

  const statsByCollection: Record<string, ImportCollectionStats> = {};
  const statsByGlobal: Record<string, "created" | "updated" | "skipped"> = {};
  const idMap = new Map<string, string>();
  const importedCollectionIds = new Map<string, string[]>();
  const importedGlobalIds: { slug: string; id: string }[] = [];

  let totalCreated = 0;
  let totalUpdated = 0;
  let totalSkipped = 0;

  for (const col of selectedCollections) {
    const docs = bundle.collections[col.slug] ?? [];
    if (!Array.isArray(docs)) {
      throw new XenonError("BAD_REQUEST", `Collection "${col.slug}" in import bundle must be an array.`);
    }
    const colStats: ImportCollectionStats = { created: 0, updated: 0, skipped: 0 };
    statsByCollection[col.slug] = colStats;

    if (mode === "replace" && !dryRun) {
      const existing = await listAllRecords(db, col.slug, true, DEFAULT_BATCH_SIZE);
      for (const row of existing) {
        await db.delete(col.slug, row.id);
      }
    }

    const writtenIds: string[] = [];
    for (const doc of docs) {
      let existing: DocumentRecord | null = null;
      if (mode !== "replace") {
        existing = await db.findById(col.slug, doc.id);
        if (!existing && doc.slug) {
          const bySlug = await db.find({
            collection: col.slug,
            source: "draft",
            trash: "include",
            where: { slug: { equals: doc.slug } },
            limit: 1,
          });
          existing = bySlug.docs[0] ?? null;
        }
      }

      const data = structuredClone(doc.data ?? {});
      const draftData = doc.draftData ? structuredClone(doc.draftData) : null;
      const searchText = searchTextFor(col, data, doc.slug);
      const draftSearchText = draftData ? searchTextFor(col, draftData, doc.slug) : null;
      const publishAt = parseOptionalDate(doc.publishAt);
      const unpublishAt = parseOptionalDate(doc.unpublishAt);
      const deletedAt = parseOptionalDate(doc.deletedAt);

      if (existing) {
        if (mode === "skip") {
          colStats.skipped++;
          totalSkipped++;
          if (existing.id !== doc.id) idMap.set(`${col.slug}:${doc.id}`, existing.id);
          continue;
        }
        colStats.updated++;
        totalUpdated++;
        if (existing.id !== doc.id) idMap.set(`${col.slug}:${doc.id}`, existing.id);
        if (!dryRun) {
          await db.update(col.slug, existing.id, {
            slug: doc.slug,
            status: doc.status,
            data,
            draftData,
            publishAt: publishAt ?? null,
            unpublishAt: unpublishAt ?? null,
            deletedAt: deletedAt ?? null,
            searchText,
            draftSearchText,
          });
          writtenIds.push(existing.id);
        }
      } else {
        colStats.created++;
        totalCreated++;
        if (!dryRun) {
          const created = await db.create({
            id: doc.id,
            collection: col.slug,
            slug: doc.slug,
            status: doc.status,
            data,
            draftData,
            ...(publishAt !== undefined ? { publishAt } : {}),
            ...(unpublishAt !== undefined ? { unpublishAt } : {}),
            ...(deletedAt !== undefined ? { deletedAt } : {}),
            searchText,
            draftSearchText,
          });
          if (created.id !== doc.id) idMap.set(`${col.slug}:${doc.id}`, created.id);
          writtenIds.push(created.id);
        }
      }
    }
    importedCollectionIds.set(col.slug, writtenIds);
  }

  if (options.includeGlobals !== false && Object.keys(bundle.globals).length > 0) {
    const targetGlobalSlugs = options.globals ? [...options.globals] : Object.keys(bundle.globals);
    const existingGlobals = await listAllRecords(db, GLOBALS_COLLECTION, false, DEFAULT_BATCH_SIZE);
    const existingBySlug = new Map(existingGlobals.map((r) => [r.slug, r] as const));

    for (const slug of targetGlobalSlugs) {
      const globalDef = getGlobal(config, slug);
      if (!globalDef) throw new XenonError("BAD_REQUEST", `Bundle contains unknown global "${slug}".`);
      const doc = bundle.globals[slug];
      if (!doc) continue;

      const existing = existingBySlug.get(slug) ?? null;
      const data = structuredClone(doc.data ?? {});
      const draftData = doc.draftData ? structuredClone(doc.draftData) : null;
      const searchText = searchTextFor(globalDef, data, slug);
      const draftSearchText = draftData ? searchTextFor(globalDef, draftData, slug) : null;

      if (existing) {
        if (mode === "skip") {
          statsByGlobal[slug] = "skipped";
          totalSkipped++;
          continue;
        }
        statsByGlobal[slug] = "updated";
        totalUpdated++;
        if (!dryRun) {
          await db.update(GLOBALS_COLLECTION, existing.id, {
            status: doc.status,
            data,
            draftData,
            searchText,
            draftSearchText,
          });
          importedGlobalIds.push({ slug, id: existing.id });
        }
      } else {
        statsByGlobal[slug] = "created";
        totalCreated++;
        if (!dryRun) {
          const created = await db.create({
            id: doc.id,
            collection: GLOBALS_COLLECTION,
            slug,
            status: doc.status,
            data,
            draftData,
            searchText,
            draftSearchText,
          });
          importedGlobalIds.push({ slug, id: created.id });
        }
      }
    }
  }

  // Fallback pass ONLY when a custom adapter ignored explicit `input.id` and generated new IDs.
  let remapped = 0;
  if (!dryRun && idMap.size > 0) {
    for (const [slug, ids] of importedCollectionIds) {
      const col = colBySlug.get(slug)!;
      for (const id of ids) {
        const rec = await db.findById(slug, id);
        if (!rec) continue;
        const dataChanged = remapFieldsIds(col.fields, rec.data, idMap);
        const draftChanged = rec.draftData ? remapFieldsIds(col.fields, rec.draftData, idMap) : false;
        if (dataChanged || draftChanged) {
          await db.update(slug, id, {
            data: rec.data,
            draftData: rec.draftData,
            searchText: searchTextFor(col, rec.data, rec.slug),
            draftSearchText: rec.draftData ? searchTextFor(col, rec.draftData, rec.slug) : null,
          });
          remapped++;
        }
      }
    }
    for (const { slug, id } of importedGlobalIds) {
      const g = getGlobal(config, slug)!;
      const rec = await db.findById(GLOBALS_COLLECTION, id);
      if (!rec) continue;
      const dataChanged = remapFieldsIds(g.fields, rec.data, idMap);
      const draftChanged = rec.draftData ? remapFieldsIds(g.fields, rec.draftData, idMap) : false;
      if (dataChanged || draftChanged) {
        await db.update(GLOBALS_COLLECTION, id, {
          data: rec.data,
          draftData: rec.draftData,
          searchText: searchTextFor(g, rec.data, rec.slug),
          draftSearchText: rec.draftData ? searchTextFor(g, rec.draftData, rec.slug) : null,
        });
        remapped++;
      }
    }
  }

  return {
    dryRun,
    created: totalCreated,
    updated: totalUpdated,
    skipped: totalSkipped,
    remapped,
    collections: statsByCollection,
    globals: statsByGlobal,
  };
}

/* -------------------------------------------------------------------------- */
/*                                    Seed                                    */
/* -------------------------------------------------------------------------- */

export interface SeedFixtureDocument {
  slug?: string | null;
  draft?: boolean;
  data: Record<string, unknown>;
}

export interface XenonSeedFixture {
  collections?: Record<string, readonly SeedFixtureDocument[]>;
  globals?: Record<string, { draft?: boolean; data: Record<string, unknown> }>;
}

export interface SeedResult {
  created: number;
  updated: number;
  skipped: number;
}

/**
 * Seeds a Xenon instance from a declarative JSON seed fixture (idempotent by `slug` unless `reset` is true).
 */
export async function seedXenonFixture(
  config: XenonConfig,
  fixture: XenonSeedFixture,
  options: { reset?: boolean } = {},
): Promise<SeedResult> {
  const db = requireDb(config);
  const xenon = createXenon(config);
  let created = 0;
  let updated = 0;
  let skipped = 0;

  if (fixture.collections) {
    for (const [slug, docs] of Object.entries(fixture.collections)) {
      const col = config.collections.find((c) => c.slug === slug);
      if (!col) throw new XenonError("BAD_REQUEST", `Seed fixture references unknown collection "${slug}".`);

      if (options.reset) {
        await db.init({ indexes: collectIndexes(config) });
        const existing = await listAllRecords(db, slug, true, DEFAULT_BATCH_SIZE);
        for (const row of existing) await db.delete(slug, row.id);
      }

      for (const entry of docs) {
        if (!options.reset && entry.slug) {
          const found = await xenon.findBySlug({ collection: slug, slug: entry.slug, draft: true });
          if (found) {
            skipped++;
            continue;
          }
        }
        await xenon.create({
          collection: slug,
          data: entry.data as never,
          slug: entry.slug,
          draft: entry.draft === true,
        });
        created++;
      }
    }
  }

  if (fixture.globals) {
    for (const [slug, entry] of Object.entries(fixture.globals)) {
      const g = getGlobal(config, slug);
      if (!g) throw new XenonError("BAD_REQUEST", `Seed fixture references unknown global "${slug}".`);
      await xenon.updateGlobal({
        slug,
        data: entry.data as never,
        draft: entry.draft === true,
      });
      updated++;
    }
  }

  return { created, updated, skipped };
}

/* -------------------------------------------------------------------------- */
/*                       JSONB field rename / move backfill                   */
/* -------------------------------------------------------------------------- */

export interface PathSegment {
  key: string;
  /** `undefined`: object key; `""`: any array/block row (`items[]`); `"hero"`: block row matching `blockType === "hero"`. */
  arrayFilter?: string;
}

/**
 * Parses a JSONB field path such as `"excerpt"`, `"seo.title"`, `"items[].label"`, or `"sections[hero].cta"`.
 */
export function parseFieldPath(path: string): PathSegment[] {
  const trimmed = path.trim();
  if (!trimmed) throw new XenonError("BAD_REQUEST", "Field path cannot be empty.");
  const rawParts = trimmed.split(".");
  const segments: PathSegment[] = [];
  for (const part of rawParts) {
    const match = /^([A-Za-z0-9_-]+)(?:\[([A-Za-z0-9_-]*)\])?$/.exec(part);
    if (!match) {
      throw new XenonError(
        "BAD_REQUEST",
        `Invalid field path segment "${part}" in "${path}". Use dot notation like "seo.title", "items[].label", or "sections[hero].cta".`,
      );
    }
    const key = match[1]!;
    if (FORBIDDEN_KEYS.has(key)) {
      throw new XenonError("BAD_REQUEST", `Forbidden path segment "${key}".`);
    }
    segments.push({ key, ...(match[2] !== undefined ? { arrayFilter: match[2] } : {}) });
  }
  return segments;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function getNested(obj: Record<string, unknown>, segs: readonly PathSegment[]): { found: boolean; value: unknown } {
  let cur: unknown = obj;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!;
    if (!isPlainObject(cur) || !Object.hasOwn(cur, seg.key)) return { found: false, value: undefined };
    cur = cur[seg.key];
  }
  return { found: true, value: cur };
}

function setNested(obj: Record<string, unknown>, segs: readonly PathSegment[], value: unknown): void {
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    const existing = Object.hasOwn(cur, seg.key) ? cur[seg.key] : undefined;
    if (!isPlainObject(existing)) {
      const next: Record<string, unknown> = {};
      cur[seg.key] = next;
      cur = next;
    } else {
      cur = existing;
    }
  }
  cur[segs[segs.length - 1]!.key] = value;
}

function deleteNested(obj: Record<string, unknown>, segs: readonly PathSegment[]): void {
  const stack: { parent: Record<string, unknown>; key: string }[] = [];
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const key = segs[i]!.key;
    const next = Object.hasOwn(cur, key) ? cur[key] : undefined;
    if (!isPlainObject(next)) return;
    stack.push({ parent: cur, key });
    cur = next;
  }
  delete cur[segs[segs.length - 1]!.key];
  // Clean up empty intermediate groups left behind after moving a field out.
  for (let i = stack.length - 1; i >= 0; i--) {
    const { parent, key } = stack[i]!;
    const child = parent[key];
    if (isPlainObject(child) && Object.keys(child).length === 0) {
      delete parent[key];
    } else {
      break;
    }
  }
}

function sameSegment(a: PathSegment, b: PathSegment): boolean {
  return a.key === b.key && a.arrayFilter === b.arrayFilter;
}

/**
 * Pure JSONB object transform: moves or renames a value from `fromSegs` to `toSegs` in place (on a cloned object).
 * Supports flat keys, nested `group` dot paths, `array[]` elements, and `blocks[blockType]` elements.
 */
export function transformJsonbPath(
  source: Record<string, unknown>,
  fromSegs: readonly PathSegment[],
  toSegs: readonly PathSegment[],
  options: { overwrite?: boolean } = {},
): { changed: boolean; skippedExisting: boolean; result: Record<string, unknown> } {
  const result = structuredClone(source);
  const overwrite = options.overwrite === true;
  let changed = false;
  let skippedExisting = false;

  const apply = (target: Record<string, unknown>, from: readonly PathSegment[], to: readonly PathSegment[]) => {
    // Check if either path contains an array/block wildcard segment.
    const fromArrIdx = from.findIndex((s) => s.arrayFilter !== undefined);
    const toArrIdx = to.findIndex((s) => s.arrayFilter !== undefined);

    if (fromArrIdx !== -1 || toArrIdx !== -1) {
      if (
        fromArrIdx === -1 ||
        toArrIdx === -1 ||
        fromArrIdx !== toArrIdx ||
        !from.slice(0, fromArrIdx + 1).every((seg, i) => sameSegment(seg, to[i]!))
      ) {
        throw new XenonError(
          "BAD_REQUEST",
          "When renaming/moving inside arrays or blocks, both source and destination must share the same array/block prefix (e.g. `items[].old` -> `items[].new`).",
        );
      }
      const prefix = from.slice(0, fromArrIdx);
      const arrSeg = from[fromArrIdx]!;
      const restFrom = from.slice(fromArrIdx + 1);
      const restTo = to.slice(toArrIdx + 1);
      if (restFrom.length === 0 || restTo.length === 0) {
        throw new XenonError("BAD_REQUEST", "Path after array/block selector cannot be empty.");
      }

      let container: unknown = target;
      for (const seg of prefix) {
        if (!isPlainObject(container) || !Object.hasOwn(container, seg.key)) return;
        container = container[seg.key];
      }
      if (!isPlainObject(container) || !Object.hasOwn(container, arrSeg.key)) return;
      const list = container[arrSeg.key];
      if (!Array.isArray(list)) return;

      for (const item of list) {
        if (!isPlainObject(item)) continue;
        if (arrSeg.arrayFilter && item.blockType !== arrSeg.arrayFilter) continue;
        apply(item, restFrom, restTo);
      }
      return;
    }

    const src = getNested(target, from);
    if (!src.found) return;
    const dst = getNested(target, to);
    if (dst.found && dst.value !== undefined && !overwrite) {
      skippedExisting = true;
      return;
    }
    setNested(target, to, src.value);
    deleteNested(target, from);
    changed = true;
  };

  apply(result, fromSegs, toSegs);
  return { changed, skippedExisting, result };
}

export interface MigrateFieldOptions {
  /** Collection slug (or global slug when `global: true`). */
  collection: string;
  /** Target a global singleton instead of a collection. */
  global?: boolean;
  /** Source JSONB field path (e.g. `"excerpt"`, `"metaTitle"`, `"seo.title"`, `"items[].label"`, `"sections[hero].cta"`). */
  from: string;
  /** Destination JSONB field path. */
  to: string;
  /** Report matched counts without writing to the database. */
  dryRun?: boolean;
  /** Overwrite destination when it already contains a value (default `false`: preserve existing destination values). */
  overwrite?: boolean;
  /** Also rewrite stored version snapshots (`xenon_versions`) when the adapter supports `updateVersionData`. */
  includeVersions?: boolean;
  /** Scan page size (default `200`). */
  batchSize?: number;
}

export interface MigrateFieldResult {
  collection: string;
  global: boolean;
  from: string;
  to: string;
  dryRun: boolean;
  scanned: number;
  updatedDocs: number;
  updatedLive: number;
  updatedDrafts: number;
  skippedExisting: number;
  updatedVersions: number;
}

/**
 * Backfills a JSONB field rename or move across every document (`data` + `draftData`, and optionally
 * version snapshots) in a collection or global, recomputing full-text search vectors automatically.
 */
export async function migrateFieldPath(
  config: XenonConfig,
  options: MigrateFieldOptions,
): Promise<MigrateFieldResult> {
  if (options.from.trim() === options.to.trim()) {
    throw new XenonError("BAD_REQUEST", `Source and destination paths are identical ("${options.from}").`);
  }
  const fromSegs = parseFieldPath(options.from);
  const toSegs = parseFieldPath(options.to);
  const db = requireDb(config);
  const isGlobal = options.global === true;
  const dryRun = options.dryRun === true;
  const overwrite = options.overwrite === true;
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);

  let searchContainer: Pick<AnyCollection, "fields" | "upload">;
  if (isGlobal) {
    const g = getGlobal(config, options.collection);
    if (!g) throw new XenonError("BAD_REQUEST", `Unknown global "${options.collection}".`);
    searchContainer = g;
  } else {
    const c: AnyCollection | undefined = config.collections.find((col) => col.slug === options.collection);
    if (!c) throw new XenonError("BAD_REQUEST", `Unknown collection "${options.collection}".`);
    searchContainer = c;
  }

  await db.init({ indexes: collectIndexes(config) });

  const storageCollection = isGlobal ? GLOBALS_COLLECTION : options.collection;
  const allRows = await listAllRecords(db, storageCollection, true, batchSize);
  const targetRows = isGlobal ? allRows.filter((r) => r.slug === options.collection) : allRows;

  let updatedDocs = 0;
  let updatedLive = 0;
  let updatedDrafts = 0;
  let skippedExisting = 0;
  let updatedVersions = 0;

  for (const row of targetRows) {
    const live = transformJsonbPath(row.data, fromSegs, toSegs, { overwrite });
    const draft = row.draftData
      ? transformJsonbPath(row.draftData, fromSegs, toSegs, { overwrite })
      : null;

    if (live.skippedExisting || draft?.skippedExisting) skippedExisting++;
    if (live.changed || draft?.changed) {
      updatedDocs++;
      if (live.changed) updatedLive++;
      if (draft?.changed) updatedDrafts++;
      if (!dryRun) {
        const nextData = live.changed ? live.result : row.data;
        const nextDraft = draft?.changed ? draft.result : row.draftData;
        await db.update(storageCollection, row.id, {
          data: nextData,
          draftData: nextDraft,
          searchText: searchTextFor(searchContainer, nextData, row.slug),
          draftSearchText: nextDraft ? searchTextFor(searchContainer, nextDraft, row.slug) : null,
        });
      }
    }

    if (options.includeVersions && !isGlobal && db.findVersions) {
      let page = 1;
      while (true) {
        const versions = await db.findVersions({
          collection: options.collection,
          documentId: row.id,
          limit: batchSize,
          page,
        });
        for (const ver of versions.docs) {
          const transformed = transformJsonbPath(ver.data, fromSegs, toSegs, { overwrite });
          if (transformed.changed) {
            updatedVersions++;
            if (!dryRun && db.updateVersionData) {
              await db.updateVersionData(options.collection, ver.id, transformed.result);
            }
          }
        }
        if (!versions.hasNextPage) break;
        page++;
      }
    }
  }

  return {
    collection: options.collection,
    global: isGlobal,
    from: options.from,
    to: options.to,
    dryRun,
    scanned: targetRows.length,
    updatedDocs,
    updatedLive,
    updatedDrafts,
    skippedExisting,
    updatedVersions,
  };
}
