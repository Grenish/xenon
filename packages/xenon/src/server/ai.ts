/**
 * Server-side execution and authorization for opt-in AI field actions (#28).
 * Bring-your-own function via `config.ai.generate`; zero AI SDK dependencies.
 */
import { extractPlainTextForAi, isAiTask, resolveFieldAi } from "../core/ai";
import { XenonError } from "../core/errors";
import { getGlobal } from "../core/global";
import type {
  AiFieldInfo,
  AiGenerateContext,
  AiImageContext,
  AiTask,
  Field,
  FieldsMap,
  XenonConfig,
  XenonUser,
} from "../core/types";
import { humanize } from "../ui/shared/client-config";
import { evaluateAccess } from "./access";
import { deniedFields, withoutDenied } from "./field-access";
import type { XenonInstance } from "./types";

export interface AiActionRequest {
  kind: "collection" | "global";
  collection: string;
  documentId?: string;
  /** Runtime dotted path (may include array/block indices, e.g. `"excerpt"`, `"seo.description"`, `"items.0.title"`). */
  field: string;
  task: AiTask;
  /** Working document data from the editor. Unreadable fields are stripped server-side before invoking `config.ai.generate`. */
  document?: Record<string, unknown>;
  /** Optional explicit plain-text input fallback when the field is not yet inside `document`. */
  input?: string;
  /** Target language or locale for `"translate"`. */
  locale?: string;
}

export interface AiActionResponse {
  text: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

interface ResolvedTargetField {
  field: Field;
  info: AiFieldInfo;
  schemaPath: string;
  /** Value at this runtime path in `workingDoc`. */
  value: unknown;
  /** Sibling object containing the field (for resolving sibling `sourceField`). */
  containerData: Record<string, unknown>;
  /** Sibling `FieldsMap` containing the field (for resolving sibling `sourceField`). */
  containerFields: FieldsMap;
}

function resolveFieldAtRuntimePath(
  rootFields: FieldsMap,
  rootDoc: Record<string, unknown>,
  rawPath: string,
): ResolvedTargetField | null {
  const parts = rawPath.split(".").filter(Boolean);
  if (!parts.length) return null;

  let currentFields: FieldsMap = rootFields;
  let currentData: Record<string, unknown> = rootDoc;
  const schemaParts: string[] = [];

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!;
    const fieldMap = currentFields as Record<string, Field>;
    if (!Object.hasOwn(fieldMap, seg)) return null;
    const field = fieldMap[seg]!;
    schemaParts.push(seg);

    if (i === parts.length - 1) {
      const schemaPath = schemaParts.join(".");
      const maxLength = field.type === "text" || field.type === "textarea" ? field.maxLength : undefined;
      return {
        field,
        schemaPath,
        value: currentData[seg],
        containerData: currentData,
        containerFields: currentFields,
        info: {
          name: seg,
          path: schemaPath,
          type: field.type,
          label: field.label ?? humanize(seg),
          ...(field.admin?.description ? { description: field.admin.description } : {}),
          ...(maxLength !== undefined ? { maxLength } : {}),
        },
      };
    }

    if (field.type === "group") {
      currentFields = field.fields;
      const nextVal = currentData[seg];
      currentData = isRecord(nextVal) ? nextVal : {};
      continue;
    }

    if (field.type === "array") {
      const idxRaw = parts[i + 1];
      if (!idxRaw || !/^\d+$/.test(idxRaw)) return null;
      const list = currentData[seg];
      const row = Array.isArray(list) ? list[Number(idxRaw)] : undefined;
      currentFields = field.fields;
      currentData = isRecord(row) ? row : {};
      i++; // consume numeric index
      continue;
    }

    if (field.type === "blocks") {
      const idxRaw = parts[i + 1];
      if (!idxRaw || !/^\d+$/.test(idxRaw)) return null;
      const list = currentData[seg];
      const row = Array.isArray(list) ? list[Number(idxRaw)] : undefined;
      if (!isRecord(row) || typeof row.blockType !== "string") return null;
      const block = field.blocks.find((b) => b.slug === row.blockType);
      if (!block) return null;
      schemaParts.push(block.slug);
      currentFields = block.fields;
      currentData = row;
      i++; // consume numeric index
      continue;
    }

    return null;
  }

  return null;
}

function resolveSourceField(
  sourceField: string,
  target: ResolvedTargetField,
  rootFields: FieldsMap,
  rootDoc: Record<string, unknown>,
): { field: Field; value: unknown } | null {
  // Check sibling first (e.g. inside the same group/row/block), then top-level dotted path.
  const sibMap = target.containerFields as Record<string, Field>;
  if (!sourceField.includes(".") && Object.hasOwn(sibMap, sourceField)) {
    return { field: sibMap[sourceField]!, value: target.containerData[sourceField] };
  }
  const parts = sourceField.split(".").filter(Boolean);
  let fields: FieldsMap = rootFields;
  let cur: Record<string, unknown> = rootDoc;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!;
    const map = fields as Record<string, Field>;
    if (!Object.hasOwn(map, seg)) return null;
    const f = map[seg]!;
    if (i === parts.length - 1) return { field: f, value: cur[seg] };
    if (f.type === "group") {
      fields = f.fields;
      cur = isRecord(cur[seg]) ? (cur[seg] as Record<string, unknown>) : {};
      continue;
    }
    return null;
  }
  return null;
}

/**
 * Runs a configured AI field action with full server-side authorization:
 * 1. Verifies `config.ai.generate` is configured (nothing runs without config).
 * 2. Verifies collection/global create or update access (and row-level existence on existing documents).
 * 3. Verifies target field opted into the requested task via `field.admin.ai` and is writable by `user`.
 * 4. Strips unreadable fields before reading `sourceField` or passing `document` to `config.ai.generate`.
 * 5. Runs optional `config.ai.access` check and validates upload image context for `"alt-text"`.
 */
export async function runAiFieldAction(
  config: XenonConfig,
  xenon: XenonInstance,
  input: AiActionRequest,
  user: XenonUser,
): Promise<AiActionResponse> {
  if (!config.ai || typeof config.ai.generate !== "function") {
    throw new XenonError("NOT_IMPLEMENTED", "AI field actions are not configured.");
  }
  if (!isAiTask(input.task)) {
    throw new XenonError("BAD_REQUEST", `Unknown AI task "${String(input.task)}".`);
  }
  if (config.ai.tasks && !config.ai.tasks.includes(input.task)) {
    throw new XenonError("FORBIDDEN", `AI task "${input.task}" is disabled in config.`);
  }
  if (input.kind !== "collection" && input.kind !== "global") {
    throw new XenonError("BAD_REQUEST", 'kind must be "collection" or "global".');
  }
  if (typeof input.collection !== "string" || !input.collection.trim()) {
    throw new XenonError("BAD_REQUEST", "collection is required.");
  }
  if (typeof input.field !== "string" || !input.field.trim()) {
    throw new XenonError("BAD_REQUEST", "field is required.");
  }

  let fields: FieldsMap;
  let isUpload = false;
  let storedDoc: Record<string, unknown> | null = null;
  const isCreate = input.kind === "collection" && !input.documentId;

  if (input.kind === "global") {
    const g = getGlobal(config, input.collection);
    if (!g) throw new XenonError("NOT_FOUND", `Global "${input.collection}" not found.`);
    await evaluateAccess("globals", g.slug, g.access?.update, "update", { user }, false);
    fields = g.fields;
    storedDoc = (await xenon.getGlobal({ slug: g.slug, draft: true, user, overrideAccess: false })) as Record<string, unknown> | null;
  } else {
    const col = xenon.getCollection(input.collection);
    if (!col) throw new XenonError("NOT_FOUND", `Collection "${input.collection}" not found.`);
    isUpload = Boolean(col.upload);
    const op = isCreate ? "create" : "update";
    const rule = await evaluateAccess("collections", col.slug, isCreate ? col.access?.create : col.access?.update, op, { user }, false);
    if (!isCreate && input.documentId) {
      // Enforce row-level update access / document existence.
      if (rule === true) {
        storedDoc = (await xenon.findById({
          collection: col.slug,
          id: input.documentId,
          draft: true,
          user,
          overrideAccess: false,
        })) as Record<string, unknown> | null;
      } else {
        const res = await xenon.find({
          collection: col.slug,
          where: { and: [{ id: { equals: input.documentId } }, rule] },
          limit: 1,
          draft: true,
          user,
          overrideAccess: false,
        });
        storedDoc = (res.docs[0] as Record<string, unknown> | undefined) ?? null;
      }
      if (!storedDoc) {
        throw new XenonError("FORBIDDEN", "You do not have permission to edit this document.");
      }
    }
    fields = col.fields;
  }

  const rawDoc = isRecord(input.document) ? structuredClone(input.document) : {};
  const fieldAccessArgs = {
    user,
    id: input.documentId,
    doc: storedDoc ?? undefined,
  };
  const [writeDenied, readDenied] = await Promise.all([
    deniedFields(fields, isCreate ? "create" : "update", fieldAccessArgs),
    deniedFields(fields, "read", fieldAccessArgs),
  ]);

  const sanitizedDoc = withoutDenied(fields, rawDoc, readDenied);
  const resolved = resolveFieldAtRuntimePath(fields, sanitizedDoc, input.field);
  if (!resolved) {
    throw new XenonError("BAD_REQUEST", `Unknown field "${input.field}".`);
  }

  if (writeDenied.has(resolved.field)) {
    throw new XenonError("FORBIDDEN", `You do not have permission to edit field "${resolved.schemaPath}".`);
  }

  const fieldAi = resolveFieldAi(resolved.field, { isUpload, allowedTasks: config.ai.tasks });
  if (!fieldAi || !fieldAi.tasks.includes(input.task)) {
    throw new XenonError("FORBIDDEN", `AI task "${input.task}" is not enabled for field "${resolved.schemaPath}".`);
  }

  if (config.ai.access) {
    const allowed = await config.ai.access({
      user,
      collection: input.collection,
      kind: input.kind,
      task: input.task,
      field: resolved.schemaPath,
    });
    if (!allowed) {
      throw new XenonError("FORBIDDEN", "You do not have permission to run AI field actions.");
    }
  }

  let locale: string | undefined;
  if (input.task === "translate") {
    locale = typeof input.locale === "string" ? input.locale.trim() : "";
    if (!locale) {
      throw new XenonError("BAD_REQUEST", "Please provide a target language or locale for translate.");
    }
  }

  let image: AiImageContext | undefined;
  if (input.task === "alt-text") {
    if (!isUpload) {
      throw new XenonError("BAD_REQUEST", "Alt text generation is only supported on upload collections.");
    }
    const metaSource = storedDoc ?? rawDoc;
    const url = typeof metaSource.url === "string" ? metaSource.url : "";
    const mimeType = typeof metaSource.mimeType === "string" ? metaSource.mimeType : "";
    const filename = typeof metaSource.filename === "string" ? metaSource.filename : "";
    if (!url || !mimeType.startsWith("image/")) {
      throw new XenonError("BAD_REQUEST", "Alt text generation requires a saved image upload.");
    }
    image = {
      url,
      mimeType,
      filename,
      width: typeof metaSource.width === "number" ? metaSource.width : null,
      height: typeof metaSource.height === "number" ? metaSource.height : null,
    };
  }

  let inputText: string;
  if (fieldAi.sourceField) {
    const source = resolveSourceField(fieldAi.sourceField, resolved, fields, sanitizedDoc);
    if (!source) {
      throw new XenonError("BAD_REQUEST", `Configured sourceField "${fieldAi.sourceField}" was not found.`);
    }
    if (readDenied.has(source.field)) {
      throw new XenonError("FORBIDDEN", `You do not have permission to read source field "${fieldAi.sourceField}".`);
    }
    inputText = extractPlainTextForAi(source.value);
  } else if (resolved.value !== undefined && resolved.value !== null) {
    inputText = extractPlainTextForAi(resolved.value);
  } else {
    inputText = typeof input.input === "string" ? input.input : "";
  }

  if (input.task !== "alt-text" && !inputText.trim()) {
    throw new XenonError(
      "BAD_REQUEST",
      fieldAi.sourceField
        ? `Add content to "${fieldAi.sourceField}" before running ${input.task}.`
        : `Add text to "${resolved.info.label}" before running ${input.task}.`,
    );
  }

  const ctx: AiGenerateContext = {
    task: input.task,
    input: inputText,
    field: resolved.info,
    collection: input.collection,
    kind: input.kind,
    ...(input.documentId ? { documentId: input.documentId } : {}),
    document: sanitizedDoc,
    ...(locale ? { locale } : {}),
    ...(image ? { image } : {}),
    user,
  };

  const generated = await config.ai.generate(ctx);
  if (typeof generated !== "string") {
    throw new Error("AI provider must return a string.");
  }
  return { text: generated };
}
