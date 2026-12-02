import { english, type Translate } from "../admin/messages";
/**
 * Pure, framework-independent state & validation logic for the multi-file upload queue (#25).
 * Kept free of React/DOM imports so it is directly unit-testable in `bun:test`.
 */
import type { ClientCollection, ClientField } from "../shared/client-config";
import { documentSummaryTitle, type AdminDoc, type DocSummary } from "../shared/services";
import { translationValue, withTranslation } from "./locale-values";
import { initialData, validateFields } from "./model";

const ACTIVE_EXTENSIONS = new Set(["html", "htm", "xhtml", "svg", "svgz", "xml", "js", "mjs", "cjs"]);
const ACTIVE_MIMES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/xml",
  "application/xml",
  "text/javascript",
  "application/javascript",
]);

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
};

export interface QueuedFileLike {
  name: string;
  type: string;
  size: number;
}

/** Converts a filename like `"hero-banner_v2.png"` into a clean human-readable label `"Hero banner v2"`. */
export function titleFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf(".");
  const stem = dot >= 0 ? base.slice(0, dot) : base;
  const cleaned = stem
    .replace(/[-_.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Untitled";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function isEditableText(field: ClientField | undefined): field is ClientField {
  return Boolean(
    field &&
      (field.type === "text" || field.type === "textarea") &&
      !field.admin.hidden &&
      !field.admin.readOnly,
  );
}

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

/**
 * Builds initial form data for a newly queued upload row, prefilling the collection's title/alt
 * text field from the filename while leaving other required fields empty so the UI prompts inline.
 */
export function prefillUploadData(collection: ClientCollection, filename: string): Record<string, unknown> {
  const data = initialData(collection, null);
  const label = titleFromFilename(filename);

  const byName = new Map(collection.fields.map((f) => [f.name, f]));
  const target =
    (collection.admin.useAsTitle ? byName.get(collection.admin.useAsTitle) : undefined) ??
    byName.get("alt") ??
    byName.get("title") ??
    collection.fields.find((f) => f.required && isEditableText(f));

  if (isEditableText(target) && isEmptyValue(translationValue(target, data[target.name]))) {
    const title = target.maxLength ? label.slice(0, target.maxLength) : label;
    data[target.name] = withTranslation(target, data[target.name], title);
  }
  return data;
}

function fileExt(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function mimeMatches(type: string, allowed: readonly string[]): boolean {
  return allowed.some((pattern) =>
    pattern.endsWith("/*") ? type.startsWith(pattern.slice(0, -1)) : pattern === type,
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Client-side pre-flight check for a queued file (MIME type, extension safety, `imagesOnly`, `maxFileSize`).
 * Returns an actionable error string, or `null` when valid.
 */
export function validateQueuedFile(
  file: QueuedFileLike,
  collection: ClientCollection,
  options: { imagesOnly?: boolean } = {},
  t: Translate = english,
): string | null {
  const ext = fileExt(file.name);
  const rawMime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const effectiveMime = rawMime || (ext ? EXT_TO_MIME[ext] ?? "" : "");

  if (ACTIVE_EXTENSIONS.has(ext) || ACTIVE_MIMES.has(rawMime)) {
    return t("field.fileType", { type: rawMime || "." + ext });
  }
  if (options.imagesOnly && !effectiveMime.startsWith("image/")) {
    return t("field.imagesOnly");
  }
  if (collection.upload) {
    const { mimeTypes, maxFileSize } = collection.upload;
    if (mimeTypes?.length && (!effectiveMime || !mimeMatches(effectiveMime, mimeTypes))) {
      return t("field.acceptedTypes", { type: effectiveMime || t("field.unknownType"), accepted: mimeTypes.join(", ") });
    }
    if (maxFileSize !== null && file.size > maxFileSize) {
      return t("field.fileSize", { limit: formatBytes(maxFileSize) });
    }
  }
  return null;
}

/** Returns field validation errors (including missing required fields) for a queued row. */
export function missingRequiredFields(
  collection: ClientCollection,
  data: Record<string, unknown>,
  t: Translate = english,
): Record<string, string> {
  return validateFields(collection.fields, data, false, undefined, t);
}

/** Converts an uploaded `AdminDoc` into a rich `DocSummary` (including dimensions, alt, blur, and focal point). */
export function summaryFromAdminDoc(
  collection: ClientCollection,
  doc: AdminDoc,
  fallbackTitle?: string,
): DocSummary {
  return {
    id: doc.id,
    title: documentSummaryTitle(doc.data, collection.admin.useAsTitle, fallbackTitle ?? "Untitled"),
    status: doc.status,
    updatedAt: doc.updatedAt,
    url: typeof doc.data.url === "string" ? doc.data.url : null,
    mimeType: typeof doc.data.mimeType === "string" ? doc.data.mimeType : null,
    filename: typeof doc.data.filename === "string" ? doc.data.filename : null,
    width: typeof doc.data.width === "number" ? doc.data.width : null,
    height: typeof doc.data.height === "number" ? doc.data.height : null,
    alt: typeof doc.data.alt === "string" ? doc.data.alt : null,
    blurDataURL: typeof doc.data.blurDataURL === "string" ? doc.data.blurDataURL : null,
    focalX: typeof doc.data.focalX === "number" ? doc.data.focalX : null,
    focalY: typeof doc.data.focalY === "number" ? doc.data.focalY : null,
  };
}
