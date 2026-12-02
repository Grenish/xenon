/**
 * OpenAPI 3.1.0 specification generator for XenonCMS (#28).
 * Built directly on the shared JSON Schema 2020-12 builders in `src/core/json-schema.ts`
 * so OpenAPI and MCP schemas always stay in sync.
 */
import { localesOf, type LocalizationConfig } from "../core/localization";
import { versionsMax } from "../core/collection";
import type { AnyGlobal } from "../core/global";
import {
  buildFieldsObjectSchema,
  collectQueryableFields,
  JSON_SCHEMA_DRAFT_2020_12,
  type JsonSchemaObject,
  SYSTEM_JSON_SCHEMA_PROPERTIES,
  UPLOAD_JSON_SCHEMA_PROPERTIES,
  UPLOAD_META_INPUT_PROPERTIES,
} from "../core/json-schema";
import { UPLOAD_KEYS, type AnyCollection, type OpenApiServer, type XenonConfig } from "../core/types";

declare const __XENON_VERSION__: string | undefined;

export interface OpenApiParameter {
  name: string;
  in: "query" | "path" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema: JsonSchemaObject;
}

export interface OpenApiResponse {
  description: string;
  content?: Record<string, { schema: JsonSchemaObject }>;
}

export interface OpenApiRequestBody {
  required?: boolean;
  description?: string;
  content: Record<string, { schema: JsonSchemaObject }>;
}

export interface OpenApiOperation {
  operationId: string;
  summary: string;
  description?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  responses: Record<string, OpenApiResponse>;
  security?: Record<string, string[]>[];
}

export interface OpenApiPathItem {
  get?: OpenApiOperation;
  post?: OpenApiOperation;
  put?: OpenApiOperation;
  patch?: OpenApiOperation;
  delete?: OpenApiOperation;
}

export interface OpenApiDocument {
  openapi: "3.1.0";
  jsonSchemaDialect: string;
  info: {
    title: string;
    version: string;
    description?: string;
  };
  servers: OpenApiServer[];
  tags: { name: string; description?: string }[];
  paths: Record<string, OpenApiPathItem>;
  components: {
    securitySchemes: Record<string, JsonSchemaObject>;
    schemas: Record<string, JsonSchemaObject>;
  };
}

export interface GenerateOpenApiOptions {
  /** Override `info.title` (defaults to `config.openapi.title` or `"XenonCMS API"`). */
  title?: string;
  /** Override `info.version` (defaults to `config.openapi.version` or package version). */
  version?: string;
  /** Override `info.description`. */
  description?: string;
  /** Override `servers` list. */
  servers?: readonly OpenApiServer[];
  /** Convenience single server URL (e.g. `"https://example.com/api/xenon"`). Ignored when `servers` is set. */
  serverUrl?: string;
}

const AUTH_SECURITY: Record<string, string[]>[] = [{ bearerAuth: [] }, { cookieAuth: [] }];
const OPTIONAL_AUTH_SECURITY: Record<string, string[]>[] = [{}, { bearerAuth: [] }, { cookieAuth: [] }];

function pascalCase(slug: string): string {
  return slug
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function isUpload(c: AnyCollection): boolean {
  return c.upload !== undefined && c.upload !== false;
}

function draftsEnabled(c: AnyCollection): boolean {
  return c.drafts !== false && !isUpload(c);
}

function globalDraftsEnabled(g: AnyGlobal): boolean {
  return g.drafts !== false;
}

function schemaRef(name: string): JsonSchemaObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(schema: JsonSchemaObject): Record<string, { schema: JsonSchemaObject }> {
  return { "application/json": { schema } };
}

function errorResponses(codes: readonly ("400" | "401" | "403" | "404" | "409" | "413" | "415")[]): Record<string, OpenApiResponse> {
  const descriptions: Record<string, string> = {
    "400": "Invalid query parameter or validation error.",
    "401": "Authentication required.",
    "403": "Access denied.",
    "404": "Resource not found.",
    "409": "Conflict (slug, unique constraint, or optimistic concurrency mismatch).",
    "413": "Uploaded file exceeds collection maxFileSize.",
    "415": "Unsupported Content-Type.",
  };
  const out: Record<string, OpenApiResponse> = {};
  for (const code of codes) {
    out[code] = {
      description: descriptions[code]!,
      content: jsonContent(schemaRef("XenonErrorResponse")),
    };
  }
  return out;
}

/**
 * Shared OpenAPI query parameters for single-document and global reads (`draft`, `select`, `populate`).
 * Kept as a single builder so localization (#26) can append `locale` and `fallbackLocale` in one place.
 */
/**
 * `locale` / `fallbackLocale` (#26) when the config has `localization`. Reads take both; writes take
 * `locale` only (the language a flat value is written to; `all` writes whole locale maps).
 */
export function buildLocaleParams(localization: LocalizationConfig | undefined, options: { write?: boolean } = {}): OpenApiParameter[] {
  const loc = localesOf(localization);
  if (!loc) return [];
  const codes = loc.locales.map((l) => l.code);
  const locale: OpenApiParameter = {
    name: "locale",
    in: "query",
    description: options.write
      ? `Language the submitted values are written to (default "${loc.defaultLocale}"). "all" writes locale maps ({ "${codes[0]}": … }) for localized fields.`
      : `Language to read (default "${loc.defaultLocale}"). "all" returns locale maps for localized fields.`,
    schema: { type: "string", enum: [...codes, "all"] },
  };
  if (options.write) return [locale];
  return [
    locale,
    {
      name: "fallbackLocale",
      in: "query",
      description: `Missing translations fall back along the locale's chain, then to "${loc.defaultLocale}". A code uses that locale's chain instead; "false" disables fallback.`,
      schema: { type: "string", enum: [...codes, "false"] },
    },
  ];
}

export function buildReadQueryParams(options: { drafts?: boolean; localization?: LocalizationConfig } = {}): OpenApiParameter[] {
  return [
    ...buildLocaleParams(options.localization),
    {
      name: "draft",
      in: "query",
      description: options.drafts
        ? "Set true to read working draft copies (requires authentication)."
        : "Read working copies (default false).",
      schema: { type: "boolean", default: false },
    },
    {
      name: "select",
      in: "query",
      description: 'Inclusion projection as comma-separated field names (e.g. "title,slug") or JSON object.',
      schema: { type: "string" },
    },
    {
      name: "populate",
      in: "query",
      description: 'Relation/media population as comma-separated field names (e.g. "cover,author") or JSON object.',
      schema: { type: "string" },
    },
  ];
}

/**
 * Shared OpenAPI query parameters for collection list reads (`where`, `search`, `sort`, `limit`, `page`,
 * optional `trash`, plus `buildReadQueryParams`).
 */
export function buildListQueryParams(collection: AnyCollection, localization?: LocalizationConfig): OpenApiParameter[] {
  const systemKeys = ["id", "slug", "status", "createdAt", "updatedAt"];
  const uploadKeys = isUpload(collection) ? [...UPLOAD_KEYS] : [];
  const queryable = [...systemKeys, ...uploadKeys, ...collectQueryableFields(collection.fields)];
  const fieldHint = `Queryable fields: ${queryable.join(", ")}.`;

  const params: OpenApiParameter[] = [
    {
      name: "where",
      in: "query",
      description: `JSON-encoded filter object (or bracket syntax where[field][op]=value). ${fieldHint}`,
      schema: { type: "string" },
    },
    {
      name: "search",
      in: "query",
      description: "Full-text search query across text, richText, and slug fields.",
      schema: { type: "string", maxLength: 500 },
    },
    {
      name: "sort",
      in: "query",
      description: `Sort field name; prefix with "-" for descending (default "-createdAt"). ${fieldHint}`,
      schema: { type: "string" },
    },
    {
      name: "limit",
      in: "query",
      description: "Maximum documents per page (1-100, default 10; 0 returns up to 100).",
      schema: { type: "integer", minimum: 0, maximum: 100, default: 10 },
    },
    {
      name: "page",
      in: "query",
      description: "1-based page number (default 1).",
      schema: { type: "integer", minimum: 1, default: 1 },
    },
    ...buildReadQueryParams({ drafts: draftsEnabled(collection), localization }),
  ];

  if (collection.trash === true) {
    params.push({
      name: "trash",
      in: "query",
      description: "Set true to list soft-deleted documents in the trash.",
      schema: { type: "boolean", default: false },
    });
  }

  return params;
}

const ID_PARAM: OpenApiParameter = {
  name: "id",
  in: "path",
  required: true,
  description: "Document ID.",
  schema: { type: "string", minLength: 1 },
};

const IF_MATCH_HEADER: OpenApiParameter = {
  name: "If-Match",
  in: "header",
  required: false,
  description: 'Optional optimistic concurrency guard: previous document `updatedAt` ISO-8601 timestamp (returns 409 on conflict).',
  schema: { type: "string" },
};

const DRAFT_WRITE_PARAM: OpenApiParameter = {
  name: "draft",
  in: "query",
  description: "Set true to save as a working draft without publishing.",
  schema: { type: "boolean", default: false },
};

function buildCollectionSchemas(collection: AnyCollection): Record<string, JsonSchemaObject> {
  const pascal = pascalCase(collection.slug);
  const upload = isUpload(collection);
  const label = collection.labels?.singular ?? collection.slug;

  const readFields = buildFieldsObjectSchema(collection.fields, { mode: "read" });
  const docProperties: JsonSchemaObject = {
    ...SYSTEM_JSON_SCHEMA_PROPERTIES,
    ...(upload ? UPLOAD_JSON_SCHEMA_PROPERTIES : {}),
    ...(readFields.properties as JsonSchemaObject),
  };
  const docRequired = [
    "id",
    "status",
    "createdAt",
    "updatedAt",
    ...(upload ? ["filename", "mimeType", "filesize", "url"] : []),
    ...(Array.isArray(readFields.required) ? (readFields.required as string[]) : []),
  ];

  const createFields = buildFieldsObjectSchema(collection.fields, { mode: "create" });
  const createProperties: JsonSchemaObject = {
    slug: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }], description: "Optional manual slug override." },
    ...(upload ? UPLOAD_META_INPUT_PROPERTIES : {}),
    ...(createFields.properties as JsonSchemaObject),
  };

  const updateFields = buildFieldsObjectSchema(collection.fields, { mode: "update" });
  const updateProperties: JsonSchemaObject = {
    slug: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }], description: "Optional manual slug override, or null to restore automatic slug generation." },
    ...(upload ? UPLOAD_META_INPUT_PROPERTIES : {}),
    ...(updateFields.properties as JsonSchemaObject),
  };

  const createSchema: JsonSchemaObject = {
    type: "object",
    title: `${label} Create Input`,
    properties: createProperties,
    additionalProperties: false,
    ...(Array.isArray(createFields.required) && createFields.required.length ? { required: createFields.required } : {}),
  };

  return {
    [`${pascal}Document`]: {
      type: "object",
      title: label,
      ...(collection.admin?.description ? { description: collection.admin.description } : {}),
      properties: docProperties,
      required: docRequired,
      additionalProperties: false,
    },
    [`${pascal}CreateInput`]: createSchema,
    [`${pascal}UpdateInput`]: {
      type: "object",
      title: `${label} Update Input`,
      properties: updateProperties,
      additionalProperties: false,
    },
    [`${pascal}PaginatedResponse`]: {
      type: "object",
      properties: {
        docs: { type: "array", items: schemaRef(`${pascal}Document`) },
        totalDocs: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        totalPages: { type: "integer", minimum: 1 },
        hasNextPage: { type: "boolean" },
        hasPrevPage: { type: "boolean" },
      },
      required: ["docs", "totalDocs", "limit", "page", "totalPages", "hasNextPage", "hasPrevPage"],
      additionalProperties: false,
    },
  };
}

function buildGlobalSchemas(global: AnyGlobal): Record<string, JsonSchemaObject> {
  const pascal = pascalCase(global.slug);
  const label = global.label ?? global.slug;

  const readFields = buildFieldsObjectSchema(global.fields, { mode: "read" });
  const updateFields = buildFieldsObjectSchema(global.fields, { mode: "update" });

  return {
    [`Global${pascal}Document`]: {
      type: "object",
      title: label,
      ...(global.admin?.description ? { description: global.admin.description } : {}),
      properties: {
        id: { type: "string", readOnly: true },
        slug: { const: global.slug, readOnly: true },
        status: { type: "string", enum: ["draft", "published"], readOnly: true },
        createdAt: { type: "string", format: "date-time", readOnly: true },
        updatedAt: { type: "string", format: "date-time", readOnly: true },
        ...(readFields.properties as JsonSchemaObject),
      },
      required: [
        "id",
        "slug",
        "status",
        "createdAt",
        "updatedAt",
        ...(Array.isArray(readFields.required) ? (readFields.required as string[]) : []),
      ],
      additionalProperties: false,
    },
    [`Global${pascal}UpdateInput`]: {
      type: "object",
      title: `${label} Update Input`,
      properties: updateFields.properties as JsonSchemaObject,
      additionalProperties: false,
    },
  };
}

function sharedComponentSchemas(): Record<string, JsonSchemaObject> {
  return {
    XenonErrorResponse: {
      type: "object",
      properties: {
        errors: {
          type: "array",
          items: {
            type: "object",
            properties: {
              message: { type: "string" },
              path: {
                type: "array",
                items: { anyOf: [{ type: "string" }, { type: "integer" }] },
              },
            },
            required: ["message"],
          },
        },
      },
      required: ["errors"],
    },
    DeleteResponse: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    MediaReference: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["collection", "global"] },
        collection: { type: "string" },
        collectionLabel: { type: "string" },
        id: { type: "string" },
        title: { type: "string" },
        status: { type: "string", enum: ["draft", "published"] },
        fields: { type: "array", items: { type: "string" } },
      },
      required: ["kind", "collection", "collectionLabel", "id", "title", "status", "fields"],
    },
    MediaReferencesResponse: {
      type: "object",
      properties: {
        collection: { type: "string" },
        id: { type: "string" },
        total: { type: "integer", minimum: 0 },
        references: { type: "array", items: schemaRef("MediaReference") },
      },
      required: ["collection", "id", "total", "references"],
    },
    PresignUploadRequest: {
      type: "object",
      properties: {
        filename: { type: "string", minLength: 1 },
        mimeType: { type: "string" },
        size: { type: "integer", minimum: 0 },
        id: { type: "string", minLength: 1, description: "Optional existing upload document ID to replace." },
        expiresIn: { type: "integer", minimum: 1, maximum: 3600 },
        expectedUpdatedAt: { type: "string", format: "date-time" },
      },
      required: ["filename", "size"],
    },
    PresignUploadResponse: {
      type: "object",
      properties: {
        url: { type: "string", format: "uri" },
        method: { const: "PUT" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        key: { type: "string" },
        token: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
      required: ["url", "method", "headers", "key", "token", "expiresAt"],
    },
    CompleteUploadRequest: {
      type: "object",
      properties: {
        token: { type: "string", minLength: 1 },
        key: { type: "string" },
        id: { type: "string", minLength: 1 },
        data: { type: "object", additionalProperties: true },
        expectedUpdatedAt: { type: "string", format: "date-time" },
      },
      required: ["token"],
    },
    VersionRecord: {
      type: "object",
      properties: {
        id: { type: "string" },
        collection: { type: "string" },
        documentId: { type: "string" },
        kind: { type: "string", enum: ["publish", "draft", "restore"] },
        slug: { anyOf: [{ type: "string" }, { type: "null" }] },
        data: { type: "object", additionalProperties: true },
        author: {
          anyOf: [
            {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { anyOf: [{ type: "string" }, { type: "null" }] },
                email: { anyOf: [{ type: "string" }, { type: "null" }] },
              },
              required: ["id"],
            },
            { type: "null" },
          ],
        },
        createdAt: { type: "string", format: "date-time" },
      },
      required: ["id", "collection", "documentId", "kind", "data", "createdAt"],
    },
    PaginatedVersionsResponse: {
      type: "object",
      properties: {
        docs: { type: "array", items: schemaRef("VersionRecord") },
        totalDocs: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        totalPages: { type: "integer", minimum: 1 },
        hasNextPage: { type: "boolean" },
        hasPrevPage: { type: "boolean" },
      },
      required: ["docs", "totalDocs", "limit", "page", "totalPages", "hasNextPage", "hasPrevPage"],
    },
    ScheduleResponse: {
      type: "object",
      properties: {
        id: { type: "string" },
        publishAt: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
        unpublishAt: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
      },
      required: ["id", "publishAt", "unpublishAt"],
    },
    ScheduleUpdateRequest: {
      type: "object",
      properties: {
        publishAt: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
        unpublishAt: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
      },
    },
  };
}

/**
 * Generates an OpenAPI 3.1.0 specification covering every collection and global route in `config`.
 */
export function generateOpenApiSpec(config: XenonConfig, options: GenerateOpenApiOptions = {}): OpenApiDocument {
  const cfgOpts = config.openapi && typeof config.openapi === "object" ? config.openapi : undefined;
  const defaultVersion = typeof __XENON_VERSION__ === "string" ? __XENON_VERSION__ : "0.1.0";

  const servers: OpenApiServer[] = options.servers
    ? [...options.servers]
    : options.serverUrl
      ? [{ url: options.serverUrl }]
      : cfgOpts?.servers
        ? [...cfgOpts.servers]
        : [{ url: config.api.path }];

  const schemas: Record<string, JsonSchemaObject> = sharedComponentSchemas();
  const paths: Record<string, OpenApiPathItem> = {};
  const tags: { name: string; description?: string }[] = [];

  for (const collection of config.collections) {
    const slug = collection.slug;
    const pascal = pascalCase(slug);
    const label = collection.labels?.plural ?? collection.labels?.singular ?? slug;
    const upload = isUpload(collection);
    const hasDrafts = draftsEnabled(collection);
    const hasVersions = versionsMax(collection) !== null;
    const readSecurity = collection.access?.read ? AUTH_SECURITY : OPTIONAL_AUTH_SECURITY;

    tags.push({
      name: slug,
      ...(collection.admin?.description ? { description: collection.admin.description } : {}),
    });
    Object.assign(schemas, buildCollectionSchemas(collection));

    const createContent: Record<string, { schema: JsonSchemaObject }> = upload
      ? {
          "multipart/form-data": {
            schema: {
              type: "object",
              properties: {
                file: { type: "string", contentMediaType: "application/octet-stream", description: "File binary to upload." },
                data: { type: "string", description: `JSON-encoded ${pascal}CreateInput metadata.` },
              },
              required: ["file"],
            },
          },
          "application/json": { schema: schemaRef(`${pascal}CreateInput`) },
        }
      : jsonContent(schemaRef(`${pascal}CreateInput`));

    const updateContent: Record<string, { schema: JsonSchemaObject }> = upload
      ? {
          "application/json": { schema: schemaRef(`${pascal}UpdateInput`) },
          "multipart/form-data": {
            schema: {
              type: "object",
              properties: {
                file: { type: "string", contentMediaType: "application/octet-stream", description: "Optional replacement file." },
                data: { type: "string", description: `JSON-encoded ${pascal}UpdateInput metadata.` },
              },
            },
          },
        }
      : jsonContent(schemaRef(`${pascal}UpdateInput`));

    paths[`/${slug}`] = {
      get: {
        operationId: `find${pascal}`,
        summary: `List ${label}`,
        tags: [slug],
        parameters: buildListQueryParams(collection, config.localization),
        security: readSecurity,
        responses: {
          "200": {
            description: `Paginated list of ${label}.`,
            content: jsonContent(schemaRef(`${pascal}PaginatedResponse`)),
          },
          ...errorResponses(["400", "401", "403"]),
        },
      },
      post: {
        operationId: `create${pascal}`,
        summary: `Create a document in ${label}`,
        tags: [slug],
        parameters: hasDrafts || config.localization ? [...(hasDrafts ? [DRAFT_WRITE_PARAM] : []), ...buildLocaleParams(config.localization, { write: true })] : undefined,
        requestBody: { required: true, content: createContent },
        security: AUTH_SECURITY,
        responses: {
          "201": {
            description: `Created ${label} document.`,
            content: jsonContent(schemaRef(`${pascal}Document`)),
          },
          ...errorResponses(upload ? ["400", "401", "403", "409", "413", "415"] : ["400", "401", "403", "409", "415"]),
        },
      },
    };

    const deleteParams: OpenApiParameter[] = [ID_PARAM];
    if (collection.trash === true) {
      deleteParams.push({
        name: "permanent",
        in: "query",
        description: "Set true to permanently purge instead of moving to the trash.",
        schema: { type: "boolean", default: false },
      });
    }

    paths[`/${slug}/{id}`] = {
      get: {
        operationId: `get${pascal}ById`,
        summary: `Get a document from ${label} by ID`,
        tags: [slug],
        parameters: [ID_PARAM, ...buildReadQueryParams({ drafts: hasDrafts, localization: config.localization })],
        security: readSecurity,
        responses: {
          "200": {
            description: `Matching ${label} document.`,
            content: jsonContent(schemaRef(`${pascal}Document`)),
          },
          ...errorResponses(["400", "401", "403", "404"]),
        },
      },
      patch: {
        operationId: `update${pascal}`,
        summary: `Update a document in ${label}`,
        tags: [slug],
        parameters: [ID_PARAM, ...(hasDrafts ? [DRAFT_WRITE_PARAM] : []), ...buildLocaleParams(config.localization, { write: true }), IF_MATCH_HEADER],
        requestBody: { required: true, content: updateContent },
        security: AUTH_SECURITY,
        responses: {
          "200": {
            description: `Updated ${label} document.`,
            content: jsonContent(schemaRef(`${pascal}Document`)),
          },
          ...errorResponses(upload ? ["400", "401", "403", "404", "409", "413", "415"] : ["400", "401", "403", "404", "409", "415"]),
        },
      },
      delete: {
        operationId: `delete${pascal}`,
        summary: `Delete a document from ${label}`,
        tags: [slug],
        parameters: deleteParams,
        security: AUTH_SECURITY,
        responses: {
          "200": {
            description: "Deleted document ID.",
            content: jsonContent(schemaRef("DeleteResponse")),
          },
          ...errorResponses(["401", "403", "404"]),
        },
      },
    };

    if (hasDrafts) {
      paths[`/${slug}/{id}/unpublish`] = {
        post: {
          operationId: `unpublish${pascal}`,
          summary: `Unpublish a document in ${label}`,
          tags: [slug],
          parameters: [ID_PARAM],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Unpublished document.",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            ...errorResponses(["401", "403", "404"]),
          },
        },
      };

      paths[`/${slug}/{id}/schedule`] = {
        get: {
          operationId: `get${pascal}Schedule`,
          summary: `Get scheduled publish/unpublish times for ${label}`,
          tags: [slug],
          parameters: [ID_PARAM],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Current schedule.",
              content: jsonContent(schemaRef("ScheduleResponse")),
            },
            ...errorResponses(["401", "403", "404"]),
          },
        },
        put: {
          operationId: `set${pascal}Schedule`,
          summary: `Set or clear scheduled publish/unpublish times for ${label}`,
          tags: [slug],
          parameters: [ID_PARAM],
          requestBody: { required: true, content: jsonContent(schemaRef("ScheduleUpdateRequest")) },
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Updated schedule.",
              content: jsonContent(schemaRef("ScheduleResponse")),
            },
            ...errorResponses(["400", "401", "403", "404"]),
          },
        },
      };
    }

    if (collection.trash === true) {
      paths[`/${slug}/{id}/restore`] = {
        post: {
          operationId: `restore${pascal}`,
          summary: `Restore a trashed document in ${label}`,
          tags: [slug],
          parameters: [ID_PARAM],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Restored document.",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            ...errorResponses(["401", "403", "404"]),
          },
        },
      };
    }

    if (!upload) {
      paths[`/${slug}/{id}/duplicate`] = {
        post: {
          operationId: `duplicate${pascal}`,
          summary: `Duplicate a document in ${label}`,
          tags: [slug],
          parameters: [ID_PARAM],
          requestBody: {
            required: false,
            content: jsonContent({
              type: "object",
              properties: { data: schemaRef(`${pascal}UpdateInput`) },
            }),
          },
          security: AUTH_SECURITY,
          responses: {
            "201": {
              description: "Duplicated document.",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            ...errorResponses(["400", "401", "403", "404"]),
          },
        },
      };
    }

    if (hasVersions) {
      const versionIdParam: OpenApiParameter = {
        name: "versionId",
        in: "path",
        required: true,
        description: "Version snapshot ID.",
        schema: { type: "string", minLength: 1 },
      };
      paths[`/${slug}/{id}/versions`] = {
        get: {
          operationId: `list${pascal}Versions`,
          summary: `List version history for a ${label} document`,
          tags: [slug],
          parameters: [
            ID_PARAM,
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, default: 10 } },
            { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          ],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Paginated version history.",
              content: jsonContent(schemaRef("PaginatedVersionsResponse")),
            },
            ...errorResponses(["400", "401", "403", "404"]),
          },
        },
      };
      paths[`/${slug}/{id}/versions/{versionId}`] = {
        get: {
          operationId: `get${pascal}Version`,
          summary: `Get one version snapshot for a ${label} document`,
          tags: [slug],
          parameters: [ID_PARAM, versionIdParam],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Version snapshot.",
              content: jsonContent(schemaRef("VersionRecord")),
            },
            ...errorResponses(["401", "403", "404"]),
          },
        },
      };
      paths[`/${slug}/{id}/versions/{versionId}/restore`] = {
        post: {
          operationId: `restore${pascal}Version`,
          summary: `Restore a version snapshot for a ${label} document`,
          tags: [slug],
          parameters: [ID_PARAM, versionIdParam, DRAFT_WRITE_PARAM, IF_MATCH_HEADER],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Document restored from version snapshot.",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            ...errorResponses(["400", "401", "403", "404", "409"]),
          },
        },
      };
    }

    if (upload) {
      paths[`/${slug}/_presign`] = {
        post: {
          operationId: `presign${pascal}Upload`,
          summary: `Request a presigned direct-upload URL for ${label}`,
          tags: [slug],
          requestBody: { required: true, content: jsonContent(schemaRef("PresignUploadRequest")) },
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Presigned PUT URL and signed completion token.",
              content: jsonContent(schemaRef("PresignUploadResponse")),
            },
            ...errorResponses(["400", "401", "403", "413"]),
          },
        },
      };
      paths[`/${slug}/_complete`] = {
        post: {
          operationId: `complete${pascal}Upload`,
          summary: `Verify and finalize a presigned upload in ${label}`,
          tags: [slug],
          requestBody: { required: true, content: jsonContent(schemaRef("CompleteUploadRequest")) },
          security: AUTH_SECURITY,
          responses: {
            "201": {
              description: "Created upload document.",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            "200": {
              description: "Updated upload document (when replacing an existing ID).",
              content: jsonContent(schemaRef(`${pascal}Document`)),
            },
            ...errorResponses(["400", "401", "403", "404", "409"]),
          },
        },
      };
      paths[`/${slug}/{id}/references`] = {
        get: {
          operationId: `get${pascal}References`,
          summary: `List documents and globals referencing a ${label} asset`,
          tags: [slug],
          parameters: [
            ID_PARAM,
            {
              name: "limit",
              in: "query",
              description: "Maximum references returned (default 50, max 500).",
              schema: { type: "integer", minimum: 1, maximum: 500, default: 50 },
            },
          ],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: "Referencing collection documents and globals.",
              content: jsonContent(schemaRef("MediaReferencesResponse")),
            },
            ...errorResponses(["400", "401", "403", "404"]),
          },
        },
      };
    }
  }

  const globals = config.globals ?? [];
  if (globals.length > 0) {
    tags.push({ name: "globals", description: "Singleton global documents." });
  }
  for (const global of globals) {
    const slug = global.slug;
    const pascal = pascalCase(slug);
    const label = global.label ?? slug;
    const hasDrafts = globalDraftsEnabled(global);
    const readSecurity = global.access?.read ? AUTH_SECURITY : OPTIONAL_AUTH_SECURITY;

    Object.assign(schemas, buildGlobalSchemas(global));

    paths[`/globals/${slug}`] = {
      get: {
        operationId: `getGlobal${pascal}`,
        summary: `Get global "${label}"`,
        tags: ["globals"],
        parameters: buildReadQueryParams({ drafts: hasDrafts, localization: config.localization }),
        security: readSecurity,
        responses: {
          "200": {
            description: `Global "${label}" document.`,
            content: jsonContent(schemaRef(`Global${pascal}Document`)),
          },
          ...errorResponses(["400", "401", "403", "404"]),
        },
      },
      patch: {
        operationId: `updateGlobal${pascal}`,
        summary: `Update global "${label}"`,
        tags: ["globals"],
        parameters: [...(hasDrafts ? [DRAFT_WRITE_PARAM] : []), ...buildLocaleParams(config.localization, { write: true }), IF_MATCH_HEADER],
        requestBody: { required: true, content: jsonContent(schemaRef(`Global${pascal}UpdateInput`)) },
        security: AUTH_SECURITY,
        responses: {
          "200": {
            description: `Updated global "${label}" document.`,
            content: jsonContent(schemaRef(`Global${pascal}Document`)),
          },
          ...errorResponses(["400", "401", "403", "409", "415"]),
        },
      },
    };

    if (hasDrafts) {
      paths[`/globals/${slug}/unpublish`] = {
        post: {
          operationId: `unpublishGlobal${pascal}`,
          summary: `Unpublish global "${label}"`,
          tags: ["globals"],
          security: AUTH_SECURITY,
          responses: {
            "200": {
              description: `Unpublished global "${label}" document.`,
              content: jsonContent(schemaRef(`Global${pascal}Document`)),
            },
            ...errorResponses(["401", "403", "404"]),
          },
        },
      };
    }
  }

  const description = options.description ?? cfgOpts?.description;
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: JSON_SCHEMA_DRAFT_2020_12,
    info: {
      title: options.title ?? cfgOpts?.title ?? "XenonCMS API",
      version: options.version ?? cfgOpts?.version ?? defaultVersion,
      ...(description ? { description } : {}),
    },
    servers,
    tags,
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Xenon API key sent via Authorization: Bearer <key>.",
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
          description: "BetterAuth admin session cookie.",
        },
      },
      schemas,
    },
  };
}
