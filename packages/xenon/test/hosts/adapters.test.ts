import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIContext } from "astro";
import { memoryAdapter } from "../../src/adapters/memory";
import { createXenonAstro } from "../../src/astro";
import { defineCollection, defineConfig, text } from "../../src/index";
import { createXenonTanStack } from "../../src/tanstack-start";

const TEST_SECRET = "host-adapter-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

function makeConfig() {
  const posts = defineCollection({
    slug: "posts",
    slugFrom: "title",
    fields: { title: text({ required: true }) },
  });
  return defineConfig({
    collections: [posts],
    db: memoryAdapter(),
    auth: {
      secret: TEST_SECRET,
      baseURL: "http://localhost:4321",
      apiKeys: [{ key: "test-key", role: "admin", name: "ci" }],
    },
  });
}

function astroContext(request: Request): APIContext {
  return { request } as unknown as APIContext;
}

describe("xenon-cms/astro", () => {
  test("shares XenonInstance across api, admin, and returned xenon handle", async () => {
    const config = makeConfig();
    const { api, admin, xenon } = createXenonAstro(config, { title: "Astro Studio" });

    const created = await xenon.create({ collection: "posts", data: { title: "From Astro Local API" } });

    const readRes = await api(astroContext(new Request(`http://localhost:4321/api/xenon/posts/${created.id}`)));
    expect(readRes.status).toBe(200);
    expect(((await readRes.json()) as { title: string }).title).toBe("From Astro Local API");

    const createViaApi = await api(
      astroContext(
        new Request("http://localhost:4321/api/xenon/posts", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer test-key",
          },
          body: JSON.stringify({ title: "From Astro REST" }),
        }),
      ),
    );
    expect(createViaApi.status).toBe(201);
    const createdViaApi = (await createViaApi.json()) as { id: string };
    const found = await xenon.findById({ collection: "posts", id: createdViaApi.id });
    expect(found?.title).toBe("From Astro REST");

    // Admin redirect (no users yet → /admin/setup), HTML shell, HEAD, and 405 on POST.
    const rootRes = await admin(astroContext(new Request("http://localhost:4321/admin")));
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/admin/setup");

    const setupRes = await admin(astroContext(new Request("http://localhost:4321/admin/setup")));
    expect(setupRes.status).toBe(200);
    expect(setupRes.headers.get("content-type")).toContain("text/html");
    expect(await setupRes.text()).toContain("<title>Astro Studio</title>");

    const headRes = await admin(astroContext(new Request("http://localhost:4321/admin/setup", { method: "HEAD" })));
    expect(headRes.status).toBe(200);

    const postAdmin = await admin(astroContext(new Request("http://localhost:4321/admin", { method: "POST" })));
    expect(postAdmin.status).toBe(405);
    expect(postAdmin.headers.get("allow")).toBe("GET, HEAD");
  });

  test("forwards apiPath and adminPath overrides cleanly", async () => {
    const config = makeConfig();
    const { api, admin } = createXenonAstro(config, {
      apiPath: "/cms-api",
      adminPath: "/studio",
      contentSecurityPolicy: false,
    });

    const list = await api(astroContext(new Request("http://localhost:4321/cms-api/posts")));
    expect(list.status).toBe(200);

    const shell = await admin(astroContext(new Request("http://localhost:4321/studio/setup")));
    expect(shell.status).toBe(200);
    expect(shell.headers.get("content-security-policy")).toBeNull();
    expect(await shell.text()).toContain('"/cms-api"');
  });
});

describe("xenon-cms/tanstack-start", () => {
  test("exposes full HTTP method maps and shares XenonInstance", async () => {
    const config = makeConfig();
    const { api, admin, xenon } = createXenonTanStack(config, { title: "TanStack Studio" });

    for (const method of ["ANY", "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      expect(typeof api[method]).toBe("function");
      expect(typeof admin[method]).toBe("function");
    }

    const created = await xenon.create({ collection: "posts", data: { title: "From TanStack Local API" } });

    const getRes = await api.GET({ request: new Request(`http://localhost:3000/api/xenon/posts/${created.id}`) });
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { title: string }).title).toBe("From TanStack Local API");

    const headApi = await api.HEAD({ request: new Request(`http://localhost:3000/api/xenon/posts/${created.id}`, { method: "HEAD" }) });
    expect(headApi.status).toBe(200);

    const patchRes = await api.PATCH({
      request: new Request(`http://localhost:3000/api/xenon/posts/${created.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-key",
        },
        body: JSON.stringify({ title: "Updated via TanStack" }),
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = await xenon.findById({ collection: "posts", id: created.id });
    expect(updated?.title).toBe("Updated via TanStack");

    const rootAdmin = await admin.GET({ request: new Request("http://localhost:3000/admin") });
    expect(rootAdmin.status).toBe(302);
    expect(rootAdmin.headers.get("location")).toBe("/admin/setup");

    const setupAdmin = await admin.GET({ request: new Request("http://localhost:3000/admin/setup") });
    expect(setupAdmin.status).toBe(200);
    expect(await setupAdmin.text()).toContain("<title>TanStack Studio</title>");

    const postAdmin = await admin.POST({ request: new Request("http://localhost:3000/admin", { method: "POST" }) });
    expect(postAdmin.status).toBe(405);
    expect(postAdmin.headers.get("allow")).toBe("GET, HEAD");
  });
});

describe("host adapter bundle isolation", () => {
  test("dist/astro.js and dist/tanstack-start.js have zero runtime framework imports", () => {
    const distDir = join(import.meta.dir, "../../dist");
    const astroDist = join(distDir, "astro.js");
    const tanstackDist = join(distDir, "tanstack-start.js");
    if (!existsSync(astroDist) || !existsSync(tanstackDist)) return;

    const astroCode = readFileSync(astroDist, "utf8");
    expect(astroCode).not.toMatch(/from\s+["']astro(?:\/|["'])/);

    const tanstackCode = readFileSync(tanstackDist, "utf8");
    expect(tanstackCode).not.toMatch(/from\s+["']@tanstack\//);
  });
});
