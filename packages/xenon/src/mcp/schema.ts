import type { JsonSchemaType } from "@modelcontextprotocol/server";
import type { AnyGlobal } from "../core/global";
import type { AnyBlock, AnyCollection, Field, FieldsMap, StandardSchemaV1 } from "../core/types";
import { selectOptionValues } from "../core/validation";
import {
  type CollectionPermissions,
  draftsEnabledCollection,
  draftsEnabledGlobal,
  type GlobalPermissions,
  isUploadCollection,
} from "./access";

export type SchemaMode = "read" | "create" | "update" | "draft";

type SchemaObj = Record<string, unknown>;

const JSON_SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";
const ROW_ID_PATTERN = "^[A-Za-z0-9_-]+$";

/**
 * Normalizes a collection or global slug into an MCP tool name prefix.
 * Xenon slugs match `/^[a-z][a-z0-9-]*$/`, so mapping `-` → `_` is collision-free and
 * universally valid across MCP spec revisions (SEP-986) and LLM clients.
 */
export function toolPrefix(slug: string): string {
  return slug.replace(/-/g, "_");
}

function joinParts(parts: readonly (string | undefined | null | false)[]): string | undefined {
  const clean = parts
    .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    .map((p) => p.trim());
  return clean.length ? clean.join(" ") : undefined;
}

function fieldDescription(field: Field, mode: SchemaMode, extra?: string): string | undefined {
  const parts: (string | undefined)[] = [];
  if (field.label) parts.push(`${field.label}.`);
  if (field.admin?.description) parts.push(field.admin.description);
  if (extra) parts.push(extra);
  if (mode === "draft" && isFieldRequired(field)) {
    parts.push("Required before publishing.");
  }
  return joinParts(parts);
}

function isFieldRequired(field: Field): boolean {
  if (field.type === "group") return hasRequiredVisibleField(field.fields);
  return field.required === true;
}

function isRequiredOnCreate(field: Field, denied?: Set<Field>): boolean {
  if (denied?.has(field)) return false;
  if (field.type === "group") return hasRequiredVisibleField(field.fields, denied, true);
  return field.required === true && (field as { defaultValue?: unknown }).defaultValue === undefined;
}

function hasRequiredVisibleField(fields: FieldsMap, denied?: Set<Field>, respectDefault = false): boolean {
  for (const field of Object.values(fields) as Field[]) {
    if (denied?.has(field)) continue;
    if (field.type === "group") {
      if (hasRequiredVisibleField(field.fields, denied, respectDefault)) return true;
      continue;
    }
    if (field.required === true && (!respectDefault || (field as { defaultValue?: unknown }).defaultValue === undefined)) {
      return true;
    }
  }
  return false;
}

function makeNullable(schema: SchemaObj): SchemaObj {
  // An unconstrained `{}` (e.g. untyped `json()`) already accepts `null`.
  const keys = Object.keys(schema);
  const meaningful = keys.filter((k) => k !== "description" && k !== "title" && k !== "readOnly");
  if (meaningful.length === 0) return schema;

  const { description, title, readOnly, ...rest } = schema;
  const wrapped: SchemaObj = {
    anyOf: [rest, { type: "null" }],
  };
  if (title !== undefined) wrapped.title = title;
  if (description !== undefined) wrapped.description = description;
  if (readOnly !== undefined) wrapped.readOnly = readOnly;
  return wrapped;
}

function extractStandardJsonSchema(schema: StandardSchemaV1 | undefined): SchemaObj | null {
  if (!schema) return null;
  const standard = schema["~standard"] as StandardSchemaV1["~standard"] & {
    jsonSchema?: {
      input?: (options: { target: string }) => Record<string, unknown>;
    };
  };
  const fn = standard?.jsonSchema?.input;
  if (typeof fn !== "function") return null;
  try {
    const raw = fn({ target: "draft-2020-12" });
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const copy = structuredClone(raw);
    delete copy.$schema;
    return copy;
  } catch {
    return null;
  }
}

function richTextJsonSchema(): SchemaObj {
  return {
    type: "object",
    properties: {
      type: { const: "doc" },
      content: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", minLength: 1 },
            attrs: { type: "object", additionalProperties: true },
            content: { type: "array" },
            marks: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", minLength: 1 },
                  attrs: { type: "object", additionalProperties: true },
                },
                required: ["type"],
                additionalProperties: true,
              },
            },
            text: { type: "string" },
          },
          required: ["type"],
          additionalProperties: true,
        },
      },
    },
    required: ["type"],
    additionalProperties: true,
  };
}

function rowIdSchema(): SchemaObj {
  return {
    type: "string",
    minLength: 1,
    maxLength: 64,
    pattern: ROW_ID_PATTERN,
    description: "Optional stable row ID (auto-generated when omitted).",
  };
}

function blockItemSchema(
  block: AnyBlock,
  mode: SchemaMode,
  denied?: Set<Field>,
  readOnly?: Set<Field>,
): SchemaObj {
  const nested = buildFieldsObjectSchema(block.fields, { mode, denied, readOnly, includeRowId: true });
  const properties: SchemaObj = {
    blockType: { const: block.slug },
    ...(nested.properties as SchemaObj),
  };
  const nestedRequired = Array.isArray(nested.required) ? (nested.required as string[]) : [];
  const required = ["blockType", ...nestedRequired];
  const out: SchemaObj = {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
  if (block.labels?.singular) out.title = block.labels.singular;
  if (block.admin?.description) out.description = block.admin.description;
  return out;
}

function fieldValueJsonSchema(
  field: Field,
  mode: SchemaMode,
  denied?: Set<Field>,
  readOnly?: Set<Field>,
): SchemaObj | null {
  switch (field.type) {
    case "text": {
      const s: SchemaObj = { type: "string" };
      if (field.minLength !== undefined) s.minLength = field.minLength;
      if (field.maxLength !== undefined) s.maxLength = field.maxLength;
      let patternHint: string | undefined;
      if (field.pattern) {
        // JSON Schema `pattern` does not support JS regex flags; fall back to description when flags exist.
        if (field.pattern.flags === "") s.pattern = field.pattern.source;
        else patternHint = `Must match /${field.pattern.source}/${field.pattern.flags}.`;
      }
      const desc = fieldDescription(field, mode, patternHint);
      if (desc) s.description = desc;
      return s;
    }
    case "textarea": {
      const s: SchemaObj = { type: "string" };
      if (field.minLength !== undefined) s.minLength = field.minLength;
      if (field.maxLength !== undefined) s.maxLength = field.maxLength;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "number": {
      const s: SchemaObj = { type: field.integer ? "integer" : "number" };
      if (field.min !== undefined) s.minimum = field.min;
      if (field.max !== undefined) s.maximum = field.max;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "boolean": {
      const s: SchemaObj = { type: "boolean" };
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "select": {
      const values = selectOptionValues(field.options);
      const s: SchemaObj = field.hasMany
        ? { type: "array", uniqueItems: true, items: { type: "string", enum: values } }
        : { type: "string", enum: values };
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "richText": {
      const s = richTextJsonSchema();
      const notes = [
        'ProseMirror/Tiptap JSON document ({ type: "doc", content: [...] }).',
        'Tables: table > tableRow > tableHeader|tableCell (attrs colspan, rowspan), cells contain paragraphs.',
        'Link to a document with a link mark { type: "link", attrs: { href, docId, docCollection } }; href is refreshed from the target on read.',
      ];
      if (field.blocks?.length) {
        notes.push(
          'Embedded blocks: { type: "xenonBlock", attrs: { id, blockType, data } }. ' +
            field.blocks
              .map((b) => `Block "${b.slug}" data: ${JSON.stringify(buildFieldsObjectSchema(b.fields, { mode: mode === "update" ? "create" : mode }))}`)
              .join(" "),
        );
      }
      const desc = fieldDescription(field, mode, notes.join(" "));
      if (desc) s.description = desc;
      return s;
    }
    case "media":
    case "relation": {
      const item: SchemaObj = { type: "string", minLength: 1 };
      const s: SchemaObj = field.hasMany ? { type: "array", items: item } : item;
      const hint = field.hasMany
        ? `Array of document IDs in "${field.relationTo}".`
        : `Document ID in "${field.relationTo}".`;
      const desc = fieldDescription(field, mode, hint);
      if (desc) s.description = desc;
      return s;
    }
    case "date": {
      const time = field.time === true;
      const s: SchemaObj = { type: "string", format: time ? "date-time" : "date" };
      const range = joinParts([
        time ? "ISO-8601 date and time (UTC)." : "Calendar date (YYYY-MM-DD).",
        field.min !== undefined ? `On or after ${field.min}.` : undefined,
        field.max !== undefined ? `On or before ${field.max}.` : undefined,
      ]);
      const desc = fieldDescription(field, mode, range);
      if (desc) s.description = desc;
      return s;
    }
    case "email": {
      const s: SchemaObj = { type: "string", format: "email" };
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "url": {
      const s: SchemaObj = { type: "string", format: "uri" };
      const protocols = field.protocols?.length ? `Allowed schemes: ${field.protocols.join(", ")}.` : undefined;
      const desc = fieldDescription(field, mode, protocols);
      if (desc) s.description = desc;
      return s;
    }
    case "json": {
      const extracted = extractStandardJsonSchema(field.schema);
      const s: SchemaObj = extracted ? { ...extracted } : {};
      const desc = fieldDescription(field, mode, extracted ? undefined : "Any valid JSON value.");
      if (desc && !s.description) s.description = desc;
      return s;
    }
    case "group": {
      const nested = buildFieldsObjectSchema(field.fields, { mode, denied, readOnly });
      const nestedProps = nested.properties as SchemaObj;
      if (Object.keys(field.fields).length > 0 && Object.keys(nestedProps).length === 0) {
        // Every child field was denied — omit the empty container from the schema.
        return null;
      }
      const desc = fieldDescription(field, mode);
      if (desc) nested.description = desc;
      return nested;
    }
    case "array": {
      // Array values replace wholesale on update, so rows use create-mode rules on update.
      const rowMode: SchemaMode = mode === "update" ? "create" : mode;
      const rowSchema = buildFieldsObjectSchema(field.fields, {
        mode: rowMode,
        denied,
        readOnly,
        includeRowId: true,
      });
      const s: SchemaObj = { type: "array", items: rowSchema };
      if (mode === "create" || mode === "read") {
        const min = Math.max(field.minRows ?? 0, field.required ? 1 : 0);
        if (min > 0) s.minItems = min;
      }
      if (field.maxRows !== undefined) s.maxItems = field.maxRows;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "blocks": {
      const itemMode: SchemaMode = mode === "update" ? "create" : mode;
      const variants = field.blocks.map((b) => blockItemSchema(b, itemMode, denied, readOnly));
      const s: SchemaObj = {
        type: "array",
        items: variants.length === 1 ? variants[0]! : { oneOf: variants },
      };
      if (mode === "create" || mode === "read") {
        const min = Math.max(field.minRows ?? 0, field.required ? 1 : 0);
        if (min > 0) s.minItems = min;
      }
      if (field.maxRows !== undefined) s.maxItems = field.maxRows;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    default: {
      const unknownField: never = field;
      throw new Error(`[xenon/mcp] Unknown field type: ${JSON.stringify(unknownField)}`);
    }
  }
}

export interface BuildFieldsSchemaOptions {
  mode: SchemaMode;
  denied?: Set<Field>;
  readOnly?: Set<Field>;
  includeRowId?: boolean;
}

/** Converts a Xenon `FieldsMap` to a JSON Schema `object` definition, omitting denied fields. */
export function buildFieldsObjectSchema(fields: FieldsMap, options: BuildFieldsSchemaOptions): SchemaObj {
  const { mode, denied, readOnly, includeRowId } = options;
  const properties: SchemaObj = {};
  const required: string[] = [];

  if (includeRowId) {
    properties.id = rowIdSchema();
  }

  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    if (denied?.has(field)) continue;
    const raw = fieldValueJsonSchema(field, mode, denied, readOnly);
    if (!raw) continue;

    let prop = raw;
    if (mode === "read" && readOnly?.has(field)) {
      prop = { ...prop, readOnly: true };
    }

    if (mode === "draft") {
      // Draft mode allows omitting any field or passing null to clear it.
      prop = makeNullable(prop);
    } else if (mode === "create") {
      if (isRequiredOnCreate(field, denied)) {
        required.push(key);
      } else if (!isFieldRequired(field)) {
        prop = makeNullable(prop);
      }
    } else if (mode === "update") {
      if (!isFieldRequired(field)) {
        prop = makeNullable(prop);
      }
    } else if (mode === "read") {
      if (isFieldRequired(field)) {
        required.push(key);
      } else {
        prop = makeNullable(prop);
      }
    }

    properties[key] = field.localized
      ? { anyOf: [prop, { type: "object", additionalProperties: makeNullable(raw) }], "x-xenon-localized": true }
      : prop;
  }

  const out: SchemaObj = {
    type: "object",
    properties,
    additionalProperties: false,
  };
  if (required.length) out.required = required;
  return out;
}

function collectQueryableFields(fields: FieldsMap, denied: Set<Field>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    if (denied.has(field)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (field.type === "group") {
      out.push(...collectQueryableFields(field.fields, denied, path));
    } else {
      out.push(path);
    }
  }
  return out;
}

const SYSTEM_PROPERTIES: SchemaObj = {
  id: { type: "string", readOnly: true, description: "Unique document ID." },
  slug: { anyOf: [{ type: "string" }, { type: "null" }], description: "URL-friendly document slug." },
  status: { type: "string", enum: ["draft", "published"], readOnly: true, description: "Publication status." },
  createdAt: { type: "string", format: "date-time", readOnly: true },
  updatedAt: { type: "string", format: "date-time", readOnly: true },
};

const UPLOAD_PROPERTIES: SchemaObj = {
  filename: { type: "string", readOnly: true },
  mimeType: { type: "string", readOnly: true },
  filesize: { type: "integer", readOnly: true },
  url: { type: "string", readOnly: true },
  width: { anyOf: [{ type: "integer" }, { type: "null" }], readOnly: true },
  height: { anyOf: [{ type: "integer" }, { type: "null" }], readOnly: true },
};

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
    ...SYSTEM_PROPERTIES,
    ...(upload ? UPLOAD_PROPERTIES : {}),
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
    $schema: JSON_SCHEMA_DRAFT,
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
    $schema: JSON_SCHEMA_DRAFT,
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
  const uploadKeys = isUploadCollection(collection) ? ["filename", "mimeType", "filesize", "url", "width", "height"] : [];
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
