"use client";

import { useTranslation } from "../admin/language";
import { useState, type RefObject } from "react";
import { RiCheckLine, RiFileLine, RiImageLine } from "@remixicon/react";
import { formatObjectPosition } from "../../core/image";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { Input } from "../components/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/tabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../components/empty";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import type { DocSummary } from "../shared/services";
import { cn } from "../lib/utils";
import { MultiUploadQueue } from "./multi-upload";
import { useDocumentSearch } from "./use-document-search";

export interface MediaPickerProps {
  collection: string; open: boolean; onOpenChange(open: boolean): void; onChoose(docs: DocSummary[]): void;
  multiple?: boolean; selected?: DocSummary[]; imagesOnly?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
}

export function MediaPicker(props: MediaPickerProps) {
  // Remount on each open so cancelled choices never leak into the next session.
  return <Dialog open={props.open} onOpenChange={props.onOpenChange}>{props.open ? <MediaPickerContent {...props} /> : null}</Dialog>;
}

function MediaPickerContent({ collection, onOpenChange, onChoose, multiple, selected = [], imagesOnly, returnFocus }: MediaPickerProps) {
  const tr = useTranslation();
  const { collections } = useAdmin();
  const definition = collections.find((item) => item.slug === collection);
  const [tab, setTab] = useState<"library" | "upload">("library");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<DocSummary[]>(selected);
  const search = useDocumentSearch({ collection, query, page, limit: 18, imagesOnly });
  const docs = search.result.docs;

  function choose(doc: DocSummary) {
    if (!multiple) { onChoose([doc]); onOpenChange(false); return; }
    setChosen((previous) => previous.some((item) => item.id === doc.id) ? previous.filter((item) => item.id !== doc.id) : [...previous, doc]);
  }

  function handleItemUploaded(summary: DocSummary) {
    search.reload();
    if (multiple) {
      setChosen((previous) => (previous.some((item) => item.id === summary.id) ? previous : [...previous, summary]));
    }
  }

  function handleBatchComplete(uploaded: DocSummary[]) {
    if (!uploaded.length) return;
    if (!multiple) {
      if (uploaded.length === 1) {
        onChoose([uploaded[0]!]);
        onOpenChange(false);
      } else {
        setTab("library");
      }
    }
  }

  return <DialogContent finalFocus={returnFocus} className="xe:flex xe:max-h-[85dvh] xe:flex-col xe:overflow-y-auto xe:sm:max-w-2xl">
    <DialogHeader><DialogTitle>{tr("common.chooseMedia")}</DialogTitle><DialogDescription>{tr("mediaPicker.selectFromYourLibraryOrUploadNewFiles")}</DialogDescription></DialogHeader>
    <Tabs value={tab} onValueChange={(v) => setTab(v as "library" | "upload")}><TabsList><TabsTrigger value="library">{tr("mediaPicker.mediaLibrary")}</TabsTrigger><TabsTrigger value="upload">{tr("common.upload")}</TabsTrigger></TabsList>
      <TabsContent value="library" className="xe:mt-4 xe:flex xe:flex-col xe:gap-4">
        <Input aria-label={tr("mediaPicker.searchMedia")} placeholder={tr("mediaPicker.searchYourMedia")} value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
        {search.loading ? <p role="status" className="xe:flex xe:items-center xe:gap-2 xe:py-8 xe:text-muted-foreground"><Spinner />{tr("mediaPicker.loadingYourMedia")}</p> : docs.length ?
          <div className="xe:grid xe:grid-cols-2 xe:gap-3 xe:sm:grid-cols-3">{docs.map((doc) => <button key={doc.id} type="button" aria-pressed={chosen.some((item) => item.id === doc.id)} onClick={() => choose(doc)}
            className={cn("xe:relative xe:overflow-hidden xe:rounded-lg xe:border xe:border-border xe:bg-card xe:text-left xe:transition-colors xe:hover:border-primary xe:focus-visible:ring-[3px] xe:focus-visible:ring-ring", chosen.some((item) => item.id === doc.id) && "xe:border-primary xe:ring-1 xe:ring-primary")}>
            <div className="xe:flex xe:aspect-[4/3] xe:items-center xe:justify-center xe:overflow-hidden xe:bg-muted">{doc.url && doc.mimeType?.startsWith("image/") ? <img src={doc.url} alt={doc.alt ?? doc.title} loading="lazy" className="xe:size-full xe:object-cover" style={{ objectPosition: formatObjectPosition(doc.focalX, doc.focalY) }} /> : <RiFileLine className="xe:size-8 xe:text-muted-foreground" />}</div>
            <p className="xe:truncate xe:p-2 xe:text-xs xe:font-medium">{doc.title}</p>{chosen.some((item) => item.id === doc.id) ? <span className="xe:absolute xe:right-2 xe:top-2 xe:rounded-full xe:bg-primary xe:p-1 xe:text-primary-foreground"><RiCheckLine className="xe:size-3" /></span> : null}
          </button>)}</div> : <Empty><EmptyHeader><EmptyMedia variant="icon"><RiImageLine /></EmptyMedia><EmptyTitle>{search.error ? tr("mediaPicker.mediaCouldNotBeLoaded") : tr("mediaPicker.noMediaFound")}</EmptyTitle><EmptyDescription>{search.error || tr("mediaPicker.tryAnotherSearchOrUploadYourFirstFile")}</EmptyDescription></EmptyHeader></Empty>}
        <div className="xe:flex xe:items-center xe:justify-between"><Button type="button" variant="outline" size="sm" disabled={page === 1 || search.loading} onClick={() => setPage((value) => value - 1)}>{tr("common.previous")}</Button><p className="xe:text-xs xe:text-muted-foreground">{tr("common.page")} {page}</p><Button type="button" variant="outline" size="sm" disabled={!search.result.hasNextPage || search.loading} onClick={() => setPage((value) => value + 1)}>{tr("common.next")}</Button></div>
      </TabsContent>
      <TabsContent value="upload" className="xe:mt-4 xe:flex xe:flex-col xe:gap-4">
        {definition ? (
          <MultiUploadQueue
            collection={definition}
            imagesOnly={imagesOnly}
            onItemUploaded={handleItemUploaded}
            onBatchComplete={handleBatchComplete}
          />
        ) : null}
      </TabsContent>
    </Tabs>
    {multiple ? <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{tr("common.cancel")}</Button><Button type="button" onClick={() => { onChoose(chosen); onOpenChange(false); }}>{tr("mediaPicker.use")} {chosen.length ? tr("mediaPicker.selected", { length: chosen.length }) : tr("mediaPicker.selection")}</Button></DialogFooter> : null}
  </DialogContent>;
}
