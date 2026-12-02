import { mapRichTextBlocks } from "./rich-text-block-data";
import type { Field, FieldsMap, XenonConfigInput } from "./types";
import { mergeUpdate } from "./defaults";
import { XenonConfigError, XenonError } from "./errors";

export interface ContentLocale {
  code: string;
  label?: string;
  fallback?: string | readonly string[];
}

export interface LocalizationConfig {
  locales: readonly (string | ContentLocale)[];
  defaultLocale: string;
  /** Follow configured fallbacks and finally defaultLocale. Default true. */
  fallback?: boolean;
}

export interface LocaleOptions {
  /** A configured code, or "all" for translation maps. Defaults to the default locale. */
  locale?: string;
  /** Override the fallback chain, or disable fallback for this call. */
  fallbackLocale?: string | false;
}

export interface Locales {
  locales: { code: string; label: string }[];
  defaultLocale: string;
  chains: ReadonlyMap<string, readonly string[]>;
  fallback: boolean;
}

type Data = Record<string, unknown>;
const isRecord = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (message: string): never => { throw new XenonConfigError(`[xenon] Invalid localization: ${message}`); };
const configs = new WeakMap<LocalizationConfig, Locales>();

export function localesOf(config: LocalizationConfig | undefined): Locales | undefined {
  if (config === undefined) return undefined;
  const cached = configs.get(config);
  if (cached) return cached;
  if (!config || !Array.isArray(config.locales) || !config.locales.length) bad("locales must be a non-empty array.");
  if (config.fallback !== undefined && typeof config.fallback !== "boolean") bad("fallback must be a boolean.");
  const entries: ContentLocale[] = config.locales.map(l => typeof l === "string" ? { code: l } : l);
  const parents = new Map<string, readonly string[]>();
  const codes = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.code !== "string" || !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(entry.code) ||
        ["all", "false"].includes(entry.code.toLowerCase()) || Object.hasOwn(Object.prototype, entry.code)) bad("use a language code such as en or fr-CA.");
    if (codes.has(entry.code.toLowerCase())) bad(`duplicate locale "${entry.code}".`);
    codes.add(entry.code.toLowerCase());
    if (entry.label !== undefined && (typeof entry.label !== "string" || !entry.label.trim())) bad("locale labels must be non-empty strings.");
    const fallback = entry.fallback ?? [];
    if (typeof fallback !== "string" && !Array.isArray(fallback)) bad("a locale fallback must be a code or an array of codes.");
    parents.set(entry.code, typeof fallback === "string" ? [fallback] : fallback);
  }
  if (!parents.has(config.defaultLocale)) bad("defaultLocale must be one of the configured locales.");
  const chains = new Map<string, readonly string[]>();
  function chain(code: string, visiting: Set<string>): readonly string[] {
    const known = chains.get(code);
    if (known) return known;
    if (!parents.has(code)) bad(`unknown fallback locale "${code}".`);
    if (visiting.has(code)) bad(`cyclic fallback at "${code}".`);
    visiting.add(code);
    const result = [...new Set([code, ...parents.get(code)!.flatMap(p => chain(p, visiting))])];
    visiting.delete(code);
    chains.set(code, result);
    return result;
  }
  for (const code of parents.keys()) chain(code, new Set());
  const result = { locales: entries.map(l => ({ code: l.code, label: l.label ?? l.code })), defaultLocale: config.defaultLocale, chains, fallback: config.fallback !== false };
  configs.set(config, result);
  return result;
}

export function localeChain(loc: Locales | undefined, options: LocaleOptions = {}): readonly string[] {
  const { locale, fallbackLocale } = options;
  if (!loc) {
    if (locale !== undefined || fallbackLocale !== undefined) throw new XenonError("BAD_REQUEST", "Localization is not configured.");
    return [];
  }
  const code = locale === "all" ? loc.defaultLocale : locale ?? loc.defaultLocale;
  if (!loc.chains.has(code) || (fallbackLocale !== undefined && fallbackLocale !== false && !loc.chains.has(fallbackLocale))) {
    throw new XenonError("BAD_REQUEST", "Unknown content locale.");
  }
  // Raw reads keep maps. Filters and sorts always use the default slot for this view.
  if (locale === "all" || fallbackLocale === false || (fallbackLocale === undefined && !loc.fallback)) return [code];
  return [...new Set([code, ...loc.chains.get(fallbackLocale ?? code)!, loc.defaultLocale])];
}

/** Secondary slots may be absent, including containers with required children or defaults. */
export const OPTIONAL_TRANSLATION = Symbol("xenon.optionalTranslation");
export function optionalTranslation(field: Field): boolean {
  return OPTIONAL_TRANSLATION in field;
}

function mapChildFields(field: Field, map: (fields: FieldsMap) => FieldsMap): Field {
  if (field.type === "group" || field.type === "array") {
    const fields = map(field.fields);
    if (fields !== field.fields) return { ...field, fields };
  }
  if (field.type === "blocks" || (field.type === "richText" && field.blocks)) {
    const blocks = field.blocks!.map(block => {
      const fields = map(block.fields);
      return fields === block.fields ? block : { ...block, fields };
    });
    if (blocks.some((b, i) => b !== field.blocks![i])) return { ...field, blocks };
  }
  return field;
}

export function validateLocalization(config: XenonConfigInput): void {
  const loc = localesOf(config.localization);
  const translations = config.admin?.translations;
  if (translations !== undefined && (!isRecord(translations) || Object.values(translations).some(dict => !isRecord(dict) || Object.values(dict).some(message => typeof message !== "string")))) {
    bad("admin.translations must map language codes to string dictionaries.");
  }
  const walk = (fields: FieldsMap, path: string, inside: boolean): void => {
    for (const [key, field] of Object.entries(fields)) {
      const at = `${path}.${key}`;
      if (field.localized !== undefined && typeof field.localized !== "boolean") bad(`${at}.localized must be a boolean.`);
      if (field.localized && !loc) bad(`${at} needs localization.locales.`);
      if (field.localized && inside) bad(`${at} is already inside a localized container.`);
      const localized = inside || field.localized === true;
      if (localized && (("index" in field && field.index) || ("unique" in field && field.unique))) bad(`${at} cannot use index or unique inside a localized field.`);
      mapChildFields(field, children => { walk(children, at, localized); return children; });
    }
  };
  for (const container of [...config.collections, ...(config.globals ?? [])]) walk(container.fields, container.slug, false);
}

// Validation conditions on sibling fields use the default-language projection of stored maps.
const translatedSiblings = new WeakMap<FieldsMap, { fields: FieldsMap; loc: Locales }>();
export function validationSiblings(fields: FieldsMap, row: Data): Data {
  const source = translatedSiblings.get(fields);
  return source ? projectLocales(source.fields, row, source.loc, {}) : row;
}

const storageCache = new WeakMap<Locales, WeakMap<FieldsMap, FieldsMap>>();

/** The storage shape is an ordinary group per translated field. Reuse the existing validation,
 * defaults, field-access and hook walkers with this schema, including inside rows and rich text. */
export function storageFields(fields: FieldsMap, loc: Locales | undefined): FieldsMap {
  if (!loc) return fields;
  let cache = storageCache.get(loc);
  if (!cache) storageCache.set(loc, cache = new WeakMap());
  const cached = cache.get(fields);
  if (cached) return cached;
  let changed = false;
  const entries = Object.entries(fields).map(([key, field]) => {
    let next: Field;
    if (field.localized) {
      const { access, admin, ...rest } = field;
      const slots = Object.fromEntries(loc.locales.map(({ code }) => [
        code, code === loc.defaultLocale ? rest : { ...rest, required: undefined, defaultValue: undefined, [OPTIONAL_TRANSLATION]: true },
      ]));
      next = { type: "group", fields: slots, access, admin };
    } else {
      next = mapChildFields(field, nested => storageFields(nested, loc));
    }
    if (field !== next) changed = true;
    return [key, next];
  });
  const result = changed ? Object.fromEntries(entries) as FieldsMap : fields;
  if (changed) translatedSiblings.set(result, { fields, loc });
  cache.set(fields, result);
  return result;
}

const containers = new WeakMap<object, WeakMap<FieldsMap, { fields: FieldsMap }>>();

export function storageContainer<C extends { fields: FieldsMap }>(container: C, loc: Locales | undefined): C {
  const fields = storageFields(container.fields, loc);
  if (fields === container.fields) return container;
  let cache = containers.get(container);
  if (!cache) containers.set(container, cache = new WeakMap());
  let result = cache.get(fields);
  if (!result) { result = { ...container, fields }; cache.set(fields, result); }
  return result as C;
}

/** Old scalar, group and rich-text values belong to the default locale. */
export function asLocaleMap(value: unknown, loc: Locales): Data {
  if (value == null) return {};
  if (isRecord(value) && Object.keys(value).every(k => loc.chains.has(k))) return value;
  return { [loc.defaultLocale]: value };
}

type Visit = (fields: FieldsMap, row: Data, previous?: Data) => Data;
function mapNested(field: Field, value: unknown, visit: Visit, previous?: unknown): unknown {
  if (field.type === "group" && isRecord(value)) return visit(field.fields, value, isRecord(previous) ? previous : undefined);
  if ((field.type === "array" || field.type === "blocks") && Array.isArray(value)) {
    const oldRows = new Map(Array.isArray(previous) ? previous.filter(isRecord).filter(r => typeof r.id === "string").map(r => [r.id, r]) : []);
    return value.map(row => {
      if (!isRecord(row)) return row;
      const fields = field.type === "array" ? field.fields : field.blocks.find(b => b.slug === row.blockType)?.fields;
      const old = oldRows.get(row.id);
      return fields ? visit(fields, row, old?.blockType === row.blockType ? old : undefined) : row;
    });
  }
  if (field.type === "richText" && field.blocks?.length && isRecord(value)) {
    const blocks = field.blocks;
    const old = new Map<string, { type: string; data: Data }>();
    if (previous) mapRichTextBlocks(previous, (type, data, id) => {
      if (id) old.set(id, { type, data });
      return data;
    });
    return mapRichTextBlocks(value, (type, data, id) => {
      const block = blocks.find(b => b.slug === type);
      const original = id ? old.get(id) : undefined;
      return block ? visit(block.fields, data, original?.type === type ? original.data : undefined) : data;
    });
  }
  return value;
}

/** Canonicalize legacy storage ('all'), or flatten at the first translated field in each branch. */
export function projectLocales(fields: FieldsMap, data: Data, loc: Locales | undefined, options: LocaleOptions): Data {
  if (!loc || storageFields(fields, loc) === fields) return data;
  const chain = localeChain(loc, options);
  function visit(schema: FieldsMap, row: Data): Data {
    const out = { ...row };
    for (const [key, field] of Object.entries(schema)) {
      if (!Object.hasOwn(row, key)) continue;
      if (!field.localized) {
        out[key] = mapNested(field, row[key], visit);
        continue;
      }
      const map = asLocaleMap(row[key], loc!);
      out[key] = options.locale === "all" ? map : map[chain.find(code => map[code] != null) ?? ""] ?? null;
    }
    return out;
  }
  return visit(fields, data);
}

/** Encode a single-locale patch. Retain translations on the same array/block row ID even after reordering. */
export function localePatch(fields: FieldsMap, patch: Data, stored: Data, loc: Locales | undefined, options: LocaleOptions): Data {
  if (!loc || options.locale === "all" || storageFields(fields, loc) === fields) return patch;
  const code = options.locale ?? loc.defaultLocale;
  function visit(schema: FieldsMap, row: Data, previous?: Data): Data {
    const out = { ...row };
    for (const [key, field] of Object.entries(schema)) {
      const before = previous?.[key];
      if (!Object.hasOwn(row, key)) {
        if (before !== undefined && (field.localized || storageFields(schema, loc)[key] !== field)) out[key] = before;
        continue;
      }
      if (field.localized) {
        const map = asLocaleMap(before, loc!);
        const value = row[key];
        out[key] = { ...map, [code]: field.type === "group" && isRecord(value) && isRecord(map[code]) ? mergeUpdate(field.fields, map[code], value) : value };
      } else out[key] = mapNested(field, row[key], visit, before);
    }
    return out;
  }
  return visit(fields, patch, stored);
}

export function mergeLocalePatch(fields: FieldsMap, before: Data, patch: Data, loc: Locales | undefined, options: LocaleOptions): Data {
  const encoded = localePatch(fields, patch, before, loc, options);
  return mergeUpdate(fields, before, encoded);
}
