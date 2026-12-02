import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  array,
  blocks,
  boolean,
  defineBlock,
  defineCollection,
  defineConfig,
  defineGlobal,
  generateOpenApiSpec,
  group,
  json,
  media,
  number,
  relation,
  richText,
  select,
  text,
} from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { createHandler } from "../../src/http";

function buildTestConfig(openapi?: false | { public?: boolean; title?: string; version?: string }) {
  const heroBlock = defineBlock({
    slug: "hero",
    labels: { singular: "Hero" },
    fields: {
      heading: text({ required: true }),
      image: media({ relationTo: "media" }),
    },
  });

  const mediaCol = defineCollection({
    slug: "media",
    upload: { mimeTypes: ["image/png", "image/jpeg"], maxFileSize: 1024 * 1024 },
    fields: {
      alt: text({ required: true }),
    },
  });

  const authorsCol = defineCollection({
    slug: "authors",
    drafts: false,
    fields: {
      name: text({ required: true }),
    },
  });

  const postsCol = defineCollection({
    slug: "posts",
    slugFrom: "title",
    drafts: true,
    versions: { max: 10 },
    trash: true,
    fields: {
      title: text({ required: true, minLength: 2, maxLength: 160 }),
      views: number({ integer: true, min: 0 }),
      featured: boolean({ defaultValue: false }),
      category: select({ options: ["news", "guide"] }),
      author: relation({ relationTo: "authors" }),
      cover: media({ relationTo: "media" }),
      seo: group({
        fields: {
          metaTitle: text(),
          noIndex: boolean({ defaultValue: false }),
        },
      }),
      links: array({
        fields: { label: text({ required: true }), href: text({ required: true }) },
      }),
      sections: blocks({ blocks: [heroBlock] }),
      meta: json({ schema: z.object({ source: z.string() }) }),
      body: richText(),
    },
  });

  const settings = defineGlobal({
    slug: "site-settings",
    label: "Site Settings",
    fields: {
      siteName: text({ required: true }),
      logo: media({ relationTo: "media" }),
    },
  });

  return defineConfig({
    collections: [mediaCol, authorsCol, postsCol],
    globals: [settings],
    db: memoryAdapter(),
    auth: {
      secret: "openapi-test-secret-0123456789-abcdef",
      apiKeys: [{ key: "xe_openapi_test", role: "editor", name: "spec-reader" }],
    },
    ...(openapi !== undefined ? { openapi } : {}),
  });
}

function collectRefs(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out);
    return;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.$ref === "string") out.add(obj.$ref);
  for (const child of Object.values(obj)) collectRefs(child, out);
}

describe("OpenAPI 3.1 generator & /{api}/_openapi.json (#28)", () => {
  test("produces a structurally valid OpenAPI 3.1.0 spec covering every collection and global route", () => {
    const config = buildTestConfig({ title: "Acme CMS", version: "2.1.0" });
    const spec = generateOpenApiSpec(config);

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.jsonSchemaDialect).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(spec.info.title).toBe("Acme CMS");
    expect(spec.info.version).toBe("2.1.0");
    expect(spec.servers).toEqual([{ url: "/api/xenon" }]);
    expect(Object.keys(spec.components.securitySchemes)).toEqual(["bearerAuth", "cookieAuth"]);

    // Verify all expected collection & global routes exist
    const expectedPaths = [
      "/media",
      "/media/{id}",
      "/media/_presign",
      "/media/_complete",
      "/media/{id}/references",
      "/authors",
      "/authors/{id}",
      "/authors/{id}/duplicate",
      "/posts",
      "/posts/{id}",
      "/posts/{id}/unpublish",
      "/posts/{id}/restore",
      "/posts/{id}/duplicate",
      "/posts/{id}/schedule",
      "/posts/{id}/versions",
      "/posts/{id}/versions/{versionId}",
      "/posts/{id}/versions/{versionId}/restore",
      "/globals/site-settings",
      "/globals/site-settings/unpublish",
    ];
    for (const p of expectedPaths) {
      expect(spec.paths[p]).toBeDefined();
    }

    // Upload collections must not expose drafts/versions/duplicate routes
    expect(spec.paths["/media/{id}/unpublish"]).toBeUndefined();
    expect(spec.paths["/media/{id}/versions"]).toBeUndefined();
    expect(spec.paths["/authors/{id}/unpublish"]).toBeUndefined();

    // Every $ref must resolve to an entry in components.schemas
    const refs = new Set<string>();
    collectRefs(spec, refs);
    expect(refs.size).toBeGreaterThan(10);
    for (const ref of refs) {
      expect(ref.startsWith("#/components/schemas/")).toBe(true);
      const name = ref.slice("#/components/schemas/".length);
      expect(spec.components.schemas[name]).toBeDefined();
    }

    // Every operationId must be unique and every path template parameter must be declared
    const opIds = new Set<string>();
    for (const [pathKey, item] of Object.entries(spec.paths)) {
      const pathParams = [...pathKey.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
      for (const method of ["get", "post", "put", "patch", "delete"] as const) {
        const op = item[method];
        if (!op) continue;
        expect(opIds.has(op.operationId)).toBe(false);
        opIds.add(op.operationId);
        expect(Object.keys(op.responses).length).toBeGreaterThan(0);
        const declaredPathParams = (op.parameters ?? []).filter((p) => p.in === "path").map((p) => p.name);
        for (const paramName of pathParams) {
          expect(declaredPathParams).toContain(paramName);
        }
      }
    }

    // Media document schema includes #25 focal point & blurDataURL from shared core/json-schema.ts
    const mediaDoc = spec.components.schemas.MediaDocument as { properties: Record<string, unknown> };
    expect(mediaDoc.properties.focalX).toBeDefined();
    expect(mediaDoc.properties.focalY).toBeDefined();
    expect(mediaDoc.properties.blurDataURL).toBeDefined();

    // Standard Schema json() field extracts Zod object schema
    const postsDoc = spec.components.schemas.PostsDocument as { properties: Record<string, Record<string, unknown>> };
    expect(JSON.stringify(postsDoc.properties.meta)).toContain('"source"');
  });

  test("requires authentication at /{api}/_openapi.json by default", async () => {
    const config = buildTestConfig();
    const handler = createHandler(config);

    const unauth = await handler(new Request("http://localhost/api/xenon/_openapi.json"));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toContain("no-store");

    const authed = await handler(
      new Request("http://localhost/api/xenon/_openapi.json", {
        headers: { authorization: "Bearer xe_openapi_test" },
      }),
    );
    expect(authed.status).toBe(200);
    expect(authed.headers.get("cache-control")).toContain("private");
    expect(authed.headers.get("vary")).toContain("Authorization");
    const body = (await authed.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(body.openapi).toBe("3.1.0");
    expect(body.paths["/posts"]).toBeDefined();

    const head = await handler(
      new Request("http://localhost/api/xenon/_openapi.json", {
        method: "HEAD",
        headers: { authorization: "Bearer xe_openapi_test" },
      }),
    );
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  test("supports openapi: { public: true } with ETag caching and openapi: false returning 404", async () => {
    const pubHandler = createHandler(buildTestConfig({ public: true }));
    const res1 = await pubHandler(new Request("http://localhost/api/xenon/_openapi.json"));
    expect(res1.status).toBe(200);
    const etag = res1.headers.get("etag");
    expect(etag).toBeTruthy();

    const res304 = await pubHandler(
      new Request("http://localhost/api/xenon/_openapi.json", {
        headers: { "if-none-match": etag! },
      }),
    );
    expect(res304.status).toBe(304);

    const offHandler = createHandler(buildTestConfig(false));
    const disabled = await offHandler(
      new Request("http://localhost/api/xenon/_openapi.json", {
        headers: { authorization: "Bearer xe_openapi_test" },
      }),
    );
    expect(disabled.status).toBe(404);
  });
});
