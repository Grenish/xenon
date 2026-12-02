"use client";

/*
 * Blocks embedded in rich text (#24): a compact card in the text, edited in a dialog with the
 * block's own fields. The block list comes from `richText({ blocks })` through context, so one
 * editor extension serves every rich text field.
 */
import { editorValues } from "./locale-values";
import { useAdminLanguage, useTranslation } from "../admin/language";
import { createContext, useContext, useState, type RefObject } from "react";
import { NodeViewWrapper, ReactNodeViewRenderer, type Editor, type NodeViewProps } from "@tiptap/react";
import { RiDeleteBin6Line, RiDraggable, RiPencilLine, RiPuzzle2Line } from "@remixicon/react";
import { newRowId } from "../../core/row-id";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { cn } from "../lib/utils";
import type { ClientBlock, ClientField } from "../shared/client-config";
import type { AdminDoc } from "../shared/services";
import { toPlainJson } from "../shared/plain";
import { FormRenderer } from "./form-renderer";
import { initialData, normalizeFormData, validateFields } from "./model";
import { BlockNode } from "./rich-text-schema";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a block card needs from its editor. */
export interface RichTextBlocksContextValue {
  blocks: ClientBlock[];
  disabled: boolean;
  /** Opens the dialog for the block node at `pos`. */
  edit(pos: number): void;
}

export const RichTextBlocksContext = createContext<RichTextBlocksContextValue>({ blocks: [], disabled: true, edit: () => {} });

/** The block's form values, defaults filled in. */
function blockFormData(block: ClientBlock, data: unknown): Record<string, unknown> {
  return initialData({ fields: block.fields }, { data: isRecord(data) ? data : {} } as AdminDoc);
}

function plainText(value: unknown): string {
  if (!isRecord(value)) return "";
  const walk = (nodes: unknown): string =>
    Array.isArray(nodes) ? nodes.map((n) => (isRecord(n) ? (typeof n.text === "string" ? n.text : ` ${walk(n.content)}`) : "")).join("") : "";
  return walk(value.content).replace(/\s+/g, " ").trim();
}

/** One line describing a block's content: its first non-empty text field, else its first chosen option. */
export function blockSummary(fields: ClientField[], data: unknown): string {
  if (!isRecord(data)) return "";
  for (const field of fields) {
    const value = data[field.name];
    if (field.type === "richText") {
      const text = plainText(value);
      if (text) return text;
    } else if (["text", "textarea", "email", "url"].includes(field.type) && typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  for (const field of fields) {
    if (field.type !== "select" || !field.options) continue;
    const values = Array.isArray(data[field.name]) ? (data[field.name] as unknown[]) : [data[field.name]];
    const labels = values.map((v) => field.options!.find((o) => o.value === v)?.label).filter(Boolean);
    if (labels.length) return labels.join(", ");
  }
  return "";
}

function BlockCard({ node, getPos, selected, deleteNode }: NodeViewProps) {
  const tr = useTranslation();
  const { blocks, disabled, edit } = useContext(RichTextBlocksContext);
  const blockType = String(node.attrs.blockType ?? "");
  const block = blocks.find((b) => b.slug === blockType);
  const { locale } = useAdminLanguage();
  const summary = block && isRecord(node.attrs.data) ? blockSummary(block.fields, editorValues(block.fields, node.attrs.data, locale)) : "";
  const open = () => {
    const at = typeof getPos === "function" ? getPos() : undefined;
    if (block && !disabled && typeof at === "number") edit(at);
  };
  return <NodeViewWrapper className="xe:my-3" data-block-type={blockType}>
    <div contentEditable={false} onDoubleClick={open}
      className={cn("xe:flex xe:items-center xe:gap-2 xe:rounded-lg xe:border xe:border-border xe:bg-card xe:py-2 xe:pr-2 xe:pl-1.5 xe:font-sans xe:text-sm xe:not-italic xe:shadow-xs xe:transition-colors",
        selected && "xe:border-primary xe:ring-[3px] xe:ring-ring/60", !block && "xe:border-dashed")}>
      {!disabled
        ? <span data-drag-handle draggable aria-hidden className="xe:grid xe:size-6 xe:shrink-0 xe:cursor-grab xe:place-items-center xe:text-muted-foreground xe:active:cursor-grabbing"><RiDraggable className="xe:size-4" /></span>
        : <span className="xe:w-1" />}
      <span className="xe:grid xe:size-8 xe:shrink-0 xe:place-items-center xe:rounded-md xe:border xe:border-border xe:bg-background"><RiPuzzle2Line className="xe:size-4 xe:text-muted-foreground" /></span>
      <span className="xe:min-w-0 xe:flex-1">
        <span className="xe:block xe:font-medium xe:leading-5">{block ? block.labels.singular : tr("richTextBlocks.unknownBlock", { blockType })}</span>
        <span className="xe:block xe:truncate xe:text-xs xe:leading-4 xe:text-muted-foreground">{block ? summary || tr("common.empty") : tr("richTextBlocks.thisBlockTypeWasRemovedFromTheConfig")}</span>
      </span>
      {!disabled ? <span className="xe:flex xe:shrink-0 xe:items-center xe:gap-0.5">
        {block ? <Button type="button" size="sm" variant="ghost" onClick={open} aria-label={tr("richTextBlocks.edit", { singular: block.labels.singular })}><RiPencilLine />{tr("common.edit")}</Button> : null}
        <Button type="button" size="icon-sm" variant="ghost" aria-label={tr("common.remove", { value: block?.labels.singular ?? "block" })} className="xe:text-muted-foreground xe:hover:text-destructive" onClick={() => deleteNode()}><RiDeleteBin6Line /></Button>
      </span> : null}
    </div>
  </NodeViewWrapper>;
}

/** The block node with its editor card. */
export const EditorBlockNode = BlockNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(BlockCard);
  },
});

/** What the dialog is editing: a new block (inserted at the selection on save) or the node at `pos`. */
export type BlockDialogTarget = { block: ClientBlock; pos: number | null; data: Record<string, unknown> };

/** Opens the dialog for a new block of `block`'s type. */
export function newBlockTarget(block: ClientBlock): BlockDialogTarget {
  return { block, pos: null, data: blockFormData(block, {}) };
}

/** Opens the dialog for the block node at `pos`, or `null` when there's no known block there. */
export function existingBlockTarget(editor: Editor, blocks: ClientBlock[], pos: number): BlockDialogTarget | null {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "xenonBlock") return null;
  const block = blocks.find((b) => b.slug === node.attrs.blockType);
  return block ? { block, pos, data: blockFormData(block, node.attrs.data) } : null;
}

export function BlockDialog({ editor, target, onClose, returnFocus }: {
  editor: Editor; target: BlockDialogTarget | null; onClose(): void; returnFocus?: RefObject<HTMLElement | null>;
}) {
  return <Dialog open={target !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    {target ? <BlockDialogContent key={`${target.block.slug}:${target.pos ?? "new"}`} editor={editor} target={target} onClose={onClose} returnFocus={returnFocus} /> : null}
  </Dialog>;
}

function BlockDialogContent({ editor, target, onClose, returnFocus }: { editor: Editor; target: BlockDialogTarget; onClose(): void; returnFocus?: RefObject<HTMLElement | null> }) {
  const tr = useTranslation();
  const { block, pos } = target;
  const [data, setData] = useState(target.data);
  const [errors, setErrors] = useState<Record<string, string>>({});
  function save() {
    const invalid = validateFields(block.fields, data, false, undefined, tr);
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    const value = toPlainJson(normalizeFormData(block.fields, data));
    if (pos === null) {
      editor.chain().focus().insertContent({ type: "xenonBlock", attrs: { id: newRowId(), blockType: block.slug, data: value } }).run();
    } else {
      const node = editor.state.doc.nodeAt(pos);
      if (node?.type.name === "xenonBlock") {
        editor.chain().focus().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, { ...node.attrs, data: value }); return true; }).setNodeSelection(pos).run();
      }
    }
    onClose();
  }
  return <DialogContent finalFocus={returnFocus} className="xe:flex xe:max-h-[85dvh] xe:flex-col xe:overflow-y-auto xe:sm:max-w-xl">
    <DialogHeader>
      <DialogTitle>{pos === null ? tr("richTextBlocks.add", { value: block.labels.singular.toLowerCase() }) : tr("richTextBlocks.edit2", { value: block.labels.singular.toLowerCase() })}</DialogTitle>
      <DialogDescription>{block.description ?? tr("richTextBlocks.thisBlockIsPartOfTheText")}</DialogDescription>
    </DialogHeader>
    <form method="post" className="xe:flex xe:flex-col xe:gap-5" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); save(); }}>
      <FormRenderer fields={block.fields} data={data} errors={errors}
        onChange={(name, value) => { setData((previous) => ({ ...previous, [name]: value })); setErrors((previous) => { const { [name]: _, ...rest } = previous; return rest; }); }} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{tr("common.cancel")}</Button>
        <Button type="submit">{pos === null ? tr("common.addBlock") : tr("richTextBlocks.saveBlock")}</Button>
      </DialogFooter>
    </form>
  </DialogContent>;
}
