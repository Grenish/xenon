/**
 * Shared AI field-action helpers (#28). Isomorphic: used identically by config validation,
 * server action authorization, and the Admin UI `<FieldAiActions>` control.
 */
import type { AiTask, FieldAiOptions, FieldType } from "./types";

export const AI_TASKS = ["summarize", "translate", "alt-text"] as const;
const AI_TASK_SET = new Set<string>(AI_TASKS);

/** Field types that accept generated plain-text / rich-text output from AI actions. */
export const AI_TEXT_FIELD_TYPES = new Set<FieldType>(["text", "textarea", "richText"]);

export function isAiTask(value: unknown): value is AiTask {
  return typeof value === "string" && AI_TASK_SET.has(value);
}

export interface ResolvedFieldAi {
  tasks: AiTask[];
  sourceField?: string;
}

/**
 * Resolves a field's effective opt-in AI tasks and optional `sourceField`.
 * Returns `null` when the field has not opted in or supports no allowed tasks.
 */
export function resolveFieldAi(
  field: { type: FieldType; admin?: { ai?: boolean | readonly AiTask[] | FieldAiOptions } },
  options: { isUpload?: boolean; allowedTasks?: readonly AiTask[] } = {},
): ResolvedFieldAi | null {
  const raw = field.admin?.ai;
  if (!raw || !AI_TEXT_FIELD_TYPES.has(field.type)) return null;

  let tasks: AiTask[];
  let sourceField: string | undefined;

  if (raw === true) {
    tasks = ["summarize", "translate"];
    if (options.isUpload && (field.type === "text" || field.type === "textarea")) {
      tasks.push("alt-text");
    }
  } else if (Array.isArray(raw)) {
    tasks = raw.filter(isAiTask);
  } else if (typeof raw === "object") {
    const cfg = raw as FieldAiOptions;
    tasks = cfg.tasks ? cfg.tasks.filter(isAiTask) : ["summarize", "translate"];
    if (!cfg.tasks && options.isUpload && (field.type === "text" || field.type === "textarea")) {
      tasks.push("alt-text");
    }
    if (typeof cfg.sourceField === "string" && cfg.sourceField.trim()) {
      sourceField = cfg.sourceField.trim();
    }
  } else {
    return null;
  }

  // `alt-text` only makes sense on upload collections' text/textarea fields.
  if (!options.isUpload || field.type === "richText") {
    tasks = tasks.filter((t) => t !== "alt-text");
  }

  if (options.allowedTasks) {
    const allowed = new Set<AiTask>(options.allowedTasks);
    tasks = tasks.filter((t) => allowed.has(t));
  }

  // Deduplicate while preserving order.
  const deduped = [...new Set(tasks)];
  if (!deduped.length) return null;
  return { tasks: deduped, ...(sourceField ? { sourceField } : {}) };
}

/** Extracts plain text from a string or ProseMirror/Tiptap JSON document for AI input. */
export function extractPlainTextForAi(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === "string") {
      parts.push(obj.text);
      return;
    }
    if (obj.type === "hardBreak") {
      parts.push("\n");
      return;
    }
    if (Array.isArray(obj.content)) {
      const before = parts.length;
      for (const child of obj.content) walk(child);
      if (
        parts.length > before &&
        (obj.type === "paragraph" || obj.type === "heading" || obj.type === "listItem" || obj.type === "blockquote")
      ) {
        parts.push("\n\n");
      }
    }
  };
  walk(value);
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

/** Converts plain text returned by `ai.generate` into a ProseMirror/Tiptap document when targeting `richText`. */
export function plainTextToRichTextDoc(text: string): { type: "doc"; content: Record<string, unknown>[] } {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  const paragraphs = normalized.split(/\n{2,}/).map((block) => {
    const lines = block.split("\n");
    const content: Record<string, unknown>[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) content.push({ type: "hardBreak" });
      if (lines[i]) content.push({ type: "text", text: lines[i] });
    }
    return content.length ? { type: "paragraph", content } : { type: "paragraph" };
  });
  return { type: "doc", content: paragraphs };
}
