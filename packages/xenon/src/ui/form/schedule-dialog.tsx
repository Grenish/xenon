"use client";

import { useTranslation } from "../admin/language";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { RiCalendarScheduleLine } from "@remixicon/react";
import { useAdminDates } from "../admin/format";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import type { ClientCollection } from "../shared/client-config";
import type { AdminDoc } from "../shared/services";
import { fromLocalDateTime, toLocalDateTime } from "./scalar-fields";

/** Inspector rows for a pending schedule (nothing when none is set). */
export function ScheduleSummary({ doc }: { doc: AdminDoc | null }) {
  const { formatDate } = useAdminDates();
  const tr = useTranslation();
  if (!doc?.publishAt && !doc?.unpublishAt) return null;
  return <>
    {doc.publishAt ? <div className="xe:flex xe:items-center xe:justify-between xe:gap-3"><dt className="xe:text-muted-foreground">{tr("scheduleDialog.publishes")}</dt><dd><time dateTime={doc.publishAt} suppressHydrationWarning>{formatDate(doc.publishAt)}</time></dd></div> : null}
    {doc.unpublishAt ? <div className="xe:flex xe:items-center xe:justify-between xe:gap-3"><dt className="xe:text-muted-foreground">{tr("scheduleDialog.unpublishes")}</dt><dd><time dateTime={doc.unpublishAt} suppressHydrationWarning>{formatDate(doc.unpublishAt)}</time></dd></div> : null}
  </>;
}

export function ScheduleDialog({ collection, doc, dirty, open, onOpenChange, onSaved }: {
  collection: ClientCollection;
  doc: AdminDoc;
  /** Unsaved edits aren't part of a scheduled publish: say so. */
  dirty: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onSaved(doc: AdminDoc): void;
}) {
  const tr = useTranslation();
  const { services } = useAdmin();
  const [publishAt, setPublishAt] = useState("");
  const [unpublishAt, setUnpublishAt] = useState("");
  const [errors, setErrors] = useState<{ publishAt?: string; unpublishAt?: string }>({});
  const [pending, setPending] = useState(false);
  const pendingChanges = doc.status !== "published" || doc.hasUnpublishedChanges;
  const singular = collection.labels.singular.toLowerCase();

  useEffect(() => {
    if (!open) return;
    setPublishAt(toLocalDateTime(doc.publishAt ?? null));
    setUnpublishAt(toLocalDateTime(doc.unpublishAt ?? null));
    setErrors({});
  }, [open, doc.publishAt, doc.unpublishAt]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setErrors({});
    try {
      const result = await services.schedule({
        collection: collection.slug, id: doc.id,
        publishAt: pendingChanges ? fromLocalDateTime(publishAt) : undefined,
        unpublishAt: fromLocalDateTime(unpublishAt),
      });
      if (!result.ok) {
        const next: typeof errors = {};
        for (const issue of result.error.issues ?? []) {
          if (issue.path[0] === "publishAt" || issue.path[0] === "unpublishAt") next[issue.path[0]] = issue.message;
        }
        setErrors(next);
        if (!Object.keys(next).length) toast.error(result.error.message);
        return;
      }
      onSaved(result.data);
      onOpenChange(false);
      toast.success(result.data.publishAt || result.data.unpublishAt ? tr("scheduleDialog.scheduleSaved") : tr("scheduleDialog.scheduleCleared"));
    } catch { toast.error(tr("scheduleDialog.couldNotSaveTheScheduleTryAgain")); }
    finally { setPending(false); }
  }

  return <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
    <DialogContent className="xe:sm:max-w-md">
      <form method="post" onSubmit={(event) => void save(event)}>
        <DialogHeader>
          <DialogTitle>{tr("scheduleDialog.schedule")}</DialogTitle>
          <DialogDescription>{tr("scheduleDialog.publishOrUnpublishThis")} {singular} {tr("scheduleDialog.automaticallyTimesAreInYourTimeZone")}</DialogDescription>
        </DialogHeader>
        <FieldGroup className="xe:py-5">
          <Field data-invalid={!!errors.publishAt || undefined}>
            <FieldLabel htmlFor="xe-schedule-publish">{tr("scheduleDialog.publishAt")}</FieldLabel>
            <Input id="xe-schedule-publish" type="datetime-local" value={publishAt} disabled={!pendingChanges || pending}
              aria-invalid={!!errors.publishAt} onChange={(event) => setPublishAt(event.target.value)} />
            {errors.publishAt ? <FieldError>{errors.publishAt}</FieldError> : <FieldDescription>
              {pendingChanges ? tr("scheduleDialog.theSavedDraftGoesLiveThen", { value: dirty ? " Save your latest edits as a draft first to include them." : "" }) : tr("scheduleDialog.saveADraftFirstThereAreNoUnpublishedChangesToSchedule")}
            </FieldDescription>}
          </Field>
          <Field data-invalid={!!errors.unpublishAt || undefined}>
            <FieldLabel htmlFor="xe-schedule-unpublish">{tr("scheduleDialog.unpublishAt")}</FieldLabel>
            <Input id="xe-schedule-unpublish" type="datetime-local" value={unpublishAt} disabled={pending}
              aria-invalid={!!errors.unpublishAt} onChange={(event) => setUnpublishAt(event.target.value)} />
            {errors.unpublishAt ? <FieldError>{errors.unpublishAt}</FieldError> : <FieldDescription>{tr("scheduleDialog.readersStopSeeingItAtThisTime")}</FieldDescription>}
          </Field>
        </FieldGroup>
        <DialogFooter>
          {doc.publishAt || doc.unpublishAt ? <Button type="button" variant="ghost" className="xe:sm:mr-auto" disabled={pending}
            onClick={() => { setPublishAt(""); setUnpublishAt(""); }}>{tr("scheduleDialog.clearBoth")}</Button> : null}
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>{tr("common.cancel")}</Button>
          <Button type="submit" disabled={pending}>{pending ? <Spinner /> : <RiCalendarScheduleLine data-icon="inline-start" />}{tr("scheduleDialog.saveSchedule")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
