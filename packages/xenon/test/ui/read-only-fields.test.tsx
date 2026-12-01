import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { defineCollection, group, text, textarea } from "../../src/index";
import { FormRenderer } from "../../src/ui/form/form-renderer";
import { applyFieldAccess, toClientCollection } from "../../src/ui/shared/client-config";

const posts = defineCollection({
  slug: "posts",
  fields: { title: text(), notes: textarea(), seo: group({ fields: { keywords: text() } }) },
});

describe("read-only fields look locked", () => {
  test("read-only inputs sit in a disabled field wrapper that the shared Input/Textarea style as locked", () => {
    const fields = applyFieldAccess(toClientCollection(posts).fields, { hidden: [], readOnly: ["notes", "seo.keywords"] });
    const html = renderToStaticMarkup(
      <FormRenderer fields={fields} data={{ title: "T", notes: "N", seo: { keywords: "K" } }} onChange={() => {}} />,
    );
    // One segment per field wrapper (`data-slot="field"`), keyed by its label.
    const fieldsByLabel = new Map(
      html.split('data-slot="field" ').slice(1).map((part) => [/>([^<]+)<\/label>/.exec(part)?.[1], part] as const),
    );
    const locked = (label: string) => {
      const part = fieldsByLabel.get(label)!;
      const wrapper = part.slice(0, part.indexOf(">"));
      return { disabled: wrapper.includes('data-disabled="true"'), readOnly: /<(input|textarea)[^>]*readOnly=""/i.test(part) };
    };
    expect(locked("Title")).toEqual({ disabled: false, readOnly: false });
    expect(locked("Notes")).toEqual({ disabled: true, readOnly: true });
    expect(locked("Keywords")).toEqual({ disabled: true, readOnly: true });
    expect(html).toContain("group-data-[disabled=true]/field:bg-input/50");
  });
});
