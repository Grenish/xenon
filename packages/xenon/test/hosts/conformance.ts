/**
 * Host-adapter conformance suite (#23). HTTP-level smoke run every supported host must pass:
 * admin shell + assets → first-admin setup → login → REST CRUD → upload → preview token → rich-text render.
 *
 * A host fixture mounts `createConformanceConfig()` (./fixture.ts) with the API at `apiPath` and the admin at
 * `adminPath`, then calls `runHostConformance()` inside a `bun:test` file. `fetch` can be an in-process handler or
 * the global `fetch` against a started server.
 */
import { describe, expect, test } from "bun:test";
import { renderRichTextToHtml } from "../../src/html";

export interface HostUnderTest {
  /** Shown in test names. */
  name: string;
  /** Origin the host is reachable at (also sent as `Origin` on writes). */
  origin: string;
  /** Sends a request to the host. */
  fetch: (request: Request) => Promise<Response>;
  adminPath?: string;
  apiPath?: string;
  /**
   * Optional host page that renders a post's rich text server-side (e.g. with `xenon-cms/html`).
   * When omitted, the suite renders the fetched document with `renderRichTextToHtml` itself.
   */
  postPagePath?: (slug: string) => string;
  /**
   * `"spa"` (default): the admin is `createAdminHandler` (HTML shell + hashed assets).
   * `"next"`: the admin is the Next.js `AdminPage` (RSC); shell/asset checks are skipped and route payloads are read
   * from `GET {api}/_admin/data` instead of the inlined JSON.
   */
  adminShell?: "spa" | "next";
}

// 1×1 transparent PNG.
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);

const RICH_BODY = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "text", text: "conformance", marks: [{ type: "bold" }] }] },
  ],
};

class CookieJar {
  private cookies = new Map<string, string>();
  store(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      if (eq < 0) continue;
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export function runHostConformance(host: HostUnderTest): void {
  const adminPath = host.adminPath ?? "/admin";
  const apiPath = host.apiPath ?? "/api/xenon";
  const jar = new CookieJar();
  const state: { postId?: string; postSlug?: string; mediaUrl?: string } = {};

  async function send(path: string, init: RequestInit & { json?: unknown; cookies?: boolean } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.cookies !== false) {
      const cookie = jar.header();
      if (cookie) headers.set("cookie", cookie);
    }
    const method = init.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") headers.set("origin", host.origin);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    const response = await host.fetch(new Request(new URL(path, host.origin), { method, headers, body, redirect: "manual" }));
    jar.store(response);
    return response;
  }

  function inlinedPayload(html: string): { apiPath: string; data: { kind: string; shell?: { user: unknown } } } {
    const match = /<script type="application\/json" id="xenon-admin-data">([\s\S]*?)<\/script>/.exec(html);
    expect(match).not.toBeNull();
    return JSON.parse(match![1]!);
  }

  const spa = (host.adminShell ?? "spa") === "spa";

  async function routeData(path: string): Promise<{ kind: string; shell?: { user: unknown } }> {
    if (spa) {
      const res = await send(path);
      expect(res.status).toBe(200);
      return inlinedPayload(await res.text()).data;
    }
    const res = await send(`${apiPath}/_admin/data?path=${encodeURIComponent(path)}`);
    expect(res.status).toBe(200);
    return (await res.json()) as { kind: string; shell?: { user: unknown } };
  }

  describe(`host conformance: ${host.name}`, () => {
    test.if(!spa)("Next.js admin page renders", async () => {
      const page = await send(`${adminPath}/setup`, { cookies: false });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("xenon-admin");
      expect((await routeData(adminPath)).kind).toBe("redirect");
    });

    test.if(spa)("admin shell and hashed assets", async () => {
      const root = await send(adminPath, { cookies: false });
      expect([302, 303, 307]).toContain(root.status);
      const location = root.headers.get("location")!;
      expect(location).toBe(`${adminPath}/setup`);

      const shell = await send(location, { cookies: false });
      expect(shell.status).toBe(200);
      expect(shell.headers.get("content-type")).toContain("text/html");
      expect(shell.headers.get("cache-control")).toContain("no-store");
      expect(shell.headers.get("content-security-policy")).toContain("script-src 'self'");
      const html = await shell.text();
      const payload = inlinedPayload(html);
      expect(payload.apiPath).toBe(apiPath);
      expect(payload.data.kind).toBe("auth");

      const script = /<script type="module" src="([^"]+)"/.exec(html)?.[1];
      const style = /<link rel="stylesheet" href="([^"]+)"/.exec(html)?.[1];
      expect(script).toStartWith(`${adminPath}/_xenon/`);
      expect(style).toStartWith(`${adminPath}/_xenon/`);
      const js = await send(script!, { cookies: false });
      expect(js.status).toBe(200);
      expect(js.headers.get("content-type")).toContain("javascript");
      expect(js.headers.get("cache-control")).toContain("immutable");
      expect((await js.text()).length).toBeGreaterThan(10_000);
      const head = await send(script!, { method: "HEAD", cookies: false });
      expect(head.status).toBe(200);
      expect(Number(head.headers.get("content-length"))).toBeGreaterThan(10_000);
      expect(await head.text()).toBe("");
      const etag = js.headers.get("etag")!;
      const cached = await send(script!, { cookies: false, headers: { "if-none-match": etag } });
      expect(cached.status).toBe(304);
      const css = await send(style!, { cookies: false });
      expect(css.status).toBe(200);
      const font = /url\("([^"]+\.woff2)"\)/.exec(await css.text())?.[1];
      expect(font).toBeDefined();
      const fontRes = await send(`${adminPath}/_xenon/${font}`, { cookies: false });
      expect(fontRes.status).toBe(200);
      expect(fontRes.headers.get("content-type")).toBe("font/woff2");
      expect((await send(`${adminPath}/_xenon/nope.js`, { cookies: false })).status).toBe(404);
      const post = await send(`${adminPath}/setup`, { method: "POST", cookies: false });
      expect(post.status).toBe(405);
    });

    test("first-admin setup and login", async () => {
      const foreign = await host.fetch(
        new Request(new URL(`${apiPath}/_admin/action`, host.origin), {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({ type: "auth.setup", name: "Eve", email: "eve@example.com", password: "correct-horse-battery" }),
        }),
      );
      expect(foreign.status).toBe(403);

      const setup = await send(`${apiPath}/_admin/action`, {
        method: "POST",
        json: { type: "auth.setup", name: "Ada", email: "ada@example.com", password: "correct-horse-battery" },
      });
      expect(setup.status).toBe(200);
      expect(((await setup.json()) as { ok: boolean }).ok).toBe(true);

      const logout = await send(`${apiPath}/_admin/action`, { method: "POST", json: { type: "auth.logout" } });
      expect(logout.status).toBe(200);

      const login = await send(`${apiPath}/_admin/action`, {
        method: "POST",
        json: { type: "auth.login", email: "ada@example.com", password: "correct-horse-battery" },
      });
      expect(login.status).toBe(200);
      expect(jar.header()).toContain("session_token");

      const dashboard = await routeData(adminPath);
      expect(dashboard.kind).toBe("dashboard");
      expect(dashboard.shell?.user).toMatchObject({ email: "ada@example.com" });

      const data = await send(`${apiPath}/_admin/data?path=${encodeURIComponent(`${adminPath}/collections/posts`)}`);
      expect(data.status).toBe(200);
      expect(((await data.json()) as { kind: string }).kind).toBe("collection-list");
    });

    test("REST CRUD", async () => {
      const created = await send(`${apiPath}/posts`, { method: "POST", json: { title: "Hello Hosts", body: RICH_BODY } });
      expect(created.status).toBe(201);
      const doc = (await created.json()) as { id: string; slug: string };
      state.postId = doc.id;
      state.postSlug = doc.slug;

      const read = await send(`${apiPath}/posts/${doc.id}`);
      expect(read.status).toBe(200);
      expect(((await read.json()) as { title: string }).title).toBe("Hello Hosts");

      const updated = await send(`${apiPath}/posts/${doc.id}`, { method: "PATCH", json: { title: "Hello Hosts!" } });
      expect(updated.status).toBe(200);

      const list = await send(`${apiPath}/posts`);
      expect(list.status).toBe(200);
      const { docs } = (await list.json()) as { docs: { id: string; title: string }[] };
      expect(docs.find((d) => d.id === doc.id)?.title).toBe("Hello Hosts!");

      const temp = await send(`${apiPath}/posts`, { method: "POST", json: { title: "Temporary" } });
      const tempId = ((await temp.json()) as { id: string }).id;
      const removed = await send(`${apiPath}/posts/${tempId}?permanent=true`, { method: "DELETE" });
      expect(removed.status).toBe(200);
      expect((await send(`${apiPath}/posts/${tempId}`)).status).toBe(404);
    });

    test("multipart upload and file serving", async () => {
      const form = new FormData();
      form.set("data", JSON.stringify({ alt: "Pixel" }));
      form.set("file", new File([PNG], "pixel.png", { type: "image/png" }));
      const uploaded = await send(`${apiPath}/media`, { method: "POST", body: form });
      expect(uploaded.status).toBe(201);
      const media = (await uploaded.json()) as { url: string; width?: number };
      expect(media.width).toBe(1);
      state.mediaUrl = media.url;
      const file = await send(media.url);
      expect(file.status).toBe(200);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);
    });

    test("preview token", async () => {
      const preview = await send(`${apiPath}/_preview`, { method: "POST", json: { collection: "posts", id: state.postId } });
      expect(preview.status).toBe(200);
      const session = (await preview.json()) as { token: string | null; enterUrl: string | null };
      expect(session.token).toBeString();
      const enter = await send(session.enterUrl!);
      expect(enter.status).toBe(307);
      expect(enter.headers.get("location")).toContain(`/posts/${state.postSlug}`);
      expect(enter.headers.get("set-cookie")).toContain("xenon-preview");
    });

    test("rich-text render", async () => {
      if (host.postPagePath) {
        const page = await send(host.postPagePath(state.postSlug!), { cookies: false });
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("<strong>conformance</strong>");
        return;
      }
      const read = await send(`${apiPath}/posts/${state.postId}`, { cookies: false });
      expect(read.status).toBe(200);
      const doc = (await read.json()) as { body: typeof RICH_BODY };
      expect(renderRichTextToHtml(doc.body as never)).toContain("<strong>conformance</strong>");
    });
  });
}
