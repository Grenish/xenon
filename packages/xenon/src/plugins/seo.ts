/**
 * `seo()` (#27): adds an `seo` group (title, description, image, canonical URL, no-index) to the
 * collections and globals you name, plus `seoMetadata()` to turn a document into page metadata.
 */
import { boolean, group, media, text, textarea, url } from "../core/fields";
import { definePlugin, type XenonPlugin } from "../core/plugins";
import type { FieldAdminOptions, FieldsMap, XenonConfigInput } from "../core/types";

const seoFields = {
  title: text({ maxLength: 70, admin: { description: "Shown in search results and browser tabs. Up to about 60 characters." } }),
  description: textarea({ maxLength: 160, rows: 3, admin: { description: "The snippet under the title in search results." } }),
  canonical: url({ label: "Canonical URL", admin: { description: "Only when this page's main address is somewhere else." } }),
  noIndex: boolean({ label: "Hide from search engines", defaultValue: false }),
};

const seoImage = (uploads: string) =>
  media({ relationTo: uploads, label: "Social image", admin: { description: "Shown when the page is shared. About 1200 × 630." } });

type SeoFields = typeof seoFields;
type SeoImageField = ReturnType<typeof seoImage>;

/** The `seo` group as added to a collection or global. */
export type SeoGroupField<WithImage extends boolean = boolean> = ReturnType<
  typeof group<{ label: string; admin: FieldAdminOptions; fields: WithImage extends true ? SeoFields & { image: SeoImageField } : SeoFields }>
>;

export interface SeoOptions<C extends readonly string[] = readonly string[], G extends readonly string[] = readonly string[]> {
  /** Collections that get the `seo` group. */
  collections?: C;
  /** Globals that get the `seo` group (e.g. a home page global). */
  globals?: G;
  /** Upload collection for the social image. Without it there's no image field. */
  uploads?: string;
  /**
   * Extra options for the group itself, e.g. `{ admin: { position: "main" } }`, or
   * `{ localized: true }` once localization is configured. Default: in the sidebar.
   */
  group?: Record<string, unknown>;
}

type Map<Slugs extends readonly string[], F extends FieldsMap> = { readonly [S in Slugs[number]]: F };

/** Adds the `seo` group to `collections` / `globals`. */
export function seo<const C extends readonly string[] = readonly [], const G extends readonly string[] = readonly [], const U extends string | undefined = undefined>(
  options: SeoOptions<C, G> & { uploads?: U } = {},
): XenonPlugin<{
  fields: Map<C, { seo: SeoGroupField<U extends string ? true : false> }>;
  globalFields: Map<G, { seo: SeoGroupField<U extends string ? true : false> }>;
}> {
  return definePlugin("seo", (config: XenonConfigInput) => {
    const collections = options.collections ?? [];
    const globals = options.globals ?? [];
    const fail = (message: string) => new Error(`[xenon] seo(): ${message}`);
    if (!collections.length && !globals.length) throw fail("name at least one collection or global, e.g. seo({ collections: [\"posts\"] }).");
    if (options.uploads !== undefined && !config.collections.some((c) => c.slug === options.uploads && c.upload)) {
      throw fail(`uploads "${options.uploads}" is not an upload collection.`);
    }
    const { admin: groupAdmin, ...groupRest } = (options.group ?? {}) as { admin?: FieldAdminOptions };
    const field = group({
      label: "SEO",
      ...groupRest,
      admin: { position: "sidebar", ...groupAdmin },
      fields: options.uploads ? { ...seoFields, image: seoImage(options.uploads) } : seoFields,
    });
    const add = <T extends { slug: string; fields: FieldsMap }>(items: readonly T[] | undefined, slugs: readonly string[], kind: string): T[] => {
      const list = [...(items ?? [])];
      for (const slug of slugs) {
        const index = list.findIndex((item) => item.slug === slug);
        if (index === -1) throw fail(`unknown ${kind} "${slug}".`);
        const item = list[index]!;
        if (Object.hasOwn(item.fields, "seo")) throw fail(`${kind} "${slug}" already has a field named "seo".`);
        list[index] = { ...item, fields: { ...item.fields, seo: field } };
      }
      return list;
    };
    return {
      ...config,
      collections: add(config.collections, collections, "collection"),
      ...(globals.length ? { globals: add(config.globals, globals, "global") } : {}),
    };
  }) as never;
}

/* --------------------------------------------------------------------- metadata */

export interface SeoMetadataOptions {
  /** Site name, for Open Graph and the title template. */
  siteName?: string;
  /** e.g. `"%s · Acme"`. `%s` is the page title. */
  titleTemplate?: string;
  /** Absolute origin (`https://example.com`) to turn relative image / canonical URLs into absolute ones. */
  baseUrl?: string;
  /** Used when the document has no SEO title (e.g. `doc.title`). */
  fallbackTitle?: string | null;
  /** Used when the document has no SEO description (e.g. `doc.excerpt`). */
  fallbackDescription?: string | null;
  /**
   * The social image URL. Pass it when `seo.image` was populated (`populate: { seo: { image: true } }`
   * gives `{ url }`); a plain id can't be turned into a URL here.
   */
  image?: string | null;
}

/** Page metadata in the shape Next.js `generateMetadata` returns; fine for any framework. */
export interface SeoMetadata {
  title?: string;
  description?: string;
  robots?: { index: boolean; follow: boolean };
  alternates?: { canonical: string };
  openGraph: { title?: string; description?: string; siteName?: string; images?: { url: string }[] };
  twitter: { card: "summary" | "summary_large_image"; title?: string; description?: string; images?: string[] };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function absolute(value: string | undefined, baseUrl: string | undefined): string | undefined {
  if (!value || !baseUrl || /^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return value;
  }
}

/**
 * Metadata for a document with an `seo` group: its SEO title/description, falling back to the
 * options. Use it in `generateMetadata` (Next.js) or render it with `seoTags()`.
 */
export function seoMetadata(doc: Record<string, unknown> | null | undefined, options: SeoMetadataOptions = {}): SeoMetadata {
  const seoGroup = isRecord(doc?.seo) ? doc.seo : {};
  const populatedImage = isRecord(seoGroup.image) ? str(seoGroup.image.url) : undefined;
  const baseTitle = str(seoGroup.title) ?? str(options.fallbackTitle);
  const title = baseTitle && options.titleTemplate ? options.titleTemplate.replace("%s", baseTitle) : baseTitle;
  const description = str(seoGroup.description) ?? str(options.fallbackDescription);
  const image = absolute(str(options.image) ?? populatedImage, options.baseUrl);
  const canonical = absolute(str(seoGroup.canonical), options.baseUrl);
  const meta: SeoMetadata = {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    openGraph: {
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(options.siteName ? { siteName: options.siteName } : {}),
      ...(image ? { images: [{ url: image }] } : {}),
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(image ? { images: [image] } : {}),
    },
  };
  if (seoGroup.noIndex === true) meta.robots = { index: false, follow: false };
  if (canonical) meta.alternates = { canonical };
  return meta;
}

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `<title>` and `<meta>` tags for `seoMetadata()`, for frameworks without a metadata API. */
export function seoTags(meta: SeoMetadata): string {
  const tags: string[] = [];
  const name = (key: string, value: string | undefined) => value && tags.push(`<meta name="${key}" content="${escape(value)}">`);
  const property = (key: string, value: string | undefined) => value && tags.push(`<meta property="${key}" content="${escape(value)}">`);
  if (meta.title) tags.push(`<title>${escape(meta.title)}</title>`);
  name("description", meta.description);
  if (meta.robots) name("robots", `${meta.robots.index ? "index" : "noindex"}, ${meta.robots.follow ? "follow" : "nofollow"}`);
  if (meta.alternates) tags.push(`<link rel="canonical" href="${escape(meta.alternates.canonical)}">`);
  property("og:title", meta.openGraph.title);
  property("og:description", meta.openGraph.description);
  property("og:site_name", meta.openGraph.siteName);
  for (const image of meta.openGraph.images ?? []) property("og:image", image.url);
  name("twitter:card", meta.twitter.card);
  name("twitter:title", meta.twitter.title);
  name("twitter:description", meta.twitter.description);
  for (const image of meta.twitter.images ?? []) name("twitter:image", image);
  return tags.join("\n");
}
