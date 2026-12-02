"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import {
  RiFileTextLine,
  RiImageAiLine,
  RiSparkling2Line,
  RiTranslate2,
} from "@remixicon/react";
import { toast } from "sonner";
import { plainTextToRichTextDoc, resolveFieldAi } from "../../core/ai";
import type { AiTask } from "../../core/types";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Spinner } from "../components/spinner";
import { useAdminLanguage } from "../admin/language";
import { useOptionalAdmin } from "../shared/admin-context";
import type { ClientField } from "../shared/client-config";

export interface FormDocumentContextValue {
  kind: "collection" | "global";
  collection: string;
  documentId?: string;
  isUpload: boolean;
  /** Full current working document data (including upload image metadata when editing an upload). */
  document: Record<string, unknown>;
}

const FormDocumentContext = createContext<FormDocumentContextValue | null>(null);

export function FormDocumentProvider({ value, children }: { value: FormDocumentContextValue; children: ReactNode }) {
  return <FormDocumentContext.Provider value={value}>{children}</FormDocumentContext.Provider>;
}

export function useFormDocument(): FormDocumentContextValue | null {
  return useContext(FormDocumentContext);
}

const LANGUAGE_SUGGESTIONS = ["Spanish", "French", "German", "Japanese", "Portuguese"] as const;

export interface FieldAiActionsProps {
  field: ClientField;
  /** Runtime dotted field path (e.g. `"excerpt"`, `"seo.description"`, `"items.0.title"`). */
  path: string;
  /** Current value of this field (used for one-click Undo). */
  value: unknown;
  disabled?: boolean;
  onApply(nextValue: unknown): void;
}

/**
 * Opt-in in-editor AI field actions (`summarize`, `translate`, `alt-text`) (#28).
 * Renders nothing when `config.ai` is not configured or the field has not opted in via `admin.ai`.
 */
export function FieldAiActions({ field, path, value, disabled, onApply }: FieldAiActionsProps) {
  const admin = useOptionalAdmin();
  const docCtx = useFormDocument();
  const [open, setOpen] = useState(false);
  const [busyTask, setBusyTask] = useState<AiTask | null>(null);
  const [translateStep, setTranslateStep] = useState(false);
  const { t, localization, locale: contentLocale } = useAdminLanguage();
  const [targetLanguage, setTargetLanguage] = useState("");

  if (!admin?.ai || !admin.services.aiGenerate || !docCtx || disabled || field.admin.readOnly) {
    return null;
  }

  const ai = admin.ai;
  const aiGenerate = admin.services.aiGenerate;

  const resolved = resolveFieldAi(field, {
    isUpload: docCtx.isUpload,
    allowedTasks: ai.tasks,
  });
  if (!resolved) return null;

  const mimeType = typeof docCtx.document.mimeType === "string" ? docCtx.document.mimeType : "";
  const hasSavedImage = docCtx.isUpload && Boolean(docCtx.documentId) && mimeType.startsWith("image/");
  const availableTasks = resolved.tasks.filter((task) => task !== "alt-text" || hasSavedImage);
  if (!availableTasks.length) return null;

  // Configured content languages (#26) come first, the one being edited at the front; without
  // localization, a few common languages.
  const languageLabel = (code: string) => localization?.locales.find((l) => l.code === code)?.label ?? code;
  const suggestions = localization
    ? [...localization.locales]
        .sort((a, b) => Number(b.code === contentLocale) - Number(a.code === contentLocale))
        .filter((l) => l.code !== localization.defaultLocale || contentLocale === localization.defaultLocale)
        .map((l) => ({ value: l.code, label: l.label }))
    : LANGUAGE_SUGGESTIONS.map((lang) => ({ value: lang, label: lang }));

  async function invoke(task: AiTask, locale?: string) {
    if (!docCtx || busyTask) return;
    setBusyTask(task);
    const previous = value;
    try {
      const res = await aiGenerate({
        kind: docCtx.kind,
        collection: docCtx.collection,
        ...(docCtx.documentId ? { documentId: docCtx.documentId } : {}),
        field: path,
        task,
        document: docCtx.document,
        ...(locale ? { locale } : {}),
      });
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      const nextValue = field.type === "richText" ? plainTextToRichTextDoc(res.data.text) : res.data.text;
      onApply(nextValue);
      setOpen(false);
      setTranslateStep(false);
      const label =
        task === "summarize"
          ? t("aiActions.summaryGenerated")
          : task === "translate"
            ? t("aiActions.translatedTo", { value: languageLabel(locale ?? "") })
            : t("aiActions.altTextGenerated");
      toast.success(label, {
        action: {
          label: t("aiActions.undo"),
          onClick: () => onApply(previous),
        },
      });
    } finally {
      setBusyTask(null);
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setTranslateStep(false);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid={`ai-trigger-${path}`}
            disabled={busyTask !== null}
            aria-label={t("aiActions.actionsFor", { value: field.label })}
            className="xe:h-6 xe:gap-1 xe:px-1.5 xe:text-xs xe:text-muted-foreground hover:xe:text-foreground"
          />
        }
      >
        {busyTask ? <Spinner /> : <RiSparkling2Line className="xe:size-3.5" aria-hidden />}
        <span>AI</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="xe:w-64 xe:gap-1.5 xe:p-2">
        {translateStep ? (
          <div className="xe:flex xe:flex-col xe:gap-2">
            <div className="xe:flex xe:items-center xe:justify-between">
              <span className="xe:text-xs xe:font-medium">{t("aiActions.translateTo")}</span>
              <button
                type="button"
                className="xe:text-xs xe:text-muted-foreground hover:xe:text-foreground"
                onClick={() => setTranslateStep(false)}
              >
                {t("aiActions.back")}
              </button>
            </div>
            <Input
              aria-label={t("aiActions.targetLanguage")}
              placeholder={t("aiActions.targetLanguagePlaceholder")}
              value={targetLanguage}
              disabled={busyTask !== null}
              onChange={(e) => setTargetLanguage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && targetLanguage.trim()) {
                  e.preventDefault();
                  void invoke("translate", targetLanguage.trim());
                }
              }}
            />
            <div className="xe:flex xe:flex-wrap xe:gap-1">
              {suggestions.map((lang) => (
                <button
                  key={lang.value}
                  type="button"
                  disabled={busyTask !== null}
                  onClick={() => void invoke("translate", lang.value)}
                  className="xe:rounded xe:border xe:border-border xe:bg-muted/50 xe:px-1.5 xe:py-0.5 xe:text-[11px] xe:text-muted-foreground hover:xe:bg-accent hover:xe:text-foreground"
                >
                  {lang.label}
                </button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busyTask !== null || !targetLanguage.trim()}
              onClick={() => void invoke("translate", targetLanguage.trim())}
            >
              {busyTask === "translate" ? <Spinner /> : <RiTranslate2 data-icon="inline-start" />}
              {t("aiActions.translate")}
            </Button>
          </div>
        ) : (
          <div className="xe:flex xe:flex-col xe:gap-0.5" role="menu" aria-label={t("aiActions.actionsFor", { value: field.label })}>
            {availableTasks.includes("summarize") ? (
              <button
                type="button"
                role="menuitem"
                data-testid={`ai-task-summarize-${path}`}
                disabled={busyTask !== null}
                onClick={() => void invoke("summarize")}
                className="xe:flex xe:w-full xe:items-center xe:gap-2 xe:rounded-md xe:px-2 xe:py-1.5 xe:text-left xe:text-xs hover:xe:bg-accent"
              >
                {busyTask === "summarize" ? <Spinner /> : <RiFileTextLine className="xe:size-3.5 xe:text-muted-foreground" aria-hidden />}
                <span>{t("aiActions.summarize")}</span>
              </button>
            ) : null}
            {availableTasks.includes("translate") ? (
              <button
                type="button"
                role="menuitem"
                data-testid={`ai-task-translate-${path}`}
                disabled={busyTask !== null}
                onClick={() => setTranslateStep(true)}
                className="xe:flex xe:w-full xe:items-center xe:gap-2 xe:rounded-md xe:px-2 xe:py-1.5 xe:text-left xe:text-xs hover:xe:bg-accent"
              >
                <RiTranslate2 className="xe:size-3.5 xe:text-muted-foreground" aria-hidden />
                <span>{t("aiActions.translateEllipsis")}</span>
              </button>
            ) : null}
            {availableTasks.includes("alt-text") ? (
              <button
                type="button"
                role="menuitem"
                data-testid={`ai-task-alt-text-${path}`}
                disabled={busyTask !== null}
                onClick={() => void invoke("alt-text")}
                className="xe:flex xe:w-full xe:items-center xe:gap-2 xe:rounded-md xe:px-2 xe:py-1.5 xe:text-left xe:text-xs hover:xe:bg-accent"
              >
                {busyTask === "alt-text" ? <Spinner /> : <RiImageAiLine className="xe:size-3.5 xe:text-muted-foreground" aria-hidden />}
                <span>{t("aiActions.generateAltText")}</span>
              </button>
            ) : null}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
