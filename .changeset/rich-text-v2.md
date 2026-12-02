---
"xenon-cms": minor
---

Rich Text v2 (#24): tables (header rows and columns, merged cells, resizable columns), images picked from the media library that follow their media document, links to documents that follow the target's slug, and your own `defineBlock()` blocks embedded in the text.

- `richText({ blocks })` lets editors embed blocks; they're stored as `{ type: "xenonBlock", attrs: { id, blockType, data } }` and their `data` is validated against the block's fields on write.
- New collection option `url: (doc) => string` gives a document's public URL. Rich text links store `docId`/`docCollection` and get a fresh `href` on every read.
- Library images store `mediaId`/`mediaCollection`; `src`, `width` and `height` are refreshed from the media document on read.
- `<RichText blocks={...} />` (`xenon-cms/react`) and `renderRichTextToHtml(value, { blocks })` (`xenon-cms/html`) render blocks, tables (`<thead>`, spans, column widths) and image sizes the same way.
- New types: `InferRichTextBlockData`, `RichTextBlockAttrs`, `RichTextImageAttrs`, `RichTextLinkAttrs`, `RichTextBlocks`, `RichTextBlockProps`. `RichTextNode`, `RichTextMark` and `RichTextDocument` are now type aliases, so rich text can be nested in JSON-typed values.
- Full-text search indexes text inside embedded blocks and tables; MCP tool schemas describe block nodes.
