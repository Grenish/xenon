import { english, type Translate } from "../admin/messages";
import { isConditionMet } from "../../core/condition";
import { isTextInput, translationValue } from "./locale-values";
import { newRowId } from "../../core/row-id";
import type { ClientBlock, ClientCollection, ClientField } from "../shared/client-config";
import type { AdminDoc } from "../shared/services";
import { normalizeRichText } from "./rich-text-schema";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Joins an error path: `links.0.href`. */
export function fieldPath(prefix: string | undefined, name: string | number): string {
  return prefix ? `${prefix}.${name}` : String(name);
}

/**
 * The editor's form of one value: defaults filled in (containers → `{}` / `[]`, recursively) and rich
 * text held in the editor's own normalized form, so an untouched document is never "dirty".
 */
function formValue(field: ClientField, stored: unknown, present: boolean): unknown {
  if (field.localized && field.defaultLocale) {
    const source = isRecord(stored) ? stored : {};
    const plain = { ...field, localized: false };
    const entries = Object.entries(source).map(([code, value]) => [code, value == null && code !== field.defaultLocale ? null : formValue(plain, value, true)]);
    if (!Object.hasOwn(source, field.defaultLocale)) {
      const value = formValue(plain, undefined, false);
      if (value !== undefined) entries.push([field.defaultLocale, value]);
    }
    return Object.fromEntries(entries);
  }
  let value = present ? structuredClone(stored) : undefined;
  if (value == null && field.defaultValue !== undefined) value = structuredClone(field.defaultValue);
  switch (field.type) {
    case "richText":
      return value != null ? normalizeRichText(value) : value;
    case "group":
      return formData(field.fields ?? [], isRecord(value) ? value : {});
    case "array":
      return (Array.isArray(value) ? value : []).map((row) => ({ ...formData(field.fields ?? [], isRecord(row) ? row : {}), id: isRecord(row) && typeof row.id === "string" ? row.id : newRowId() }));
    case "blocks":
      return (Array.isArray(value) ? value : []).flatMap((item) => {
        const block = isRecord(item) ? field.blocks?.find((b) => b.slug === item.blockType) : undefined;
        // Items of a block type removed from the config can't be edited; they are dropped on the next save.
        if (!block || !isRecord(item)) return [];
        return [{ ...formData(block.fields, item), id: typeof item.id === "string" ? item.id : newRowId(), blockType: block.slug }];
      });
    default:
      return value;
  }
}

function formData(fields: ClientField[], source: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const value = formValue(field, source[field.name], Object.hasOwn(source, field.name));
    if (value !== undefined) data[field.name] = value;
  }
  return data;
}

export function initialData(collection: { fields: ClientField[] }, doc: AdminDoc | null): Record<string, unknown> {
  return formData(collection.fields, doc?.data ?? {});
}

/** A new `array` row with its fields' defaults. */
export function newArrayRow(field: ClientField): Record<string, unknown> {
  return { ...formData(field.fields ?? [], {}), id: newRowId() };
}

/** A new `blocks` item of type `block` with its fields' defaults. */
export function newBlock(block: ClientBlock): Record<string, unknown> {
  return { ...formData(block.fields, {}), id: newRowId(), blockType: block.slug };
}

function normalizeValue(field: ClientField, value: unknown): unknown {
  if (field.localized && isRecord(value)) {
    // The input clears its active slot on edit. An untouched empty string from the API is explicit.
    if (isTextInput(field)) return value;
    return Object.fromEntries(Object.entries(value).map(([code, v]) => [code, normalizeValue({ ...field, localized: false }, v)]));
  }
  if (isTextInput(field) && value === "" && field.defaultValue !== "") {
    return null;
  }
  if (field.type === "group" && isRecord(value)) return normalizeFormData(field.fields ?? [], value);
  if (field.type === "array" && Array.isArray(value)) {
    return value.map((row) => (isRecord(row) ? { ...normalizeFormData(field.fields ?? [], row), id: row.id } : row));
  }
  if (field.type === "blocks" && Array.isArray(value)) {
    return value.map((item) => {
      const block = isRecord(item) ? field.blocks?.find((b) => b.slug === item.blockType) : undefined;
      return block && isRecord(item) ? { ...normalizeFormData(block.fields, item), id: item.id, blockType: item.blockType } : item;
    });
  }
  return value;
}

/**
 * Normalizes form data before submission: cleared text-like inputs (`""`) become `null` (unless the
 * field explicitly defaults to `""`) so optional/draft `minLength` and `pattern` checks don't reject
 * cleared inputs on the server. Recurses into groups, array rows and blocks.
 */
export function normalizeFormData(fields: ClientField[], data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const field of fields) if (Object.hasOwn(out, field.name)) out[field.name] = normalizeValue(field, out[field.name]);
  return out;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatBound(value: string, time: boolean | undefined): string {
  const date = new Date(time ? value : `${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return time ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : date.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function rowCount(field: ClientField, count: number, draft: boolean, t: Translate): string | null {
  const min = draft ? 0 : Math.max(field.minRows ?? 0, field.required ? 1 : 0);
  if (count < min) return field.required && min === 1 ? t("field.required", { label: field.label }) : t(min === 1 ? "field.minItem" : "field.minItems", { min });
  if (field.maxRows !== undefined && count > field.maxRows) return t(field.maxRows === 1 ? "field.maxItem" : "field.maxItems", { max: field.maxRows });
  return null;
}

/**
 * Client-side checks mirroring the server's built-in rules, keyed by dotted path (`links.0.href`).
 * The server stays authoritative; this only gives instant feedback.
 */
export function validateFields(fields: ClientField[], data: Record<string, unknown>, draft: boolean, prefix?: string, t: Translate = english): Record<string, string> {
  const errors: Record<string, string> = {};
  const siblings = fields.some(f => f.localized && f.defaultLocale) ? Object.fromEntries(fields.map(f => [f.name, translationValue(f, data[f.name])])) : data;
  for (const field of fields) {
    if (field.admin.readOnly || field.admin.hidden) continue;
    // A hidden (condition not met) field keeps its value: only its format is checked, like in a draft.
    if (!draft && !isConditionMet(field.admin.condition, siblings)) {
      Object.assign(errors, validateFields([{ ...field, admin: { ...field.admin, condition: undefined } }], data, true, prefix, t));
      continue;
    }
    const key = fieldPath(prefix, field.name);
    const value = data[field.name];
    if (field.localized && field.defaultLocale) {
      const map = isRecord(value) ? value : {};
      for (const code of new Set([field.defaultLocale, ...Object.keys(map)])) {
        const primary = code === field.defaultLocale;
        if (!primary && map[code] == null) continue;
        const slot = { ...field, localized: false, name: code, required: primary && field.required, admin: { ...field.admin, condition: undefined } };
        Object.assign(errors, validateFields([slot], map, draft || !primary, key, t));
      }
      continue;
    }
    if (field.type === "group") {
      Object.assign(errors, validateFields(field.fields ?? [], isRecord(value) ? value : {}, draft, key, t));
      continue;
    }
    if (field.type === "array" || field.type === "blocks") {
      const rows = Array.isArray(value) ? value : [];
      const count = rowCount(field, rows.length, draft, t);
      if (count) errors[key] = count;
      rows.forEach((row, i) => {
        if (!isRecord(row)) return;
        const rowFields = field.type === "array" ? field.fields : field.blocks?.find((b) => b.slug === row.blockType)?.fields;
        Object.assign(errors, validateFields(rowFields ?? [], row, draft, fieldPath(key, i), t));
      });
      continue;
    }
    if (value == null || value === "") {
      if (field.required && !draft && field.defaultValue === undefined) errors[key] = t("field.required", { label: field.label });
      continue;
    }
    if (typeof value === "string" && (field.type === "text" || field.type === "textarea")) {
      if (field.minLength !== undefined && value.length < field.minLength) errors[key] = t("field.minLength", { min: field.minLength });
      else if (field.maxLength !== undefined && value.length > field.maxLength) errors[key] = t("field.maxLength", { max: field.maxLength });
      else if (field.type === "text" && field.pattern) {
        try {
          if (!new RegExp(field.pattern.source, field.pattern.flags).test(value)) {
            errors[key] = t("field.pattern", { label: field.label });
          }
        } catch {
          // Server validation still enforces the real RegExp if flags/source fail to reconstruct.
        }
      }
    }
    if (field.type === "email" && (typeof value !== "string" || !EMAIL_RE.test(value))) errors[key] = t("field.email");
    if (field.type === "url") {
      let parsed: URL | null = null;
      try { parsed = new URL(String(value)); } catch { /* invalid */ }
      if (!parsed) errors[key] = t("field.url");
      else if (field.protocols && !field.protocols.includes(parsed.protocol.slice(0, -1).toLowerCase())) {
        errors[key] = t("field.protocols", { protocols: field.protocols.map(p => p + ":").join(t("field.or")) });
      }
    }
    if (field.type === "date" && typeof value === "string") {
      const ok = field.time ? !Number.isNaN(Date.parse(value)) : DATE_RE.test(value);
      // Date-times compare as instants (bounds may carry offsets); dates compare as YYYY-MM-DD strings.
      const before = (a: string, b: string) => (field.time ? Date.parse(a) < Date.parse(b) : a < b);
      if (!ok) errors[key] = field.time ? t("field.datetime") : t("field.date");
      else if (field.minDate && before(value, field.minDate)) errors[key] = t("field.minDate", { date: formatBound(field.minDate, field.time) });
      else if (field.maxDate && before(field.maxDate, value)) errors[key] = t("field.maxDate", { date: formatBound(field.maxDate, field.time) });
    }
    if (field.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) errors[key] = t("field.number");
      else if (field.integer && !Number.isInteger(value)) errors[key] = t("field.integer");
      else if (field.min !== undefined && value < field.min) errors[key] = t("field.minNumber", { min: field.min });
      else if (field.max !== undefined && value > field.max) errors[key] = t("field.maxNumber", { max: field.max });
    }
  }
  return errors;
}

export function documentTitle(collection: ClientCollection, data: Record<string, unknown>, t: Translate = english): string {
  const title = collection.admin.useAsTitle ? data[collection.admin.useAsTitle] : undefined;
  return typeof title === "string" && title.trim() ? title : t("field.untitled", { collection: collection.labels.singular.toLowerCase() });
}
