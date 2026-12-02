import type { FieldsMap } from "../core/types";
import { localeChain, type LocaleOptions, type Locales } from "../core/localization";

/** JSON paths at which a query must select a translation before continuing down the path. */
export interface LocaleQuery {
  paths: readonly string[];
  codes: readonly string[];
  chain: readonly string[];
  defaultLocale: string;
}

const pathsCache = new WeakMap<FieldsMap, string[]>();
function localizedPaths(fields: FieldsMap): string[] {
  const known = pathsCache.get(fields);
  if (known) return known;
  const paths: string[] = [];
  for (const [name, field] of Object.entries(fields)) {
    if (field.localized) paths.push(name);
    else if (field.type === "group") paths.push(...localizedPaths(field.fields).map(p => `${name}.${p}`));
  }
  pathsCache.set(fields, paths);
  return paths;
}

export function localeQuery(fields: FieldsMap, loc: Locales | undefined, options: LocaleOptions): LocaleQuery | undefined {
  if (!loc) return undefined;
  const paths = localizedPaths(fields);
  if (!paths.length) return undefined;
  return { paths, codes: loc.locales.map(l => l.code), chain: localeChain(loc, options), defaultLocale: loc.defaultLocale };
}

export function localeBoundary(key: string, query?: LocaleQuery): string | undefined {
  return query?.paths.find(path => key === path || key.startsWith(path + "."));
}
