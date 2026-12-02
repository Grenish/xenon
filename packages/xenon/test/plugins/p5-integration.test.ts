/* P5 integration: localization (#26) × plugins (#27) × OpenAPI / client / AI (#28). */
import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { createXenonClient, defineCollection, defineConfig, text, textarea } from "../../src/index";
import { createHandler } from "../../src/http";
import { generateOpenApiSpec } from "../../src/openapi";
import { search, searchSite, seo } from "../../src/plugins";
import { createXenon } from "../../src/server/xenon";
import { aiSourceValues } from "../../src/ui/form/locale-values";
import { toClientCollection } from "../../src/ui/shared/client-config";

const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  url: (doc) => `/blog/${doc.slug}`,
  admin: { useAsTitle: "title" },
  fields: { title: text({ required: true, localized: true }), summary: textarea({ localized: true }), code: text() },
});

function setup() {
  const config = defineConfig({
    collections: [posts],
    db: memoryAdapter(),
    localization: { defaultLocale: "en", locales: [{ code: "en", label: "English" }, { code: "fr", label: "Français" }] },
    auth: { secret: "p5-integration-secret-0123456789-abcdefghijklmno", baseURL: "http://localhost:3000", apiKeys: [{ key: "test-admin-key", role: "admin", name: "t" }] },
    plugins: [seo({ collections: ["posts"], group: { localized: true } }), search({ collections: ["posts"] })],
  });
  return { config, xenon: createXenon(config) };
}

describe("P5 integration", () => {
  test("OpenAPI advertises locale and fallbackLocale with the configured codes", () => {
    const { config } = setup();
    const spec = generateOpenApiSpec(config) as unknown as { paths: Record<string, Record<string, { parameters?: { name: string; schema: { enum?: string[] } }[] }>> };
    const list = spec.paths["/posts"]!.get!.parameters!;
    expect(list.find((p) => p.name === "locale")?.schema.enum).toEqual(["en", "fr", "all"]);
    expect(list.find((p) => p.name === "fallbackLocale")?.schema.enum).toEqual(["en", "fr", "false"]);
    const create = spec.paths["/posts"]!.post!.parameters!;
    expect(create.map((p) => p.name)).toContain("locale");
    expect(create.map((p) => p.name)).not.toContain("fallbackLocale");
    // Without localization: no locale params at all.
    const plain = generateOpenApiSpec(defineConfig({ collections: [defineCollection({ slug: "a", fields: { t: text() } })] })) as unknown as typeof spec;
    expect((plain.paths["/a"]!.get!.parameters ?? []).some((p) => p.name === "locale")).toBe(false);
  });

  test("the typed client reads and writes a language over REST", async () => {
    const { config, xenon } = setup();
    const handler = createHandler(config, { xenon });
    const urls: string[] = [];
    const client = createXenonClient<typeof config>({
      baseURL: "http://localhost:3000/api/xenon",
      apiKey: "test-admin-key",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        urls.push(request.url);
        return handler(request);
      }) as typeof fetch,
    });
    const created = await client.create({ collection: "posts", data: { title: "Hello", code: "x" } });
    await client.update({ collection: "posts", id: created.id, data: { title: "Bonjour" }, locale: "fr" });
    expect(urls.at(-1)).toContain("locale=fr");
    expect((await client.findById({ collection: "posts", id: created.id, locale: "fr" }))?.title).toBe("Bonjour");
    expect((await client.findById({ collection: "posts", id: created.id }))?.title).toBe("Hello");
    const all = await client.findById({ collection: "posts", id: created.id, locale: "all" });
    expect((all as unknown as { title: unknown }).title).toEqual({ en: "Hello", fr: "Bonjour" });
    // No French summary: fallback by default, null without it.
    await client.update({ collection: "posts", id: created.id, data: { summary: "Short" } });
    expect((await client.findById({ collection: "posts", id: created.id, locale: "fr" }))?.summary).toBe("Short");
    expect((await client.findById({ collection: "posts", id: created.id, locale: "fr", fallbackLocale: false }))?.summary ?? null).toBeNull();
  });

  test("search() indexes every language but titles results in the default one; a localized seo group works", async () => {
    const { xenon } = setup();
    const post = await xenon.create({ collection: "posts", data: { title: "Zebra guide", seo: { title: "Zebra SEO" } }, overrideAccess: true });
    await xenon.update({ collection: "posts", id: post.id, data: { title: "Guide du zèbre", seo: { title: "Zèbre SEO" } }, locale: "fr", overrideAccess: true });
    const fr = await searchSite(xenon, "zèbre");
    expect(fr.results.map((r) => [r.title, r.url])).toEqual([["Zebra guide", "/blog/zebra-guide"]]);
    expect((await searchSite(xenon, "zebra")).results).toHaveLength(1);
    expect((await xenon.findById({ collection: "posts", id: post.id, locale: "fr", overrideAccess: true }))?.seo.title).toBe("Zèbre SEO");
    expect((await xenon.findById({ collection: "posts", id: post.id, overrideAccess: true }))?.seo.title).toBe("Zebra SEO");
  });

  test("AI actions translate an untranslated field from the default language", () => {
    const fields = toClientCollection(posts).fields;
    const data = { title: { en: "Hello", fr: null }, summary: { en: "Short", fr: "Court" }, code: "x" };
    expect(aiSourceValues(fields, data, "fr", "en")).toEqual({ title: "Hello", summary: "Court", code: "x" });
    expect(aiSourceValues(fields, data, "en", "en")).toEqual({ title: "Hello", summary: "Short", code: "x" });
  });
});
