import { describe, expect, test } from "bun:test";
import legacyTerms from "../../../../apps/playground/migrations/legacy-taxonomies.json";
import { memoryAdapter } from "../../src/adapters/memory";
import { dispatchAdminAction } from "../../src/http/admin-action";
import { defineCollection, defineConfig, relation, text } from "../../src/index";
import { importXenonData } from "../../src/server/data-ops";
import { createXenon } from "../../src/server/xenon";
import { relationCreateData } from "../../src/ui/form/relation-field";
import { toClientCollection } from "../../src/ui/shared/client-config";
import type { AdminDoc } from "../../src/ui/shared/services";

const categories = defineCollection({
  slug: "categories", slugFrom: "title", drafts: false,
  fields: { title: text({ localized: true, required: true, maxLength: 20 }) },
});
const tags = defineCollection({ slug: "tags", drafts: false, fields: { title: text({ required: true }) } });
const posts = defineCollection({
  slug: "posts", versions: true,
  fields: { title: text(), category: relation({ relationTo: "categories" }), tags: relation({ relationTo: "tags", hasMany: true }) },
});
const populate = { category: { select: { title: true } }, tags: { select: { title: true } } } as const;

function setup() {
  const config = defineConfig({
    localization: { defaultLocale: "en", locales: ["en", "fr"] },
    collections: [posts, categories, tags],
    db: memoryAdapter(),
    auth: {
      secret: "local-taxonomy-tests-0123456789-abcdefghijklmnopqrstuvwxyz", baseURL: "http://localhost:3000",
      apiKeys: [{ key: "writer", role: "editor" }],
    },
  });
  const xenon = createXenon(config);
  const headers = new Headers({ authorization: "Bearer writer" });
  return { config, xenon, action: (input: Parameters<typeof dispatchAdminAction>[1]) => dispatchAdminAction(config, input, headers, { xenon }) };
}

describe("creating related documents from a title", () => {
  test("uses the default locale and only offers documents that can be filled from a title", () => {
    const localized = toClientCollection(categories, { defaultLocale: "fr" });
    expect(relationCreateData(localized, "Arts")).toEqual({ title: { fr: "Arts" } });
    expect(relationCreateData(localized, "x".repeat(21))).toBeUndefined();
    expect(relationCreateData(localized, "")).toBeUndefined();
    expect(relationCreateData(toClientCollection(tags), "Space")).toEqual({ title: "Space" });
    const complex = defineCollection({ slug: "people", fields: { name: text(), email: text({ required: true }) } });
    expect(relationCreateData(toClientCollection(complex), "Ada")).toBeUndefined();
    const uploads = defineCollection({ slug: "media", upload: true, fields: { name: text() } });
    expect(relationCreateData(toClientCollection(uploads), "Picture")).toBeUndefined();
    const field = localized.fields[0]!;
    expect(relationCreateData({ ...localized, fields: [{ ...field, admin: { readOnly: true } }] }, "Arts")).toBeUndefined();
  });

  test("creates, selects, then renames terms without rewriting the post", async () => {
    const { xenon, action } = setup();
    const data = relationCreateData(toClientCollection(categories, { defaultLocale: "en" }), "Arts")!;
    expect(await action({ type: "doc.search", collection: "categories", query: "Arts", createData: data }))
      .toMatchObject({ ok: true, data: { canCreate: true, docs: [] } });
    const saved = await action({ type: "doc.save", collection: "categories", draft: false, data });
    if (!saved.ok) throw new Error(saved.error.message);
    const category = saved.data as AdminDoc;
    expect(category).toMatchObject({ status: "published", slug: "arts", data: { title: { en: "Arts" } } });
    const tag = await xenon.create({ collection: "tags", data: { title: "New work" } });
    const post = await xenon.create({ collection: "posts", data: { title: "Opening", category: category.id, tags: [tag.id] } });
    expect(await action({ type: "doc.search", collection: "categories", ids: [category.id] }))
      .toMatchObject({ ok: true, data: { docs: [{ id: category.id, title: "Arts" }] } });
    expect(await action({ type: "doc.save", collection: "categories", id: category.id, draft: false, data: { title: { en: "Design", fr: "Création" } } }))
      .toMatchObject({ ok: true });
    await xenon.update({ collection: "tags", id: tag.id, data: { title: "Exhibitions" } });
    expect(await xenon.findById({ collection: "posts", id: post.id, locale: "fr", populate }))
      .toMatchObject({ category: { id: category.id, title: "Création" }, tags: [{ id: tag.id, title: "Exhibitions" }], updatedAt: post.updatedAt });
  });

  test("search keeps existing terms available when collection or title access prevents creation", async () => {
    const { config } = setup();
    const restricted = defineConfig({ ...config, collections: [
      { ...categories, access: { create: () => ({ title: { equals: "Allowed" } }) } },
      { ...tags, fields: { title: text({ required: true, access: { create: () => false } }) } },
    ] });
    const xenon = createXenon(restricted);
    const headers = new Headers({ authorization: "Bearer writer" });
    await xenon.create({ collection: "categories", data: { title: "Existing" } });
    const search = (collection: string, createData: Record<string, unknown>) =>
      dispatchAdminAction(restricted, { type: "doc.search", collection, createData }, headers, { xenon });
    expect(await search("categories", { title: { en: "Off limits" } })).toMatchObject({ ok: true, data: { canCreate: false, docs: [{ title: "Existing" }] } });
    expect(await search("categories", { title: { en: "Allowed" } })).toMatchObject({ ok: true, data: { canCreate: true } });
    expect(await search("tags", { title: "Tag" })).toMatchObject({ ok: true, data: { canCreate: false } });
  });

  test("the playground upgrade preserves published, draft and version references and edited labels on retry", async () => {
    const { config, xenon } = setup();
    const post = await xenon.create({ collection: "posts", data: { category: "guide", tags: ["typescript", "nextjs"] } });
    await xenon.update({ collection: "posts", id: post.id, draft: true, data: { category: "news", tags: ["cms"] } });
    expect(await importXenonData(config, legacyTerms, { mode: "skip" })).toMatchObject({ created: 6 });
    await xenon.update({ collection: "categories", id: "guide", data: { title: "Guides and tutorials" } });
    expect(await importXenonData(config, legacyTerms, { mode: "skip" })).toMatchObject({ created: 0, updated: 0, skipped: 6 });
    expect(await xenon.findById({ collection: "posts", id: post.id, populate }))
      .toMatchObject({ category: { title: "Guides and tutorials" }, tags: [{ title: "TypeScript" }, { title: "Next.js" }] });
    expect(await xenon.findById({ collection: "posts", id: post.id, draft: true, populate }))
      .toMatchObject({ category: { title: "News" }, tags: [{ title: "CMS" }] });
    const version = (await xenon.findVersions({ collection: "posts", id: post.id })).docs.find((v) => v.kind === "publish")!;
    await xenon.restoreVersion({ collection: "posts", id: version.id });
    expect(await xenon.findById({ collection: "posts", id: post.id, draft: true, populate }))
      .toMatchObject({ category: { title: "Guides and tutorials" }, tags: [{ title: "TypeScript" }, { title: "Next.js" }] });
  });
});
