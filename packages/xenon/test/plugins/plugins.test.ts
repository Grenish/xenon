import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import type { DatabaseAdapter } from "../../src/adapters/types";
import { XenonConfigError } from "../../src/core/config";
import { XenonError } from "../../src/core/errors";
import { defineCollection, defineConfig, defineGlobal, definePlugin, richText, text, textarea } from "../../src/index";
import { findRedirect, normalizeRedirectPath, redirects, reindexSearch, search, searchSite, seo, seoMetadata, seoTags } from "../../src/plugins";
import { createXenon } from "../../src/server/xenon";

const SECRET = { secret: "plugins-test-secret-0123456789-abcdefghijklmnop" };
const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  url: (doc) => `/blog/${doc.slug}`,
  admin: { useAsTitle: "title" },
  fields: { title: text({ required: true }), excerpt: textarea(), body: richText() },
});
const pages = defineCollection({ slug: "pages", slugFrom: "title", url: (doc) => `/${doc.slug}`, admin: { useAsTitle: "title" }, fields: { title: text({ required: true }) } });
const media = defineCollection({ slug: "media", upload: true, fields: { alt: text() } });
const home = defineGlobal({ slug: "home", fields: { heading: text() } });

describe("plugin API", () => {
  test("plugins run in order, before validation, and their additions are validated", () => {
    const order: string[] = [];
    const tag = (name: string) => definePlugin(name, (config) => { order.push(name); return config; });
    const config = defineConfig({ collections: [posts], db: memoryAdapter(), auth: SECRET, plugins: [tag("a"), tag("b")] });
    expect(order).toEqual(["a", "b"]);
    expect("plugins" in config).toBe(false);

    const bad = definePlugin("bad", (config) => ({ ...config, collections: [...config.collections, defineCollection({ slug: "x", fields: { _secret: text() } })] }));
    expect(() => defineConfig({ collections: [posts], plugins: [bad] })).toThrow(/field names starting with "_" are reserved/);
  });

  test("clear errors for plugins that aren't called, return nothing, or add plugins", () => {
    expect(() => defineConfig({ collections: [posts], plugins: [seo as never] })).toThrow(/pass the plugin itself/);
    expect(() => defineConfig({ collections: [posts], plugins: [definePlugin("nothing", () => undefined as never)] })).toThrow(/Plugin "nothing" must return the config/);
    expect(() => defineConfig({ collections: [posts], plugins: [definePlugin("nested", (c) => ({ ...c, plugins: [] }))] })).toThrow(/plugins can't add plugins/);
    expect(() => defineConfig({ collections: [posts], plugins: "seo" as never })).toThrow(XenonConfigError);
  });
});

describe("seo()", () => {
  test("adds an seo group to collections and globals, with an image field when uploads is set", () => {
    const config = defineConfig({ collections: [posts, pages, media], globals: [home], plugins: [seo({ collections: ["posts"], globals: ["home"], uploads: "media" })] });
    const fields = config.collections.find((c) => c.slug === "posts")!.fields as Record<string, { type: string; fields?: Record<string, unknown>; admin?: { position?: string } }>;
    expect(fields.seo!.type).toBe("group");
    expect(Object.keys(fields.seo!.fields!)).toEqual(["title", "description", "canonical", "noIndex", "image"]);
    expect(fields.seo!.admin?.position).toBe("sidebar");
    expect("seo" in config.collections.find((c) => c.slug === "pages")!.fields).toBe(false);
    expect("seo" in config.globals[0]!.fields).toBe(true);
    // The input collection wasn't mutated.
    expect("seo" in posts.fields).toBe(false);
  });

  test("rejects unknown targets, a clashing field and a non-upload image collection", () => {
    expect(() => defineConfig({ collections: [posts], plugins: [seo({ collections: ["nope"] })] })).toThrow(/unknown collection "nope"/);
    expect(() => defineConfig({ collections: [posts], plugins: [seo({ collections: ["posts"], uploads: "posts" })] })).toThrow(/not an upload collection/);
    const clash = defineCollection({ slug: "c", fields: { seo: text() } });
    expect(() => defineConfig({ collections: [clash], plugins: [seo({ collections: ["c"] })] })).toThrow(/already has a field named "seo"/);
    expect(() => defineConfig({ collections: [posts], plugins: [seo()] })).toThrow(/at least one collection or global/);
  });

  test("seoMetadata and seoTags", () => {
    const doc = { title: "Hello", seo: { title: "Hello <world>", description: "Desc", noIndex: true, canonical: "/hello", image: { url: "/img.png" } } };
    const meta = seoMetadata(doc, { titleTemplate: "%s · Acme", siteName: "Acme", baseUrl: "https://acme.test" });
    expect(meta).toEqual({
      title: "Hello <world> · Acme",
      description: "Desc",
      robots: { index: false, follow: false },
      alternates: { canonical: "https://acme.test/hello" },
      openGraph: { title: "Hello <world> · Acme", description: "Desc", siteName: "Acme", images: [{ url: "https://acme.test/img.png" }] },
      twitter: { card: "summary_large_image", title: "Hello <world> · Acme", description: "Desc", images: ["https://acme.test/img.png"] },
    });
    expect(seoMetadata({ title: "Plain" }, { fallbackTitle: "Plain" })).toMatchObject({ title: "Plain", twitter: { card: "summary" } });
    const tags = seoTags(meta);
    expect(tags).toContain("<title>Hello &lt;world&gt; · Acme</title>");
    expect(tags).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(tags).toContain('<link rel="canonical" href="https://acme.test/hello">');
  });
});

describe("redirects() config", () => {
  test("normalizeRedirectPath", () => {
    expect(normalizeRedirectPath("https://x.com/Old/?a=1#h")).toBe("/Old");
    expect(normalizeRedirectPath("blog//post/")).toBe("/blog/post");
    expect(normalizeRedirectPath("/")).toBe("/");
  });

  test("document targets need url(); slug clashes are reported", () => {
    const noUrl = defineCollection({ slug: "notes", fields: { title: text() } });
    expect(() => defineConfig({ collections: [noUrl], plugins: [redirects({ collections: ["notes"] })] })).toThrow(/has no url\(doc\)/);
    const taken = defineCollection({ slug: "redirects", fields: { a: text() } });
    expect(() => defineConfig({ collections: [taken], plugins: [redirects()] })).toThrow(/already exists/);
  });
});

const adapters: [string, () => DatabaseAdapter][] = [
  ["memory", () => memoryAdapter()],
  ["pglite", () => pgliteAdapter()],
];

describe.each(adapters)("plugins on %s", (_name, makeDb) => {
  function setup() {
    const config = defineConfig({
      collections: [posts, pages, media],
      db: makeDb(),
      auth: { ...SECRET, baseURL: "http://localhost:3000" },
      plugins: [seo({ collections: ["posts"] }), redirects({ collections: ["posts"] }), search({ collections: { posts: {}, pages: { excerpt: () => "A page" } } })],
    });
    return createXenon(config);
  }

  test("seo fields store and read back through the typed Local API", async () => {
    const xenon = setup();
    const post = await xenon.create({ collection: "posts", data: { title: "SEO", seo: { title: "Better title", noIndex: true } }, overrideAccess: true });
    expect(post.seo).toMatchObject({ title: "Better title", noIndex: true });
    await expect(xenon.create({ collection: "posts", data: { title: "Long", seo: { title: "x".repeat(71) } }, overrideAccess: true })).rejects.toBeInstanceOf(XenonError);
  });

  test("redirects: normalized paths, URL and document targets, status codes", async () => {
    const xenon = setup();
    const post = await xenon.create({ collection: "posts", data: { title: "New home" }, overrideAccess: true });
    await xenon.create({ collection: "redirects", data: { from: "https://old.site/legacy/?x=1", type: "url", to: "https://example.com/next", statusCode: "302" }, overrideAccess: true });
    await xenon.create({ collection: "redirects", data: { from: "/old-post/", type: "posts", posts: post.id }, overrideAccess: true });

    expect(await findRedirect(xenon, "/legacy")).toEqual({ destination: "https://example.com/next", statusCode: 302, permanent: false });
    expect(await findRedirect(xenon, "https://mysite.test/old-post?utm=1")).toEqual({ destination: "/blog/new-home", statusCode: 301, permanent: true });
    expect(await findRedirect(xenon, "/nothing")).toBeNull();

    // A document target follows the slug.
    await xenon.update({ collection: "posts", id: post.id, data: { title: "New home" }, slug: "moved", overrideAccess: true });
    expect((await findRedirect(xenon, "/old-post"))?.destination).toBe("/blog/moved");
    // ...and an unpublished target is no redirect at all.
    await xenon.unpublish({ collection: "posts", id: post.id, overrideAccess: true });
    expect(await findRedirect(xenon, "/old-post")).toBeNull();

    // `from` is unique (after normalization), and the URL is required for URL redirects.
    await expect(xenon.create({ collection: "redirects", data: { from: "/legacy/", type: "url", to: "/x" }, overrideAccess: true })).rejects.toBeInstanceOf(XenonError);
    await expect(xenon.create({ collection: "redirects", data: { from: "/y", type: "url" }, overrideAccess: true })).rejects.toBeInstanceOf(XenonError);
  });

  test("search: published documents of every indexed collection, ranked together; drafts never indexed", async () => {
    const xenon = setup();
    const a = await xenon.create({ collection: "posts", data: { title: "Zebra crossing guide", excerpt: "Crossing roads safely" }, overrideAccess: true });
    await xenon.create({ collection: "pages", data: { title: "About zebra stripes" }, overrideAccess: true });
    const draft = await xenon.create({ collection: "posts", data: { title: "Zebra draft" }, draft: true, overrideAccess: true });

    const hits = await searchSite(xenon, "zebra");
    expect(hits.results.map((r) => [r.collection, r.title, r.url])).toEqual(
      expect.arrayContaining([["posts", "Zebra crossing guide", "/blog/zebra-crossing-guide"], ["pages", "About zebra stripes", "/about-zebra-stripes"]]),
    );
    expect(hits.results.some((r) => r.docId === draft.id)).toBe(false);
    expect(hits.results.find((r) => r.collection === "pages")?.excerpt).toBe("A page");
    expect((await searchSite(xenon, "zebra", { collections: ["pages"] })).results.map((r) => r.collection)).toEqual(["pages"]);

    // A draft save keeps the published entry; unpublish and delete remove it.
    await xenon.update({ collection: "posts", id: a.id, data: { title: "Renamed draft" }, draft: true, overrideAccess: true });
    expect((await searchSite(xenon, "crossing")).results.map((r) => r.title)).toEqual(["Zebra crossing guide"]);
    await xenon.update({ collection: "posts", id: a.id, data: { title: "Okapi facts" }, overrideAccess: true });
    // Publishing updates the one entry (its URL keeps the old slug: published slugs are frozen).
    expect((await searchSite(xenon, "okapi")).results.map((r) => [r.title, r.docId])).toEqual([["Okapi facts", a.id]]);
    expect((await xenon.find({ collection: "search", where: { docId: { equals: a.id } }, overrideAccess: true })).totalDocs).toBe(1);
    await xenon.unpublish({ collection: "posts", id: a.id, overrideAccess: true });
    expect((await searchSite(xenon, "okapi")).results).toHaveLength(0);
    await xenon.update({ collection: "posts", id: a.id, data: { title: "Okapi facts" }, overrideAccess: true });
    await xenon.delete({ collection: "posts", id: a.id, overrideAccess: true });
    expect((await searchSite(xenon, "okapi")).results).toHaveLength(0);

    // Only trusted code writes the index.
    await expect(xenon.create({ collection: "search", data: { title: "x", docCollection: "posts", docId: "1" }, overrideAccess: false })).rejects.toBeInstanceOf(XenonError);
    // Anyone may read it (it only holds published content).
    expect((await searchSite({ find: (o) => xenon.find({ ...(o as object), overrideAccess: false } as never) }, "zebra")).results.length).toBe(1);

    // reindexSearch rebuilds from the published content.
    expect(await reindexSearch(xenon, { collections: { posts: {}, pages: { excerpt: () => "A page" } } })).toBe(1);
    expect((await searchSite(xenon, "zebra")).results.map((r) => r.collection)).toEqual(["pages"]);
  });
});
