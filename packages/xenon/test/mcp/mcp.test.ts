import { describe, expect, it } from "bun:test";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
} from "@modelcontextprotocol/server";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import { z } from "zod";
import {
  array,
  blocks,
  boolean,
  date,
  datetime,
  defineBlock,
  defineCollection,
  defineConfig,
  defineGlobal,
  email,
  group,
  json,
  media,
  number,
  relation,
  richText,
  select,
  text,
  textarea,
  url,
} from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { createXenonAstro } from "../../src/astro";
import { createXenonWorker } from "../../src/cloudflare";
import { createHandler } from "../../src/http";
import { mcpServer, type McpServerOptions } from "../../src/mcp";
import { createApiHandler } from "../../src/next";
import { createXenon } from "../../src/server";
import { createXenonTanStack } from "../../src/tanstack-start";

const SECRET = "test-mcp-secret-at-least-32-characters-long";

interface RpcResponse {
  status: number;
  headers: Headers;
  json: Record<string, unknown> | null;
  raw: string;
}

/** Parse either a direct JSON body or an SSE stream (`event: message\ndata: ...`) returned by MCP Streamable HTTP. */
async function mcpRpc(
  handler: (req: Request) => Promise<Response>,
  body: unknown,
  options: {
    url?: string;
    token?: string;
    cookie?: string;
    origin?: string;
    protocolVersion?: string;
    mcpMethod?: string;
    method?: string;
  } = {},
): Promise<RpcResponse> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
  if (options.cookie !== undefined) headers.set("cookie", options.cookie);
  if (options.origin !== undefined) headers.set("origin", options.origin);
  if (options.protocolVersion !== undefined) headers.set("mcp-protocol-version", options.protocolVersion);
  if (options.mcpMethod !== undefined) headers.set("mcp-method", options.mcpMethod);

  const method = options.method ?? "POST";
  const req = new Request(options.url ?? "http://localhost:3000/api/xenon/mcp", {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req);
  const raw = await res.text();

  let parsed: Record<string, unknown> | null = null;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = raw
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length) {
      parsed = JSON.parse(dataLines[dataLines.length - 1]!) as Record<string, unknown>;
    }
  } else if (raw.trim()) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  return { status: res.status, headers: res.headers, json: parsed, raw };
}

function toolResultPayload(rpc: RpcResponse): { isError: boolean; data: unknown } {
  const result = (rpc.json?.result ?? {}) as { isError?: boolean; content?: { type: string; text: string }[] };
  const text = result.content?.[0]?.text ?? "";
  try {
    return { isError: result.isError === true, data: JSON.parse(text) };
  } catch {
    return { isError: result.isError === true, data: text };
  }
}

function buildTestConfig(mcpOptions?: McpServerOptions) {
  const isAdmin = ({ user }: { user: { role: string } | null }) => user?.role === "admin";

  const mediaCol = defineCollection({
    slug: "media",
    upload: true,
    fields: {
      alt: text({ required: true }),
      caption: textarea(),
    },
  });

  const heroBlock = defineBlock({
    slug: "hero",
    labels: { singular: "Hero" },
    admin: { description: "Top hero banner" },
    fields: {
      heading: text({ required: true }),
      secretBlockNote: text({ access: { read: isAdmin, create: isAdmin, update: isAdmin } }),
    },
  });

  const ctaBlock = defineBlock({
    slug: "cta",
    fields: {
      label: text({ required: true }),
      href: url({ required: true }),
    },
  });

  const blogPosts = defineCollection({
    slug: "blog-posts",
    labels: { singular: "Blog Post", plural: "Blog Posts" },
    slugFrom: "title",
    trash: true,
    access: {
      read: ({ user }) => {
        if (!user) return false;
        if (user.role === "admin") return true;
        return { authorTag: { equals: user.name ?? "" } };
      },
      create: ({ user }) => Boolean(user),
      update: ({ user }) => {
        if (!user) return false;
        if (user.role === "admin") return true;
        return { authorTag: { equals: user.name ?? "" } };
      },
      delete: ({ user }) => user?.role === "admin",
    },
    fields: {
      title: text({ required: true, maxLength: 160 }),
      summary: textarea({ maxLength: 500 }),
      category: select({ options: ["news", "guide", "release"], required: true }),
      tags: select({ options: ["ai", "mcp", "cms"], hasMany: true }),
      featured: boolean({ defaultValue: false }),
      views: number({ integer: true, min: 0 }),
      authorTag: text(),
      body: richText(),
      cover: media({ relationTo: "media" }),
      related: relation({ relationTo: "blog-posts", hasMany: true }),
      publishedOn: date(),
      scheduledAt: datetime(),
      contactEmail: email(),
      canonicalUrl: url({ protocols: ["https"] }),
      codePattern: text({ pattern: /^[A-Z]{2}-\d+$/ }),
      caseInsensitiveCode: text({ pattern: /^abc$/i }),
      settingsJson: json({
        schema: z.object({
          accent: z.enum(["blue", "green"]),
          priority: z.number().int().min(1).max(5).optional(),
        }),
      }),
      freeJson: json(),
      seo: group({
        fields: {
          metaTitle: text({ maxLength: 60 }),
          secretKeyword: text({ access: { read: isAdmin, create: isAdmin, update: isAdmin } }),
        },
      }),
      secretGroup: group({
        access: { read: isAdmin, create: isAdmin, update: isAdmin },
        fields: {
          internalCode: text(),
        },
      }),
      highlights: array({
        maxRows: 5,
        fields: {
          text: text({ required: true }),
        },
      }),
      layout: blocks({
        blocks: [heroBlock, ctaBlock],
      }),
      internalNotes: textarea({
        access: { read: isAdmin, create: isAdmin, update: isAdmin },
      }),
      reviewStatus: select({
        options: ["pending", "approved"],
        defaultValue: "pending",
        access: { read: () => true, create: isAdmin, update: isAdmin },
      }),
    },
  });

  const adminSecrets = defineCollection({
    slug: "admin-secrets",
    access: {
      read: isAdmin,
      create: isAdmin,
      update: isAdmin,
      delete: isAdmin,
    },
    fields: {
      label: text({ required: true }),
    },
  });

  const categories = defineCollection({
    slug: "categories",
    drafts: false,
    fields: {
      name: text({ required: true }),
    },
  });

  const siteSettings = defineGlobal({
    slug: "site-settings",
    label: "Site Settings",
    access: {
      read: ({ user }) => Boolean(user),
      update: ({ user }) => Boolean(user),
    },
    fields: {
      siteName: text({ required: true }),
      tagline: text(),
      internalFlag: boolean({ access: { read: isAdmin, update: isAdmin } }),
    },
  });

  const adminOnlyGlobal = defineGlobal({
    slug: "admin-config",
    access: {
      read: isAdmin,
      update: isAdmin,
    },
    fields: {
      maintenanceMode: boolean(),
    },
  });

  const config = defineConfig({
    collections: [blogPosts, adminSecrets, categories, mediaCol],
    globals: [siteSettings, adminOnlyGlobal],
    db: memoryAdapter(),
    auth: {
      secret: SECRET,
      baseURL: "http://localhost:3000",
      roles: {
        author: { label: "Author" },
      },
      apiKeys: [
        { key: "static-admin-key", role: "admin", name: "Static Admin" },
        {
          key: "static-scoped-key",
          role: "admin",
          name: "Scoped Static",
          scopes: {
            collections: { "blog-posts": ["read", "create"] },
            globals: { "site-settings": ["read"] },
          },
        },
      ],
    },
    mcp: mcpServer(mcpOptions),
  });

  const xenon = createXenon(config);
  const handler = createHandler(config, { xenon });
  return { config, xenon, handler };
}

describe("xenon-cms/mcp", () => {
  it("advertises locales and round-trips exact and raw translations through document tools", async () => {
    const config = defineConfig({
      collections: [defineCollection({ slug: "stories", fields: { title: text({ required: true, localized: true }) } })],
      localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
      db: memoryAdapter(), auth: { secret: SECRET, baseURL: "http://localhost:3000", apiKeys: [{ key: "localization-test-key", role: "admin" }] },
      mcp: mcpServer(),
    });
    const handler = createHandler(config);
    const options = { token: "localization-test-key", protocolVersion: "2025-06-18" };
    let id = 0;
    const rpc = (method: string, params: unknown) => mcpRpc(handler, { jsonrpc: "2.0", id: ++id, method, params }, options);
    const call = async (name: string, args: unknown) => toolResultPayload(await rpc("tools/call", { name, arguments: args }));
    const list = await rpc("tools/list", {});
    const tools = (list.json?.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }).tools;
    expect(tools.find(t => t.name === "stories_get")?.inputSchema).toMatchObject({ properties: { locale: { enum: ["en", "fr", "de", "all"] }, fallbackLocale: {} } });
    const created = await call("stories_create", { locale: "all", data: { title: { en: "One", fr: "Un" } } });
    expect(created.isError).toBe(false);
    const key = { id: (created.data as { id: string }).id, draft: true };
    expect(await call("stories_get", { ...key, locale: "fr" })).toMatchObject({ data: { title: "Un" } });
    expect(await call("stories_get", { ...key, locale: "de", fallbackLocale: false })).toMatchObject({ data: { title: null } });
  });

  describe("authentication & HTTP headers", () => {
    it("returns 401 with WWW-Authenticate and private, no-store when no key is provided", async () => {
      const { handler } = buildTestConfig();
      const res = await mcpRpc(handler, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("vary")).toBe("Authorization");
      expect(JSON.stringify(res.json)).toContain("API key");
    });

    it("refuses BetterAuth cookie sessions even when the session is valid", async () => {
      const { handler, xenon } = buildTestConfig();
      await xenon.init();
      const auth = (await xenon.getAuth()) as unknown as {
        api: {
          createUser: (args: { body: { email: string; password: string; name: string; role: string } }) => Promise<unknown>;
          signInEmail: (args: {
            body: { email: string; password: string };
            returnHeaders: true;
          }) => Promise<{ headers: Headers }>;
        };
      };
      await auth.api.createUser({
        body: { email: "admin@example.com", password: "password1234", name: "Admin", role: "admin" },
      });
      const signIn = await auth.api.signInEmail({
        body: { email: "admin@example.com", password: "password1234" },
        returnHeaders: true,
      });
      const cookie = signIn.headers
        .getSetCookie()
        .map((c: string) => c.split(";")[0])
        .join("; ");
      expect(cookie.length).toBeGreaterThan(0);

      // Confirm cookie works on normal REST endpoint
      const sessionUser = await xenon.getUser(new Headers({ cookie }));
      expect(sessionUser?.email).toBe("admin@example.com");

      // Cookie alone must be rejected on MCP
      const cookieOnly = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        },
        { cookie },
      );
      expect(cookieOnly.status).toBe(401);
      expect(cookieOnly.headers.get("www-authenticate")).toContain("Bearer");
      expect(JSON.stringify(cookieOnly.json)).toContain("Cookie sessions are not accepted");

      // Invalid bearer + valid cookie must also be rejected
      const badBearerWithCookie = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        },
        { cookie, token: "xe_invalid_token" },
      );
      expect(badBearerWithCookie.status).toBe(401);
      expect(badBearerWithCookie.headers.get("www-authenticate")).toContain('error="invalid_token"');
    });

    it("rejects revoked and expired DB API keys and accepts active DB keys regardless of Origin", async () => {
      const { handler, xenon } = buildTestConfig();
      const { key: activeKey, apiKey: activeInfo } = await xenon.createApiKey({
        name: "MCP Bot",
        role: "admin",
      });
      const { key: revokedKey, apiKey: revokedInfo } = await xenon.createApiKey({
        name: "Old Bot",
        role: "admin",
      });
      await xenon.revokeApiKey(revokedInfo.id);

      // Revoked key fails
      const revokedRes = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        },
        { token: revokedKey },
      );
      expect(revokedRes.status).toBe(401);

      // Active DB key succeeds even with an arbitrary cross-origin Origin header (no cookie CSRF check)
      const okRes = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        },
        { token: activeKey, origin: "https://untrusted-mcp-client.example" },
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("cache-control")).toBe("private, no-store");
      expect(okRes.headers.get("vary")).toBe("Authorization");
      expect((okRes.json?.result as { serverInfo?: { name: string } })?.serverInfo?.name).toBe("xenon-cms");
      expect(activeInfo.id).toBeTruthy();

      // notifications/initialized returns 202 with private, no-store
      const notifRes = await mcpRpc(
        handler,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { token: activeKey, protocolVersion: "2025-06-18" },
      );
      expect(notifRes.status).toBe(202);
      expect(notifRes.headers.get("cache-control")).toBe("private, no-store");

      // Expired DB key is rejected
      const { key: expiringKey } = await xenon.createApiKey({
        name: "Short-lived Bot",
        role: "admin",
        expiresAt: new Date(Date.now() + 25),
      });
      await new Promise((r) => setTimeout(r, 40));
      const expiredRes = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        },
        { token: expiringKey },
      );
      expect(expiredRes.status).toBe(401);

      // Stateless GET returns 405 with private, no-store when authenticated
      const getRes = await mcpRpc(handler, null, { method: "GET", token: activeKey });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("cache-control")).toBe("private, no-store");
      expect(getRes.headers.get("vary")).toBe("Authorization");
    });

    it("supports custom MCP path and rejects invalid path configuration", async () => {
      expect(() => mcpServer({ path: "auth" })).toThrow();
      expect(() => mcpServer({ path: "globals" })).toThrow();
      expect(() => mcpServer({ path: "_internal" })).toThrow();
      expect(() => mcpServer({ path: "a/b" })).toThrow();

      const { handler } = buildTestConfig({ path: "/ai-mcp/" });
      const wrongPath = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } } },
        { url: "http://localhost:3000/api/xenon/mcp", token: "static-admin-key" },
      );
      expect(wrongPath.status).toBe(404);

      const nestedWrong = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } } },
        { url: "http://localhost:3000/api/xenon/ai-mcp/extra", token: "static-admin-key" },
      );
      expect(nestedWrong.status).toBe(404);

      const rightPath = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } } },
        { url: "http://localhost:3000/api/xenon/ai-mcp", token: "static-admin-key" },
      );
      expect(rightPath.status).toBe(200);
    });
  });

  describe("tool & resource listing filtered by roles, scopes, options, and field access", () => {
    it("filters collections, globals, and operations by API key scopes", async () => {
      const { handler } = buildTestConfig({ allowPublish: true, allowDelete: true });
      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token: "static-scoped-key", protocolVersion: "2025-06-18" },
      );
      expect(listTools.status).toBe(200);
      const tools = ((listTools.json?.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
      expect(tools.sort()).toEqual([
        "blog_posts_create",
        "blog_posts_find",
        "blog_posts_get",
        "site_settings_get_global",
      ]);

      const listResources = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 2, method: "resources/list", params: {} },
        { token: "static-scoped-key", protocolVersion: "2025-06-18" },
      );
      const uris = ((listResources.json?.result as { resources: { uri: string }[] }).resources ?? []).map((r) => r.uri);
      expect(uris.sort()).toEqual([
        "xenon://schema/blog-posts",
        "xenon://schema/globals/site-settings",
      ]);
    });

    it("filters collections, globals, operations, and fields by role & field-level access", async () => {
      const { handler, xenon } = buildTestConfig({ allowPublish: true, allowDelete: true });
      const { key: authorKey } = await xenon.createApiKey({ name: "Alice", role: "author" });

      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token: authorKey, protocolVersion: "2025-06-18" },
      );
      const tools = (listTools.json?.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }).tools;
      const names = tools.map((t) => t.name);

      // admin-secrets and admin-config are completely hidden
      expect(names.some((n) => n.startsWith("admin_secrets"))).toBe(false);
      expect(names.some((n) => n.startsWith("admin_config"))).toBe(false);

      // blog-posts: author has read, create, update (and publish/unpublish via update), NOT delete
      expect(names).toContain("blog_posts_find");
      expect(names).toContain("blog_posts_get");
      expect(names).toContain("blog_posts_create");
      expect(names).toContain("blog_posts_update");
      expect(names).toContain("blog_posts_publish");
      expect(names).toContain("blog_posts_unpublish");
      expect(names).not.toContain("blog_posts_delete");

      // upload collection: no create, no publish/unpublish
      expect(names).toContain("media_find");
      expect(names).toContain("media_get");
      expect(names).toContain("media_update");
      expect(names).not.toContain("media_create");
      expect(names).not.toContain("media_publish");

      // drafts:false collection: no publish/unpublish even when allowPublish: true
      expect(names).toContain("categories_create");
      expect(names).not.toContain("categories_publish");
      expect(names).not.toContain("categories_unpublish");

      // Field-level access on create inputSchema for author
      const createTool = tools.find((t) => t.name === "blog_posts_create")!;
      const createDataProps = (createTool.inputSchema.properties as Record<string, { properties: Record<string, unknown> }>).data!.properties;
      expect(createDataProps.title).toBeDefined();
      expect(createDataProps.internalNotes).toBeUndefined();
      expect(createDataProps.reviewStatus).toBeUndefined();
      expect(createDataProps.secretGroup).toBeUndefined();
      // Nested group field denied
      const seoAnyOf = (createDataProps.seo as { anyOf: { properties?: Record<string, unknown> }[] }).anyOf[0]!;
      expect(seoAnyOf.properties?.metaTitle).toBeDefined();
      expect(seoAnyOf.properties?.secretKeyword).toBeUndefined();
      // Nested block field denied
      const layoutAnyOf = (createDataProps.layout as { anyOf: { items?: { oneOf?: { properties: Record<string, unknown> }[] } }[] }).anyOf[0]!;
      const heroSchema = layoutAnyOf.items?.oneOf?.find((b) => (b.properties.blockType as { const: string })?.const === "hero");
      expect(heroSchema?.properties.heading).toBeDefined();
      expect(heroSchema?.properties.secretBlockNote).toBeUndefined();

      // Field-level access on schema resource for author
      const readRes = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "xenon://schema/blog-posts" } },
        { token: authorKey, protocolVersion: "2025-06-18" },
      );
      const schemaText = ((readRes.json?.result as { contents: { text: string }[] }).contents[0]!).text;
      const schema = JSON.parse(schemaText) as {
        properties: Record<string, Record<string, unknown>>;
        "x-xenon": { allowedOperations: string[] };
      };
      expect(schema.properties.title).toBeDefined();
      expect(schema.properties.internalNotes).toBeUndefined();
      expect(schema.properties.secretGroup).toBeUndefined();
      // reviewStatus is readable but not writable → readOnly: true
      expect(schema.properties.reviewStatus?.readOnly).toBe(true);
      expect(schema["x-xenon"].allowedOperations).not.toContain("delete");

      // Global schema resource hides admin-only field from author
      const globalSchemaRes = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "xenon://schema/globals/site-settings" } },
        { token: authorKey, protocolVersion: "2025-06-18" },
      );
      const globalSchema = JSON.parse(
        ((globalSchemaRes.json?.result as { contents: { text: string }[] }).contents[0]!).text,
      ) as { properties: Record<string, unknown> };
      expect(globalSchema.properties.siteName).toBeDefined();
      expect(globalSchema.properties.internalFlag).toBeUndefined();

      // Admin DOES see internalNotes and secretGroup
      const adminSchemaRes = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "xenon://schema/blog-posts" } },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const adminSchema = JSON.parse(
        ((adminSchemaRes.json?.result as { contents: { text: string }[] }).contents[0]!).text,
      ) as { properties: Record<string, unknown> };
      expect(adminSchema.properties.internalNotes).toBeDefined();
      expect(adminSchema.properties.secretGroup).toBeDefined();
    });

    it("supports collections and globals allowlists in mcpServer options", async () => {
      const { handler } = buildTestConfig({ collections: ["categories"], globals: [] });
      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const names = ((listTools.json?.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
      expect(names.sort()).toEqual([
        "categories_create",
        "categories_find",
        "categories_get",
        "categories_update",
      ]);
    });
  });

  describe("drafts-only default & opt-in publish/unpublish/delete", () => {
    it("defaults to drafts only and hides publish/unpublish/delete tools", async () => {
      const { handler, xenon } = buildTestConfig();

      // Initialize instructions explain drafts-by-default
      const init = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1.0" } },
        },
        { token: "static-admin-key" },
      );
      expect(init.status).toBe(200);
      expect((init.json?.result as { instructions?: string }).instructions).toContain("drafts only");

      // tools/list omits publish/unpublish/delete
      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const names = ((listTools.json?.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
      expect(names.some((n) => n.endsWith("_publish") || n.endsWith("_unpublish") || n.endsWith("_delete"))).toBe(false);
      expect(names.some((n) => n.endsWith("_publish_global") || n.endsWith("_unpublish_global"))).toBe(false);

      // Partial draft create succeeds even without required `category`
      const createdRpc = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "blog_posts_create",
            arguments: { data: { title: "AI Draft Post", authorTag: "Bot" } },
          },
        },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const created = toolResultPayload(createdRpc);
      expect(created.isError).toBe(false);
      const doc = created.data as { id: string; slug: string; status: string; title: string };
      expect(doc.status).toBe("draft");
      expect(doc.title).toBe("AI Draft Post");

      // Published find does not see the draft; draft find does
      const liveFind = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "blog_posts_find", arguments: {} } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect((liveFind.data as { totalDocs: number }).totalDocs).toBe(0);

      const draftFind = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "blog_posts_find", arguments: { draft: true, search: "AI Draft" } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect((draftFind.data as { totalDocs: number }).totalDocs).toBe(1);

      // Publish via Local API, then update via MCP → live version must stay untouched!
      await xenon.update({
        collection: "blog-posts",
        id: doc.id,
        data: { category: "guide" },
        draft: false,
      });
      const updatedRpc = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "blog_posts_update",
            arguments: { id: doc.id, data: { title: "AI Revised Title" } },
          },
        },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      expect(toolResultPayload(updatedRpc).isError).toBe(false);

      const liveGet = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "blog_posts_get", arguments: { id: doc.id } } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect((liveGet.data as { title: string }).title).toBe("AI Draft Post");

      const draftGet = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 8,
            method: "tools/call",
            params: { name: "blog_posts_get", arguments: { id: doc.id, draft: true } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect((draftGet.data as { title: string }).title).toBe("AI Revised Title");

      // Global update saves draft only
      const globalUpdate = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "site_settings_update_global", arguments: { data: { siteName: "Draft Site" } } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(globalUpdate.isError).toBe(false);
      expect((globalUpdate.data as { status: string }).status).toBe("draft");

      const liveGlobal = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "site_settings_get_global", arguments: {} } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(liveGlobal.data).toBeNull();

      const draftGlobal = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 11,
            method: "tools/call",
            params: { name: "site_settings_get_global", arguments: { draft: true } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect((draftGlobal.data as { siteName: string }).siteName).toBe("Draft Site");

      // Audit log recorded MCP calls with source: "api" and API key actor
      const logs = await xenon.findAuditLogs({ limit: 10 });
      expect(logs.docs.some((l) => l.source === "api" && l.actor?.id === "apikey:Static Admin")).toBe(true);
    });

    it("supports opt-in publish, unpublish, and delete with full validation and annotations", async () => {
      const { handler } = buildTestConfig({ allowPublish: true, allowDelete: true });

      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const tools = (listTools.json?.result as { tools: { name: string; annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean } }[] }).tools;
      const deleteTool = tools.find((t) => t.name === "blog_posts_delete")!;
      expect(deleteTool.annotations?.destructiveHint).toBe(true);
      expect(tools.find((t) => t.name === "blog_posts_find")?.annotations?.readOnlyHint).toBe(true);

      // Create incomplete draft (missing required `category`)
      const created = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "blog_posts_create", arguments: { data: { title: "Publish Test" } } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      ).data as { id: string };

      // Publishing incomplete draft returns structured validation error
      const failPub = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "blog_posts_publish", arguments: { id: created.id } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(failPub.isError).toBe(true);
      expect((failPub.data as { error: string }).error).toBe("VALIDATION");

      // Complete required field, then publish
      await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "blog_posts_update", arguments: { id: created.id, data: { category: "release" } } },
        },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const pub = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "blog_posts_publish", arguments: { id: created.id } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(pub.isError).toBe(false);
      expect((pub.data as { status: string }).status).toBe("published");

      // Unpublish reverts to draft
      const unpub = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 6,
            method: "tools/call",
            params: { name: "blog_posts_unpublish", arguments: { id: created.id } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(unpub.isError).toBe(false);
      expect((unpub.data as { status: string }).status).toBe("draft");

      // Delete removes document (soft-deletes to trash since trash: true)
      const del = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: { name: "blog_posts_delete", arguments: { id: created.id } },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(del.isError).toBe(false);

      // Global publish & unpublish
      await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: "site_settings_update_global", arguments: { data: { siteName: "Live Site" } } },
        },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );
      const pubGlobal = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "site_settings_publish_global", arguments: {} } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(pubGlobal.isError).toBe(false);
      expect((pubGlobal.data as { status: string }).status).toBe("published");

      const unpubGlobal = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "site_settings_unpublish_global", arguments: {} } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(unpubGlobal.isError).toBe(false);
      expect((unpubGlobal.data as { status: string }).status).toBe("draft");
    });
  });

  describe("row-level & field-level runtime enforcement", () => {
    it("enforces row-level access, strips unreadable fields, and blocks querying unreadable fields", async () => {
      const { handler, xenon } = buildTestConfig();
      const { key: aliceKey } = await xenon.createApiKey({ name: "Alice", role: "author" });

      const alicePost = await xenon.create({
        collection: "blog-posts",
        data: {
          title: "Alice Post",
          category: "news",
          authorTag: "Alice",
          internalNotes: "top secret",
          seo: { metaTitle: "SEO Title", secretKeyword: "hidden-kw" },
        },
        draft: false,
      });
      const bobPost = await xenon.create({
        collection: "blog-posts",
        data: {
          title: "Bob Post",
          category: "news",
          authorTag: "Bob",
          internalNotes: "bob secret",
        },
        draft: false,
      });

      // Alice's find only returns Alice's doc and strips unreadable fields
      const findRes = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "blog_posts_find", arguments: {} } },
          { token: aliceKey, protocolVersion: "2025-06-18" },
        ),
      );
      expect(findRes.isError).toBe(false);
      const docs = (findRes.data as { docs: Record<string, unknown>[] }).docs;
      expect(docs).toHaveLength(1);
      expect(docs[0]?.id).toBe(alicePost.id);
      expect(docs[0]?.internalNotes).toBeUndefined();
      expect((docs[0]?.seo as Record<string, unknown>)?.secretKeyword).toBeUndefined();
      expect((docs[0]?.seo as Record<string, unknown>)?.metaTitle).toBe("SEO Title");

      // Alice cannot get Bob's post
      const getBob = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "blog_posts_get", arguments: { id: bobPost.id } } },
          { token: aliceKey, protocolVersion: "2025-06-18" },
        ),
      );
      expect(getBob.data).toEqual({ found: false, document: null });

      // Alice cannot update Bob's post
      const updateBob = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "blog_posts_update", arguments: { id: bobPost.id, data: { title: "Hijack" } } },
          },
          { token: aliceKey, protocolVersion: "2025-06-18" },
        ),
      );
      expect(updateBob.isError).toBe(true);

      // Alice cannot pass forbidden field in create (rejected by inputSchema additionalProperties: false)
      const forbiddenField = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
              name: "blog_posts_create",
              arguments: { data: { title: "Sneaky", internalNotes: "injected" } },
            },
          },
          { token: aliceKey, protocolVersion: "2025-06-18" },
        ),
      );
      expect(forbiddenField.isError).toBe(true);

      // Alice cannot filter by unreadable field
      const filterSecret = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: {
              name: "blog_posts_find",
              arguments: { where: { internalNotes: { equals: "top secret" } } },
            },
          },
          { token: aliceKey, protocolVersion: "2025-06-18" },
        ),
      );
      expect(filterSecret.isError).toBe(true);
      expect((filterSecret.data as { error: string }).error).toBe("FORBIDDEN");
    });
  });

  describe("complex field schemas, CfWorkerJsonSchemaValidator & modern 2026-07-28 protocol", () => {
    it("validates all 15 field types using CfWorkerJsonSchemaValidator", async () => {
      const { handler } = buildTestConfig({
        allowPublish: true,
        jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      });

      const createdRpc = await mcpRpc(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "blog_posts_create",
            arguments: {
              data: {
                title: "Full Schema Post",
                summary: "Testing all field types",
                category: "guide",
                tags: ["ai", "mcp"],
                featured: true,
                views: 42,
                body: {
                  type: "doc",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello MCP" }] }],
                },
                publishedOn: "2026-12-01",
                scheduledAt: "2026-12-01T10:00:00Z",
                contactEmail: "team@example.com",
                canonicalUrl: "https://example.com/posts/full",
                codePattern: "AB-123",
                caseInsensitiveCode: "ABC",
                settingsJson: { accent: "blue", priority: 3 },
                freeJson: { any: [1, true, null, "ok"] },
                seo: { metaTitle: "Full SEO" },
                highlights: [{ text: "First point" }],
                layout: [
                  { blockType: "hero", heading: "Welcome" },
                  { blockType: "cta", label: "Read more", href: "https://example.com" },
                ],
              },
            },
          },
        },
        { token: "static-admin-key", protocolVersion: "2025-06-18" },
      );

      const created = toolResultPayload(createdRpc);
      expect(created.isError).toBe(false);
      const doc = created.data as { id: string; settingsJson: { accent: string }; layout: { blockType: string }[] };
      expect(doc.settingsJson.accent).toBe("blue");
      expect(doc.layout).toHaveLength(2);

      // Invalid typed json schema is rejected
      const badJson = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "blog_posts_create",
              arguments: { data: { title: "Bad JSON", settingsJson: { accent: "purple" } } },
            },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(badJson.isError).toBe(true);
    });

    it("supports modern 2026-07-28 per-request envelope protocol", async () => {
      const { handler } = buildTestConfig();
      const envelope = {
        [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
        [CLIENT_INFO_META_KEY]: { name: "modern-client", version: "1.0" },
        [CLIENT_CAPABILITIES_META_KEY]: {},
      };

      const discover = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: envelope } },
        { token: "static-admin-key", protocolVersion: "2026-07-28", mcpMethod: "server/discover" },
      );
      expect(discover.status).toBe(200);
      expect(discover.headers.get("cache-control")).toBe("private, no-store");
      const discoverMeta = (discover.json?.result as { _meta?: Record<string, { name?: string }> })?._meta;
      expect(discoverMeta?.[SERVER_INFO_META_KEY]?.name).toBe("xenon-cms");

      const listTools = await mcpRpc(
        handler,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: envelope } },
        { token: "static-admin-key", protocolVersion: "2026-07-28", mcpMethod: "tools/list" },
      );
      expect(listTools.status).toBe(200);
      const names = ((listTools.json?.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
      expect(names).toContain("blog_posts_create");
    });

    it("supports get by slug, select, populate, and optimistic concurrency errors", async () => {
      const { handler, xenon } = buildTestConfig();
      const first = await xenon.create({
        collection: "blog-posts",
        data: { title: "First Reference", category: "guide" },
        draft: false,
      });
      const second = await xenon.create({
        collection: "blog-posts",
        data: { title: "Second Post", category: "news", related: [first.id] },
        draft: false,
      });

      // Get by slug with populate + select
      const bySlug = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "blog_posts_get",
              arguments: {
                slug: second.slug,
                populate: { related: { select: { title: true } } },
                select: { title: true, related: true },
              },
            },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(bySlug.isError).toBe(false);
      const doc = bySlug.data as { id: string; title: string; related: { title: string }[] };
      expect(doc.id).toBe(second.id);
      expect(doc.related[0]?.title).toBe("First Reference");

      // Missing both id and slug returns BAD_REQUEST tool error
      const missingKey = toolResultPayload(
        await mcpRpc(
          handler,
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "blog_posts_get", arguments: {} } },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(missingKey.isError).toBe(true);
      expect((missingKey.data as { error: string }).error).toBe("BAD_REQUEST");

      // Stale expectedUpdatedAt returns CONFLICT tool error
      const stale = toolResultPayload(
        await mcpRpc(
          handler,
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
              name: "blog_posts_update",
              arguments: {
                id: second.id,
                data: { title: "Stale Edit" },
                expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
              },
            },
          },
          { token: "static-admin-key", protocolVersion: "2025-06-18" },
        ),
      );
      expect(stale.isError).toBe(true);
      expect((stale.data as { error: string }).error).toBe("CONFLICT");
    });
  });

  describe("host adapters route {api}/mcp cleanly", () => {
    it("works through Next.js createApiHandler, Astro, TanStack Start, and Cloudflare Workers", async () => {
      const { config, xenon } = buildTestConfig();

      const initPayload = {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "host-test", version: "1.0" } },
      };

      // 1. Next.js createApiHandler
      const nextApi = createApiHandler(config, { xenon });
      const nextRes = await mcpRpc(
        (req) => nextApi.POST(req, { params: Promise.resolve({ slug: ["mcp"] }) }),
        initPayload,
        { token: "static-admin-key" },
      );
      expect(nextRes.status).toBe(200);
      expect(nextRes.headers.get("cache-control")).toBe("private, no-store");

      // 2. Astro createXenonAstro
      const astro = createXenonAstro(config, { xenon });
      const astroRes = await mcpRpc(
        (req) => Promise.resolve(astro.api({ request: req } as never)),
        initPayload,
        { token: "static-admin-key" },
      );
      expect(astroRes.status).toBe(200);

      // 3. TanStack Start createXenonTanStack
      const tanstack = createXenonTanStack(config, { xenon });
      const tsRes = await mcpRpc(
        (req) => tanstack.api.POST({ request: req }),
        initPayload,
        { token: "static-admin-key" },
      );
      expect(tsRes.status).toBe(200);

      // 4. Cloudflare Workers createXenonWorker
      const worker = createXenonWorker(config);
      const workerRes = await mcpRpc(
        (req) => worker.fetch(req, {}),
        initPayload,
        { token: "static-admin-key" },
      );
      expect(workerRes.status).toBe(200);
      expect(workerRes.headers.get("cache-control")).toBe("private, no-store");
    });

    it("returns 404 on {api}/mcp when mcp is not configured and fails closed when a field access fn throws", async () => {
      // 1. Without config.mcp, {api}/mcp returns 404
      const plainConfig = defineConfig({
        collections: [defineCollection({ slug: "posts", fields: { title: text({ required: true }) } })],
        db: memoryAdapter(),
      });
      const plainHandler = createHandler(plainConfig);
      const res404 = await mcpRpc(
        plainHandler,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
        { token: "anything" },
      );
      expect(res404.status).toBe(404);

      // 2. Field access fn that throws without `doc` fails closed during schema introspection (never crashes tools/list)
      const throwingCol = defineCollection({
        slug: "notes",
        fields: {
          title: text({ required: true }),
          guarded: text({
            access: {
              // Intentionally dereferences `doc` without optional chaining
              read: ({ doc }) => (doc as { visible: boolean }).visible === true,
              create: ({ data }) => (data as { allow: boolean }).allow === true,
            },
          }),
        },
      });
      const cfg = defineConfig({
        collections: [throwingCol],
        db: memoryAdapter(),
        auth: {
          secret: SECRET,
          apiKeys: [{ key: "k", role: "editor" }],
        },
        mcp: mcpServer(),
      });
      const h = createHandler(cfg);
      const list = await mcpRpc(
        h,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token: "k", protocolVersion: "2025-06-18" },
      );
      expect(list.status).toBe(200);
      const createTool = ((list.json?.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }).tools).find(
        (t) => t.name === "notes_create",
      )!;
      const createProps = (createTool.inputSchema.properties as Record<string, { properties: Record<string, unknown> }>).data!.properties;
      expect(createProps.title).toBeDefined();
      expect(createProps.guarded).toBeUndefined();

      const schemaRes = await mcpRpc(
        h,
        { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "xenon://schema/notes" } },
        { token: "k", protocolVersion: "2025-06-18" },
      );
      const schema = JSON.parse(
        ((schemaRes.json?.result as { contents: { text: string }[] }).contents[0]!).text,
      ) as { properties: Record<string, unknown> };
      expect(schema.properties.title).toBeDefined();
      expect(schema.properties.guarded).toBeUndefined();
    });
  });
});

describe("MCP path vs collection slugs", () => {
  it("defineConfig rejects a collection whose slug is the MCP endpoint", async () => {
    const { defineConfig: define, defineCollection: collection, text: textField } = await import("../../src/index");
    expect(() => define({ collections: [collection({ slug: "mcp", fields: { title: textField() } })], mcp: mcpServer() })).toThrow(/clashes with the MCP endpoint/);
    expect(() => define({ collections: [collection({ slug: "mcp", fields: { title: textField() } })], mcp: mcpServer({ path: "ai" }) })).not.toThrow();
  });
});
