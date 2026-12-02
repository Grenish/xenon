import {
  array,
  blocks,
  boolean,
  date,
  datetime,
  defineBlock,
  defineCollection,
  defineConfig,
  email,
  group,
  json,
  media,
  number,
  relation,
  richText,
  select,
  text,
  textarea,
  url,
} from "xenon-cms";
import type { CollectionBySlug, InferCollectionType } from "xenon-cms";
import { pgliteAdapter } from "xenon-cms/pglite";
import { postgresAdapter } from "xenon-cms/postgres";
import { LocalStorageAdapter } from "xenon-cms/storage/local";
import { redirects, search, seo } from "xenon-cms/plugins";

const mediaCollection = defineCollection({
  slug: "media",
  upload: true,
  fields: {
    alt: text({ required: true }),
    caption: textarea(),
  },
});

/** Embedded in post bodies (`richText({ blocks })`), rendered by `<RichText blocks={...} />`. */
const callout = defineBlock({
  slug: "callout",
  admin: { description: "A highlighted note inside the text" },
  fields: {
    tone: select({ options: ["info", "warning", "success"], defaultValue: "info" }),
    title: text({ required: true }),
    body: textarea({ rows: 3 }),
  },
});

const cta = defineBlock({
  slug: "cta",
  labels: { singular: "Call to action" },
  admin: { description: "A button that links somewhere" },
  fields: { label: text({ required: true }), href: url({ required: true }) },
});

/** Editors manage categories and tags in the admin; posts link to them (and can create new ones inline). */
const categories = defineCollection({
  slug: "categories",
  labels: { singular: "Category", plural: "Categories" },
  slugFrom: "title",
  drafts: false,
  admin: { useAsTitle: "title", group: "Taxonomy" },
  fields: { title: text({ required: true, maxLength: 80, localized: true }), description: textarea({ localized: true }) },
});

const tags = defineCollection({
  slug: "tags",
  slugFrom: "title",
  drafts: false,
  admin: { useAsTitle: "title", group: "Taxonomy" },
  fields: { title: text({ required: true, maxLength: 60 }) },
});

const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  versions: true,
  trash: true,
  // Rich text links to a post follow its slug.
  url: (doc) => `/posts/${doc.slug}`,
  admin: { useAsTitle: "title", autosave: true },
  fields: {
    title: text({ localized: true, required: true, maxLength: 200 }),
    excerpt: textarea({ localized: true }),
    category: relation({ relationTo: "categories", required: true, admin: { position: "sidebar" } }),
    tags: relation({ relationTo: "tags", hasMany: true, admin: { position: "sidebar" } }),
    featured: boolean({ defaultValue: false }),
    readingTime: number({ integer: true, min: 0 }),
    // A custom admin input (#27): registered as "color-picker" in app/admin/[[...segments]]/page.tsx.
    accent: text({ pattern: /^#[0-9a-f]{6}$/i, admin: { component: "color-picker", position: "sidebar", description: "Accent color for this post's page." } }),
    body: richText({ localized: true, blocks: [callout, cta] }),
    cover: media({ relationTo: "media" }),
    related: relation({ relationTo: "posts", hasMany: true }),
  },
});


const hero = defineBlock({
  slug: "hero",
  admin: { description: "Large heading with an optional call to action" },
  fields: {
    heading: text({ required: true }),
    subheading: textarea({ rows: 2 }),
    variant: select({ options: ["centered", "split"], defaultValue: "centered" }),
    image: media({ relationTo: "media", admin: { condition: { variant: { equals: "split" } } } }),
    ctaLabel: text(),
    ctaHref: url({ required: true, admin: { condition: { ctaLabel: { exists: true } } } }),
  },
});

const features = defineBlock({
  slug: "features",
  labels: { singular: "Feature grid" },
  admin: { description: "A grid of short feature cards" },
  fields: {
    title: text(),
    items: array({
      labels: { singular: "Feature" },
      maxRows: 6,
      fields: { title: text({ required: true }), description: textarea({ rows: 2 }) },
    }),
  },
});

const quote = defineBlock({
  slug: "quote",
  admin: { description: "A pull quote with attribution" },
  fields: { body: textarea({ required: true }), author: text(), dark: boolean({ admin: { display: "checkbox" } }) },
});

const pages = defineCollection({
  slug: "pages",
  slugFrom: "title",
  admin: { useAsTitle: "title" },
  fields: {
    title: text({ required: true, maxLength: 200 }),
    layout: blocks({ blocks: [hero, features, quote] }),
    seo: group({
      label: "SEO",
      admin: { position: "sidebar" },
      fields: {
        title: text({ maxLength: 60 }),
        description: textarea({ maxLength: 160, rows: 3 }),
        noIndex: boolean({ defaultValue: false }),
      },
    }),
    launchDate: date({ admin: { position: "sidebar" } }),
    publishAt: datetime({ admin: { position: "sidebar" } }),
    contact: email({ admin: { position: "sidebar" } }),
    website: url({ admin: { position: "sidebar" } }),
    meta: json({ admin: { description: "Free-form JSON for integrations" } }),
  },
});

export type Page = InferCollectionType<typeof pages>;

export type Media = InferCollectionType<typeof mediaCollection>;

const config = defineConfig({
  collections: [posts, pages, mediaCollection, categories, tags],
  localization: {
    defaultLocale: "en",
    locales: [{ code: "en", label: "English" }, { code: "fr", label: "Français" }],
  },
  // White-label branding (#27): the admin shows this name and logo instead of Xenon's.
  admin: { title: "Playground", logo: "/icon.svg" },
  // Config-transform plugins (#27): an SEO group on posts, a redirects table, and site-wide search.
  plugins: [
    seo({ collections: ["posts"], uploads: "media" }),
    redirects({ collections: ["posts"] }),
    search({ collections: { posts: {}, pages: {} } }),
  ],
  // DATABASE_URL → real Postgres; otherwise an embedded PGlite database in .xenon/ (zero setup).
  db: process.env.DATABASE_URL
    ? postgresAdapter({ connectionString: process.env.DATABASE_URL })
    : pgliteAdapter({ dataDir: ".xenon/pgdata" }),
  storage: new LocalStorageAdapter({ directory: ".xenon/uploads" }),
  auth: {
    apiKeys: process.env.XENON_API_KEY ? [{ key: process.env.XENON_API_KEY, role: "editor", name: "playground" }] : [],
  },
});

export default config;

/** A post as the Local API returns it, including the `seo` group the plugin adds. */
export type Post = InferCollectionType<CollectionBySlug<typeof config, "posts">>;
