import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import type { StorageAdapter } from "../../src/adapters/types";
import { dispatchAdminActionWithHeaders } from "../../src/http/admin-action";
import { loadAdminData } from "../../src/http/admin-loader";
import { createHandler } from "../../src/http/index";
import type { AccessArgs, XenonUser } from "../../src/core/types";
import { defineCollection, defineConfig, defineGlobal, group, text } from "../../src/index";
import { createXenon } from "../../src/server/xenon";
import type { ApiKeyInfo } from "../../src/server/types";
import { applyFieldAccess, toClientCollection } from "../../src/ui/shared/client-config";

const SECRET = "access-http-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
const isAdmin = ({ user }: { user: XenonUser | null }) => user?.role === "admin";

/** In-memory storage served through `{api}/_files/*`. */
function memoryStorage(): StorageAdapter {
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    name: "memory",
    async upload({ key, body, contentType }) {
      files.set(key, { body: body instanceof Uint8Array ? body : new Uint8Array(await new Response(body as BodyInit).arrayBuffer()), contentType });
      return { key, url: `/api/xenon/_files/${key}` };
    },
    async delete(key) {
      files.delete(key);
    },
    getUrl: (key) => `/api/xenon/_files/${key}`,
    async read(key) {
      const f = files.get(key);
      return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
    },
  };
}

const posts = defineCollection({
  slug: "posts",
  fields: {
    title: text({ required: true }),
    owner: text(),
    internal: text({ access: { read: isAdmin, update: isAdmin } }),
    seo: group({ fields: { keywords: text({ access: { update: isAdmin } }) } }),
  },
  access: { update: ({ user }: AccessArgs) => (user?.role === "admin" ? true : user ? { owner: { equals: user.id } } : false) },
});
const pages = defineCollection({ slug: "pages", fields: { title: text({ required: true }) } });
const media = defineCollection({
  slug: "media",
  upload: { mimeTypes: ["text/plain"] },
  fields: { owner: text() },
  access: { read: ({ user }: AccessArgs) => (user ? { owner: { equals: user.id } } : false) },
});
const site = defineGlobal({ slug: "site", fields: { name: text() } });

function setup() {
  const config = defineConfig({
    collections: [posts, pages, media],
    globals: [site],
    db: memoryAdapter(),
    storage: memoryStorage(),
    auth: { secret: SECRET, baseURL: "http://localhost:3000", roles: { author: { label: "Author" } } },
  });
  const xenon = createXenon(config);
  const handler = createHandler(config, { xenon });
  const call = (method: string, path: string, init: { key?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    handler(
      new Request(`http://localhost:3000/api/xenon${path}`, {
        method,
        headers: {
          ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          ...init.headers,
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
    );
  return { config, xenon, call };
}

type ActionResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

function actionFor(s: ReturnType<typeof setup>, headers: Headers) {
  return <T,>(input: Parameters<typeof dispatchAdminActionWithHeaders>[1]) =>
    dispatchAdminActionWithHeaders(s.config, input, headers, { xenon: s.xenon }).then((r) => r.result as ActionResult<T>);
}

async function signIn(s: ReturnType<typeof setup>) {
  const signup = await dispatchAdminActionWithHeaders(
    s.config,
    { type: "auth.setup", name: "Ada", email: "ada@example.com", password: "password123" },
    new Headers(),
    { xenon: s.xenon, captureHeaders: true },
  );
  const cookie = (signup.headers?.getSetCookie() ?? []).map((c) => c.split(";")[0]).join("; ");
  const headers = new Headers({ cookie });
  return { headers, action: actionFor(s, headers) };
}

describe("REST with database API keys (#19)", () => {
  test("a stored key authenticates REST calls with its role and scopes; revocation is instant", async () => {
    const s = setup();
    const { key, apiKey } = await s.xenon.createApiKey({ name: "writer", role: "editor", scopes: { collections: { posts: ["read", "create"] } } });
    const created = await s.call("POST", "/posts", { key, body: { title: "Via key" } });
    expect(created.status).toBe(201);
    expect((await s.call("GET", "/posts", { key })).status).toBe(200);
    expect((await s.call("POST", "/pages", { key, body: { title: "Nope" } })).status).toBe(403);
    expect((await s.call("GET", "/globals/site", { key })).status).toBe(403);
    await s.xenon.revokeApiKey(apiKey.id);
    expect((await s.call("POST", "/posts", { key, body: { title: "After" } })).status).toBe(401);
  });

  test("responses of collections with field-level access are never publicly cached", async () => {
    const s = setup();
    await s.xenon.create({ collection: "posts", data: { title: "P", internal: "secret" } });
    await s.xenon.create({ collection: "pages", data: { title: "Pg" } });
    const list = await s.call("GET", "/posts");
    expect(list.headers.get("cache-control")).not.toContain("public");
    const body = (await list.json()) as { docs: Record<string, unknown>[] };
    expect(body.docs[0]).not.toHaveProperty("internal");
    expect((await s.call("GET", "/pages")).headers.get("cache-control") ?? "").not.toContain("no-store");
  });

  test("row-level read access on an upload collection guards its files", async () => {
    const s = setup();
    const { key: mine, apiKey } = await s.xenon.createApiKey({ name: "mine", role: "editor" });
    const { key: other } = await s.xenon.createApiKey({ name: "other", role: "editor" });
    const file = { data: new TextEncoder().encode("hello"), name: "hello.txt", type: "text/plain" };
    const doc = await s.xenon.create({ collection: "media", data: { owner: `apikey:${apiKey.id}` }, file });
    const path = new URL(String(doc.url), "http://localhost:3000").pathname.replace("/api/xenon", "");
    expect((await s.call("GET", path, { key: mine })).status).toBe(200);
    expect((await s.call("GET", path, { key: other })).status).toBe(404);
    expect((await s.call("GET", path)).status).toBe(401);
  });
});

describe("admin: API keys, roles and field access (#19)", () => {
  test("admins manage keys with a session; keys can't manage keys; the settings tab lists them", async () => {
    const s = setup();
    const { headers, action } = await signIn(s);
    const created = await action<{ key: string; apiKey: ApiKeyInfo }>({ type: "apiKeys.create", name: "Agent", role: "author", scopes: { collections: { posts: ["read"] } }, expiresAt: null });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.data.apiKey.createdBy).toEqual(expect.any(String));

    const tab = await loadAdminData({ config: s.config, xenon: s.xenon, segments: ["settings", "api-keys"], headers });
    if (tab.kind !== "settings") throw new Error(tab.kind);
    expect(tab.apiKeys?.map((k) => k.name)).toEqual(["Agent"]);
    expect(tab.shell.apiKeys).toBe(true);
    expect(tab.shell.roles?.map((r) => r.id)).toEqual(["admin", "editor", "author"]);
    expect(JSON.stringify(tab)).not.toContain(created.data.key);

    // An admin-role key is refused for key management (internal dispatch allows API keys otherwise).
    const { key: adminKey } = await s.xenon.createApiKey({ name: "root", role: "admin" });
    const viaKey = await dispatchAdminActionWithHeaders(s.config, { type: "apiKeys.list" }, new Headers({ authorization: `Bearer ${adminKey}` }), { xenon: s.xenon });
    expect(!viaKey.result.ok && viaKey.result.error.code).toBe("FORBIDDEN");

    const revoked = await action<ApiKeyInfo>({ type: "apiKeys.revoke", id: created.data.apiKey.id });
    expect(revoked.ok && revoked.data.status).toBe("revoked");
    const removed = await action({ type: "apiKeys.delete", id: created.data.apiKey.id });
    expect(removed.ok).toBe(true);
    const bad = await action({ type: "apiKeys.create", name: "x", role: "ghost" as never });
    expect(!bad.ok && bad.error.code).toBe("BAD_REQUEST");
  });

  test("users get custom roles; unknown roles are refused", async () => {
    const s = setup();
    const { action } = await signIn(s);
    const made = await action({ type: "users.create", name: "Al", email: "al@example.com", password: "password123", role: "author" });
    expect(made.ok).toBe(true);
    const list = await action<{ email: string; role: string; id: string }[]>({ type: "users.list" });
    if (!list.ok) throw new Error(list.error.message);
    const al = list.data.find((u) => u.email === "al@example.com")!;
    expect(al.role).toBe("author");
    const ghost = await action({ type: "users.setRole", userId: al.id, role: "ghost" as never });
    expect(!ghost.ok && ghost.error.code).toBe("BAD_REQUEST");
    const back = await action({ type: "users.setRole", userId: al.id, role: "editor" });
    expect(back.ok).toBe(true);
  });

  test("document payloads carry field access for the editor (hidden / read-only paths)", async () => {
    const s = setup();
    const { headers } = await signIn(s);
    const doc = await s.xenon.create({ collection: "posts", data: { title: "P", internal: "x" } });
    // Signed in as the first (admin) user: nothing is restricted.
    const asAdmin = await loadAdminData({ config: s.config, xenon: s.xenon, segments: ["collections", "posts", doc.id], headers });
    if (asAdmin.kind !== "document-edit") throw new Error(asAdmin.kind);
    expect(asAdmin.fieldAccess).toEqual({ hidden: [], readOnly: [] });
    const pagesNew = await loadAdminData({ config: s.config, xenon: s.xenon, segments: ["collections", "pages", "new"], headers });
    if (pagesNew.kind !== "document-new") throw new Error(pagesNew.kind);
    expect(pagesNew.fieldAccess).toBeUndefined();

    // An author: `internal` is hidden, `internal` and `seo.keywords` read-only.
    const action = actionFor(s, headers);
    await action({ type: "users.create", name: "Al", email: "al@example.com", password: "password123", role: "author" });
    const login = await s.xenon.handleAuthRequest(new Request("http://localhost:3000/api/xenon/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "al@example.com", password: "password123" }),
    }));
    expect(login.status).toBe(200);
    const authorHeaders = new Headers({ cookie: login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
    const asAuthor = await loadAdminData({ config: s.config, xenon: s.xenon, segments: ["collections", "posts", doc.id], headers: authorHeaders });
    if (asAuthor.kind !== "document-edit") throw new Error(asAuthor.kind);
    expect(asAuthor.fieldAccess).toEqual({ hidden: ["internal"], readOnly: ["internal", "seo.keywords"] });
    expect(asAuthor.doc.data).not.toHaveProperty("internal");

    // The client applies the paths to its field configs.
    const client = toClientCollection(posts);
    const fields = applyFieldAccess(client.fields, { hidden: ["internal"], readOnly: ["seo.keywords"] });
    expect(fields.find((f) => f.name === "internal")!.admin.hidden).toBe(true);
    expect(fields.find((f) => f.name === "seo")!.fields!.find((f) => f.name === "keywords")!.admin.readOnly).toBe(true);
    expect(applyFieldAccess(client.fields, { hidden: [], readOnly: [] })).toBe(client.fields);
  });
});

describe("scoped keys and admin-only routes (#19 × #21)", () => {
  test("an admin-role key with scopes can't reach webhooks, audit or cron; an unscoped one can", async () => {
    const s = setup();
    const { key: scoped } = await s.xenon.createApiKey({ name: "scoped", role: "admin", scopes: { collections: { posts: ["read"] } } });
    const { key: full } = await s.xenon.createApiKey({ name: "full", role: "admin" });
    expect((await s.call("GET", "/_audit", { key: scoped })).status).toBe(403);
    expect((await s.call("GET", "/_webhooks", { key: scoped })).status).toBe(403);
    expect((await s.call("POST", "/_cron/publish", { key: scoped })).status).toBe(403);
    expect((await s.call("GET", "/_audit", { key: full })).status).toBe(200);
    expect((await s.call("GET", "/_webhooks", { key: full })).status).toBe(200);
  });

  test("the audit log records API-key writes with the key as actor", async () => {
    const s = setup();
    const { key, apiKey } = await s.xenon.createApiKey({ name: "importer", role: "editor" });
    expect((await s.call("POST", "/pages", { key, body: { title: "From key" } })).status).toBe(201);
    const logs = await s.xenon.findAuditLogs({ collection: "pages" });
    expect(logs.docs[0]).toMatchObject({ action: "create", source: "api", actor: { id: `apikey:${apiKey.id}`, name: "importer", role: "editor" } });
  });
});
