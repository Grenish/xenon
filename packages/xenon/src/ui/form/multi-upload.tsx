"use client";

import type { Translate } from "../admin/messages";
import { useTranslation } from "../admin/language";
import { useEffect, useRef, useState } from "react";
import {
  RiAlertLine,
  RiCheckLine,
  RiCloseLine,
  RiEditLine,
  RiFileLine,
  RiRefreshLine,
  RiUploadCloud2Line,
} from "@remixicon/react";
import { toast } from "sonner";
import { Button } from "../components/button";
import { Spinner } from "../components/spinner";
import { cn } from "../lib/utils";
import { useAdmin } from "../shared/admin-context";
import type { ClientCollection } from "../shared/client-config";
import type { DocSummary } from "../shared/services";
import { FormRenderer } from "./form-renderer";
import { normalizeFormData } from "./model";
import {
  formatBytes,
  missingRequiredFields,
  prefillUploadData,
  summaryFromAdminDoc,
  validateQueuedFile,
} from "./multi-upload-model";

type RowStatus = "ready" | "needs-input" | "uploading" | "done" | "error";

interface QueueRow {
  id: string;
  file: File;
  previewUrl: string | null;
  data: Record<string, unknown>;
  errors: Record<string, string>;
  fileError: string | null;
  status: RowStatus;
  progress: number;
  errorMessage: string | null;
  expanded: boolean;
  result: DocSummary | null;
}

export interface MultiUploadQueueProps {
  collection: ClientCollection;
  /** Restrict accepted files to images only (e.g. rich-text image insertion). */
  imagesOnly?: boolean;
  /** Called for each file as soon as it finishes uploading. */
  onItemUploaded?(doc: DocSummary): void;
  /** Called when a batch run completes with all newly uploaded documents from that run. */
  onBatchComplete?(docs: DocSummary[]): void;
  /** Optional external files pushed into the queue (e.g. dropped onto a parent container). */
  incomingFiles?: File[] | null;
  /** Called after `incomingFiles` have been absorbed into the queue. */
  onIncomingConsumed?(): void;
  /** Compact dropzone layout for embedding above a collection list. */
  compact?: boolean;
  /** Optional custom label for the primary upload action. */
  uploadLabel?: string;
}

let seq = 0;

function createQueueRow(file: File, collection: ClientCollection, tr: Translate, imagesOnly?: boolean): QueueRow {
  const fileError = validateQueuedFile(file, collection, { imagesOnly }, tr);
  const data = prefillUploadData(collection, file.name);
  const missing = fileError ? {} : missingRequiredFields(collection, data, tr);
  const needsInput = !fileError && Object.keys(missing).length > 0;
  const previewUrl =
    typeof URL !== "undefined" && file.type.startsWith("image/") && file.type !== "image/svg+xml"
      ? URL.createObjectURL(file)
      : null;

  return {
    id: `q_${Date.now()}_${++seq}`,
    file,
    previewUrl,
    data,
    errors: {},
    fileError,
    status: fileError ? "error" : needsInput ? "needs-input" : "ready",
    progress: 0,
    errorMessage: fileError,
    expanded: needsInput,
    result: null,
  };
}

/**
 * Drag-and-drop multi-file upload queue (#25).
 * Prefills rows from filenames, prompts inline for missing required fields before uploading,
 * and tracks per-file progress, retries, and errors.
 */
export function MultiUploadQueue({
  collection,
  imagesOnly,
  onItemUploaded,
  onBatchComplete,
  incomingFiles,
  onIncomingConsumed,
  compact,
  uploadLabel,
}: MultiUploadQueueProps) {
  const tr = useTranslation();
  const { services } = useAdmin();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [running, setRunning] = useState(false);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  const visibleFields = collection.fields.filter((f) => !f.admin.hidden);
  const accept = imagesOnly ? "image/*" : collection.upload ? collection.upload.mimeTypes?.join(",") : undefined;

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  function enqueue(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    const created = list.map((file) => {
      const row = createQueueRow(file, collection, tr, imagesOnly);
      if (row.previewUrl) previewUrlsRef.current.add(row.previewUrl);
      return row;
    });
    setRows((prev) => [...prev, ...created]);
  }

  useEffect(() => {
    if (!incomingFiles?.length) return;
    enqueue(incomingFiles);
    onIncomingConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingFiles]);

  function removeRow(id: string) {
    setRows((prev) => {
      const target = prev.find((r) => r.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((r) => r.id !== id);
    });
  }

  function clearCompleted() {
    setRows((prev) => {
      for (const r of prev) {
        if (r.status === "done" && r.previewUrl) {
          URL.revokeObjectURL(r.previewUrl);
          previewUrlsRef.current.delete(r.previewUrl);
        }
      }
      return prev.filter((r) => r.status !== "done");
    });
  }

  function updateRowField(id: string, name: string, value: unknown) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const nextData = { ...row.data, [name]: value };
        const nextErrors = { ...row.errors };
        for (const key of Object.keys(nextErrors)) {
          if (key === name || key.startsWith(`${name}.`)) delete nextErrors[key];
        }
        const missing = row.fileError ? {} : missingRequiredFields(collection, nextData, tr);
        const status: RowStatus = row.fileError
          ? "error"
          : Object.keys(missing).length > 0
            ? "needs-input"
            : "ready";
        return {
          ...row,
          data: nextData,
          errors: nextErrors,
          status,
          errorMessage: row.fileError,
        };
      }),
    );
  }

  function toggleExpand(id: string) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, expanded: !r.expanded } : r)));
  }

  async function uploadSingleRow(row: QueueRow): Promise<DocSummary | null> {
    if (row.fileError) return null;
    const invalid = missingRequiredFields(collection, row.data, tr);
    if (Object.keys(invalid).length > 0) {
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id
            ? { ...r, errors: invalid, status: "needs-input", expanded: true, errorMessage: "Fill in the required fields before uploading." }
            : r,
        ),
      );
      return null;
    }

    setRows((prev) =>
      prev.map((r) => (r.id === row.id ? { ...r, status: "uploading", progress: 5, errorMessage: null, errors: {} } : r)),
    );

    try {
      const payload = normalizeFormData(collection.fields, row.data);
      const res = await services.upload({
        collection: collection.slug,
        file: row.file,
        data: payload,
        onProgress: (percent) => {
          setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, progress: percent } : r)));
        },
      });
      if (!res.ok) {
        const fieldErrs = Object.fromEntries(
          (res.error.issues ?? [])
            .filter((issue) => typeof issue.path[0] === "string")
            .map((issue) => [issue.path.join("."), issue.message]),
        );
        const hasFieldErrs = Object.keys(fieldErrs).length > 0;
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id
              ? {
                  ...r,
                  status: hasFieldErrs ? "needs-input" : "error",
                  progress: 0,
                  errors: fieldErrs,
                  errorMessage: res.error.message,
                  expanded: hasFieldErrs || r.expanded,
                }
              : r,
          ),
        );
        return null;
      }

      const summary = summaryFromAdminDoc(collection, res.data, row.file.name);
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id ? { ...r, status: "done", progress: 100, result: summary, expanded: false, errorMessage: null } : r,
        ),
      );
      onItemUploaded?.(summary);
      return summary;
    } catch {
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id ? { ...r, status: "error", progress: 0, errorMessage: "Upload failed. Check your connection and try again." } : r,
        ),
      );
      return null;
    }
  }

  async function uploadAll() {
    if (running) return;
    const pending = rows.filter((r) => r.status !== "done" && !r.fileError);
    if (!pending.length) return;

    // Validate all rows up front so missing required fields expand immediately.
    const invalidById = new Map<string, Record<string, string>>();
    for (const row of pending) {
      const invalid = missingRequiredFields(collection, row.data, tr);
      if (Object.keys(invalid).length > 0) invalidById.set(row.id, invalid);
    }
    if (invalidById.size > 0) {
      setRows((prev) =>
        prev.map((r) => {
          const invalid = invalidById.get(r.id);
          if (!invalid) return r;
          return {
            ...r,
            errors: invalid,
            status: "needs-input",
            expanded: true,
            errorMessage: "Fill in the required fields before uploading.",
          };
        }),
      );
      if (invalidById.size === pending.length) {
        toast.error(tr("multiUpload.fillInTheRequiredFieldsHighlightedBelowBeforeUploading"));
        return;
      }
    }

    const ready = pending.filter((r) => !invalidById.has(r.id));
    if (!ready.length) return;

    setRunning(true);
    const uploaded: DocSummary[] = [];
    let failedCount = 0;
    try {
      for (const row of ready) {
        const summary = await uploadSingleRow(row);
        if (summary) uploaded.push(summary);
        else failedCount++;
      }
      if (uploaded.length > 0) {
        toast.success(uploaded.length === 1 ? tr("multiUpload.fileUploaded") : tr("multiUpload.filesUploaded", { length: uploaded.length }));
        onBatchComplete?.(uploaded);
      }
      if (failedCount > 0) {
        toast.error(failedCount === 1 ? tr("multiUpload.1FileFailedToUpload") : tr("multiUpload.filesFailedToUpload", { failedCount }));
      }
    } finally {
      setRunning(false);
    }
  }

  async function retryRow(row: QueueRow) {
    if (running) return;
    setRunning(true);
    try {
      const summary = await uploadSingleRow(row);
      if (summary) {
        toast.success(tr("multiUpload.fileUploaded"));
        onBatchComplete?.([summary]);
      }
    } finally {
      setRunning(false);
    }
  }

  const actionableCount = rows.filter((r) => r.status !== "done" && !r.fileError).length;
  const doneCount = rows.filter((r) => r.status === "done").length;

  return (
    <div className="xe:flex xe:flex-col xe:gap-3">
      <div
        data-testid="multi-upload-dropzone"
        className={cn(
          "xe:flex xe:flex-col xe:items-center xe:justify-center xe:gap-2 xe:rounded-lg xe:border xe:border-dashed xe:border-input xe:bg-muted/25 xe:text-center xe:transition-colors",
          compact ? "xe:px-4 xe:py-5" : "xe:min-h-36 xe:p-6",
          dragging && "xe:border-primary xe:bg-accent",
        )}
        onDragOver={(event) => {
          event.preventDefault();
          if (!running) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!running && event.dataTransfer.files.length) enqueue(event.dataTransfer.files);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          className="xe:sr-only"
          aria-label={tr("multiUpload.chooseFilesToUpload")}
          disabled={running}
          accept={accept}
          onChange={(event) => {
            if (event.target.files?.length) enqueue(event.target.files);
            event.target.value = "";
          }}
        />
        <div className="xe:flex xe:flex-wrap xe:items-center xe:justify-center xe:gap-3">
          <RiUploadCloud2Line className="xe:size-6 xe:text-muted-foreground" aria-hidden />
          <div className="xe:text-left">
            <p className="xe:text-sm xe:font-medium">{tr("multiUpload.dropFilesHereToUpload")}</p>
            <p className="xe:text-xs xe:text-muted-foreground">
              {tr("multiUpload.addOneOrMore")} {imagesOnly ? tr("multiUpload.images") : tr("multiUpload.files")} {tr("multiUpload.titlesArePrefilledFromEachFilename")}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={running} onClick={() => inputRef.current?.click()}>
            {tr("multiUpload.chooseFiles")}
          </Button>
        </div>
      </div>

      {rows.length > 0 ? (
        <div className="xe:flex xe:flex-col xe:gap-2">
          <ul className="xe:flex xe:flex-col xe:gap-2">
            {rows.map((row) => {
              const missingKeys = row.fileError ? [] : Object.keys(missingRequiredFields(collection, row.data, tr));
              const showAllFields = row.expanded && missingKeys.length === 0;
              const inlineFields = showAllFields
                ? visibleFields
                : row.expanded
                  ? visibleFields.filter((f) => missingKeys.includes(f.name) || Object.keys(row.errors).some((k) => k === f.name || k.startsWith(`${f.name}.`)))
                  : [];

              return (
                <li
                  key={row.id}
                  data-testid="upload-queue-row"
                  data-status={row.status}
                  className={cn(
                    "xe:flex xe:flex-col xe:gap-2.5 xe:rounded-lg xe:border xe:bg-card xe:p-3",
                    row.status === "error"
                      ? "xe:border-destructive/50"
                      : row.status === "needs-input"
                        ? "xe:border-amber-500/50"
                        : row.status === "done"
                          ? "xe:border-emerald-500/40"
                          : "xe:border-border",
                  )}
                >
                  <div className="xe:flex xe:items-center xe:gap-3">
                    <div className="xe:flex xe:size-11 xe:shrink-0 xe:items-center xe:justify-center xe:overflow-hidden xe:rounded xe:bg-muted">
                      {row.previewUrl ? (
                        <img src={row.previewUrl} alt="" className="xe:size-full xe:object-cover" />
                      ) : (
                        <RiFileLine className="xe:size-5 xe:text-muted-foreground" />
                      )}
                    </div>
                    <div className="xe:min-w-0 xe:flex-1">
                      <p className="xe:truncate xe:text-sm xe:font-medium">{row.file.name}</p>
                      <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2 xe:text-xs xe:text-muted-foreground">
                        <span>{formatBytes(row.file.size)}</span>
                        {row.status === "ready" ? <span>{tr("multiUpload.ready")}</span> : null}
                        {row.status === "needs-input" ? (
                          <span className="xe:font-medium xe:text-amber-600 xe:dark:text-amber-400">
                            {tr("multiUpload.missingRequiredFields")}
                          </span>
                        ) : null}
                        {row.status === "uploading" ? (
                          <span className="xe:inline-flex xe:items-center xe:gap-1 xe:text-foreground">
                            · <Spinner /> {tr("multiUpload.uploading")} {row.progress}%
                          </span>
                        ) : null}
                        {row.status === "done" ? (
                          <span className="xe:inline-flex xe:items-center xe:gap-1 xe:font-medium xe:text-emerald-600 xe:dark:text-emerald-400">
                            · <RiCheckLine className="xe:size-3.5" /> {tr("multiUpload.uploaded")}
                          </span>
                        ) : null}
                        {row.status === "error" ? (
                          <span className="xe:inline-flex xe:items-center xe:gap-1 xe:font-medium xe:text-destructive">
                            · <RiAlertLine className="xe:size-3.5" /> {row.errorMessage ?? tr("multiUpload.uploadFailed")}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="xe:flex xe:shrink-0 xe:items-center xe:gap-1">
                      {row.status !== "done" && row.status !== "uploading" && !row.fileError && visibleFields.length > 0 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => toggleExpand(row.id)}
                          aria-expanded={row.expanded}
                        >
                          <RiEditLine data-icon="inline-start" />
                          {row.expanded ? tr("multiUpload.hide") : tr("common.details")}
                        </Button>
                      ) : null}
                      {row.status === "error" && !row.fileError ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={running}
                          onClick={() => void retryRow(row)}
                        >
                          <RiRefreshLine data-icon="inline-start" />
                          {tr("common.retry")}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={tr("multiUpload.remove", { name: row.file.name })}
                        disabled={row.status === "uploading"}
                        onClick={() => removeRow(row.id)}
                      >
                        <RiCloseLine />
                      </Button>
                    </div>
                  </div>

                  {row.status === "uploading" ? (
                    <div
                      role="progressbar"
                      aria-label={tr("multiUpload.uploading2", { name: row.file.name })}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={row.progress}
                      className="xe:h-1.5 xe:w-full xe:overflow-hidden xe:rounded-full xe:bg-muted"
                    >
                      <div
                        className="xe:h-full xe:bg-primary xe:transition-all xe:duration-200"
                        style={{ width: `${row.progress}%` }}
                      />
                    </div>
                  ) : null}

                  {row.errorMessage && row.status === "needs-input" ? (
                    <p role="alert" className="xe:text-xs xe:text-amber-600 xe:dark:text-amber-400">
                      {row.errorMessage}
                    </p>
                  ) : null}

                  {row.expanded && !row.fileError && row.status !== "done" && visibleFields.length > 0 ? (
                    <div className="xe:border-t xe:border-border xe:pt-3">
                      <FormRenderer
                        fields={inlineFields.length > 0 ? inlineFields : visibleFields}
                        data={row.data}
                        errors={row.errors}
                        disabled={row.status === "uploading" || running}
                        onChange={(name, value) => updateRowField(row.id, name, value)}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="xe:flex xe:flex-wrap xe:items-center xe:justify-between xe:gap-2">
            <div className="xe:flex xe:items-center xe:gap-2">
              {doneCount > 0 ? (
                <Button type="button" variant="ghost" size="sm" disabled={running} onClick={clearCompleted}>
                  {tr("multiUpload.clearCompleted")}{doneCount})
                </Button>
              ) : null}
            </div>
            {actionableCount > 0 ? (
              <Button type="button" disabled={running} onClick={() => void uploadAll()}>
                {running ? <Spinner /> : <RiUploadCloud2Line data-icon="inline-start" />}
                {uploadLabel ?? (actionableCount === 1 ? tr("multiUpload.uploadFile") : tr("multiUpload.uploadFiles", { actionableCount }))}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
