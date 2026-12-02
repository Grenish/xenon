"use client";

/* Table controls (#24): shown under the toolbar while the cursor is in a table. */
import { useTranslation } from "../admin/language";
import type { ComponentType } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import {
  RiDeleteBin6Line, RiDeleteColumn, RiDeleteRow, RiInsertColumnLeft, RiInsertColumnRight, RiInsertRowBottom, RiInsertRowTop,
  RiLayoutLeft2Line, RiLayoutTop2Line, RiMergeCellsHorizontal, RiSplitCellsHorizontal,
} from "@remixicon/react";
import { Button } from "../components/button";
import { Separator } from "../components/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { cn } from "../lib/utils";

type Icon = ComponentType<{ className?: string }>;

interface TableAction { id: string; label: string; icon: Icon; can(editor: Editor): boolean; run(editor: Editor): void; destructive?: boolean }

const GROUPS: TableAction[][] = [
  [
    { id: "rowBefore", label: "table.insertRowAbove", icon: RiInsertRowTop, can: (e) => e.can().addRowBefore(), run: (e) => e.chain().focus().addRowBefore().run() },
    { id: "rowAfter", label: "table.insertRowBelow", icon: RiInsertRowBottom, can: (e) => e.can().addRowAfter(), run: (e) => e.chain().focus().addRowAfter().run() },
    { id: "colBefore", label: "table.insertColumnLeft", icon: RiInsertColumnLeft, can: (e) => e.can().addColumnBefore(), run: (e) => e.chain().focus().addColumnBefore().run() },
    { id: "colAfter", label: "table.insertColumnRight", icon: RiInsertColumnRight, can: (e) => e.can().addColumnAfter(), run: (e) => e.chain().focus().addColumnAfter().run() },
  ],
  [
    { id: "merge", label: "table.mergeCells", icon: RiMergeCellsHorizontal, can: (e) => e.can().mergeCells(), run: (e) => e.chain().focus().mergeCells().run() },
    { id: "split", label: "table.splitCell", icon: RiSplitCellsHorizontal, can: (e) => e.can().splitCell(), run: (e) => e.chain().focus().splitCell().run() },
    { id: "headerRow", label: "table.toggleHeaderRow", icon: RiLayoutTop2Line, can: (e) => e.can().toggleHeaderRow(), run: (e) => e.chain().focus().toggleHeaderRow().run() },
    { id: "headerCol", label: "table.toggleHeaderColumn", icon: RiLayoutLeft2Line, can: (e) => e.can().toggleHeaderColumn(), run: (e) => e.chain().focus().toggleHeaderColumn().run() },
  ],
  [
    { id: "deleteRow", label: "table.deleteRow", icon: RiDeleteRow, can: (e) => e.can().deleteRow(), run: (e) => e.chain().focus().deleteRow().run(), destructive: true },
    { id: "deleteCol", label: "table.deleteColumn", icon: RiDeleteColumn, can: (e) => e.can().deleteColumn(), run: (e) => e.chain().focus().deleteColumn().run(), destructive: true },
    { id: "deleteTable", label: "table.deleteTable", icon: RiDeleteBin6Line, can: (e) => e.can().deleteTable(), run: (e) => e.chain().focus().deleteTable().run(), destructive: true },
  ],
];

const ACTIONS = GROUPS.flat();

/** Inserts a 3 × 3 table with a header row. */
export function insertTable(editor: Editor): void {
  editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
}

export function TableMenu({ editor, disabled, canvas }: { editor: Editor; disabled?: boolean; canvas?: boolean }) {
  const tr = useTranslation();
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => (e.isActive("table") ? Object.fromEntries(ACTIONS.map((a) => [a.id, a.can(e)])) : null),
  });
  if (!state || disabled) return null;
  return <div role="toolbar" aria-label={tr("common.table")} aria-orientation="horizontal"
    className={cn("xe:flex xe:items-center xe:gap-0.5 xe:overflow-x-auto xe:[scrollbar-width:none]",
      canvas ? "xe:-mx-2 xe:border-b xe:border-rule xe:bg-background xe:px-1 xe:py-1 xe:font-sans" : "xe:border-b xe:border-border xe:bg-muted/40 xe:px-1.5 xe:py-1")}>
    <span className="xe:px-2 xe:text-xs xe:font-medium xe:text-muted-foreground">{tr("common.table")}</span>
    {GROUPS.map((group, i) => <div key={i} className="xe:flex xe:items-center xe:gap-0.5">
      {i > 0 ? <Separator orientation="vertical" className="xe:mx-1 xe:h-5" /> : null}
      {group.map((action) => <Tooltip key={action.id}><TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={tr(action.label)}
        disabled={!state[action.id]} onMouseDown={(event) => event.preventDefault()} onClick={() => action.run(editor)}
        className={cn("xe:text-muted-foreground xe:hover:text-foreground", action.destructive && "xe:hover:text-destructive")} />}>
        <action.icon className="xe:size-4" /></TooltipTrigger><TooltipContent>{tr(action.label)}</TooltipContent></Tooltip>)}
    </div>)}
  </div>;
}
