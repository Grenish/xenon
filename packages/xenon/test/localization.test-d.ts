import { array, defineCollection, defineConfig, group, relation, text, validateCollectionData } from "../src";
import { createXenon } from "../src/server";

const entries = defineCollection({ slug: "entries", fields: {
  title: text({ localized: true, required: true }),
  link: relation({ localized: true, relationTo: "entries" }),
  rows: array({ localized: true, fields: { caption: text() } }),
  shared: group({ fields: { name: text({ localized: true }) } }),
}, hooks: {
  beforeChange: ({ data }) => { const value: string | null | undefined = data.title?.en; void value; },
} });
const localization = { locales: ["en", "fr"], defaultLocale: "en" };
const cms = createXenon(defineConfig({ collections: [entries], localization }));

async function typedTranslations() {
  const raw = await cms.create({ collection: "entries", locale: "all", data: { title: { en: "English" }, shared: { name: { fr: "Nom" } }, rows: { en: [{ caption: "Intro" }] } } });
  const english: string | null | undefined = raw.title.en;
  const found = await cms.findById({ collection: "entries", id: raw.id, locale: "all", populate: { link: true } });
  const storedId: string | null | undefined = found?.link?.fr;
  const french = await cms.findById({ collection: "entries", id: raw.id, locale: "fr", fallbackLocale: false });
  const translated: string | null | undefined = french?.title;
  const ordinary = await cms.findById({ collection: "entries", id: raw.id });
  const defaultTitle: string | undefined = ordinary?.title;
  // @ts-expect-error A single translation is a string, not a locale map.
  await cms.update({ collection: "entries", id: raw.id, locale: "fr", data: { title: { en: "Wrong" } } });
  const valid = validateCollectionData(entries, {}, { mode: "create", localization });
  if (valid.success) { const title: string | null | undefined = valid.data.title.en; void title; }
  return [english, storedId, translated, defaultTitle];
}
void typedTranslations;
