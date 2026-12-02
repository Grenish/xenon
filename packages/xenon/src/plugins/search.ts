/**
 * `search()` (#27): one site-wide search index. A `search` collection holds one row per published
 * document of the collections you name (title, excerpt, URL, text), kept in sync by hooks; queries
 * go through Xenon's built-in full-text search on that one collection, so results from every
 * collection are ranked together. Drafts never reach the index.
 */
import { defineCollection } from "../core/collection";
import { select, text, textarea } from "../core/fields";
import type { AfterChangeHookArgs, DeleteHookArgs, MaybeArray } from "../core/hooks";
import { definePlugin, type XenonPlugin } from "../core/plugins";
import type { Where } from "../adapters/types";
import type { AnyCollection, Field, XenonConfigInput } from "../core/types";
import { localesOf, type LocalizationConfig, projectLocales } from "../core/localization";
import { searchTextFor } from "../server/search";
import type { XenonInstance } from "../server/types";

type AnyDoc = Record<string, unknown>;

export interface SearchCollectionOptions {
  /** Only these top-level fields feed the index (default: every text-like field). */
  fields?: readonly string[];
  /** The result title (default: the collection's `admin.useAsTitle` field). */
  title?: (doc: AnyDoc) => string | null | undefined;
  /** The result excerpt (default: the start of the document's text). */
  excerpt?: (doc: AnyDoc) => string | null | undefined;
}

export interface SearchOptions<S extends string = "search"> {
  /** Collections to index: a list of slugs, or slugs mapped to options. */
  collections: readonly string[] | { readonly [slug: string]: SearchCollectionOptions };
  /** Index collection slug. Default `"search"`. */
  slug?: S;
  /** Admin sidebar group. Default `"Settings"`. */
  group?: string;
}

/** The index collection's shape, for types. */
function typedIndex<S extends string>(slug: S) {
  return defineCollection({
    slug,
    drafts: false,
    fields: {
      title: text({ required: true }),
      excerpt: textarea(),
      url: text(),
      docCollection: select({ required: true, options: [] as string[] }),
      docId: text({ required: true, index: true }),
      content: textarea(),
    },
  });
}

const EXCERPT_LENGTH = 200;

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function excerptOf(text: string, title: string): string {
  const body = text.startsWith(title) ? text.slice(title.length).trim() : text;
  if (body.length <= EXCERPT_LENGTH) return body;
  const cut = body.slice(0, EXCERPT_LENGTH);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), EXCERPT_LENGTH - 40)).trimEnd()}…`;
}

/**
 * The index row for one published document. With localization (#26), `doc` may hold locale maps
 * (hooks see them): the text indexes every language, while the title, excerpt and URL use the
 * default language.
 */
export function searchEntryFor(collection: AnyCollection, raw: AnyDoc, options: SearchCollectionOptions = {}, localization?: LocalizationConfig): AnyDoc {
  const fields = options.fields
    ? Object.fromEntries(Object.entries(collection.fields).filter(([key]) => options.fields!.includes(key)))
    : collection.fields;
  const loc = localesOf(localization);
  const textOf = (view: AnyDoc) => searchTextFor({ fields, upload: collection.upload }, view);
  // One text per language (without fallback, so each is only that language's own words).
  const content = loc
    ? [...new Set(loc.locales.map((l) => textOf(projectLocales(collection.fields, raw, loc, { locale: l.code, fallbackLocale: false }))).filter(Boolean))].join(" ")
    : textOf(raw);
  const doc = projectLocales(collection.fields, raw, loc, {});
  const titleKey = collection.admin?.useAsTitle;
  const title = str(options.title?.(doc)) ?? (titleKey ? str(doc[titleKey]) : undefined) ?? str(doc.slug) ?? String(doc.id);
  let url: string | null = null;
  try {
    url = str(collection.url?.(doc)) ?? null;
  } catch (err) {
    console.warn(`[xenon] search(): ${collection.slug}.url() threw for document ${String(doc.id)}:`, err);
  }
  return {
    title,
    excerpt: str(options.excerpt?.(doc)) ?? (excerptOf(content, title) || null),
    url,
    docCollection: collection.slug,
    docId: String(doc.id),
    // The title twice: title matches rank above body matches.
    content: `${title} ${title} ${content}`.trim(),
  };
}

async function findEntry(xenon: XenonInstance, slug: string, collection: string, id: string): Promise<AnyDoc | null> {
  const { docs } = await xenon.find({
    collection: slug,
    where: { and: [{ docCollection: { equals: collection } }, { docId: { equals: id } }] },
    limit: 1,
    overrideAccess: true,
  } as never);
  return (docs[0] as AnyDoc | undefined) ?? null;
}

async function upsertEntry(xenon: XenonInstance, slug: string, collection: AnyCollection, doc: AnyDoc, options: SearchCollectionOptions) {
  const data = searchEntryFor(collection, doc, options, xenon.config.localization);
  const existing = await findEntry(xenon, slug, collection.slug, String(doc.id));
  if (existing) await xenon.update({ collection: slug, id: String(existing.id), data, overrideAccess: true } as never);
  else await xenon.create({ collection: slug, data, overrideAccess: true } as never);
}

async function removeEntry(xenon: XenonInstance, slug: string, collection: string, id: string) {
  const existing = await findEntry(xenon, slug, collection, id);
  if (existing) await xenon.delete({ collection: slug, id: String(existing.id), overrideAccess: true } as never);
}

function append<T>(current: MaybeArray<T> | undefined, hook: T): T[] {
  return current === undefined ? [hook] : Array.isArray(current) ? [...current, hook] : [current as T, hook];
}

function normalizeCollections(collections: SearchOptions["collections"]): Map<string, SearchCollectionOptions> {
  return new Map(Array.isArray(collections) ? collections.map((slug) => [slug, {}]) : Object.entries(collections));
}

/** Adds the site-wide search index and keeps it in sync. */
export function search<const S extends string = "search">(
  options: SearchOptions<S>,
): XenonPlugin<{ collections: readonly [ReturnType<typeof typedIndex<S>>] }> {
  return definePlugin("search", (config: XenonConfigInput) => {
    const slug = options.slug ?? "search";
    const fail = (message: string) => new Error(`[xenon] search(): ${message}`);
    const indexed = normalizeCollections(options.collections);
    if (!indexed.size) throw fail('name at least one collection, e.g. search({ collections: ["posts"] }).');
    if (config.collections.some((c) => c.slug === slug)) throw fail(`a collection named "${slug}" already exists; pass search({ slug }).`);
    for (const name of indexed.keys()) {
      if (!config.collections.some((c) => c.slug === name)) throw fail(`unknown collection "${name}".`);
    }

    const collections = config.collections.map((collection) => {
      const own = indexed.get(collection.slug);
      if (!own) return collection;
      const afterChange = async ({ doc, draft, operation, xenon }: AfterChangeHookArgs<AnyDoc>) => {
        // A draft save leaves the published version (and so the index) as it was.
        if (operation === "unpublish") return removeEntry(xenon, slug, collection.slug, String(doc.id));
        if (draft) return;
        if (doc.status !== "published") return removeEntry(xenon, slug, collection.slug, String(doc.id));
        await upsertEntry(xenon, slug, collection, doc, own);
      };
      const afterDelete = ({ id, xenon }: DeleteHookArgs<AnyDoc>) => removeEntry(xenon, slug, collection.slug, id);
      const hooks = collection.hooks ?? {};
      return {
        ...collection,
        hooks: { ...hooks, afterChange: append(hooks.afterChange, afterChange), afterDelete: append(hooks.afterDelete, afterDelete) },
      } as AnyCollection;
    });

    const indexCollection = defineCollection({
      slug,
      labels: { singular: "Search result", plural: "Search index" },
      drafts: false,
      admin: {
        useAsTitle: "title",
        defaultColumns: ["title", "docCollection", "url", "updatedAt"],
        group: options.group ?? "Settings",
        description: "Kept in sync automatically from published content.",
      },
      // Read-only outside trusted server code: the hooks above write it with overrideAccess.
      access: { read: () => true, create: () => false, update: () => false, delete: () => false },
      fields: {
        title: text({ required: true, admin: { readOnly: true } }),
        excerpt: textarea({ admin: { readOnly: true } }),
        url: text({ label: "URL", admin: { readOnly: true } }),
        docCollection: select({
          label: "Collection",
          required: true,
          options: [...indexed.keys()].map((value) => ({ label: config.collections.find((c) => c.slug === value)?.labels?.plural ?? value, value })),
          admin: { readOnly: true },
        }),
        docId: text({ label: "Document id", required: true, index: true, admin: { readOnly: true } }),
        content: textarea({ admin: { hidden: true } }),
      } as Record<string, Field>,
    }) as unknown as AnyCollection;

    return { ...config, collections: [...collections, indexCollection] };
  }) as never;
}

/* --------------------------------------------------------------------- queries */

export interface SearchResult {
  /** Index row id. */
  id: string;
  title: string;
  excerpt: string | null;
  url: string | null;
  /** Collection of the matching document. */
  collection: string;
  /** Id of the matching document. */
  docId: string;
}

export interface SearchSiteOptions {
  /** Index collection slug. Default `"search"`. */
  slug?: string;
  /** Only results from these collections. */
  collections?: readonly string[];
  limit?: number;
  page?: number;
}

/**
 * Searches every indexed collection at once, ranked by relevance (Postgres full-text search, or the
 * memory adapter's equivalent). Reads go through access control unless you pass a trusted instance.
 */
export async function searchSite(
  // biome-ignore lint/suspicious/noExplicitAny: accepts every typed instance.
  xenon: { find(args: any): Promise<any> },
  query: string,
  options: SearchSiteOptions = {},
): Promise<{ results: SearchResult[]; totalDocs: number; page: number; hasNextPage: boolean }> {
  const q = query.trim();
  if (!q) return { results: [], totalDocs: 0, page: 1, hasNextPage: false };
  const where: Where | undefined = options.collections?.length ? { docCollection: { in: [...options.collections] } } : undefined;
  const res = (await xenon.find({
    collection: options.slug ?? "search",
    search: q,
    where,
    limit: options.limit ?? 10,
    page: options.page ?? 1,
  } as never)) as { docs: AnyDoc[]; totalDocs: number; page: number; hasNextPage: boolean };
  return {
    results: res.docs.map((d) => ({
      id: String(d.id),
      title: String(d.title ?? ""),
      excerpt: typeof d.excerpt === "string" ? d.excerpt : null,
      url: typeof d.url === "string" ? d.url : null,
      collection: String(d.docCollection),
      docId: String(d.docId),
    })),
    totalDocs: res.totalDocs,
    page: res.page,
    hasNextPage: res.hasNextPage,
  };
}

/**
 * Rebuilds the index from scratch: for existing content, or after changing the indexed fields.
 * Pass the same collections as the plugin. Returns how many documents were indexed.
 */
export async function reindexSearch(
  // biome-ignore lint/suspicious/noExplicitAny: accepts every typed instance.
  xenon: XenonInstance<any>,
  options: { collections: SearchOptions["collections"]; slug?: string; batchSize?: number },
): Promise<number> {
  const slug = options.slug ?? "search";
  const batch = options.batchSize ?? 100;
  let removed: { docs: AnyDoc[] };
  do {
    removed = (await xenon.find({ collection: slug, limit: batch, overrideAccess: true } as never)) as { docs: AnyDoc[] };
    for (const row of removed.docs) await xenon.delete({ collection: slug, id: String(row.id), overrideAccess: true } as never);
  } while (removed.docs.length);
  let count = 0;
  for (const [name, own] of normalizeCollections(options.collections)) {
    const collection = xenon.config.collections.find((c: AnyCollection) => c.slug === name);
    if (!collection) throw new Error(`[xenon] reindexSearch(): unknown collection "${name}".`);
    for (let page = 1; ; page++) {
      const localized = xenon.config.localization ? { locale: "all" } : {};
      const res = (await xenon.find({ collection: name, limit: batch, page, overrideAccess: true, ...localized } as never)) as { docs: AnyDoc[]; hasNextPage: boolean };
      for (const doc of res.docs) {
        await xenon.create({ collection: slug, data: searchEntryFor(collection as AnyCollection, doc, own, xenon.config.localization), overrideAccess: true } as never);
        count++;
      }
      if (!res.hasNextPage) break;
    }
  }
  return count;
}
