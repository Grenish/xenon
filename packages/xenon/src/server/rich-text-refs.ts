/**
 * Live references inside rich text (#24). Images picked from the media library store a `mediaId`,
 * internal links store a `docId`; both also keep a snapshot (`src`, `href`) taken when they were
 * inserted. On every read this module refreshes those snapshots from the live documents, so images
 * follow a replaced file and links follow a changed slug.
 *
 * It runs once per read over all returned documents (and populated ones): one query per referenced
 * collection, never one per node.
 */
import type { DatabaseAdapter, DocumentRecord } from "../adapters/types";
import type { AnyBlock, AnyCollection, Field, FieldsMap } from "../core/types";

type AnyDoc = Record<string, unknown>;
type Attrs = Record<string, unknown>;

const BATCH = 1000;
/** Media document keys copied onto an image node, besides `src` (= the file URL). */
const IMAGE_KEYS = ["width", "height", "blurDataURL", "focalX", "focalY"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isUploadCollection = (c: AnyCollection) => c.upload !== undefined && c.upload !== false;

interface Refs {
  rawLocales: boolean;
  /** Image node attrs to refresh, by media collection → id. */
  images: Map<string, Map<string, Attrs[]>>;
  /** Link mark attrs to refresh, by collection → id. */
  links: Map<string, Map<string, Attrs[]>>;
}

function add(map: Map<string, Map<string, Attrs[]>>, collection: string, id: string, attrs: Attrs) {
  let byId = map.get(collection);
  if (!byId) map.set(collection, (byId = new Map()));
  const list = byId.get(id);
  if (list) list.push(attrs);
  else byId.set(id, [attrs]);
}

export interface RichTextRefsRuntime {
  db: DatabaseAdapter;
  getCollection: (slug: string) => AnyCollection | undefined;
  /** All collections (to find the default media collection for images without `mediaCollection`). */
  collections: readonly AnyCollection[];
  toDoc: (collection: AnyCollection, record: DocumentRecord, draft: boolean) => AnyDoc;
}

/**
 * Refreshes library images and internal links in every rich text value of `docs` (in place).
 * `draft` reads link targets' working copies (for the admin and previews); otherwise their
 * published versions. Targets that no longer exist keep their snapshot.
 */
export async function resolveRichTextRefs(
  rt: RichTextRefsRuntime,
  container: { fields: FieldsMap },
  docs: readonly AnyDoc[],
  draft: boolean,
  rawLocales = false,
): Promise<void> {
  if (!docs.length || !hasRichText(container.fields, rt.getCollection, new Set())) return;
  const uploads = rt.collections.filter(isUploadCollection);
  const defaultMedia = uploads.length === 1 ? uploads[0]!.slug : null;
  const refs: Refs = { rawLocales, images: new Map(), links: new Map() };
  const seen = new Set<unknown>();
  for (const doc of docs) collectFields(container.fields, doc, refs, rt.getCollection, defaultMedia, seen);
  if (!refs.images.size && !refs.links.size) return;

  const source = draft ? "draft" : "published";
  async function load(slug: string, ids: string[]): Promise<Map<string, AnyDoc>> {
    const collection = rt.getCollection(slug);
    const out = new Map<string, AnyDoc>();
    if (!collection) return out;
    for (let i = 0; i < ids.length; i += BATCH) {
      const { docs: records } = await rt.db.find({ collection: slug, source, where: { id: { in: ids.slice(i, i + BATCH) } }, limit: 0 });
      for (const record of records) out.set(record.id, rt.toDoc(collection, record, draft));
    }
    return out;
  }

  await Promise.all([
    ...[...refs.images].map(async ([slug, byId]) => {
      const collection = rt.getCollection(slug);
      if (!collection || !isUploadCollection(collection)) return;
      const found = await load(slug, [...byId.keys()]);
      for (const [id, list] of byId) {
        const media = found.get(id);
        if (media) for (const attrs of list) refreshImage(attrs, media);
      }
    }),
    ...[...refs.links].map(async ([slug, byId]) => {
      const collection = rt.getCollection(slug);
      const url = collection?.url;
      if (!collection || typeof url !== "function") return;
      const found = await load(slug, [...byId.keys()]);
      for (const [id, list] of byId) {
        const target = found.get(id);
        if (!target) continue;
        let href: unknown;
        try {
          href = url(target);
        } catch (err) {
          console.warn(`[xenon] ${slug}.url() threw for document ${id}:`, err);
          continue;
        }
        if (typeof href === "string" && href) for (const attrs of list) attrs.href = href;
      }
    }),
  ]);
}

function refreshImage(attrs: Attrs, media: AnyDoc) {
  if (typeof media.url === "string" && media.url) attrs.src = media.url;
  for (const key of IMAGE_KEYS) {
    const value = media[key];
    if (value !== undefined) attrs[key] = value;
  }
  // The editor's own alt text wins; fall back to the media document's.
  if ((typeof attrs.alt !== "string" || !attrs.alt) && typeof media.alt === "string" && media.alt) attrs.alt = media.alt;
}

/** Whether any rich text field is reachable from `fields` (skips the walk for most collections). */
function hasRichText(fields: FieldsMap, getCollection: (slug: string) => AnyCollection | undefined, visiting: Set<FieldsMap>): boolean {
  if (visiting.has(fields)) return false;
  visiting.add(fields);
  for (const field of Object.values(fields as Record<string, Field>)) {
    switch (field.type) {
      case "richText":
        return true;
      case "group":
      case "array":
        if (hasRichText(field.fields, getCollection, visiting)) return true;
        break;
      case "blocks":
        if (field.blocks.some((b) => hasRichText(b.fields, getCollection, visiting))) return true;
        break;
      case "relation":
      case "media": {
        // Populated documents may carry rich text of their own.
        const target = getCollection(field.relationTo);
        if (target && hasRichText(target.fields, getCollection, visiting)) return true;
        break;
      }
    }
  }
  return false;
}

function collectFields(
  fields: FieldsMap,
  data: unknown,
  refs: Refs,
  getCollection: (slug: string) => AnyCollection | undefined,
  defaultMedia: string | null,
  seen: Set<unknown>,
): void {
  if (!isObject(data) || seen.has(data)) return;
  seen.add(data);
  for (const [key, field] of Object.entries(fields as Record<string, Field>)) {
    const value = data[key];
    if (value == null || (refs.rawLocales && field.localized)) continue;
    switch (field.type) {
      case "richText":
        if (isObject(value) && Array.isArray(value.content)) {
          collectNodes(value.content, field.blocks, refs, getCollection, defaultMedia, seen);
        }
        break;
      case "group":
        collectFields(field.fields, value, refs, getCollection, defaultMedia, seen);
        break;
      case "array":
        if (Array.isArray(value)) for (const row of value) collectFields(field.fields, row, refs, getCollection, defaultMedia, seen);
        break;
      case "blocks":
        if (Array.isArray(value)) {
          for (const row of value) {
            const block = isObject(row) ? field.blocks.find((b) => b.slug === row.blockType) : undefined;
            if (block) collectFields(block.fields, row, refs, getCollection, defaultMedia, seen);
          }
        }
        break;
      case "relation":
      case "media": {
        const target = getCollection(field.relationTo);
        if (!target) break;
        for (const item of Array.isArray(value) ? value : [value]) {
          if (isObject(item)) collectFields(target.fields, item, refs, getCollection, defaultMedia, seen);
        }
        break;
      }
    }
  }
}

function collectNodes(
  nodes: unknown[],
  blocks: readonly AnyBlock[] | undefined,
  refs: Refs,
  getCollection: (slug: string) => AnyCollection | undefined,
  defaultMedia: string | null,
  seen: Set<unknown>,
): void {
  for (const node of nodes) {
    if (!isObject(node)) continue;
    const attrs = isObject(node.attrs) ? node.attrs : null;
    if (node.type === "image" && attrs && typeof attrs.mediaId === "string" && attrs.mediaId) {
      const collection = typeof attrs.mediaCollection === "string" && attrs.mediaCollection ? attrs.mediaCollection : defaultMedia;
      if (collection) add(refs.images, collection, attrs.mediaId, attrs);
    } else if (node.type === "xenonBlock" && attrs && blocks) {
      // Rich text nested inside an embedded block's fields.
      const block = blocks.find((b) => b.slug === attrs.blockType);
      if (block) collectFields(block.fields, attrs.data, refs, getCollection, defaultMedia, seen);
    }
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (!isObject(mark) || mark.type !== "link" || !isObject(mark.attrs)) continue;
        const { docId, docCollection } = mark.attrs;
        if (typeof docId === "string" && docId && typeof docCollection === "string" && docCollection) {
          add(refs.links, docCollection, docId, mark.attrs);
        }
      }
    }
    if (Array.isArray(node.content)) collectNodes(node.content, blocks, refs, getCollection, defaultMedia, seen);
  }
}
