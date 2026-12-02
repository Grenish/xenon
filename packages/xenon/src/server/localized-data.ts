import { pruneToFields, withReadDefaults } from "../core/defaults";
import { projectLocales, storageFields, type LocaleOptions, type Locales } from "../core/localization";
import type { FieldsMap } from "../core/types";

type Data = Record<string, unknown>;

export function storedFields(fields: FieldsMap, source: Data, loc: Locales | undefined): Data {
  return pruneToFields(storageFields(fields, loc), projectLocales(fields, source, loc, { locale: "all" }));
}

export function readFields(fields: FieldsMap, source: Data, loc: Locales | undefined, options: LocaleOptions): Data {
  const canonical = projectLocales(fields, source, loc, { locale: "all" });
  const data = withReadDefaults(storageFields(fields, loc), canonical);
  return options.locale === "all" ? data : projectLocales(fields, data, loc, options);
}
