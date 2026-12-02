import { describe, expect, test } from "bun:test";
import { boolean, defineBlock, defineCollection, richText, text } from "../../src";
import { toClientCollection } from "../../src/ui/shared/client-config";
import { english, translate } from "../../src/ui/admin/messages";
import { editorValues, translationStatus, withTranslation } from "../../src/ui/form/locale-values";
import { initialData, normalizeFormData, validateFields } from "../../src/ui/form/model";
import { prefillUploadData } from "../../src/ui/form/multi-upload-model";

const block = defineBlock({ slug: "note", fields: { caption: text({ localized: true }) } });
const posts = toClientCollection(defineCollection({ slug: "posts", fields: {
  title: text({ localized: true, required: true }), featured: boolean({ localized: true }), content: richText({ blocks: [block] }),
} }), { defaultLocale: "en" });

describe("editor translations", () => {
  test("changing language retains unsaved values, counts real values and validates the default language", () => {
    const data = initialData(posts, null);
    const title = posts.fields[0]!;
    data.title = withTranslation(title, data.title, "Un", "fr");
    expect(validateFields(posts.fields, data, false)["title.en"]).toBe("Title is required.");
    data.title = withTranslation(title, data.title, "One", "en");
    data.featured = { en: false };
    data.content = { type: "doc", content: [{ type: "xenonBlock", attrs: { blockType: "note", data: { caption: { fr: "Note" } } } }] };
    expect(translationStatus(posts.fields, data, "en")).toEqual([2, 3]);
    expect(translationStatus(posts.fields, data, "fr")).toEqual([2, 3]);
    expect(editorValues(posts.fields, data, "fr").title).toBe("Un");
    expect(normalizeFormData(posts.fields, { ...data, title: withTranslation(title, data.title, "", "fr") }).title).toEqual({ en: "One", fr: null });
    expect(validateFields(posts.fields, data, false)).toEqual({});
    expect(prefillUploadData(posts, "my-file.png").title).toEqual({ en: "My file" });
  });

  test("saving preserves explicit API blanks and clearing edits only the active translation", () => {
    const title = { ...posts.fields[0]!, defaultValue: "" };
    const stored = { en: "One", fr: "", de: "Eins" };
    const changed = withTranslation(title, stored, "", "de");
    expect(normalizeFormData([title], { title: changed }).title).toEqual({ en: "One", fr: "", de: null });
    expect(normalizeFormData(posts.fields, { title: stored }).title).toEqual(stored);
  });

  test("overrides interpolate by name and missing entries fall back to English", () => {
    expect(translate({ "language.progress": "{complete} sur {total} ({label})" }, "language.progress", { label: "FR", complete: 1, total: 3 })).toBe("1 sur 3 (FR)");
    expect(translate({}, "common.saveDraft")).toBe("Save draft");
    expect(english("field.minNumber", { min: 0 })).toBe("Enter 0 or more.");
  });
});
