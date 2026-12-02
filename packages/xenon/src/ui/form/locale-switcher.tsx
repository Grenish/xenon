"use client";
import type { RichTextDocument } from "../../core/types";
import { richTextToPlainText } from "../../html/rich-text";
import { useAdminLanguage } from "../admin/language";
import type { ClientField } from "../shared/client-config";

import { filled, isObject, translationStatus } from "./locale-values";

type Data = Record<string, unknown>;

function hasTranslations(fields: ClientField[]): boolean {
  return fields.some(field => !field.admin.hidden && (field.localized || (field.fields && hasTranslations(field.fields)) || field.blocks?.some(block => hasTranslations(block.fields))));
}

export function ContentLocaleSelect({ fields, data }: { fields: ClientField[]; data: Data }) {
  const { t, localization, locale, setLocale } = useAdminLanguage();
  if (!localization || !hasTranslations(fields)) return null;
  return <label className="xe:flex xe:items-center xe:gap-2 xe:text-sm">
    {t("language.content")}
    <select className="xe:rounded-md xe:border xe:bg-background xe:px-2 xe:py-1" value={locale} onChange={e => setLocale(e.target.value)}>
      {localization.locales.map(({ code, label }) => {
        const [complete, total] = translationStatus(fields, data, code);
        return <option key={code} value={code}>{total ? t("language.progress", { label, complete, total }) : label}</option>;
      })}
    </select>
  </label>;
}

export function FallbackHint({ field, value }: { field: ClientField; value: unknown }) {
  const { t, locale, localization } = useAdminLanguage();
  if (!field.localized || !localization || locale === localization.defaultLocale || !isObject(value) || value[locale ?? ""] != null) return null;
  const original = value[localization.defaultLocale];
  if (!filled(original)) return null;
  const label = localization.locales.find(l => l.code === localization.defaultLocale)?.label ?? localization.defaultLocale;
  const summary = field.type === "richText" ? richTextToPlainText(original as RichTextDocument) : typeof original === "object" ? JSON.stringify(original) : String(original);
  return <p className="xe:text-xs xe:text-muted-foreground">{t("language.source", { language: label, value: summary.slice(0, 180) })}</p>;
}
