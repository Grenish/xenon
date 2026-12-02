import { createElement, Fragment, type ReactNode } from "react";
import type { RichTextDocument, RichTextMark, RichTextNode } from "../core/types";
import { positiveInt, richTextToPlainText, tableColumnWidths, tableHeadRowCount } from "../html/rich-text";
import { safeUrl } from "../html/safe-url";

export { richTextToPlainText, safeUrl };

/*
 * Renders Xenon rich text (Tiptap / ProseMirror JSON) to React. Works in Server Components,
 * has no dependencies, and sanitizes URLs (http(s), mailto, tel and relative only).
 */

export type RichTextComponents = Partial<Record<string, (props: { node: RichTextNode; children: ReactNode }) => ReactNode>>;

export interface RichTextBlockProps {
  blockType: string;
  /** The block's field values (type them with `InferRichTextBlockData<typeof MyBlock>`). */
  data: Record<string, unknown>;
  node: RichTextNode;
}

/** Renderers for blocks embedded with `richText({ blocks })`, keyed by block slug. */
export type RichTextBlocks = Partial<Record<string, (props: RichTextBlockProps) => ReactNode>>;

export interface RichTextProps {
  value: RichTextDocument | null | undefined;
  /** Override rendering per node type (e.g. `{ image: ({ node }) => <Image … /> }`). */
  components?: RichTextComponents;
  /** Render embedded blocks by slug (e.g. `{ callout: ({ data }) => <Callout {...data} /> }`). Blocks without a renderer render nothing. */
  blocks?: RichTextBlocks;
  className?: string;
}

interface RenderOptions {
  components?: RichTextComponents;
  blocks?: RichTextBlocks;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function applyMark(mark: RichTextMark, child: ReactNode, key: number): ReactNode {
  switch (mark.type) {
    case "bold":
      return <strong key={key}>{child}</strong>;
    case "italic":
      return <em key={key}>{child}</em>;
    case "underline":
      return <u key={key}>{child}</u>;
    case "strike":
      return <s key={key}>{child}</s>;
    case "code":
      return <code key={key}>{child}</code>;
    case "link": {
      const href = safeUrl(mark.attrs?.href);
      const external = typeof href === "string" && /^https?:/i.test(href);
      return href ? (
        <a key={key} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
          {child}
        </a>
      ) : (
        child
      );
    }
    default:
      return child;
  }
}

function renderNodes(nodes: RichTextNode[] | undefined, options: RenderOptions): ReactNode {
  return nodes?.map((node, i) => <Fragment key={i}>{renderNode(node, options)}</Fragment>);
}

function spans(attrs: Record<string, unknown>) {
  const colSpan = positiveInt(attrs.colspan);
  const rowSpan = positiveInt(attrs.rowspan);
  return { colSpan: colSpan && colSpan > 1 ? colSpan : undefined, rowSpan: rowSpan && rowSpan > 1 ? rowSpan : undefined };
}

function renderTable(node: RichTextNode, options: RenderOptions): ReactNode {
  const rows = node.content ?? [];
  const head = tableHeadRowCount(node);
  const widths = tableColumnWidths(node);
  return (
    <table>
      {widths ? <colgroup>{widths.map((w, i) => <col key={i} style={w ? { width: w } : undefined} />)}</colgroup> : null}
      {head ? <thead>{renderNodes(rows.slice(0, head), options)}</thead> : null}
      {rows.length > head ? <tbody>{renderNodes(rows.slice(head), options)}</tbody> : null}
    </table>
  );
}

function renderNode(node: RichTextNode, options: RenderOptions): ReactNode {
  const custom = options.components?.[node.type];
  if (node.type === "table" && !custom) return renderTable(node, options);
  const children = renderNodes(node.content, options);
  if (custom) return custom({ node, children });
  const attrs = node.attrs ?? {};

  if (node.type === "xenonBlock" || node.type === "block") {
    const blockType = typeof attrs.blockType === "string" ? attrs.blockType : undefined;
    const render = blockType ? options.blocks?.[blockType] : undefined;
    return render && blockType ? render({ blockType, data: isRecord(attrs.data) ? attrs.data : {}, node }) : null;
  }

  switch (node.type) {
    case "text":
      return (node.marks ?? []).reduce<ReactNode>((acc, mark, i) => applyMark(mark, acc, i), node.text ?? "");
    case "paragraph":
      return <p>{children}</p>;
    case "heading": {
      const level = Math.min(6, Math.max(1, Math.trunc(Number(attrs.level)) || 2));
      return createElement(`h${level}`, null, children);
    }
    case "bulletList":
      return <ul>{children}</ul>;
    case "orderedList":
      return <ol start={typeof attrs.start === "number" && attrs.start !== 1 ? attrs.start : undefined}>{children}</ol>;
    case "listItem":
      return <li>{children}</li>;
    case "blockquote":
      return <blockquote>{children}</blockquote>;
    case "codeBlock":
      return (
        <pre>
          <code className={typeof attrs.language === "string" ? `language-${attrs.language}` : undefined}>{children}</code>
        </pre>
      );
    case "hardBreak":
      return <br />;
    case "horizontalRule":
      return <hr />;
    case "image": {
      const src = safeUrl(attrs.src);
      const width = positiveInt(attrs.width);
      const height = positiveInt(attrs.height);
      return src ? (
        <img
          src={src}
          alt={typeof attrs.alt === "string" ? attrs.alt : ""}
          title={typeof attrs.title === "string" ? attrs.title : undefined}
          {...(width && height ? { width, height } : {})}
        />
      ) : null;
    }
    case "tableRow":
      return <tr>{children}</tr>;
    case "tableHeader":
      return <th {...spans(attrs)}>{children}</th>;
    case "tableCell":
      return <td {...spans(attrs)}>{children}</td>;
    default:
      return children;
  }
}

/** `<RichText value={post.body} />` */
export function RichText({ value, components, blocks, className }: RichTextProps) {
  if (!value || value.type !== "doc") return null;
  const content = renderNodes(value.content, { components, blocks });
  return className ? <div className={className}>{content}</div> : <>{content}</>;
}
