import { mapRichTextBlocks } from "../../core/rich-text-block-data";
import type { ClientField } from "../shared/client-config";

type Data = Record<string, unknown>;
export const isObject = (value: unknown): value is Data => value !== null && typeof value === "object" && !Array.isArray(value);
export function translationValue(field: ClientField, value: unknown, locale?: string): unknown {
  return field.localized && isObject(value) ? value[locale ?? field.defaultLocale ?? ""] : value;
}

export function isTextInput(field: ClientField): boolean {
  return field.type === "text" || field.type === "textarea" || field.type === "email" || field.type === "url" || field.type === "date";
}

export function withTranslation(field: ClientField, previous: unknown, next: unknown, locale?: string): unknown {
  const code = locale ?? field.defaultLocale;
  if (!field.localized || !code) return next;
  const value = next === "" && isTextInput(field) ? null : next;
  return { ...(isObject(previous) ? previous : {}), [code]: value };
}

/** Form data as the active translation for titles, slug previews and live previews. */
export function editorValues(fields: ClientField[], data: Data, locale?: string): Data {
  if (!locale) return data;
  const out = { ...data };
  for (const f of fields) {
    const value = data[f.name];
    if (f.localized) out[f.name] = translationValue(f, value, locale);
    else if (f.type === "group" && isObject(value)) out[f.name] = editorValues(f.fields ?? [], value, locale);
    else if (f.type === "richText" && f.blocks?.length) {
      out[f.name] = mapRichTextBlocks(value, (slug, row) => editorValues(f.blocks?.find(b => b.slug === slug)?.fields ?? [], row, locale));
    } else if ((f.type === "array" || f.type === "blocks") && Array.isArray(value)) {
      out[f.name] = value.map(row => isObject(row) ? editorValues(f.fields ?? f.blocks?.find(b => b.slug === row.blockType)?.fields ?? [], row, locale) : row);
    }
  }
  return out;
}

export function filled(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return !!value.trim();
  if (Array.isArray(value)) return value.some(filled);
  if (isObject(value)) {
    if (value.type === "doc") return Array.isArray(value.content) && value.content.some(n => isObject(n) && (n.type !== "paragraph" || filled(n.content)));
    return Object.entries(value).some(([k, v]) => k !== "id" && k !== "blockType" && filled(v));
  }
  return true;
}

export function translationStatus(fields: ClientField[], data: Data, code: string): [number, number] {
  let complete = 0, total = 0;
  function visit(schema: ClientField[], row: Data) {
    for (const field of schema) {
      if (field.admin.hidden) continue;
      const value = row[field.name];
      if (field.localized) {
        total++;
        if (isObject(value) && filled(value[code])) complete++;
      } else if (field.type === "group") visit(field.fields ?? [], isObject(value) ? value : {});
      else if (field.type === "richText" && field.blocks?.length) {
        mapRichTextBlocks(value, (slug, item) => { visit(field.blocks?.find(b => b.slug === slug)?.fields ?? [], item); return item; });
      } else if ((field.type === "blocks" || field.type === "array") && Array.isArray(value)) {
        for (const item of value) if (isObject(item)) visit(field.fields ?? field.blocks?.find(b => b.slug === item.blockType)?.fields ?? [], item);
      }
    }
  }
  visit(fields, data);
  return [complete, total];
}

/**
 * The document as AI field actions see it (#26 × #28): the language being edited, with untranslated
 * top-level fields filled from the default language, so "Translate" on an empty translation has
 * something to translate.
 */
export function aiSourceValues(fields: ClientField[], data: Data, locale: string | undefined, defaultLocale: string | undefined): Data {
  const current = editorValues(fields, data, locale);
  if (!locale || !defaultLocale || locale === defaultLocale) return current;
  const fallback = editorValues(fields, data, defaultLocale);
  const out = { ...current };
  for (const f of fields) {
    if (f.localized && (out[f.name] === null || out[f.name] === undefined || out[f.name] === "")) out[f.name] = fallback[f.name];
  }
  return out;
}
