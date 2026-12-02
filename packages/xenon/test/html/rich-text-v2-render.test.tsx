import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RichTextDocument, RichTextNode } from "../../src/core/types";
import { escapeHtml, renderRichTextToHtml, richTextToPlainText } from "../../src/html/index";
import { RichText } from "../../src/react/rich-text";
import { buildCreateInputSchema } from "../../src/mcp/schema";
import { defineBlock, defineCollection, richText, text } from "../../src/index";
import { blockSummary } from "../../src/ui/form/rich-text-blocks";
import { getSchema } from "@tiptap/react";
import { normalizeRichText, richTextExtensions } from "../../src/ui/form/rich-text-schema";

const p = (value: string): RichTextNode => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const cell = (type: "tableCell" | "tableHeader", value: string, attrs: Record<string, unknown> = {}): RichTextNode => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null, ...attrs } as never,
  content: [p(value)],
});

const table: RichTextNode = {
  type: "table",
  content: [
    { type: "tableRow", content: [cell("tableHeader", "Plan", { colwidth: [120] }), cell("tableHeader", "Price")] },
    { type: "tableRow", content: [cell("tableCell", "Pro", { rowspan: 2 }), cell("tableCell", "$10")] },
    { type: "tableRow", content: [cell("tableCell", "Wide <b>", { colspan: 2 })] },
  ],
};

const doc: RichTextDocument = {
  type: "doc",
  content: [
    table,
    { type: "xenonBlock", attrs: { id: "b1", blockType: "callout", data: { title: "Heads <up>", tone: "warning" } } },
    { type: "xenonBlock", attrs: { id: "b2", blockType: "unrendered", data: {} } },
    { type: "image", attrs: { src: "/a.png", alt: "A", width: 640, height: 480, mediaId: "m1", mediaCollection: "media" } },
    { type: "image", attrs: { src: "/b.png", alt: "B", width: 640 } },
  ],
};

describe("Rich text v2 renderers render the same HTML", () => {
  const html = renderRichTextToHtml(doc, {
    blocks: { callout: ({ data }) => `<aside class="${escapeHtml(String(data.tone))}">${escapeHtml(String(data.title))}</aside>` },
  });
  const react = renderToStaticMarkup(
    <RichText value={doc} blocks={{ callout: ({ data }) => <aside className={String(data.tone)}>{String(data.title)}</aside> }} />,
  );

  test("tables: header rows in <thead>, column widths, spans, escaping", () => {
    const expected =
      '<table><colgroup><col style="width:120px"><col></colgroup>' +
      "<thead><tr><th><p>Plan</p></th><th><p>Price</p></th></tr></thead>" +
      '<tbody><tr><td rowspan="2"><p>Pro</p></td><td><p>$10</p></td></tr><tr><td colspan="2"><p>Wide &lt;b&gt;</p></td></tr></tbody></table>';
    expect(html).toStartWith(expected);
    // React adds image preload hints, self-closes void tags and keeps `rowSpan` casing (HTML ignores case).
    const normalized = react.replace(/<link rel="preload"[^>]*>/g, "").replace(/\/>/g, ">").replace(/(row|col)Span=/g, (_, k) => `${k}span=`);
    expect(normalized).toStartWith(expected);
  });

  test("blocks render through the blocks map; unknown blocks render nothing", () => {
    expect(html).toContain('<aside class="warning">Heads &lt;up&gt;</aside><img');
    expect(react).toContain('<aside class="warning">Heads &lt;up&gt;</aside><img');
  });

  test("images carry width/height only when both are known", () => {
    expect(html).toContain('<img src="/a.png" alt="A" width="640" height="480"><img src="/b.png" alt="B">');
    expect(react).toContain('<img src="/a.png" alt="A" width="640" height="480"/><img src="/b.png" alt="B"/>');
  });

  test("a components override for table still wins", () => {
    expect(renderRichTextToHtml({ type: "doc", content: [table] }, { components: { table: () => "<x-table></x-table>" } })).toBe("<x-table></x-table>");
  });

  test("plain text puts table rows on their own lines", () => {
    expect(richTextToPlainText({ type: "doc", content: [table, p("After")] })).toBe("Plan Price\nPro $10\nWide <b>\nAfter");
  });
});

describe("editor schema (normalizeRichText)", () => {
  test("paragraphs stay the document's default block (no node may be named like a group)", () => {
    const schema = getSchema(richTextExtensions);
    expect(schema.topNodeType.contentMatch.defaultType?.name).toBe("paragraph");
    expect(Object.keys(schema.nodes).filter((name) => ["block", "inline"].includes(name))).toEqual([]);
    // A document that ends with a block gets the editor's trailing paragraph (proves it parsed).
    const out = normalizeRichText({ type: "doc", content: [{ type: "xenonBlock", attrs: { id: "b", blockType: "callout", data: {} } }] }) as RichTextDocument;
    expect(out.content!.map((n) => n.type)).toEqual(["xenonBlock", "paragraph"]);
  });

  test("keeps blocks, tables, library images and document links through a load", () => {
    const value = {
      type: "doc",
      content: [
        { type: "xenonBlock", attrs: { id: "b1", blockType: "callout", data: { title: "Hi", nested: { a: [1, 2] } } } },
        table,
        { type: "image", attrs: { src: "/a.png", alt: "A", mediaId: "m1", mediaCollection: "media", blurDataURL: "data:image/png;base64,AA", focalX: 0.2, focalY: 0.8 } },
        { type: "paragraph", content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "/p/x", docId: "d1", docCollection: "pages" } }] }] },
      ],
    };
    const out = normalizeRichText(value) as RichTextDocument;
    expect(out).not.toBe(value);
    expect(out.content!.at(-1)!.type).toBe("paragraph");
    expect(out.content![0]!.attrs).toEqual({ id: "b1", blockType: "callout", data: { title: "Hi", nested: { a: [1, 2] } } });
    expect(out.content![1]!.type).toBe("table");
    expect(out.content![1]!.content![2]!.content![0]!.attrs).toMatchObject({ colspan: 2, rowspan: 1 });
    expect(out.content![2]!.attrs).toMatchObject({ mediaId: "m1", mediaCollection: "media", blurDataURL: "data:image/png;base64,AA", focalX: 0.2, focalY: 0.8 });
    expect(out.content![3]!.content![0]!.marks![0]!.attrs).toMatchObject({ href: "/p/x", docId: "d1", docCollection: "pages" });
  });

  test("older documents gain the new attrs as null, so they never look edited", () => {
    const out = normalizeRichText({ type: "doc", content: [{ type: "image", attrs: { src: "/a.png" } }] }) as RichTextDocument;
    expect(out.content![0]!.attrs).toMatchObject({ src: "/a.png", mediaId: null, mediaCollection: null });
    expect(JSON.stringify(normalizeRichText(out))).toBe(JSON.stringify(out));
  });
});

describe("block cards and MCP", () => {
  test("blockSummary prefers text fields, then chosen options", () => {
    const fields = [
      { name: "tone", type: "select", label: "Tone", required: false, admin: {}, options: [{ label: "Warning", value: "warning" }] },
      { name: "title", type: "text", label: "Title", required: false, admin: {} },
    ] as never;
    expect(blockSummary(fields, { tone: null, title: "  Hello " })).toBe("Hello");
    expect(blockSummary(fields, { tone: "warning", title: "x" })).toBe("x");
    expect(blockSummary(fields, { tone: "warning", title: "" })).toBe("Warning");
    expect(blockSummary(fields, {})).toBe("");
  });

  test("MCP tool schemas describe embedded blocks and their fields", () => {
    const callout = defineBlock({ slug: "callout", fields: { title: text({ required: true }) } });
    const posts = defineCollection({ slug: "posts", fields: { body: richText({ blocks: [callout] }) } });
    const schema = JSON.stringify(buildCreateInputSchema(posts, new Set()));
    expect(schema).toContain('Block \\"callout\\" data');
    expect(schema).toContain("tableRow");
    expect(schema).toContain("docCollection");
  });
});
