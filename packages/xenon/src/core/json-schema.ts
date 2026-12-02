/**
 * Neutral JSON Schema 2020-12 builders for Xenon collections, globals, and fields.
 * Shared by both MCP (`xenon-cms/mcp`) and OpenAPI 3.1 (`generateOpenApiSpec`) so schemas never drift.
 * Isomorphic: zero Node, React, or MCP SDK imports.
 */
import type { AnyBlock, Field, FieldsMap, StandardSchemaV1 } from "./types";
import { selectOptionValues } from "./validation";

export type SchemaMode = "read" | "create" | "update" | "draft";
export type JsonSchemaObject = Record<string, unknown>;

export const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const ROW_ID_PATTERN = "^[A-Za-z0-9_-]+$";

function joinParts(parts: readonly (string | undefined | null | false)[]): string | undefined {
  const clean = parts
    .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    .map((p) => p.trim());
  return clean.length ? clean.join(" ") : undefined;
}

export function isFieldRequired(field: Field): boolean {
  if (field.type === "group") return hasRequiredVisibleField(field.fields);
  return field.required === true;
}

export function isRequiredOnCreate(field: Field, denied?: Set<Field>): boolean {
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

/** Wraps a JSON Schema 2020-12 schema to also accept `null` while preserving metadata annotations. */
export function makeNullableSchema(schema: JsonSchemaObject): JsonSchemaObject {
  const keys = Object.keys(schema);
  const meaningful = keys.filter((k) => k !== "description" && k !== "title" && k !== "readOnly");
  if (meaningful.length === 0) return schema;

  const { description, title, readOnly, ...rest } = schema;
  const wrapped: JsonSchemaObject = {
    anyOf: [rest, { type: "null" }],
  };
  if (title !== undefined) wrapped.title = title;
  if (description !== undefined) wrapped.description = description;
  if (readOnly !== undefined) wrapped.readOnly = readOnly;
  return wrapped;
}

function extractStandardJsonSchema(schema: StandardSchemaV1 | undefined): JsonSchemaObject | null {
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

export function richTextJsonSchema(): JsonSchemaObject {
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

function rowIdSchema(): JsonSchemaObject {
  return {
    type: "string",
    minLength: 1,
    maxLength: 64,
    pattern: ROW_ID_PATTERN,
    description: "Optional stable row ID (auto-generated when omitted).",
  };
}

export interface BuildFieldsSchemaOptions {
  mode: SchemaMode;
  denied?: Set<Field>;
  readOnly?: Set<Field>;
  includeRowId?: boolean;
}

export function buildBlockItemSchema(
  block: AnyBlock,
  options: Omit<BuildFieldsSchemaOptions, "includeRowId">,
): JsonSchemaObject {
  const nested = buildFieldsObjectSchema(block.fields, { ...options, includeRowId: true });
  const properties: JsonSchemaObject = {
    blockType: { const: block.slug },
    ...(nested.properties as JsonSchemaObject),
  };
  const nestedRequired = Array.isArray(nested.required) ? (nested.required as string[]) : [];
  const required = ["blockType", ...nestedRequired];
  const out: JsonSchemaObject = {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
  if (block.labels?.singular) out.title = block.labels.singular;
  if (block.admin?.description) out.description = block.admin.description;
  return out;
}

function buildFieldValueSchema(
  field: Field,
  options: Omit<BuildFieldsSchemaOptions, "includeRowId">,
): JsonSchemaObject | null {
  const { mode, denied, readOnly } = options;
  switch (field.type) {
    case "text": {
      const s: JsonSchemaObject = { type: "string" };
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
      const s: JsonSchemaObject = { type: "string" };
      if (field.minLength !== undefined) s.minLength = field.minLength;
      if (field.maxLength !== undefined) s.maxLength = field.maxLength;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "number": {
      const s: JsonSchemaObject = { type: field.integer ? "integer" : "number" };
      if (field.min !== undefined) s.minimum = field.min;
      if (field.max !== undefined) s.maximum = field.max;
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "boolean": {
      const s: JsonSchemaObject = { type: "boolean" };
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "select": {
      const values = selectOptionValues(field.options);
      const s: JsonSchemaObject = field.hasMany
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
        "Tables: table > tableRow > tableHeader|tableCell (attrs colspan, rowspan), cells contain paragraphs.",
        'Link to a document with a link mark { type: "link", attrs: { href, docId, docCollection } }; href is refreshed from the target on read.',
      ];
      if (field.blocks?.length) {
        notes.push(
          'Embedded blocks: { type: "xenonBlock", attrs: { id, blockType, data } }. ' +
            field.blocks
              .map(
                (b) =>
                  `Block "${b.slug}" data: ${JSON.stringify(
                    buildFieldsObjectSchema(b.fields, { mode: mode === "update" ? "create" : mode }),
                  )}`,
              )
              .join(" "),
        );
      }
      const desc = fieldDescription(field, mode, notes.join(" "));
      if (desc) s.description = desc;
      return s;
    }
    case "media":
    case "relation": {
      const item: JsonSchemaObject = { type: "string", minLength: 1 };
      const s: JsonSchemaObject = field.hasMany ? { type: "array", items: item } : item;
      const hint = field.hasMany
        ? `Array of document IDs in "${field.relationTo}".`
        : `Document ID in "${field.relationTo}".`;
      const desc = fieldDescription(field, mode, hint);
      if (desc) s.description = desc;
      return s;
    }
    case "date": {
      const time = field.time === true;
      const s: JsonSchemaObject = { type: "string", format: time ? "date-time" : "date" };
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
      const s: JsonSchemaObject = { type: "string", format: "email" };
      const desc = fieldDescription(field, mode);
      if (desc) s.description = desc;
      return s;
    }
    case "url": {
      const s: JsonSchemaObject = { type: "string", format: "uri" };
      const protocols = field.protocols?.length ? `Allowed schemes: ${field.protocols.join(", ")}.` : undefined;
      const desc = fieldDescription(field, mode, protocols);
      if (desc) s.description = desc;
      return s;
    }
    case "json": {
      const extracted = extractStandardJsonSchema(field.schema);
      const s: JsonSchemaObject = extracted ? { ...extracted } : {};
      const desc = fieldDescription(field, mode, extracted ? undefined : "Any valid JSON value.");
      if (desc && !s.description) s.description = desc;
      return s;
    }
    case "group": {
      const nested = buildFieldsObjectSchema(field.fields, { mode, denied, readOnly });
      const nestedProps = nested.properties as JsonSchemaObject;
      if (Object.keys(field.fields).length > 0 && Object.keys(nestedProps).length === 0) {
        return null;
      }
      const desc = fieldDescription(field, mode);
      if (desc) nested.description = desc;
      return nested;
    }
    case "array": {
      const rowMode: SchemaMode = mode === "update" ? "create" : mode;
      const rowSchema = buildFieldsObjectSchema(field.fields, {
        mode: rowMode,
        denied,
        readOnly,
        includeRowId: true,
      });
      const s: JsonSchemaObject = { type: "array", items: rowSchema };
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
      const variants = field.blocks.map((b) => buildBlockItemSchema(b, { mode: itemMode, denied, readOnly }));
      const s: JsonSchemaObject = {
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
      throw new Error(`[xenon] Unknown field type: ${JSON.stringify(unknownField)}`);
    }
  }
}

/**
 * Single hook deciding one field's JSON Schema 2020-12 representation (including nullability & `readOnly`)
 * and whether the property is required on its parent object.
 * Designed as one entry point so localization (#26) can wrap localized fields cleanly in a single place.
 */
export function buildFieldSchema(
  field: Field,
  options: Omit<BuildFieldsSchemaOptions, "includeRowId">,
): { schema: JsonSchemaObject; required: boolean } | null {
  const { mode, denied, readOnly } = options;
  if (denied?.has(field)) return null;
  const raw = buildFieldValueSchema(field, options);
  if (!raw) return null;

  let prop = raw;
  let required = false;
  if (mode === "read" && readOnly?.has(field)) {
    prop = { ...prop, readOnly: true };
  }

  if (mode === "draft") {
    prop = makeNullableSchema(prop);
  } else if (mode === "create") {
    if (isRequiredOnCreate(field, denied)) {
      required = true;
    } else if (!isFieldRequired(field)) {
      prop = makeNullableSchema(prop);
    }
  } else if (mode === "update") {
    if (!isFieldRequired(field)) {
      prop = makeNullableSchema(prop);
    }
  } else if (mode === "read") {
    if (isFieldRequired(field)) {
      required = true;
    } else {
      prop = makeNullableSchema(prop);
    }
  }

  // Localized fields (#26) also accept a locale map (`{ en: …, fr: … }`), e.g. for `locale: "all"`.
  const schema = field.localized
    ? { anyOf: [prop, { type: "object", additionalProperties: makeNullableSchema(raw) }], "x-xenon-localized": true }
    : prop;
  return { schema, required };
}

/** Converts a Xenon `FieldsMap` to a JSON Schema 2020-12 `object` definition, omitting denied fields. */
export function buildFieldsObjectSchema(fields: FieldsMap, options: BuildFieldsSchemaOptions): JsonSchemaObject {
  const properties: JsonSchemaObject = {};
  const required: string[] = [];

  if (options.includeRowId) {
    properties.id = rowIdSchema();
  }

  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    const built = buildFieldSchema(field, options);
    if (!built) continue;
    properties[key] = built.schema;
    if (built.required) required.push(key);
  }

  const out: JsonSchemaObject = {
    type: "object",
    properties,
    additionalProperties: false,
  };
  if (required.length) out.required = required;
  return out;
}

export function collectQueryableFields(fields: FieldsMap, denied?: Set<Field>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    if (denied?.has(field)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (field.type === "group") {
      out.push(...collectQueryableFields(field.fields, denied, path));
    } else {
      out.push(path);
    }
  }
  return out;
}

export const SYSTEM_JSON_SCHEMA_PROPERTIES: JsonSchemaObject = {
  id: { type: "string", readOnly: true, description: "Unique document ID." },
  slug: { anyOf: [{ type: "string" }, { type: "null" }], description: "URL-friendly document slug." },
  status: { type: "string", enum: ["draft", "published"], readOnly: true, description: "Publication status." },
  createdAt: { type: "string", format: "date-time", readOnly: true },
  updatedAt: { type: "string", format: "date-time", readOnly: true },
};

export const UPLOAD_META_INPUT_PROPERTIES: JsonSchemaObject = {
  focalX: {
    anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }],
    description: "Normalized horizontal focal point (0 = left, 0.5 = center, 1 = right).",
  },
  focalY: {
    anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }],
    description: "Normalized vertical focal point (0 = top, 0.5 = center, 1 = bottom).",
  },
  blurDataURL: {
    anyOf: [{ type: "string" }, { type: "null" }],
    description: "Small base64 data:image/* placeholder (LQIP, max 16 KiB).",
  },
};

export const UPLOAD_JSON_SCHEMA_PROPERTIES: JsonSchemaObject = {
  filename: { type: "string", readOnly: true },
  mimeType: { type: "string", readOnly: true },
  filesize: { type: "integer", readOnly: true },
  url: { type: "string", readOnly: true },
  width: { anyOf: [{ type: "integer" }, { type: "null" }], readOnly: true },
  height: { anyOf: [{ type: "integer" }, { type: "null" }], readOnly: true },
  ...UPLOAD_META_INPUT_PROPERTIES,
};
