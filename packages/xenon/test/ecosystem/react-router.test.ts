import { describe, expect, test } from "bun:test";
import { defineCollection, defineConfig, text } from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { detectTemplate, getTemplate } from "../../src/cli/templates";
import { createXenonReactRouter } from "../../src/react-router";

describe("xenon-cms/react-router adapter & init template (#28)", () => {
  test("routes GET/HEAD via loader and mutations via action, plus serves mounted admin SPA", async () => {
    const posts = defineCollection({
      slug: "posts",
      slugFrom: "title",
      fields: { title: text({ required: true }) },
    });
    const config = defineConfig({
      collections: [posts],
      db: memoryAdapter(),
      auth: {
        secret: "rr-adapter-test-secret-0123456789-abcdef",
        apiKeys: [{ key: "xe_rr_test", role: "admin" }],
      },
    });

    const rr = createXenonReactRouter(config);

    // Create via action (POST)
    const createRes = await rr.api.action({
      request: new Request("http://localhost/api/xenon/posts", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer xe_rr_test" },
        body: JSON.stringify({ title: "React Router Post" }),
      }),
      params: {},
      context: {},
      unstable_pattern: "/api/xenon/*",
    } as never);
    expect(createRes.status).toBe(201);

    // Read via loader (GET)
    const listRes = await rr.api.loader({
      request: new Request("http://localhost/api/xenon/posts"),
      params: {},
      context: {},
      unstable_pattern: "/api/xenon/*",
    } as never);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { docs: { title: string }[] };
    expect(list.docs[0]!.title).toBe("React Router Post");

    // Admin SPA redirects /admin -> /admin/setup before first admin exists, and /admin/setup returns HTML
    const adminRoot = await rr.admin.loader({
      request: new Request("http://localhost/admin"),
      params: {},
      context: {},
      unstable_pattern: "/admin",
    } as never);
    expect(adminRoot.status).toBe(302);
    expect(adminRoot.headers.get("location")).toBe("/admin/setup");

    const adminSetup = await rr.admin.loader({
      request: new Request("http://localhost/admin/setup"),
      params: {},
      context: {},
      unstable_pattern: "/admin/*",
    } as never);
    expect(adminSetup.status).toBe(200);
    expect(adminSetup.headers.get("content-type")).toContain("text/html");
  });

  test("CLI init template detects React Router v7 and resolves aliases", () => {
    expect(getTemplate("react-router")?.id).toBe("react-router");
    expect(getTemplate("remix")?.id).toBe("react-router");

    const detected = detectTemplate({
      cwd: "/tmp/nonexistent-rr-project",
      pkg: { dependencies: { "@react-router/dev": "^7.18.0", "react-router": "^7.18.0" } },
      pm: "bun",
      hasSrcDir: false,
      atAliasDir: null,
    });
    expect(detected.id).toBe("react-router");
  });
});
