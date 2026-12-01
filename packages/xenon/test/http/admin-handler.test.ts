import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { createAdminHandler, type CreateAdminHandlerOptions, serializeForScript } from "../../src/http/admin-handler";
import { defineCollection, defineConfig, text } from "../../src/index";
import { createXenon } from "../../src/server/xenon";
import type { AdminAssetBundle } from "../../src/spa/constants";

function makeAssets() {
  const loads: string[] = [];
  const script = "console.log('xenon admin');".repeat(50);
  const bundle: AdminAssetBundle = {
    script: "admin-abc.js",
    style: "admin-def.css",
    files: {
      "admin-abc.js": {
        type: "text/javascript; charset=utf-8",
        etag: '"abc"',
        size: script.length,
        encoding: "text",
        load: async () => (loads.push("js"), script),
      },
      "admin-def.css": { type: "text/css; charset=utf-8", etag: '"def"', size: 9, encoding: "text", load: async () => "body{}..." },
      "font-1.woff2": { type: "font/woff2", etag: '"f1"', size: 3, encoding: "base64", load: async () => btoa("\x01\x02\x03") },
    },
  };
  let manifestLoads = 0;
  return {
    loads,
    get manifestLoads() {
      return manifestLoads;
    },
    assets: async () => (manifestLoads++, bundle),
  };
}

function makeHandler(options: Omit<CreateAdminHandlerOptions, "xenon" | "assets"> = {}) {
  const config = defineConfig({
    collections: [defineCollection({ slug: "posts", fields: { title: text() } })],
    db: memoryAdapter(),
    auth: { secret: "admin-handler-secret-0123456789-abcdefghijklmnopqrstuvwxyz", baseURL: "http://localhost:3000" },
  });
  const xenon = createXenon(config);
  const assets = makeAssets();
  const handler = createAdminHandler(config, { xenon, assets: assets.assets, ...options });
  const get = (path: string, init?: RequestInit) => handler(new Request(`http://localhost:3000${path}`, init));
  return { handler, get, assets };
}

describe("createAdminHandler (mounted Admin SPA)", () => {
  test("serializeForScript neutralizes script-breaking characters", () => {
    const out = serializeForScript({ t: "</script><script>alert(1)</script>&  " });
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain("&");
    expect(out).not.toContain(" ");
    expect(JSON.parse(out)).toEqual({ t: "</script><script>alert(1)</script>&  " });
  });

  test("redirects without loading the asset manifest", async () => {
    const { get, assets } = makeHandler();
    const res = await get("/admin");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/setup");
    expect(assets.manifestLoads).toBe(0);
  });

  test("renders the shell with escaped title, inlined payload and security headers", async () => {
    const { get } = makeHandler({ title: `"><script>x</script>`, apiPath: "/cms-api/" });
    const res = await get("/admin/setup");
    expect(res.status).toBe(200);
    expect(res.headers.get("vary")).toBe("Cookie");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await res.text();
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain('<script type="module" src="/admin/_xenon/admin-abc.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="/admin/_xenon/admin-def.css">');
    const json = /id="xenon-admin-data">([^<]*)<\/script>/.exec(html)![1]!;
    const payload = JSON.parse(json);
    expect(payload.apiPath).toBe("/cms-api");
    expect(payload.data.shell.apiPath).toBe("/cms-api");
  });

  test("unknown admin route is a 404 shell; non-GET is 405; outside the base is 404", async () => {
    const { get, handler } = makeHandler();
    expect((await get("/elsewhere")).status).toBe(404);
    const post = await handler(new Request("http://localhost:3000/admin", { method: "POST" }));
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  test("basePath '' serves host-stripped paths; assets URLs stay under config.admin.path", async () => {
    const { get } = makeHandler({ basePath: "" });
    const res = await get("/setup");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('src="/admin/_xenon/admin-abc.js"');
    expect((await get("/_xenon/admin-abc.js")).status).toBe(200);
  });

  test("assets: immutable, HEAD/304 from the manifest, body loaded once, gzip on request", async () => {
    const { get, assets } = makeHandler();
    const head = await get("/admin/_xenon/admin-abc.js", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String("console.log('xenon admin');".length * 50));
    const revalidate = await get("/admin/_xenon/admin-abc.js", { headers: { "if-none-match": '"abc"' } });
    expect(revalidate.status).toBe(304);
    expect(assets.loads).toEqual([]);

    const plain = await get("/admin/_xenon/admin-abc.js");
    expect(plain.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toContain("xenon admin");
    const zipped = await get("/admin/_xenon/admin-abc.js", { headers: { "accept-encoding": "gzip, br" } });
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("vary")).toBe("Accept-Encoding");
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await zipped.arrayBuffer())))).toContain("xenon admin");
    expect(assets.loads).toEqual(["js"]);

    const font = await get("/admin/_xenon/font-1.woff2", { headers: { "accept-encoding": "gzip" } });
    expect(font.headers.get("content-encoding")).toBeNull();
    expect([...new Uint8Array(await font.arrayBuffer())]).toEqual([1, 2, 3]);

    expect((await get("/admin/_xenon/__proto__")).status).toBe(404);
    expect((await get("/admin/_xenon/a/b")).status).toBe(404);
  });

  test("contentSecurityPolicy: false omits the header", async () => {
    const { get } = makeHandler({ contentSecurityPolicy: false });
    const res = await get("/admin/setup");
    expect(res.headers.get("content-security-policy")).toBeNull();
  });
});
