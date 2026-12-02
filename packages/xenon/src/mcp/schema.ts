import type { JsonSchemaType } from "@modelcontextprotocol/server";
import type { AnyGlobal } from "../core/global";
import {
  buildFieldsObjectSchema,
  collectQueryableFields,
  JSON_SCHEMA_DRAFT_2020_12,
  type JsonSchemaObject,
  type SchemaMode,
  SYSTEM_JSON_SCHEMA_PROPERTIES,
  UPLOAD_JSON_SCHEMA_PROPERTIES,
} from "../core/json-schema";
import { UPLOAD_KEYS, type AnyCollection, type Field } from "../core/types";
import {
  type CollectionPermissions,
  draftsEnabledCollection,
  draftsEnabledGlobal,
  type GlobalPermissions,
  isUploadCollection,
} from "./access";

export type { BuildFieldsSchemaOptions, SchemaMode } from "../core/json-schema";
export { buildFieldsObjectSchema } from "../core/json-schema";

type SchemaObj = JsonSchemaObject;

/**
 * Normalizes a collection or global slug into an MCP tool name prefix.
 * Xenon slugs match `/^[a-z][a-z0-9-]*$/`, so mapping `-` → `_` is collision-free and
 * universally valid across MCP spec revisions (SEP-986) and LLM clients.
 */
export function toolPrefix(slug: string): string {
  return slug.replace(/-/g, "_");
}

/** Full JSON Schema 2020-12 resource document for `xenon://schema/<collection>`. */
export function buildCollectionResourceSchema(
  collection: AnyCollection,
  perms: CollectionPermissions,
): SchemaObj {
  const upload = isUploadCollection(collection);
  const content = buildFieldsObjectSchema(collection.fields, {
    mode: "read",
    denied: perms.deniedRead,
    readOnly: perms.deniedUpdate,
  });
  const allowedOperations: string[] = [];
  if (perms.canRead) allowedOperations.push("read");
  if (perms.canCreate) allowedOperations.push("create");
  if (perms.canUpdate) allowedOperations.push("update");
  if (perms.canPublish) allowedOperations.push("publish", "unpublish");
  if (perms.canDelete) allowedOperations.push("delete");

  const properties: SchemaObj = {
    ...SYSTEM_JSON_SCHEMA_PROPERTIES,
    ...(upload ? UPLOAD_JSON_SCHEMA_PROPERTIES : {}),
    ...(content.properties as SchemaObj),
  };
  const required = [
    "id",
    "status",
    "createdAt",
    "updatedAt",
    ...(Array.isArray(content.required) ? (content.required as string[]) : []),
  ];

  return {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    $id: `xenon://schema/${collection.slug}`,
    title: collection.labels?.singular ?? collection.slug,
    ...(collection.admin?.description ? { description: collection.admin.description } : {}),
    type: "object",
    properties,
    required,
    "x-xenon": {
      kind: "collection",
      slug: collection.slug,
      drafts: draftsEnabledCollection(collection),
      trash: collection.trash === true,
      upload,
      ...(collection.slugFrom ? { slugFrom: collection.slugFrom } : {}),
      allowedOperations,
    },
  };
}

/** Full JSON Schema 2020-12 resource document for `xenon://schema/globals/<global>`. */
export function buildGlobalResourceSchema(
  global: AnyGlobal,
  perms: GlobalPermissions,
): SchemaObj {
  const content = buildFieldsObjectSchema(global.fields, {
    mode: "read",
    denied: perms.deniedRead,
    readOnly: perms.deniedUpdate,
  });
  const allowedOperations: string[] = [];
  if (perms.canRead) allowedOperations.push("read");
  if (perms.canUpdate) allowedOperations.push("update");
  if (perms.canPublish) allowedOperations.push("publish", "unpublish");

  const properties: SchemaObj = {
    id: { type: "string", readOnly: true },
    slug: { const: global.slug, readOnly: true },
    status: { type: "string", enum: ["draft", "published"], readOnly: true },
    createdAt: { type: "string", format: "date-time", readOnly: true },
    updatedAt: { type: "string", format: "date-time", readOnly: true },
    ...(content.properties as SchemaObj),
  };
  const required = [
    "id",
    "slug",
    "status",
    "createdAt",
    "updatedAt",
    ...(Array.isArray(content.required) ? (content.required as string[]) : []),
  ];

  return {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    $id: `xenon://schema/globals/${global.slug}`,
    title: global.label ?? global.slug,
    ...(global.admin?.description ? { description: global.admin.description } : {}),
    type: "object",
    properties,
    required,
    "x-xenon": {
      kind: "global",
      slug: global.slug,
      drafts: draftsEnabledGlobal(global),
      allowedOperations,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                              Tool input schemas                            */
/* -------------------------------------------------------------------------- */

export function buildFindInputSchema(collection: AnyCollection, deniedRead: Set<Field>): JsonSchemaType {
  const systemKeys = ["id", "slug", "status", "createdAt", "updatedAt"];
  const uploadKeys = isUploadCollection(collection) ? [...UPLOAD_KEYS] : [];
  const queryable = [...systemKeys, ...uploadKeys, ...collectQueryableFields(collection.fields, deniedRead)];
  const fieldHint = `Queryable fields: ${queryable.join(", ")}.`;

  return {
    type: "object",
    properties: {
      where: {
        type: "object",
        additionalProperties: true,
        description: `Filter object using operators (equals, not_equals, in, not_in, contains, gt, gte, lt, lte, exists) plus and/or arrays. ${fieldHint}`,
      },
      search: {
        type: "string",
        description: "Full-text search query across text, richText, and slug fields.",
      },
      sort: {
        type: "string",
        description: `Sort field name; prefix with "-" for descending (default "-createdAt"). ${fieldHint}`,
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description: "Maximum documents per page (1-100, default 10).",
      },
      page: {
        type: "integer",
        minimum: 1,
        description: "1-based page number (default 1).",
      },
      draft: {
        type: "boolean",
        description: draftsEnabledCollection(collection)
          ? "Set true to read working draft copies in addition to published documents (default false)."
          : "Read working copies (default false).",
      },
      select: {
        type: "object",
        additionalProperties: true,
        description: "Inclusion projection object, e.g. { title: true, slug: true }.",
      },
      populate: {
        type: "object",
        additionalProperties: true,
        description: "Relation/media population object, e.g. { cover: true }.",
      },
    },
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildGetInputSchema(collection: AnyCollection): JsonSchemaType {
  return {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1, description: "Document ID (provide either id or slug)." },
      slug: { type: "string", minLength: 1, description: "Document slug (provide either id or slug)." },
      draft: {
        type: "boolean",
        description: draftsEnabledCollection(collection)
          ? "Set true to read the working draft copy (default false)."
          : "Read working copy (default false).",
      },
      select: {
        type: "object",
        additionalProperties: true,
        description: "Inclusion projection object, e.g. { title: true, slug: true }.",
      },
      populate: {
        type: "object",
        additionalProperties: true,
        description: "Relation/media population object, e.g. { cover: true }.",
      },
    },
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildCreateInputSchema(collection: AnyCollection, deniedCreate: Set<Field>): JsonSchemaType {
  const mode: SchemaMode = draftsEnabledCollection(collection) ? "draft" : "create";
  const dataSchema = buildFieldsObjectSchema(collection.fields, { mode, denied: deniedCreate });

  return {
    type: "object",
    properties: {
      data: {
        ...dataSchema,
        description: draftsEnabledCollection(collection)
          ? "Field values for the new draft document."
          : "Field values for the new document.",
      },
      slug: {
        type: "string",
        minLength: 1,
        description: "Optional manual slug override (auto-generated from slugFrom when omitted).",
      },
    },
    required: ["data"],
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildUpdateInputSchema(collection: AnyCollection, deniedUpdate: Set<Field>): JsonSchemaType {
  const mode: SchemaMode = draftsEnabledCollection(collection) ? "draft" : "update";
  const dataSchema = buildFieldsObjectSchema(collection.fields, { mode, denied: deniedUpdate });

  return {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1, description: "ID of the document to update." },
      data: {
        ...dataSchema,
        description: draftsEnabledCollection(collection)
          ? "Partial field patch saved to the draft copy."
          : "Partial field patch to apply.",
      },
      slug: {
        anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
        description: "Optional manual slug override, or null to restore automatic slug generation.",
      },
      expectedUpdatedAt: {
        type: "string",
        format: "date-time",
        description: "Optional ISO-8601 updatedAt timestamp for optimistic concurrency control.",
      },
    },
    required: ["id", "data"],
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildIdInputSchema(options: { withConcurrency?: boolean } = {}): JsonSchemaType {
  const properties: SchemaObj = {
    id: { type: "string", minLength: 1, description: "Document ID." },
  };
  if (options.withConcurrency) {
    properties.expectedUpdatedAt = {
      type: "string",
      format: "date-time",
      description: "Optional ISO-8601 updatedAt timestamp for optimistic concurrency control.",
    };
  }
  return {
    type: "object",
    properties,
    required: ["id"],
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildGlobalGetInputSchema(global: AnyGlobal): JsonSchemaType {
  return {
    type: "object",
    properties: {
      draft: {
        type: "boolean",
        description: draftsEnabledGlobal(global)
          ? "Set true to read the working draft copy (default false)."
          : "Read working copy (default false).",
      },
      select: {
        type: "object",
        additionalProperties: true,
        description: "Inclusion projection object.",
      },
      populate: {
        type: "object",
        additionalProperties: true,
        description: "Relation/media population object.",
      },
    },
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildGlobalUpdateInputSchema(global: AnyGlobal, deniedUpdate: Set<Field>): JsonSchemaType {
  const mode: SchemaMode = draftsEnabledGlobal(global) ? "draft" : "update";
  const dataSchema = buildFieldsObjectSchema(global.fields, { mode, denied: deniedUpdate });

  return {
    type: "object",
    properties: {
      data: {
        ...dataSchema,
        description: draftsEnabledGlobal(global)
          ? "Partial field patch saved to the global draft."
          : "Partial field patch to apply to the global.",
      },
      expectedUpdatedAt: {
        type: "string",
        format: "date-time",
        description: "Optional ISO-8601 updatedAt timestamp for optimistic concurrency control.",
      },
    },
    required: ["data"],
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildGlobalPublishInputSchema(): JsonSchemaType {
  return {
    type: "object",
    properties: {
      expectedUpdatedAt: {
        type: "string",
        format: "date-time",
        description: "Optional ISO-8601 updatedAt timestamp for optimistic concurrency control.",
      },
    },
    additionalProperties: false,
  } as JsonSchemaType;
}

export function buildEmptyInputSchema(): JsonSchemaType {
  return {
    type: "object",
    properties: {},
    additionalProperties: false,
  } as JsonSchemaType;
}
