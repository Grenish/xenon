import { Extension, getSchema, Node, type Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import type { Schema } from "@tiptap/pm/model";
import { toPlainJson } from "../shared/plain";

/** JSON-only attributes: kept in the document, never written to the editor's DOM. */
const hidden = (fallback: unknown = null) => ({ default: fallback, rendered: false });

/**
 * Xenon's additions to links and images (#24): an internal link remembers the document it points to,
 * a library image the media document it came from (plus what the media library knows about it).
 * The API refreshes `href` / `src` from those ids on every read.
 */
const XenonAttributes = Extension.create({
  name: "xenonAttributes",
  addGlobalAttributes() {
    return [
      { types: ["link"], attributes: { docId: hidden(), docCollection: hidden() } },
      {
        types: ["image"],
        attributes: { mediaId: hidden(), mediaCollection: hidden(), blurDataURL: hidden(), focalX: hidden(), focalY: hidden() },
      },
    ];
  },
});

/**
 * A `defineBlock()` block embedded in the text: `{ type: "xenonBlock", attrs: { id, blockType, data } }`.
 * (Not `block`: ProseMirror reads node names before group names, so a node called `block` would
 * hijack the document's `block+` content rule.)
 * The editor renders it as a card (see `rich-text-blocks.tsx`); sites render it with
 * `<RichText blocks={...} />` / `renderRichTextToHtml(value, { blocks })`.
 */
export const BlockNode = Node.create({
  name: "xenonBlock",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      id: hidden(""),
      blockType: { default: "", parseHTML: (el) => el.getAttribute("data-block-type") ?? "", renderHTML: (attrs) => ({ "data-block-type": attrs.blockType }) },
      data: hidden({}),
    };
  },
  parseHTML() {
    return [{ tag: "div[data-xenon-block]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { "data-xenon-block": "", ...HTMLAttributes }];
  },
});

/** Content extensions shared by the editor and `normalizeRichText` — they define the document schema. */
export const richTextExtensions: Extensions = [
  StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false } }),
  Image,
  TableKit.configure({ table: { resizable: true, cellMinWidth: 60 } }),
  BlockNode,
  XenonAttributes,
];

export const EMPTY_RICH_TEXT = { type: "doc", content: [{ type: "paragraph" }] } as const;

let schema: Schema | undefined;

/**
 * Returns the value exactly as the editor would report it after loading it (`editor.getJSON()`),
 * as plain JSON: default attrs filled in, canonical key order, and the trailing paragraph Tiptap
 * always keeps at the end of a document.
 *
 * Stored documents rarely match that byte-for-byte (Postgres `jsonb` reorders keys, older content
 * may lack default attrs), so dirty-tracking must compare against this form — otherwise a freshly
 * loaded document looks edited. Values the schema can't parse are returned unchanged.
 */
export function normalizeRichText(value: unknown): unknown {
  if (!value || typeof value !== "object" || (value as { type?: unknown }).type !== "doc") return value;
  try {
    schema ??= getSchema(richTextExtensions);
    const json = toPlainJson(schema.nodeFromJSON(value).toJSON()) as { type: string; content?: { type: string }[] };
    const content = json.content ?? [];
    if (content.at(-1)?.type !== "paragraph") content.push({ type: "paragraph" });
    return { ...json, content };
  } catch {
    return value;
  }
}
