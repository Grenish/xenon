import {
  type CallToolResult,
  createMcpHandler,
  fromJsonSchema,
  type JsonSchemaType,
  type jsonSchemaValidator,
  McpServer,
} from "@modelcontextprotocol/server";
import { localesOf, type LocalizationConfig, type LocaleOptions } from "../core/localization";
import { isXenonError } from "../core/errors";
import type { AnyGlobal } from "../core/global";
import type {
  AnyCollection,
  McpPlugin,
  McpPluginContext,
  RuntimePopulate,
  RuntimeSelect,
  XenonUser,
} from "../core/types";
import { parseWhere } from "../http/query";
import { CALL_SOURCE } from "../server/events";
import type { XenonInstance } from "../server/types";
import {
  type CollectionPermissions,
  draftsEnabledCollection,
  draftsEnabledGlobal,
  type GlobalPermissions,
  resolveCollectionPermissions,
  resolveGlobalPermissions,
} from "./access";
import {
  buildCollectionResourceSchema,
  buildCreateInputSchema,
  buildEmptyInputSchema,
  buildFindInputSchema,
  buildGetInputSchema,
  buildGlobalGetInputSchema,
  buildGlobalPublishInputSchema,
  buildGlobalResourceSchema,
  buildGlobalUpdateInputSchema,
  buildIdInputSchema,
  buildUpdateInputSchema,
  toolPrefix,
} from "./schema";

declare const __XENON_VERSION__: string | undefined;
const XENON_VERSION = typeof __XENON_VERSION__ === "string" ? __XENON_VERSION__ : "0.0.0";

const PATH_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const RESERVED_PATHS = new Set(["auth", "globals"]);

export interface McpServerOptions {
  /**
   * Single route segment under `config.api.path` where the MCP endpoint is mounted.
   * Default `"mcp"` → `{api}/mcp`.
   */
  path?: string;
  /** Server name reported during MCP initialization. Default `"xenon-cms"`. */
  name?: string;
  /** Server version reported during MCP initialization. Default Xenon's package version. */
  version?: string;
  /** Extra instructions appended to the built-in Xenon MCP server instructions. */
  instructions?: string;
  /**
   * Allow publishing and unpublishing documents and globals (`<slug>_publish`, `<slug>_unpublish`,
   * `<slug>_publish_global`, `<slug>_unpublish_global`). Default `false` (drafts only).
   */
  allowPublish?: boolean;
  /** Allow deleting documents (`<slug>_delete`). Default `false`. */
  allowDelete?: boolean;
  /** Optional allowlist of collection slugs to expose over MCP (further narrows API-key access). */
  collections?: readonly string[];
  /** Optional allowlist of global slugs to expose over MCP (further narrows API-key access). */
  globals?: readonly string[];
  /**
   * Optional JSON Schema validator override (e.g. `CfWorkerJsonSchemaValidator` from
   * `@modelcontextprotocol/server/validators/cf-worker`). When omitted, `@modelcontextprotocol/server`
   * automatically picks the runtime-appropriate validator (Ajv on Node/Bun, `@cfworker/json-schema` on Workers).
   */
  jsonSchemaValidator?: jsonSchemaValidator;
}

interface InternalExtra {
  xenon: XenonInstance;
  user: XenonUser;
}

type RuntimeInput = Parameters<XenonInstance["create"]>[0]["data"];
type GlobalRuntimeInput = Parameters<XenonInstance["updateGlobal"]>[0]["data"];

function normalizeRoutePath(raw: string | undefined): string {
  const path = (raw ?? "mcp").replace(/^\/+|\/+$/g, "");
  if (!path || path.includes("/") || !PATH_SEGMENT_RE.test(path) || path.startsWith("_") || RESERVED_PATHS.has(path)) {
    throw new Error(
      `[xenon/mcp] Invalid MCP path "${String(raw)}": expected a single non-reserved route segment (e.g. "mcp").`,
    );
  }
  return path;
}

function jsonTextResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

function errorToolResult(code: string, message: string, issues?: readonly unknown[]): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: code,
            message,
            ...(issues && issues.length ? { issues } : {}),
          },
          null,
          2,
        ),
      },
    ],
  };
}

async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const result = await fn();
    return jsonTextResult(result);
  } catch (err) {
    if (isXenonError(err)) {
      return errorToolResult(err.code, err.message, err.issues);
    }
    const message = err instanceof Error ? err.message : "Tool execution failed.";
    return errorToolResult("INTERNAL", message);
  }
}

function buildInstructions(options: McpServerOptions): string {
  const parts = [
    "This is a XenonCMS MCP server for reading and authoring structured content.",
    options.allowPublish
      ? "All *_create, *_update, and *_update_global tools save drafts by default on draft-enabled collections/globals. Use the explicit *_publish and *_unpublish tools to change live status."
      : "All *_create, *_update, and *_update_global tools save drafts only (draft: true) on draft-enabled collections/globals. Publishing and unpublishing are disabled on this server; a human editor must review and publish drafts in the Xenon Admin UI.",
    "Only collections, globals, operations, and fields permitted for your API key are exposed.",
    "Read xenon://schema/<collection> and xenon://schema/globals/<global> resources to inspect full field schemas and constraints.",
    'Rich text fields use ProseMirror/Tiptap JSON format: { "type": "doc", "content": [...] }.',
  ];
  if (options.instructions?.trim()) {
    parts.push(options.instructions.trim());
  }
  return parts.join("\n");
}

function wrapSchema(schema: JsonSchemaType, validator?: jsonSchemaValidator, localization?: LocalizationConfig) {
  const loc = localesOf(localization);
  if (loc) {
    const codes = loc.locales.map(l => l.code);
    schema = { ...schema, properties: {
      ...(schema.properties as Record<string, unknown>),
      locale: { type: "string", enum: [...codes, "all"], description: "Content locale. Use all to read or write translation maps." },
      fallbackLocale: { anyOf: [{ type: "string", enum: codes }, { const: false }] },
    } } as JsonSchemaType;
  }
  return validator ? fromJsonSchema(schema, validator) : fromJsonSchema(schema);
}

function collectionLabels(collection: AnyCollection): { singular: string; plural: string } {
  const singular = collection.labels?.singular ?? collection.slug;
  const plural = collection.labels?.plural ?? collection.slug;
  return { singular, plural };
}

function localeArgs(args: unknown): LocaleOptions {
  const { locale, fallbackLocale } = (args ?? {}) as LocaleOptions;
  return { locale, fallbackLocale };
}

function apiContext(user: XenonUser) {
  return {
    user,
    overrideAccess: false,
    [CALL_SOURCE]: "api" as const,
  };
}

function registerCollectionSurface(
  server: McpServer,
  xenon: XenonInstance,
  user: XenonUser,
  collection: AnyCollection,
  perms: CollectionPermissions,
  validator?: jsonSchemaValidator,
): void {
  const prefix = toolPrefix(collection.slug);
  const { singular, plural } = collectionLabels(collection);
  const drafts = draftsEnabledCollection(collection);
  const ctx = apiContext(user);

  if (perms.canRead) {
    const uri = `xenon://schema/${collection.slug}`;
    server.registerResource(
      `schema_${prefix}`,
      uri,
      {
        title: `${singular} Schema`,
        description: `JSON Schema for the "${collection.slug}" collection (filtered to fields readable by this API key).`,
        mimeType: "application/schema+json",
      },
      async (resourceUri) => ({
        contents: [
          {
            uri: resourceUri.href,
            mimeType: "application/schema+json",
            text: JSON.stringify(buildCollectionResourceSchema(collection, perms), null, 2),
          },
        ],
      }),
    );

    server.registerTool(
      `${prefix}_find`,
      {
        title: `Find ${plural}`,
        description: `Search and list "${collection.slug}" documents with optional where filter, full-text search, sorting, pagination, draft reading, select, and populate.`,
        inputSchema: wrapSchema(buildFindInputSchema(collection, perms.deniedRead), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = (rawArgs ?? {}) as {
          where?: unknown;
          search?: string;
          sort?: string;
          limit?: number;
          page?: number;
          draft?: boolean;
          select?: RuntimeSelect;
          populate?: RuntimePopulate;
        };
        return runTool(async () => {
          const where = args.where !== undefined ? parseWhere(collection, args.where) : undefined;
          return await xenon.find({
            collection: collection.slug,
            where,
            search: args.search,
            sort: args.sort,
            limit: args.limit,
            page: args.page,
            draft: args.draft,
            select: args.select,
            populate: args.populate,
            ...localeArgs(rawArgs), ...ctx,
          });
        });
      },
    );

    server.registerTool(
      `${prefix}_get`,
      {
        title: `Get ${singular}`,
        description: `Fetch a single "${collection.slug}" document by id or slug.`,
        inputSchema: wrapSchema(buildGetInputSchema(collection), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = (rawArgs ?? {}) as {
          id?: string;
          slug?: string;
          draft?: boolean;
          select?: RuntimeSelect;
          populate?: RuntimePopulate;
        };
        if (!args.id && !args.slug) {
          return errorToolResult("BAD_REQUEST", 'Provide either "id" or "slug".');
        }
        if (args.id && args.slug) {
          return errorToolResult("BAD_REQUEST", 'Provide either "id" or "slug", not both.');
        }
        return runTool(async () => {
          const doc = args.id
            ? await xenon.findById({
                collection: collection.slug,
                id: args.id,
                draft: args.draft,
                select: args.select,
                populate: args.populate,
                ...localeArgs(rawArgs), ...ctx,
              })
            : await xenon.findBySlug({
                collection: collection.slug,
                slug: args.slug!,
                draft: args.draft,
                select: args.select,
                populate: args.populate,
                ...localeArgs(rawArgs), ...ctx,
              });
          if (!doc) {
            return { found: false, document: null };
          }
          return doc;
        });
      },
    );
  }

  if (perms.canCreate) {
    server.registerTool(
      `${prefix}_create`,
      {
        title: `Create ${singular}${drafts ? " (Draft)" : ""}`,
        description: drafts
          ? `Create a new "${collection.slug}" document. Always saves as a draft (draft: true) for review.`
          : `Create a new "${collection.slug}" document.`,
        inputSchema: wrapSchema(buildCreateInputSchema(collection, perms.deniedCreate), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as { data: Record<string, unknown>; slug?: string };
        return runTool(() =>
          xenon.create({
            collection: collection.slug,
            data: args.data as RuntimeInput,
            ...(args.slug !== undefined ? { slug: args.slug } : {}),
            draft: true,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canUpdate) {
    server.registerTool(
      `${prefix}_update`,
      {
        title: `Update ${singular}${drafts ? " (Draft)" : ""}`,
        description: drafts
          ? `Update an existing "${collection.slug}" document by id. Always saves changes to the draft copy (draft: true) without publishing.`
          : `Update an existing "${collection.slug}" document by id.`,
        inputSchema: wrapSchema(buildUpdateInputSchema(collection, perms.deniedUpdate), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as {
          id: string;
          data: Record<string, unknown>;
          slug?: string | null;
          expectedUpdatedAt?: string;
        };
        return runTool(() =>
          xenon.update({
            collection: collection.slug,
            id: args.id,
            data: args.data as RuntimeInput,
            ...(args.slug !== undefined ? { slug: args.slug } : {}),
            ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}),
            draft: true,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canPublish) {
    server.registerTool(
      `${prefix}_publish`,
      {
        title: `Publish ${singular}`,
        description: `Publish the current draft of a "${collection.slug}" document, making it live. Runs full publish validation.`,
        inputSchema: wrapSchema(buildIdInputSchema({ withConcurrency: true }), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as { id: string; expectedUpdatedAt?: string };
        return runTool(() =>
          xenon.update({
            collection: collection.slug,
            id: args.id,
            data: {},
            draft: false,
            ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}),
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canUnpublish) {
    server.registerTool(
      `${prefix}_unpublish`,
      {
        title: `Unpublish ${singular}`,
        description: `Unpublish a live "${collection.slug}" document, reverting its status to draft.`,
        inputSchema: wrapSchema(buildIdInputSchema(), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as { id: string };
        return runTool(() =>
          xenon.unpublish({
            collection: collection.slug,
            id: args.id,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canDelete) {
    server.registerTool(
      `${prefix}_delete`,
      {
        title: `Delete ${singular}`,
        description: collection.trash
          ? `Move a "${collection.slug}" document to the trash by id.`
          : `Permanently delete a "${collection.slug}" document by id.`,
        inputSchema: wrapSchema(buildIdInputSchema(), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as { id: string };
        return runTool(() =>
          xenon.delete({
            collection: collection.slug,
            id: args.id,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }
}

function registerGlobalSurface(
  server: McpServer,
  xenon: XenonInstance,
  user: XenonUser,
  global: AnyGlobal,
  perms: GlobalPermissions,
  validator?: jsonSchemaValidator,
): void {
  const prefix = toolPrefix(global.slug);
  const label = global.label ?? global.slug;
  const drafts = draftsEnabledGlobal(global);
  const ctx = apiContext(user);

  if (perms.canRead) {
    const uri = `xenon://schema/globals/${global.slug}`;
    server.registerResource(
      `schema_global_${prefix}`,
      uri,
      {
        title: `${label} Global Schema`,
        description: `JSON Schema for the "${global.slug}" global singleton (filtered to fields readable by this API key).`,
        mimeType: "application/schema+json",
      },
      async (resourceUri) => ({
        contents: [
          {
            uri: resourceUri.href,
            mimeType: "application/schema+json",
            text: JSON.stringify(buildGlobalResourceSchema(global, perms), null, 2),
          },
        ],
      }),
    );

    server.registerTool(
      `${prefix}_get_global`,
      {
        title: `Get ${label} Global`,
        description: `Read the "${global.slug}" global singleton.`,
        inputSchema: wrapSchema(buildGlobalGetInputSchema(global), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = (rawArgs ?? {}) as {
          draft?: boolean;
          select?: RuntimeSelect;
          populate?: RuntimePopulate;
        };
        return runTool(() =>
          xenon.getGlobal({
            slug: global.slug,
            draft: args.draft,
            select: args.select,
            populate: args.populate,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canUpdate) {
    server.registerTool(
      `${prefix}_update_global`,
      {
        title: `Update ${label} Global${drafts ? " (Draft)" : ""}`,
        description: drafts
          ? `Update the "${global.slug}" global singleton. Always saves changes as a draft (draft: true) without publishing.`
          : `Update the "${global.slug}" global singleton.`,
        inputSchema: wrapSchema(buildGlobalUpdateInputSchema(global, perms.deniedUpdate), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = rawArgs as { data: Record<string, unknown>; expectedUpdatedAt?: string };
        return runTool(() =>
          xenon.updateGlobal({
            slug: global.slug,
            data: args.data as GlobalRuntimeInput,
            ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}),
            draft: true,
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canPublish) {
    server.registerTool(
      `${prefix}_publish_global`,
      {
        title: `Publish ${label} Global`,
        description: `Publish the current draft of the "${global.slug}" global singleton, making it live.`,
        inputSchema: wrapSchema(buildGlobalPublishInputSchema(), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) => {
        const args = (rawArgs ?? {}) as { expectedUpdatedAt?: string };
        return runTool(() =>
          xenon.updateGlobal({
            slug: global.slug,
            data: {},
            draft: false,
            ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}),
            ...localeArgs(rawArgs), ...ctx,
          }),
        );
      },
    );
  }

  if (perms.canUnpublish) {
    server.registerTool(
      `${prefix}_unpublish_global`,
      {
        title: `Unpublish ${label} Global`,
        description: `Unpublish the "${global.slug}" global singleton, reverting its status to draft.`,
        inputSchema: wrapSchema(buildEmptyInputSchema(), validator, xenon.config.localization),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (rawArgs) =>
        runTool(() =>
          xenon.unpublishGlobal({
            slug: global.slug,
            ...localeArgs(rawArgs), ...ctx,
          }),
        ),
    );
  }
}

async function buildMcpServerForRequest(
  xenon: XenonInstance,
  user: XenonUser,
  options: McpServerOptions,
): Promise<McpServer> {
  const server = new McpServer(
    {
      name: options.name ?? "xenon-cms",
      version: options.version ?? XENON_VERSION,
    },
    {
      instructions: buildInstructions(options),
      ...(options.jsonSchemaValidator ? { jsonSchemaValidator: options.jsonSchemaValidator } : {}),
    },
  );

  const flags = {
    allowPublish: options.allowPublish === true,
    allowDelete: options.allowDelete === true,
  };

  const allowedCollections = options.collections ? new Set(options.collections) : null;
  const collections = allowedCollections
    ? xenon.config.collections.filter((c) => allowedCollections.has(c.slug))
    : xenon.config.collections;

  const allowedGlobals = options.globals ? new Set(options.globals) : null;
  const globals = allowedGlobals
    ? (xenon.config.globals ?? []).filter((g) => allowedGlobals.has(g.slug))
    : (xenon.config.globals ?? []);

  const [collectionPerms, globalPerms] = await Promise.all([
    Promise.all(collections.map((c) => resolveCollectionPermissions(c, user, flags))),
    Promise.all(globals.map((g) => resolveGlobalPermissions(g, user, flags))),
  ]);

  for (let i = 0; i < collections.length; i++) {
    registerCollectionSurface(server, xenon, user, collections[i]!, collectionPerms[i]!, options.jsonSchemaValidator);
  }
  for (let i = 0; i < globals.length; i++) {
    registerGlobalSurface(server, xenon, user, globals[i]!, globalPerms[i]!, options.jsonSchemaValidator);
  }

  return server;
}

function summarizeScopes(user: XenonUser): string[] {
  const scopes = user.apiKey?.scopes;
  if (!scopes) return [];
  const list: string[] = [];
  if (scopes.collections) {
    for (const [slug, ops] of Object.entries(scopes.collections)) {
      if (!ops) continue;
      for (const op of ops) list.push(`collections:${slug}:${op}`);
    }
  }
  if (scopes.globals) {
    for (const [slug, ops] of Object.entries(scopes.globals)) {
      if (!ops) continue;
      for (const op of ops) list.push(`globals:${slug}:${op}`);
    }
  }
  return list;
}

/**
 * Creates a Streamable HTTP MCP server plugin for `defineConfig({ ..., mcp: mcpServer() })`.
 * Mounts automatically at `{api}/mcp` across every Xenon host adapter (Next.js, Astro,
 * TanStack Start, Cloudflare Workers, Hono, Express, SvelteKit, Nuxt, Bun, Deno).
 */
export function mcpServer(options: McpServerOptions = {}): McpPlugin {
  const path = normalizeRoutePath(options.path);

  const handler = createMcpHandler(async ({ authInfo }) => {
    const extra = authInfo?.extra as InternalExtra | undefined;
    if (!extra?.xenon || !extra.user) {
      throw new Error("[xenon/mcp] Missing authenticated Xenon context.");
    }
    return buildMcpServerForRequest(extra.xenon, extra.user, options);
  });

  return {
    path,
    async handle(request: Request, context: McpPluginContext): Promise<Response> {
      const xenon = context.xenon as XenonInstance;
      const { user } = context;
      const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return handler.fetch(request, {
        authInfo: {
          token,
          clientId: user.apiKey?.id ?? user.id,
          scopes: summarizeScopes(user),
          extra: { xenon, user } satisfies InternalExtra,
        },
      });
    },
  };
}
