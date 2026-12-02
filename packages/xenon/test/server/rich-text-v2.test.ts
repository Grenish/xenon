import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import type { DatabaseAdapter, StorageAdapter } from "../../src/adapters/types";
import { XenonConfigError } from "../../src/core/config";
import { XenonError } from "../../src/core/errors";
import type { RichTextDocument, RichTextNode } from "../../src/core/types";
import { defineBlock, defineCollection, defineConfig, defineGlobal, relation, richText, select, text } from "../../src/index";
import { createXenon } from "../../src/server/xenon";

/* Rich Text v2 (#24): embedded blocks, live library images, links that follow slugs, tables. */

function memoryStorage(): StorageAdapter {
  const files = new Map<string, Uint8Array>();
  return {
    name: "memory",
    async upload(file) {
      files.set(file.key, file.body);
      return { key: file.key, url: `/files/${file.key}` };
    },
    async read(key) {
      const body = files.get(key);
      return body ? { body, contentType: "image/png", size: body.byteLength } : null;
    },
    async delete(key) {
      files.delete(key);
    },
    getUrl(key) {
      return `/files/${key}`;
    },
  };
}

// A 2 × 3 PNG (just the header + IHDR, enough for type sniffing and image-size).
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00,
  0x00, 0x03, 0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

const callout = defineBlock({
  slug: "callout",
  fields: {
    tone: select({ options: ["info", "warning"], defaultValue: "info" }),
    title: text({ required: true }),
    body: richText(),
  },
});

const media = defineCollection({ slug: "media", upload: true, fields: { alt: text() } });

const pages = defineCollection({
  slug: "pages",
  slugFrom: "title",
  url: (doc) => `/p/${doc.slug}`,
  fields: { title: text({ required: true }) },
});

const posts = defineCollection({
  slug: "posts",
  drafts: false,
  fields: {
    title: text({ required: true }),
    body: richText({ blocks: [callout] }),
    related: relation({ relationTo: "posts" }),
  },
});

const footer = defineGlobal({ slug: "footer", fields: { note: richText() } });

const p = (...content: RichTextNode[]): RichTextNode => ({ type: "paragraph", content });
const t = (value: string, marks?: RichTextNode["marks"]): RichTextNode => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const doc = (...content: RichTextNode[]): RichTextDocument => ({ type: "doc", content });
const link = (docId: string, href = "/stale") => [{ type: "link", attrs: { href, docId, docCollection: "pages" } }];

const adapters: [string, () => DatabaseAdapter][] = [
  ["memory", () => memoryAdapter()],
  ["pglite", () => pgliteAdapter()],
];

describe("Rich Text v2 config", () => {
  const base = { db: memoryAdapter(), auth: { secret: "x".repeat(40) } };

  test("rejects field hooks and field access inside rich text blocks", () => {
    const hooked = defineBlock({ slug: "hooked", fields: { a: text({ hooks: { beforeChange: [({ value }) => value] } }) } });
    expect(() => defineConfig({ ...base, collections: [defineCollection({ slug: "a", fields: { body: richText({ blocks: [hooked] }) } })] })).toThrow(
      /field hooks aren't supported inside rich text blocks/,
    );
    const guarded = defineBlock({ slug: "guarded", fields: { a: text({ access: { read: () => false } }) } });
    expect(() => defineConfig({ ...base, collections: [defineCollection({ slug: "b", fields: { body: richText({ blocks: [guarded] }) } })] })).toThrow(
      /field access isn't supported inside rich text blocks/,
    );
  });

  test("rejects duplicate block slugs and a non-function url", () => {
    expect(() => defineConfig({ ...base, collections: [defineCollection({ slug: "a", fields: { body: richText({ blocks: [callout, callout] }) } })] })).toThrow(
      XenonConfigError,
    );
    expect(() =>
      defineConfig({ ...base, collections: [defineCollection({ slug: "a", url: "/a" as never, fields: { title: text() } })] }),
    ).toThrow(/url must be a function/);
  });
});

describe.each(adapters)("Rich Text v2 on %s", (_name, makeDb) => {
  function setup() {
    const config = defineConfig({
      collections: [media, pages, posts],
      globals: [footer],
      db: makeDb(),
      storage: memoryStorage(),
      auth: { secret: "rich-text-v2-secret-0123456789-abcdefghijklmnop", baseURL: "http://localhost:3000" },
    });
    return createXenon(config);
  }

  test("validates embedded block data, fills defaults and ids, rejects unknown blocks", async () => {
    const xenon = setup();
    const created = await xenon.create({
      collection: "posts",
      data: { title: "Blocks", body: doc(p(t("Intro")), { type: "xenonBlock", attrs: { blockType: "callout", data: { title: "Heads up" } } }) },
      overrideAccess: true,
    });
    const block = created.body!.content![1]!;
    expect(block.attrs).toMatchObject({ blockType: "callout", data: { title: "Heads up", tone: "info" } });
    expect(typeof block.attrs!.id).toBe("string");
    expect((block.attrs!.id as string).length).toBeGreaterThan(0);

    const fail = async (body: RichTextDocument) => {
      try {
        await xenon.create({ collection: "posts", data: { title: "Bad", body }, overrideAccess: true });
      } catch (err) {
        expect(err).toBeInstanceOf(XenonError);
        return (err as XenonError).issues ?? [];
      }
      throw new Error("expected a validation error");
    };
    const missing = await fail(doc({ type: "xenonBlock", attrs: { id: "b1", blockType: "callout", data: { tone: "warning" } } }));
    expect(missing.map((i) => i.path.join("."))).toContain("body.content.0.attrs.data.title");
    const unknown = await fail(doc(p(t("x")), { type: "xenonBlock", attrs: { id: "b2", blockType: "nope", data: {} } }));
    expect(unknown.map((i) => i.path.join("."))).toContain("body.content.1.attrs.blockType");
    const badValue = await fail(doc({ type: "xenonBlock", attrs: { id: "b3", blockType: "callout", data: { title: "x", tone: "loud" } } }));
    expect(badValue.map((i) => i.path.join("."))).toContain("body.content.0.attrs.data.tone");
  });

  test("library images follow their media document; missing media keeps the snapshot", async () => {
    const xenon = setup();
    const image = await xenon.create({ collection: "media", data: { alt: "A fox" }, file: { data: PNG, name: "fox.png", type: "image/png" }, overrideAccess: true });
    const post = await xenon.create({
      collection: "posts",
      data: {
        title: "Images",
        body: doc(
          { type: "image", attrs: { src: "/old.png", alt: "", mediaId: image.id, mediaCollection: "media" } },
          { type: "image", attrs: { src: "/kept.png", alt: "Gone", mediaId: "missing", mediaCollection: "media" } },
          { type: "image", attrs: { src: "https://example.com/plain.png", alt: "Plain" } },
        ),
      },
      overrideAccess: true,
    });
    const read = await xenon.findById({ collection: "posts", id: post.id, overrideAccess: true });
    const [live, missing, plain] = read!.body!.content!;
    expect(live!.attrs).toMatchObject({ src: image.url, width: 2, height: 3, alt: "A fox", mediaId: image.id });
    expect(missing!.attrs).toMatchObject({ src: "/kept.png", alt: "Gone" });
    expect(plain!.attrs).toEqual({ src: "https://example.com/plain.png", alt: "Plain" });
    // The write response is resolved too.
    expect(post.body!.content![0]!.attrs!.src).toBe(image.url);
  });

  test("internal links follow the target's slug (draft reads see the working copy)", async () => {
    const xenon = setup();
    const page = await xenon.create({ collection: "pages", data: { title: "About us" }, overrideAccess: true });
    expect(page.slug).toBe("about-us");
    const post = await xenon.create({
      collection: "posts",
      data: { title: "Links", body: doc(p(t("See "), t("about", link(page.id))), p(t("dead", link("nope", "/kept")))) },
      overrideAccess: true,
    });
    const hrefOf = (d: { body?: RichTextDocument | null } | null, i = 0) => d!.body!.content![i]!.content!.at(-1)!.marks![0]!.attrs!.href;
    expect(hrefOf(post)).toBe("/p/about-us");
    expect(hrefOf(post, 1)).toBe("/kept");

    // A draft slug change shows in draft reads only; publishing moves every link.
    await xenon.update({ collection: "pages", id: page.id, data: { title: "About" }, slug: "about", draft: true, overrideAccess: true });
    expect(hrefOf(await xenon.findById({ collection: "posts", id: post.id, overrideAccess: true }))).toBe("/p/about-us");
    expect(hrefOf(await xenon.findById({ collection: "posts", id: post.id, draft: true, overrideAccess: true }))).toBe("/p/about");
    await xenon.update({ collection: "pages", id: page.id, data: { title: "About" }, slug: "about", overrideAccess: true });
    const { docs } = await xenon.find({ collection: "posts", overrideAccess: true });
    expect(hrefOf(docs.find((d) => d.id === post.id)!)).toBe("/p/about");
  });

  test("resolves inside embedded blocks, populated documents and globals", async () => {
    const xenon = setup();
    const page = await xenon.create({ collection: "pages", data: { title: "Pricing" }, overrideAccess: true });
    const inner = await xenon.create({
      collection: "posts",
      data: {
        title: "Inner",
        body: doc({ type: "xenonBlock", attrs: { id: "c1", blockType: "callout", data: { title: "Note", body: doc(p(t("price", link(page.id)))) } } }),
      },
      overrideAccess: true,
    });
    const blockLink = (d: { body?: RichTextDocument | null }) =>
      ((d.body!.content![0]!.attrs!.data as unknown as { body: RichTextDocument }).body.content![0]!.content![0]!.marks![0]!.attrs!.href);
    expect(blockLink((await xenon.findById({ collection: "posts", id: inner.id, overrideAccess: true }))!)).toBe("/p/pricing");

    const outer = await xenon.create({ collection: "posts", data: { title: "Outer", related: inner.id }, overrideAccess: true });
    const populated = await xenon.findById({ collection: "posts", id: outer.id, populate: { related: true }, overrideAccess: true });
    expect(blockLink(populated!.related as never)).toBe("/p/pricing");

    await xenon.updateGlobal({ slug: "footer", data: { note: doc(p(t("pricing", link(page.id)))) }, overrideAccess: true });
    const global = await xenon.getGlobal({ slug: "footer", overrideAccess: true });
    expect((global as { note: RichTextDocument }).note.content![0]!.content![0]!.marks![0]!.attrs!.href).toBe("/p/pricing");
  });

  test("search finds text inside embedded blocks and tables", async () => {
    const xenon = setup();
    const table: RichTextNode = {
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p(t("zebracell"))] }] }],
    };
    const post = await xenon.create({
      collection: "posts",
      data: { title: "Searchable", body: doc(table, { type: "xenonBlock", attrs: { id: "c", blockType: "callout", data: { title: "quokkatitle" } } }) },
      overrideAccess: true,
    });
    expect((await xenon.find({ collection: "posts", search: "quokkatitle", overrideAccess: true })).docs.map((d) => d.id)).toEqual([post.id]);
    expect((await xenon.find({ collection: "posts", search: "zebracell", overrideAccess: true })).docs.map((d) => d.id)).toEqual([post.id]);
  });
});
