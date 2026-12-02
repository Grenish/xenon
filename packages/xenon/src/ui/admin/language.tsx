"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { ClientLocalization } from "../shared/client-config";
import { translate, type Translate } from "./messages";

type Dictionaries = Record<string, Record<string, string>>;
interface LanguageContextValue {
  t: Translate;
  language: string;
  languages: string[];
  setLanguage(language: string): void;
  localization?: ClientLocalization;
  locale?: string;
  setLocale(locale: string): void;
}

const LanguageContext = createContext<LanguageContextValue>({
  t: (key, values) => translate(undefined, key, values), language: "en", languages: ["en"],
  setLanguage() {}, setLocale() {},
});

export const useAdminLanguage = () => useContext(LanguageContext);
export const useTranslation = () => useContext(LanguageContext).t;

export function AdminLanguageProvider({ localization, translations, root, children }: {
  localization?: ClientLocalization; translations?: Dictionaries; root?: RefObject<HTMLElement | null>; children: ReactNode;
}) {
  const [language, setSelected] = useState("en");
  const [content, setContent] = useState(localization?.defaultLocale);
  const languages = useMemo(() => [...new Set(["en", ...Object.keys(translations ?? {})])], [translations]);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("xenon-admin-language");
      if (saved && languages.includes(saved)) setSelected(saved);
    } catch { /* Storage may be disabled. */ }
  }, [languages]);
  const active = languages.includes(language) ? language : "en";
  useEffect(() => { if (root?.current) root.current.lang = active; }, [active, root]);
  const setLanguage = useCallback((code: string) => {
    setSelected(code);
    try { localStorage.setItem("xenon-admin-language", code); } catch { /* The choice still applies to this view. */ }
  }, []);
  const t = useMemo<Translate>(() => {
    const dict = { ...translations?.en, ...(translations && Object.hasOwn(translations, active) ? translations[active] : {}) };
    return (key, values) => translate(dict, key, values);
  }, [translations, active]);
  const locale = localization?.locales.some(l => l.code === content) ? content : localization?.defaultLocale;
  const value = useMemo(() => ({ t, language: active, languages, setLanguage, localization, locale, setLocale: setContent }), [t, active, languages, setLanguage, localization, locale]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function AdminLanguageSelect() {
  const { t, language, languages, setLanguage } = useAdminLanguage();
  if (languages.length < 2) return null;
  return <label className="xe:flex xe:items-center xe:gap-2 xe:text-sm">
    {t("language.admin")}
    <select className="xe:rounded-md xe:border xe:bg-background xe:px-2 xe:py-1" value={language} onChange={e => setLanguage(e.target.value)}>
      {languages.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
    </select>
  </label>;
}

function languageName(code: string): string {
  try { return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code; }
  catch { return code; }
}
