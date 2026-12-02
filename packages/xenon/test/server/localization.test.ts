import { afterAll, describe, expect, test } from "bun:test";
import { array, blocks, boolean, defineBlock, defineCollection, defineConfig, defineGlobal, group, number, relation, richText, text, validateCollectionData } from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import { createHandler } from "../../src/http";
import { createXenon } from "../../src/server";

const localization = { defaultLocale: "en", locales: ["en", "fr", { code: "fr-CA", label: "Français (Canada)", fallback: "fr" }, "de"] };
const quote = defineBlock({ slug: "quote", fields: { line: text({ localized: true }) } });
const fields = {
  title: text({ localized: true, required: true }),
  featured: boolean({ localized: true }),
  rank: number({ localized: true }),
  links: array({ localized: true, fields: { label: text() } }),
  section: group({ localized: true, fields: { name: text({ required: true }), secret: text({ access: { read: () => false, update: () => false } }) } }),
  notes: array({ fields: { caption: text({ localized: true }), code: text() } }),
  layout: blocks({ blocks: [quote] }),
  related: relation({ relationTo: "articles", localized: true }),
  body: richText({ localized: true }),
  sharedBody: richText({ blocks: [quote] }),
};
const articles = defineCollection({ slug: "articles", slugFrom: "title", url: doc => "/read/" + doc.title, fields, versions: true, access: { read: () => true, update: () => true } });
const settings = defineGlobal({ slug: "settings", fields });

test("config rejects unknown or cyclic fallbacks, duplicate codes, and conflicting localized fields", () => {
  for (const locales of [["en", "EN"], [{ code: "en", fallback: "de" }], [{ code: "en", fallback: "fr" }, { code: "fr", fallback: "en" }], ["all"], []]) {
    expect(() => defineConfig({ collections: [], localization: { locales, defaultLocale: "en" } })).toThrow();
  }
  expect(() => defineConfig({ collections: [articles] })).toThrow(/localization/);
  for (const field of [group({ localized: true, fields: { x: text({ localized: true }) } }), array({ localized: true, fields: { x: text({ unique: true }) } }), number({ localized: true, index: true })]) {
    expect(() => defineConfig({ localization, collections: [{ slug: "invalid", fields: { field } }] })).toThrow();
  }
});

test("conditional required fields and public validators use the default language", () => {
  const gated = defineCollection({ slug: "gated", fields: {
    enabled: boolean({ localized: true }),
    note: text({ localized: true, required: true, admin: { condition: { enabled: { equals: true } } } }),
    detail: group({ localized: true, fields: { a: text({ required: true }), b: text({ required: true }) } }),
  } });
  const validate = (enabled: boolean, note: Record<string, string>) => validateCollectionData(gated, {
    enabled: { en: enabled }, note, detail: { en: { a: "A", b: "B" }, fr: { b: "Deux" } },
  }, { localization, mode: "create" });
  expect(validate(true, {})).toMatchObject({ success: false, issues: [{ path: ["note", "en"] }] });
  expect(validate(false, {})).toMatchObject({ success: true });
  expect(validate(true, { en: "Note" })).toMatchObject({ success: true });
});

test("collection writes see maps, field hooks see individual slots, and reads see the requested view", async () => {
  const write: unknown[] = [], read: unknown[] = [], paths: string[] = [];
  const posts = defineCollection({ slug: "posts", fields: {
    title: text({ required: true, localized: true, hooks: { beforeChange: ({ path, value }) => { paths.push(path.join(".")); return value?.trim(); } } }),
  }, hooks: {
    beforeChange: ({ data }) => { write.push(data.title); },
    afterRead: ({ doc, locale }) => { read.push([locale, doc.title]); },
  } });
  const cms = createXenon(defineConfig({ collections: [posts], db: memoryAdapter(), localization }));
  const doc = await cms.create({ collection: "posts", data: { title: " One " } });
  expect(paths).toEqual(["title.en"]);
  await cms.update({ collection: "posts", id: doc.id, locale: "fr", data: { title: " Un " } });
  await cms.findById({ collection: "posts", id: doc.id, locale: "all" });
  expect(write).toEqual([{ en: "One" }, { en: "One", fr: "Un" }]);
  expect(read).toEqual([["en", "One"], ["fr", "Un"], ["all", { en: "One", fr: "Un" }]]);
});

for (const [adapter, make] of [["memory", memoryAdapter], ["pglite", pgliteAdapter]] as const) {
  describe(adapter, () => {
    const db = make();
    const config = defineConfig({ db, localization, collections: [articles], globals: [settings], auth: { secret: "x".repeat(40) } });
    const cms = createXenon(config);
    afterAll(() => db.close?.());
    const collection = "articles" as const;
    test("default-only required fields, independent row translations, fallback, publication and restore", async () => {
      await expect(cms.create({ collection, locale: "fr", data: { title: "Seulement" } })).rejects.toMatchObject({ code: "VALIDATION" });
      const doc = await cms.create({ collection, data: { title: "Hello", section: { name: "One", secret: "keep" }, notes: [{ id: "a", caption: "First" }, { id: "b", caption: "Second" }], layout: [{ id: "q", blockType: "quote", line: "English" }] } });
      const key = { collection, id: doc.id };
      expect(doc.slug).toBe("hello");
      const original = (await cms.findVersions(key)).docs[0]!;
      await cms.update({ ...key, locale: "fr", draft: true, data: { title: "Bonjour", notes: [{ id: "b", caption: "Deux" }, { id: "a", caption: "Un" }], layout: [{ id: "q", blockType: "quote", line: "Français" }] } });
      expect((await cms.findById({ ...key, locale: "fr-CA" }))?.title).toBe("Hello");
      expect((await cms.findById({ ...key, locale: "fr-CA", draft: true }))?.title).toBe("Bonjour");
      expect((await cms.findById({ ...key, locale: "fr-CA", fallbackLocale: false, draft: true }))?.title).toBeNull();
      const all = await cms.update({ ...key, locale: "all", data: {} });
      expect(all.title).toEqual({ en: "Hello", fr: "Bonjour" });
      expect(all.notes.map(row => row.caption)).toEqual([{ en: "Second", fr: "Deux" }, { en: "First", fr: "Un" }]);
      expect(all.layout[0]!.line).toEqual({ en: "English", fr: "Français" });
      expect((await cms.findBySlug({ collection, slug: "hello", locale: "de", fallbackLocale: "fr" }))?.title).toBe("Bonjour");
      expect((await cms.findVersionById({ collection, id: original.id, locale: "all" }))?.doc.title).toEqual({ en: "Hello" });
      const restored = await cms.restoreVersion({ collection, id: original.id, locale: "all", draft: false });
      expect(restored.title).toEqual({ en: "Hello" });
    });

    test("where, sort, search and populate respect draft sources, group boundaries, legacy data and falsy values", async () => {
      const { id } = await db.create({ collection, slug: "old", status: "published", data: { title: "Legacy", section: { name: "Legacy group" } }, draftData: null });
      const other = await cms.create({ collection, data: { title: "Alpha", rank: 9, featured: true, section: { name: "Group", secret: "private" } } });
      await cms.update({ collection, id: other.id, locale: "fr", data: { title: "Zulu", rank: 0, featured: false, section: { name: "Bonjour" }, related: id } });
      const subset = { id: { in: [id, other.id] } };
      const found = await cms.find({ collection, where: subset, sort: "title", locale: "fr" });
      expect(found.docs.map(d => d.title)).toEqual(["Legacy", "Zulu"]);
      expect((await cms.find({ collection, where: subset, sort: "title", locale: "all" })).docs.map(d => d.id)).toEqual([other.id, id]);
      expect((await cms.find({ collection, where: { ...subset, title: { equals: "Alpha" } }, locale: "all" })).docs.map(d => d.id)).toEqual([other.id]);
      expect((await cms.find({ collection, locale: "fr", where: { ...subset, "section.name": { equals: "Legacy group" } } })).docs.map(d => d.id)).toEqual([id]);
      expect((await cms.find({ collection, locale: "fr", where: { rank: { equals: 0 }, featured: { equals: false } } })).docs.map(d => d.id)).toEqual([other.id]);
      expect((await cms.find({ collection, locale: "en", search: "Zulu" })).docs.map(d => d.id)).toContain(other.id);
      expect((await cms.findById({ collection, id: other.id, locale: "fr", populate: { related: true } }))?.related?.title).toBe("Legacy");
      expect((await cms.update({ collection, id, locale: "fr", data: { title: "Traduit" } })).title).toBe("Traduit");
      expect((await cms.findById({ collection, id, locale: "all" }))?.title).toEqual({ en: "Legacy", fr: "Traduit" });
      const selected = await cms.findById({ collection, id: other.id, locale: "all", select: { section: { name: true } }, populate: { related: true } });
      expect(selected).toEqual({ id: other.id, section: { en: { name: "Group" }, fr: { name: "Bonjour" } }, related: { fr: id } });
      const hidden = await cms.findById({ collection, id: other.id, locale: "all", overrideAccess: false });
      expect(hidden?.section).toEqual({ en: { name: "Group" }, fr: { name: "Bonjour" } });
      await expect(cms.find({ collection, locale: "es" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(cms.update({ collection, id, locale: "all", data: { title: { xx: "invalid" } } as never })).rejects.toMatchObject({ code: "VALIDATION" });
    });

    test("scoped rich text resolves links, preserves embedded translations and returns raw map snapshots", async () => {
      const target = await cms.create({ collection, data: { title: "Target", section: { name: "x" } } });
      await cms.update({ collection, id: target.id, locale: "fr", data: { title: "Cible" } });
      const link = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "link", marks: [{ type: "link", attrs: { href: "/snapshot", docId: target.id, docCollection: collection } }] }] }] };
      const embedded = (line: string) => ({ type: "doc" as const, content: [{ type: "xenonBlock", attrs: { id: "block-a", blockType: "quote", data: { line } } }] });
      const doc = await cms.create({ collection, data: { title: "Links", section: { name: "x" }, sharedBody: embedded("One") } });
      await cms.update({ collection, id: doc.id, locale: "fr", data: { body: link, sharedBody: embedded("Un") } });
      const local = await cms.findById({ collection, id: doc.id, locale: "fr-CA" });
      expect(local?.body?.content?.[0]?.content?.[0]?.marks?.[0]?.attrs?.href).toBe("/read/Cible");
      const raw = await cms.findById({ collection, id: doc.id, locale: "all" });
      expect(raw?.body?.fr?.content?.[0]?.content?.[0]?.marks?.[0]?.attrs?.href).toBe("/snapshot");
      expect(raw?.sharedBody?.content?.[0]?.attrs?.data).toEqual({ line: { en: "One", fr: "Un" } });
      await cms.update({ collection, id: doc.id, data: { sharedBody: link } });
      const shared = await cms.findById({ collection, id: doc.id, locale: "all" });
      expect(shared?.sharedBody?.content?.[0]?.content?.[0]?.marks?.[0]?.attrs?.href).toBe("/read/Target");
    });

    test("fallback preserves explicit empty values and all-mode writes replace only supplied maps", async () => {
      const doc = await cms.create({ collection, data: { title: "Original", featured: true, rank: 7, links: [{ label: "Main" }], section: { name: "Shared" } } });
      const key = { collection, id: doc.id };
      await cms.update({ ...key, locale: "fr", data: { title: "", featured: false, rank: 0, links: [] } });
      expect(await cms.findById({ ...key, locale: "fr-CA" })).toMatchObject({ title: "", featured: false, rank: 0, links: [] });
      const saved = await cms.update({ ...key, locale: "all", data: { title: { en: "New" } } });
      expect(saved.title).toEqual({ en: "New" });
      expect(saved.featured).toEqual({ en: true, fr: false });
      await cms.update({ ...key, locale: "fr", data: { featured: null } });
      expect(await cms.findById({ ...key, locale: "fr" })).toMatchObject({ title: "New", featured: true, rank: 0, links: [] });
      await cms.update({ ...key, locale: "all", data: { rank: { fr: 9 } } });
      expect((await cms.find({ collection, locale: "all", fallbackLocale: "fr", where: { id: { equals: doc.id }, rank: { equals: 9 } } })).docs).toHaveLength(0);
    });

    test("a stale whole-document revision cannot erase a saved translation", async () => {
      const doc = await cms.create({ collection, data: { title: "Base", section: { name: "required" } } });
      const key = { collection, id: doc.id };
      const writes = await Promise.allSettled(["fr", "de"].map(locale =>
        cms.update({ ...key, expectedUpdatedAt: doc.updatedAt, locale, data: { title: locale, section: {} } })));
      expect(writes.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(writes.find(r => r.status === "rejected")?.reason).toMatchObject({ code: "CONFLICT" });
      const stored = await cms.findById({ ...key, locale: "all" });
      expect(stored?.title.en).toBe("Base");
      expect(Object.keys(stored!.title)).toHaveLength(2);
    });

    test("globals and REST translate reads and merge updates", async () => {
      const slug = "settings" as const;
      await cms.updateGlobal({ slug, data: { title: "Settings", section: { name: "English" } } });
      await cms.updateGlobal({ slug, locale: "fr", data: { title: "Réglages" } });
      expect((await cms.getGlobal({ slug, locale: "de", fallbackLocale: false }))?.title).toBeNull();
      expect((await cms.getGlobal({ slug, locale: "all" }))?.title).toEqual({ en: "Settings", fr: "Réglages" });
      const doc = await cms.create({ collection, data: { title: "REST", section: { name: "English" } } });
      const handler = createHandler(config, { xenon: cms });
      const url = `http://localhost/api/xenon/articles/${doc.id}`;
      const write = await handler(new Request(url + "?locale=fr", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Via HTTP" }) }));
      expect(write.status).toBe(200);
      expect((await write.json()).title).toBe("Via HTTP");
      expect((await (await handler(new Request(url + "?locale=fr-CA&fallbackLocale=false"))).json()).title).toBeNull();
      expect((await (await handler(new Request(url + "?locale=all"))).json()).title).toEqual({ en: "REST", fr: "Via HTTP" });
      expect((await handler(new Request(url + "?locale=unknown"))).status).toBe(400);
    });
  });
}
