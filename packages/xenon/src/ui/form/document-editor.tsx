"use client";

import { useTranslation } from "../admin/language";
import { ContentLocaleSelect, FallbackHint } from "./locale-switcher";
import { aiSourceValues, editorValues, translationValue, withTranslation } from "./locale-values";
import { useAdminLanguage } from "../admin/language";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { RiAlertLine, RiCalendarScheduleLine, RiFileCopyLine, RiHistoryLine, RiLinksLine, RiMoreLine, RiDeleteBinLine, RiEditLine, RiEyeLine, RiEyeOffLine, RiLockLine, RiSave3Line } from "@remixicon/react";
import { StatusBadge, useAdminDates } from "../admin/format";
import { registerDirtyBlocker } from "../admin/dirty-guard";
import { useShellBar } from "../admin/shell-bar";
import { AvatarStack, displayName, type DocPresence, PersonAvatar, useDocPresence } from "../admin/presence";
import { Alert, AlertDescription, AlertTitle } from "../components/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/alert-dialog";
import { Button } from "../components/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/dropdown-menu";
import { Spinner } from "../components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useAdmin } from "../shared/admin-context";
import type { ClientCollection } from "../shared/client-config";
import { AdminLink, useAdminRouter } from "../shared/router";
import { adminRoutes, type ActionResult, type AdminDoc, type AdminMediaReferencesResult } from "../shared/services";
import { FileDropzone } from "./file-dropzone";
import { FieldAiActions, FormDocumentProvider } from "./ai-actions";
import { FocalPointPicker, type FocalPoint } from "./focal-point-picker";
import { FormRenderer } from "./form-renderer";
import { RichTextEditor } from "./rich-text-editor";
import { SlugEditor } from "./slug-editor";
import { PreviewSplitPane } from "./preview-pane";
import { Kbd } from "../components/kbd";
import { richTextToPlainText } from "../../react/rich-text";
import type { RichTextDocument } from "../../core/types";
import { documentTitle, initialData, normalizeFormData, validateFields } from "./model";
import { ScheduleDialog, ScheduleSummary } from "./schedule-dialog";
import { useAutosave } from "./use-autosave";
import { VersionHistory } from "./version-history";

function initialFocalPoint(doc: AdminDoc | null): FocalPoint {
  const x = typeof doc?.data.focalX === "number" ? doc.data.focalX : 0.5;
  const y = typeof doc?.data.focalY === "number" ? doc.data.focalY : 0.5;
  return { x, y };
}

export function DocumentEditor({ collection, doc }: { collection: ClientCollection; doc: AdminDoc | null }) {
  const { formatDate, timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { basePath, services } = useAdmin();
  const router = useAdminRouter();
  const [current, setCurrent] = useState(doc);
  const [data, setData] = useState<Record<string, unknown>>(() => initialData(collection, doc));
  const [baseline, setBaseline] = useState(() => JSON.stringify(initialData(collection, doc)));
  const [file, setFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [focal, setFocal] = useState<FocalPoint>(() => initialFocalPoint(doc));
  const [focalBaseline, setFocalBaseline] = useState<FocalPoint>(() => initialFocalPoint(doc));
  const [mediaRefs, setMediaRefs] = useState<AdminMediaReferencesResult | null>(null);
  const [refsLoading, setRefsLoading] = useState(false);
  /** Unsaved slug edit: a string sets it by hand, `null` = back to automatic, `undefined` = none. */
  const [slugEdit, setSlugEdit] = useState<string | null | undefined>(undefined);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState<"save" | "publish" | "unpublish" | "remove" | "duplicate" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<{ proceed: () => void } | null>(null);
  /** A save was refused because someone saved a newer version: theirs, and which save we attempted. */
  const [conflict, setConflict] = useState<{ latest: AdminDoc; draft: boolean } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [autosaving, setAutosaving] = useState(false);
  const [autosaveFailed, setAutosaveFailed] = useState(false);
  const busy = useRef(false);
  const leaving = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const isDraftsEnabled = collection.drafts && !collection.upload;
  const activeMime = file ? file.type : (typeof current?.data.mimeType === "string" ? current.data.mimeType : null);
  const isImageAsset = Boolean(collection.upload && activeMime?.startsWith("image/") && activeMime !== "image/svg+xml");
  const activeImageUrl = filePreviewUrl ?? (typeof current?.data.url === "string" ? current.data.url : null);
  const focalDirty = isImageAsset && (focal.x !== focalBaseline.x || focal.y !== focalBaseline.y);
  const dirty = JSON.stringify(data) !== baseline || file !== null || slugEdit !== undefined || focalDirty;

  useEffect(() => {
    if (!file || !file.type.startsWith("image/")) {
      setFilePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setFilePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Fetch media references on upload edit screens (and refresh when delete dialog opens).
  useEffect(() => {
    if (!collection.upload || !current?.id || !services.references) return;
    let active = true;
    setRefsLoading(true);
    void services.references({ collection: collection.slug, id: current.id }).then((res) => {
      if (!active) return;
      if (res.ok) setMediaRefs(res.data);
      setRefsLoading(false);
    }).catch(() => {
      if (active) setRefsLoading(false);
    });
    return () => { active = false; };
  }, [collection.upload, collection.slug, current?.id, services, confirmDelete]);
  const { locale, localization } = useAdminLanguage();
  const localized = useMemo(() => editorValues(collection.fields, data, locale), [collection.fields, data, locale]);
  const title = documentTitle(collection, localized, tr);
  const canvasId = useId();
  // Document canvas: the title field and the first rich-text field form the writing surface.
  // Fields with a custom input (`admin.component`) render through the form, not the canvas.
  const titleField = collection.fields.find((field) => field.name === collection.admin.useAsTitle && (field.type === "text" || field.type === "textarea") && !field.admin.hidden && !field.admin.component);
  const bodyField = collection.fields.find((field) => field.type === "richText" && !field.admin.hidden && field.admin.position !== "sidebar" && !field.admin.component);
  const canvasMode = !collection.upload && !!(titleField || bodyField);
  const presence = useDocPresence({ collection: collection.slug, id: current?.id ?? null, title, version: current?.updatedAt ?? null, edit: true });
  // Soft lock: while someone else holds it this tab is read-only (until it takes over).
  const readOnly = presence.mode !== "editing";
  const locked = !!pending || readOnly;

  useEffect(() => {
    if (!dirty) return;
    leaving.current = false;
    const currentHref = location.pathname + location.search + location.hash;
    const priorState = window.history.state;
    const hadGuard = Boolean(priorState && typeof priorState === "object" && (priorState as { __xeDirtyGuard?: boolean }).__xeDirtyGuard);
    const guardedState =
      priorState && typeof priorState === "object"
        ? { ...(priorState as Record<string, unknown>), __xeDirtyGuard: true }
        : { __xeDirtyGuard: true };
    if (!hadGuard) window.history.pushState(guardedState, "", currentHref);

    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!target || target.target === "_blank" || target.hasAttribute("download")) return;
      const destination = new URL(target.href, location.href);
      if (destination.origin === location.origin && destination.pathname === location.pathname && destination.search === location.search) return;
      // In-app links: ask with our own dialog instead of the browser's confirm().
      event.preventDefault(); event.stopPropagation();
      const href = destination.origin === location.origin ? destination.pathname + destination.search + destination.hash : destination.href;
      setPendingLeave({
        proceed: () => {
          if (/^https?:/i.test(href)) location.assign(href);
          else if (!hadGuard) router.replace(href);
          else router.push(href);
        },
      });
    };
    const popState = () => {
      if (leaving.current) return;
      window.history.pushState(guardedState, "", currentHref);
      setPendingLeave({
        proceed: () => {
          window.history.go(-2);
        },
      });
    };
    const unregister = registerDirtyBlocker({
      confirm: (proceed) => setPendingLeave({ proceed: () => proceed(!hadGuard) }),
    });
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("popstate", popState);
    document.addEventListener("click", click, true);
    return () => {
      unregister();
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("popstate", popState);
      document.removeEventListener("click", click, true);
      const onSamePage = location.pathname + location.search + location.hash === currentHref;
      const onGuard = Boolean(window.history.state && typeof window.history.state === "object" && (window.history.state as { __xeDirtyGuard?: boolean }).__xeDirtyGuard);
      if (!leaving.current && !hadGuard && onSamePage && onGuard) {
        window.history.back();
      }
    };
  }, [dirty, router]);

  function showError(result: Extract<ActionResult<unknown>, { ok: false }>) {
    const fields: Record<string, string> = {};
    const messages: string[] = [];
    for (const issue of result.error.issues ?? []) {
      const root = issue.path[0];
      // Keyed by full path (`links.0.href`) so nested inputs show their own errors.
      if (typeof root === "string" && collection.fields.some((field) => field.name === root)) fields[issue.path.join(".")] ??= issue.message;
      else messages.push(issue.message);
    }
    setFieldErrors(fields);
    setFormError(messages.length ? [...new Set(messages)].join(" ") : Object.keys(fields).length ? tr("common.pleaseCheckTheHighlightedFields") : result.error.message);
    toast.error(result.error.message);
    requestAnimationFrame(() => alertRef.current?.focus());
  }

  function accept(saved: AdminDoc) {
    const next = initialData(collection, saved);
    const nextFocal = initialFocalPoint(saved);
    setCurrent(saved); setData(next); setBaseline(JSON.stringify(next)); setFile(null); setSlugEdit(undefined);
    setFocal(nextFocal); setFocalBaseline(nextFocal);
    setFieldErrors({}); setFormError("");
  }

  async function save(draft: boolean, expectedUpdatedAt = current?.updatedAt) {
    if (busy.current || readOnly) return;
    const errors = validateFields(collection.fields, data, draft, undefined, tr);
    setFieldErrors(errors); setFormError("");
    if (Object.keys(errors).length) { setFormError(tr("common.pleaseCheckTheHighlightedFields")); requestAnimationFrame(() => alertRef.current?.focus()); return; }
    if (collection.upload && !current && !file) { setFormError(tr("documentEditor.chooseAFileBeforeSaving")); return; }
    busy.current = true;
    setPending(draft ? "save" : "publish");
    try {
      const normalized = normalizeFormData(collection.fields, data);
      const payload = isImageAsset ? { ...normalized, focalX: focal.x, focalY: focal.y } : normalized;
      const result = collection.upload && file ? await services.upload({ collection: collection.slug, id: current?.id, file, data: payload, expectedUpdatedAt }) :
        await services.save({ collection: collection.slug, id: current?.id, data: payload, draft, expectedUpdatedAt, ...(slugEdit !== undefined ? { slug: slugEdit } : {}) });
      if (!result.ok) {
        if (current && isStale(result)) {
          // Someone saved after we loaded: fetch their version (one read) and let the user decide.
          const latest = await services.get({ collection: collection.slug, id: current.id });
          if (latest.ok) { setConflict({ latest: latest.data, draft }); return; }
        }
        showError(result);
        return;
      }
      if (!current) leaving.current = true;
      accept(result.data);
      toast.success(draft ? tr("common.draftSaved") : isDraftsEnabled ? tr("common.published") : tr("common.changesSaved"));
      if (!current) router.replace(adminRoutes.edit(basePath, collection.slug, result.data.id));
    } catch { setFormError(tr("common.yourChangesCouldNotBeSavedCheckYourConnectionAndTry")); toast.error(tr("common.couldNotSaveChanges")); }
    finally { busy.current = false; setPending(null); }
  }

  async function unpublish() {
    if (!current || busy.current) return;
    busy.current = true; setPending("unpublish");
    try {
      const result = await services.unpublish({ collection: collection.slug, id: current.id });
      if (!result.ok) { showError(result); return; }
      setCurrent(result.data);
      // Preserve unsaved editor input while changing the publication state.
      if (!dirty) accept(result.data);
      toast.success(tr("common.unpublished"));
    } catch { toast.error(tr("common.couldNotUnpublishTryAgain")); }
    finally { busy.current = false; setPending(null); }
  }

  async function duplicate() {
    if (!current || busy.current) return;
    if (dirty) { toast("Save your changes first", { description: tr("documentEditor.theCopyIsMadeFromTheSavedVersion") }); return; }
    busy.current = true; setPending("duplicate");
    try {
      const result = await services.duplicate({ collection: collection.slug, id: current.id });
      if (!result.ok) { showError(result); return; }
      toast.success(tr("documentEditor.copyCreated"), { description: tr("documentEditor.youReNowEditingTheCopy") });
      router.push(adminRoutes.edit(basePath, collection.slug, result.data.id));
    } catch { toast.error(tr("documentEditor.couldNotDuplicateThisItemTryAgain")); }
    finally { busy.current = false; setPending(null); }
  }

  /** Background draft save (admin `autosave`): quiet, never locks the form, keeps keystrokes typed meanwhile. */
  const typed = useRef({ data, slugEdit });
  typed.current = { data, slugEdit };
  async function autosave() {
    if (busy.current || readOnly || !current || pending || conflict) return;
    const sent = typed.current;
    // Draft rules only; a value that can't be saved yet waits for the next change (or a manual save).
    if (Object.keys(validateFields(collection.fields, sent.data, true, undefined, tr)).length) return;
    busy.current = true; setAutosaving(true);
    try {
      const result = await services.save({
        collection: collection.slug, id: current.id, data: normalizeFormData(collection.fields, sent.data), draft: true,
        expectedUpdatedAt: current.updatedAt, autosave: true, ...(sent.slugEdit !== undefined ? { slug: sent.slugEdit } : {}),
      });
      if (!result.ok) {
        if (isStale(result)) {
          const latest = await services.get({ collection: collection.slug, id: current.id });
          if (latest.ok) { setConflict({ latest: latest.data, draft: true }); return; }
        }
        setAutosaveFailed(true);
        return;
      }
      setAutosaveFailed(false);
      const saved = initialData(collection, result.data);
      const untouched = typed.current.data === sent.data && typed.current.slugEdit === sent.slugEdit;
      if (untouched && JSON.stringify(saved) !== JSON.stringify(sent.data)) { accept(result.data); return; }
      // Keep the editor's values (and caret) when they match what was saved, or when typing went on.
      setCurrent(result.data); setBaseline(JSON.stringify(saved));
      if (typed.current.slugEdit === sent.slugEdit) setSlugEdit(undefined);
    } catch { setAutosaveFailed(true); }
    finally { busy.current = false; setAutosaving(false); }
  }
  useAutosave({
    interval: isDraftsEnabled && current ? (collection.admin.autosave ?? null) : null,
    enabled: !readOnly && !pending && !conflict,
    dirty: dirty && file === null,
    deps: [data, slugEdit],
    run: autosave,
  });

  async function remove() {
    if (!current || busy.current) return;
    busy.current = true; setPending("remove");
    try {
      const result = await services.remove({ collection: collection.slug, id: current.id });
      if (!result.ok) { showError(result); return; }
      leaving.current = true;
      setConfirmDelete(false); setBaseline(JSON.stringify(data)); setFile(null);
      toast.success(collection.trash ? tr("documentEditor.movedToTheTrash", { singular: collection.labels.singular }) : tr("documentEditor.deleted", { singular: collection.labels.singular }));
      router.replace(adminRoutes.list(basePath, collection.slug));
    } catch { toast.error(tr("documentEditor.couldNotDeleteThisItemTryAgain")); }
    finally { busy.current = false; setPending(null); }
  }

  // Someone else saved a newer version while this tab only watches (or hasn't touched anything):
  // load it so viewers always see the latest content. Costs one read per save, not per heartbeat.
  const newest = presence.peers.reduce<string | null>((max, p) => (p.version && (!max || p.version > max) ? p.version : max), null);
  const fetched = useRef<string | null>(null);
  useEffect(() => {
    if (!current || !newest || dirty || pending || newest <= current.updatedAt || fetched.current === newest) return;
    fetched.current = newest;
    const by = presence.peers.find((p) => p.version === newest);
    void services.get({ collection: collection.slug, id: current.id }).then((result) => {
      if (!result.ok || result.data.updatedAt <= (current?.updatedAt ?? "")) return;
      accept(result.data);
      toast(`${by ? displayName(by.user) : "Someone"} saved changes`, { description: tr("common.youReSeeingTheLatestVersion") });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest, dirty, pending, current?.updatedAt, tr]);

  const shortcut = useRef(save);
  shortcut.current = save;
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.repeat) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      if (event.key.toLowerCase() === "s") { event.preventDefault(); event.stopPropagation(); void shortcut.current(isDraftsEnabled); }
      else if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void shortcut.current(false); }
    };
    // Capture phase: the rich-text editor binds Mod-Enter (hard break) and would swallow the publish shortcut.
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [isDraftsEnabled]);

  const change = (name: string, value: unknown) => {
    setData((previous) => ({ ...previous, [name]: value }));
    setFieldErrors((previous) => {
      const stale = Object.keys(previous).filter((key) => key === name || key.startsWith(`${name}.`));
      if (!stale.length) return previous;
      const next = { ...previous };
      for (const key of stale) delete next[key];
      return next;
    });
  };
  const conflictAuthor = conflict ? (() => { const p = presence.peers.find((peer) => peer.version === conflict.latest.updatedAt); return p ? displayName(p.user) : null; })() : null;
  const saveState = readOnly ? tr("common.readOnly") : pending === "remove" ? tr("documentEditor.deleting") : pending === "unpublish" ? tr("common.unpublishing") : pending === "duplicate" ? tr("documentEditor.duplicating") : pending || autosaving ? tr("common.saving") : dirty ? (autosaveFailed ? tr("documentEditor.autosaveFailed") : tr("common.unsavedChanges")) : current ? tr("common.saved2", { value: timeAgo(current.updatedAt) }) : tr("common.notSavedYet");
  const words = bodyField ? richTextToPlainText(localized[bodyField.name] as RichTextDocument | null).trim().split(/\s+/).filter(Boolean).length : 0;
  // Title/body layout: the canvas also holds fields placed in "main" (and page builders, which need the width).
  const canvasFields = canvasMode ? collection.fields.filter((field) => field !== titleField && field !== bodyField && (field.admin.position === "main" || (field.type === "blocks" && field.admin.position !== "sidebar"))) : [];
  const propertyFields = canvasMode ? collection.fields.filter((field) => field !== titleField && field !== bodyField && !canvasFields.includes(field)) : collection.fields.filter((field) => field.admin.position === "sidebar");

  const sourceField = collection.fields.find(f => f.name === collection.slugFrom);
  const slugSource = sourceField ? translationValue(sourceField, data[sourceField.name], localization?.defaultLocale) : null;
  const docLabel = current || dirty ? title : tr("common.new", { value: collection.labels.singular.toLowerCase() });
  const liveDoc = useMemo(
    () => ({
      id: current?.id ?? "",
      slug: slugEdit !== undefined ? slugEdit : (current?.slug ?? null),
      status: current?.status ?? "draft",
      createdAt: current?.createdAt ?? "",
      updatedAt: current?.updatedAt ?? "",
      ...localized,
    }),
    [current, slugEdit, localized],
  );
  const previewToggle = collection.admin.hasPreview ? (
    <Button type="button" variant={previewOpen ? "secondary" : "outline"} aria-pressed={previewOpen} onClick={() => setPreviewOpen((open) => !open)}>
      <RiEyeLine data-icon="inline-start" />{tr("common.preview")}
    </Button>
  ) : null;
  useShellBar({
    crumbs: [{ label: collection.labels.plural, href: adminRoutes.list(basePath, collection.slug) }, { label: docLabel }],
    status: <>
      {presence.peers.length ? <AvatarStack peers={presence.peers} max={3} ringClass="xe:ring-frame" /> : null}
      {isDraftsEnabled ? <StatusBadge status={current?.status ?? "draft"} changed={current?.hasUnpublishedChanges || dirty && current?.status === "published"} className="xe:hidden xe:sm:inline-flex" /> : null}
      <p className="xe:hidden xe:text-[13px] xe:text-muted-foreground xe:md:block" aria-live="polite" suppressHydrationWarning>{saveState}</p>
    </>,
    actions: readOnly ? <div className="xe:flex xe:items-center xe:gap-1.5">
      {previewToggle}
      <Button type="button" onClick={presence.takeover}><RiEditLine data-icon="inline-start" />{presence.mode === "taken" && !presence.holder ? tr("common.continueEditing") : tr("common.takeOver")}</Button>
    </div> : <div className="xe:flex xe:items-center xe:gap-1.5">
      {previewToggle}
      {current && collection.versions ? <Tooltip><TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label={tr("common.history")} disabled={!!pending} onClick={() => setHistoryOpen(true)} />}><RiHistoryLine /></TooltipTrigger><TooltipContent>{tr("common.history")}</TooltipContent></Tooltip> : null}
      {isDraftsEnabled ? <Button type="button" variant="outline" className="xe:hidden xe:sm:inline-flex" disabled={!!pending} onClick={() => void save(true)}>{pending === "save" ? <Spinner /> : null}{tr("common.saveDraft")}</Button> : null}
      <Button type="button" disabled={!!pending} onClick={() => void save(false)}>{pending === "publish" ? <Spinner /> : null}{isDraftsEnabled ? tr("common.publishAction") : tr("common.save2")}</Button>
      {current ? <DropdownMenu><DropdownMenuTrigger ref={actionsButton} render={<Button type="button" variant="ghost" size="icon" aria-label={tr("documentEditor.moreDocumentActions")} disabled={!!pending} />}><RiMoreLine /></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuGroup>
          {isDraftsEnabled ? <DropdownMenuItem className="xe:sm:hidden" onClick={() => void save(true)}><RiSave3Line />{tr("common.saveDraft")}</DropdownMenuItem> : null}
          {collection.scheduling ? <DropdownMenuItem onClick={() => setScheduleOpen(true)}><RiCalendarScheduleLine />{tr("documentEditor.schedule")}</DropdownMenuItem> : null}
          {!collection.upload ? <DropdownMenuItem onClick={() => void duplicate()}><RiFileCopyLine />{tr("documentEditor.duplicate")}</DropdownMenuItem> : null}
          {isDraftsEnabled && current.status === "published" ? <><DropdownMenuItem onClick={() => void unpublish()}><RiEyeOffLine />{tr("common.unpublish")}</DropdownMenuItem><DropdownMenuSeparator /></> : null}
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}><RiDeleteBinLine />{collection.trash ? tr("common.moveToTrash") : tr("common.delete")}</DropdownMenuItem>
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu> : null}
    </div>,
  });

  const hasPublishing = isDraftsEnabled || collection.slugFrom || current?.slug;
  const visibleProperties = propertyFields.some((field) => !field.admin.hidden);
  // AI actions see the document in the language being edited (#26), with untranslated fields
  // taken from the default language (so "Translate" has a source), not raw locale maps.
  const aiDocument = useMemo(
    () => ({
      ...(current?.data ?? {}),
      ...aiSourceValues(collection.fields, data, locale, localization?.defaultLocale),
    }),
    [current?.data, collection.fields, data, locale, localization?.defaultLocale],
  );
  const formDocContext = useMemo(
    () => ({
      kind: "collection" as const,
      collection: collection.slug,
      documentId: current?.id,
      isUpload: Boolean(collection.upload),
      document: aiDocument,
    }),
    [collection.slug, collection.upload, current?.id, aiDocument],
  );

  // Full-bleed on the sheet: the canvas on the left, the inspector as a ruled column on the right.
  return <FormDocumentProvider value={formDocContext}><PreviewSplitPane open={previewOpen} kind="collection" slug={collection.slug} id={current?.id} liveDoc={liveDoc} formData={localized} docSlug={slugEdit} savedVersion={current?.updatedAt} onClose={() => setPreviewOpen(false)}>
  <div data-xe-full className="xe:flex xe:flex-col xe:lg:grid xe:lg:min-h-[calc(100dvh-3.5rem-2px)] xe:lg:grid-cols-[minmax(0,1fr)_21rem]">
    <div className="xe:flex xe:min-w-0 xe:flex-col xe:gap-6 xe:px-4 xe:pt-6 xe:pb-10 xe:sm:px-8 xe:lg:pt-10">
      <ContentLocaleSelect fields={collection.fields} data={data} />
      {readOnly ? <LockBanner presence={presence} singular={collection.labels.singular.toLowerCase()} dirty={dirty} /> : null}
      {formError ? <Alert ref={alertRef} tabIndex={-1} variant="destructive" className="xe:mx-auto xe:w-full xe:max-w-[46rem]"><AlertTitle>{tr("common.weCouldnTSaveYourChanges")}</AlertTitle><AlertDescription>{formError}</AlertDescription></Alert> : null}

      {collection.upload ? <section className="xe:mx-auto xe:flex xe:w-full xe:max-w-[46rem] xe:flex-col xe:gap-4">
        <div className="xe:flex xe:flex-col xe:gap-1">
          <h1 className="xe:text-[22px] xe:font-semibold xe:leading-tight xe:tracking-[-0.01em]">{current ? title : tr("common.uploadTo", { value: collection.labels.plural.toLowerCase() })}</h1>
          <p className="xe:text-sm xe:text-muted-foreground">{current ? tr("documentEditor.keepThisFileOrDropInAReplacement") : tr("documentEditor.chooseTheFileYouWantToAddToYourLibrary")}</p>
        </div>
        <FileDropzone file={file} onChange={(nextFile) => { setFile(nextFile); if (nextFile) setFocal({ x: 0.5, y: 0.5 }); else setFocal(focalBaseline); }} disabled={locked} accept={collection.upload.mimeTypes?.join(",")}
          url={typeof current?.data.url === "string" ? current.data.url : null} filename={typeof current?.data.filename === "string" ? current.data.filename : null} mimeType={typeof current?.data.mimeType === "string" ? current.data.mimeType : null} />
        {isImageAsset && activeImageUrl ? (
          <FocalPointPicker
            src={activeImageUrl}
            alt={title}
            value={focal}
            onChange={setFocal}
            disabled={locked}
            width={!file && typeof current?.data.width === "number" ? current.data.width : null}
            height={!file && typeof current?.data.height === "number" ? current.data.height : null}
            blurDataURL={!file && typeof current?.data.blurDataURL === "string" ? current.data.blurDataURL : null}
          />
        ) : null}
        <div className="xe:mt-2 xe:flex xe:flex-col xe:gap-4">
          <h2 className="xe:text-[15px] xe:font-semibold">{tr("common.details")}</h2>
          <FormRenderer fields={collection.fields.filter((field) => field.admin.position !== "sidebar")} data={data} disabled={locked} errors={fieldErrors} onChange={change} />
        </div>
      </section> : null}

      {canvasMode ? <article className="xe:mx-auto xe:flex xe:w-full xe:max-w-[46rem] xe:flex-col">
        <h1 className="xe:sr-only">{docLabel}</h1>
        {titleField ? <div className="xe:flex xe:flex-col xe:gap-1.5">
          <div className="xe:flex xe:items-start xe:justify-between xe:gap-2">
            <div className="xe:min-w-0 xe:flex-1">
              <TitleInput id={`${canvasId}-title`} label={titleField.label} value={typeof localized[titleField.name] === "string" ? localized[titleField.name] as string : ""}
                placeholder={titleField.admin.placeholder ?? tr("documentEditor.untitled", { value: collection.labels.singular.toLowerCase() })} maxLength={titleField.maxLength} disabled={locked || titleField.admin.readOnly}
                error={fieldErrors[titleField.localized ? `${titleField.name}.${locale}` : titleField.name]} onChange={(value) => change(titleField.name, withTranslation(titleField, data[titleField.name], value === "" && titleField.defaultValue !== "" ? null : value, locale))}
                onEnter={() => document.getElementById(`${canvasId}-body`)?.focus()} />
            </div>
            <FieldAiActions field={titleField} path={titleField.name} value={localized[titleField.name]} disabled={locked} onApply={(next) => change(titleField.name, withTranslation(titleField, data[titleField.name], next, locale))} />
          </div>
          <FallbackHint field={titleField} value={data[titleField.name]} />
        </div> : null}
        {bodyField ? <div className="xe:mt-5 xe:flex xe:flex-col xe:gap-1.5">
          <div className="xe:flex xe:items-center xe:justify-end">
            <span id={`${canvasId}-body-label`} className="xe:sr-only">{bodyField.label}</span>
            <FieldAiActions field={bodyField} path={bodyField.name} value={localized[bodyField.name]} disabled={locked} onApply={(next) => change(bodyField.name, withTranslation(bodyField, data[bodyField.name], next, locale))} />
          </div>
          <RichTextEditor key={bodyField.localized ? locale : bodyField.name} variant="canvas" field={bodyField} id={`${canvasId}-body`} value={translationValue(bodyField, data[bodyField.name], locale)} disabled={locked}
            aria-invalid={!!fieldErrors[bodyField.localized ? `${bodyField.name}.${locale}` : bodyField.name]} aria-describedby={fieldErrors[bodyField.localized ? `${bodyField.name}.${locale}` : bodyField.name] ? `${canvasId}-body-error` : undefined}
            onChange={(value) => change(bodyField.name, withTranslation(bodyField, data[bodyField.name], value, locale))} />
          <FallbackHint field={bodyField} value={data[bodyField.name]} />
          {fieldErrors[bodyField.localized ? `${bodyField.name}.${locale}` : bodyField.name] ? <p id={`${canvasId}-body-error`} role="alert" className="xe:text-sm xe:text-destructive">{fieldErrors[bodyField.localized ? `${bodyField.name}.${locale}` : bodyField.name]}</p> : null}
        </div> : null}
        {canvasFields.length ? <div className="xe:mt-8">
          <FormRenderer fields={canvasFields} data={data} disabled={locked} errors={fieldErrors} onChange={change} />
        </div> : null}
      </article> : !collection.upload ? <section className="xe:mx-auto xe:flex xe:w-full xe:max-w-[46rem] xe:flex-col xe:gap-5">
        <div className="xe:flex xe:flex-col xe:gap-1">
          <h1 className="xe:text-[22px] xe:font-semibold xe:leading-tight xe:tracking-[-0.01em]">{docLabel}</h1>
          {collection.admin.description ? <p className="xe:text-sm xe:text-muted-foreground">{collection.admin.description}</p> : null}
        </div>
        <FormRenderer fields={collection.fields.filter((field) => field.admin.position !== "sidebar")} data={data} disabled={locked} errors={fieldErrors} onChange={change} />
      </section> : null}
    </div>

    {/* Inspector: publication state, every other field, then document facts. */}
    <aside aria-label={tr("common.properties")} className="xe:flex xe:flex-col xe:border-t xe:border-border xe:bg-background xe:lg:sticky xe:lg:top-0 xe:lg:h-[calc(100dvh-3.5rem-2px)] xe:lg:overflow-y-auto xe:lg:border-t-0 xe:lg:border-l xe:lg:[scrollbar-width:thin]">
      {hasPublishing ? <section className="xe:flex xe:flex-col xe:gap-3 xe:border-b xe:border-border xe:px-5 xe:py-4">
        <h2 className="xe:text-[13px] xe:font-semibold">{tr("common.publishing")}</h2>
        <dl className="xe:flex xe:flex-col xe:gap-2.5 xe:text-[13px]">
          {isDraftsEnabled ? <div className="xe:flex xe:items-center xe:justify-between xe:gap-2 xe:sm:hidden"><dt className="xe:text-muted-foreground">{tr("common.status")}</dt><dd><StatusBadge status={current?.status ?? "draft"} changed={current?.hasUnpublishedChanges} /></dd></div> : null}
          {collection.slugFrom || current?.slug ? <SlugEditor saved={current?.slug ?? null} live={current?.liveSlug ?? current?.slug ?? null}
            published={current?.status === "published"}
            manual={current?.slugManual === true} edit={slugEdit} disabled={locked || !!collection.upload}
            automaticFrom={collection.slugFrom ? (typeof slugSource === "string" ? slugSource : "") : null}
            onEdit={setSlugEdit} /> : null}
          {collection.scheduling ? <ScheduleSummary doc={current} /> : null}
          {current ? <div className="xe:flex xe:items-center xe:justify-between xe:gap-3"><dt className="xe:text-muted-foreground">{tr("common.updated")}</dt><dd><Tooltip><TooltipTrigger render={<time dateTime={current.updatedAt} tabIndex={0} suppressHydrationWarning />}>{timeAgo(current.updatedAt)}</TooltipTrigger><TooltipContent>{formatDate(current.updatedAt)}</TooltipContent></Tooltip></dd></div> : null}
          {current ? <div className="xe:flex xe:items-center xe:justify-between xe:gap-3"><dt className="xe:text-muted-foreground">{tr("common.created")}</dt><dd><Tooltip><TooltipTrigger render={<time dateTime={current.createdAt} tabIndex={0} suppressHydrationWarning />}>{timeAgo(current.createdAt)}</TooltipTrigger><TooltipContent>{formatDate(current.createdAt)}</TooltipContent></Tooltip></dd></div> : null}
        </dl>
      </section> : null}
      {visibleProperties ? <section className="xe:flex xe:flex-col xe:gap-4 xe:border-b xe:border-border xe:px-5 xe:py-4">
        <h2 className="xe:text-[13px] xe:font-semibold">{tr("common.details")}</h2>
        <FormRenderer fields={propertyFields} data={data} onChange={change} errors={fieldErrors} disabled={locked} />
      </section> : null}
      {collection.upload && current ? (
        <section className="xe:flex xe:flex-col xe:gap-2.5 xe:px-5 xe:py-4">
          <div className="xe:flex xe:items-center xe:justify-between xe:gap-2">
            <h2 className="xe:inline-flex xe:items-center xe:gap-1.5 xe:text-[13px] xe:font-semibold">
              <RiLinksLine className="xe:size-3.5 xe:text-muted-foreground" aria-hidden />
              {tr("documentEditor.usedIn")}
            </h2>
            {mediaRefs ? (
              <span className="xe:text-xs xe:tabular-nums xe:text-muted-foreground">{mediaRefs.total}</span>
            ) : null}
          </div>
          {refsLoading && !mediaRefs ? (
            <p className="xe:flex xe:items-center xe:gap-1.5 xe:text-xs xe:text-muted-foreground">
              <Spinner /> {tr("documentEditor.checkingReferences")}
            </p>
          ) : mediaRefs && mediaRefs.total > 0 ? (
            <ul className="xe:flex xe:flex-col xe:gap-1.5 xe:text-xs">
              {mediaRefs.references.slice(0, 8).map((ref) => {
                const href = ref.kind === "global"
                  ? adminRoutes.global(basePath, ref.collection)
                  : adminRoutes.edit(basePath, ref.collection, ref.id);
                return (
                  <li key={`${ref.kind}:${ref.collection}:${ref.id}`} className="xe:flex xe:flex-col xe:gap-0.5 xe:rounded xe:border xe:border-border xe:bg-muted/30 xe:px-2.5 xe:py-1.5">
                    <AdminLink href={href} className="xe:truncate xe:font-medium xe:text-foreground xe:hover:underline xe:underline-offset-4">
                      {ref.title}
                    </AdminLink>
                    <span className="xe:truncate xe:text-[11px] xe:text-muted-foreground">
                      {ref.collectionLabel} · {ref.fields.join(", ")}
                    </span>
                  </li>
                );
              })}
              {mediaRefs.total > 8 ? (
                <li className="xe:text-[11px] xe:text-muted-foreground">+{mediaRefs.total - 8} {tr("documentEditor.more")}</li>
              ) : null}
            </ul>
          ) : (
            <p className="xe:text-xs xe:text-muted-foreground">{tr("documentEditor.notReferencedByAnyDocument")}</p>
          )}
        </section>
      ) : null}
      <div className="xe:mt-auto xe:flex xe:flex-col xe:gap-1.5 xe:border-t xe:border-border xe:bg-muted/60 xe:px-5 xe:py-3 xe:text-xs xe:text-muted-foreground">
        {bodyField ? <p><span className="xe:tabular-nums xe:text-foreground">{words === 1 ? tr("documentEditor.1Word") : tr("documentEditor.words", { value: words.toLocaleString() })}</span> · {Math.max(1, Math.round(words / 220))} {tr("documentEditor.minRead")}</p> : null}
        <p>{isDraftsEnabled ? <><Kbd>⌘S</Kbd> {tr("common.saveDraftShortcut")} <Kbd>⌘↵</Kbd> {tr("common.publish")}</> : <><Kbd>⌘S</Kbd> {tr("common.save")}</>}</p>
      </div>
    </aside>
    {current && collection.versions ? <VersionHistory collection={collection} doc={current} data={data} dirty={dirty} readOnly={readOnly}
      open={historyOpen} onOpenChange={setHistoryOpen} onRestored={accept} /> : null}
    {current && collection.scheduling ? <ScheduleDialog collection={collection} doc={current} dirty={dirty} open={scheduleOpen} onOpenChange={setScheduleOpen}
      onSaved={(saved) => { setCurrent(saved); if (!dirty) accept(saved); }} /> : null}
    <AlertDialog open={conflict !== null} onOpenChange={(open) => { if (!open) setConflict(null); }}><AlertDialogContent className="xe:data-[size=default]:max-w-[calc(100%-2rem)] xe:data-[size=default]:sm:max-w-lg"><AlertDialogHeader>
      <AlertDialogTitle>{tr("documentEditor.this2")} {collection.labels.singular.toLowerCase()} {tr("common.changedWhileYouWereEditing")}</AlertDialogTitle>
      <AlertDialogDescription>
        {conflictAuthor ? tr("common.saved", { conflictAuthor }) : tr("common.aNewerVersionWasSaved")} {conflict ? timeAgo(conflict.latest.updatedAt) : ""}. {tr("common.conflictWarning")}
      </AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
        <Button type="button" variant="outline" onClick={() => { if (conflict) { accept(conflict.latest); toast("Loaded the latest version"); } setConflict(null); }}>{tr("common.loadTheirVersion")}</Button>
        <AlertDialogAction variant="destructive" onClick={() => { const c = conflict; setConflict(null); if (c) void save(c.draft, c.latest.updatedAt); }}>{tr("common.overwriteWithMine")}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
    <AlertDialog open={pendingLeave !== null} onOpenChange={(open) => { if (!open) setPendingLeave(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{tr("common.discardUnsavedChanges")}</AlertDialogTitle><AlertDialogDescription>{tr("common.youHaveChangesTo")}{title}{tr("common.thatHavenTBeenSavedIfYouLeaveNowTheyLlBe")}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>{tr("common.keepEditing")}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => {
        const next = pendingLeave; leaving.current = true; setPendingLeave(null); setBaseline(JSON.stringify(data)); setFile(null);
        next?.proceed();
      }}>{tr("common.discardChanges")}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
    <AlertDialog open={confirmDelete} onOpenChange={(open) => { if (!pending) setConfirmDelete(open); }}><AlertDialogContent finalFocus={actionsButton}><AlertDialogHeader><AlertDialogTitle>{collection.trash ? tr("documentEditor.move") : tr("common.delete")} {tr("documentEditor.this")} {collection.labels.singular.toLowerCase()}{collection.trash ? tr("documentEditor.toTheTrash") : ""}?</AlertDialogTitle><AlertDialogDescription>{collection.trash ? tr("documentEditor.leavesTheSiteNowYouCanRestoreItFrom", { title }) : tr("documentEditor.willBePermanentlyDeletedThisCanTBeUndone", { title })}</AlertDialogDescription></AlertDialogHeader>
      {collection.upload ? (
        refsLoading ? (
          <p role="status" className="xe:flex xe:items-center xe:gap-2 xe:text-xs xe:text-muted-foreground">
            <Spinner /> {tr("documentEditor.checkingWhereThisFileIsUsed")}
          </p>
        ) : mediaRefs && mediaRefs.total > 0 ? (
          <div role="alert" className="xe:flex xe:flex-col xe:gap-2 xe:rounded-md xe:border xe:border-destructive/40 xe:bg-destructive/5 xe:p-3 xe:text-sm">
            <p className="xe:flex xe:items-center xe:gap-1.5 xe:font-medium xe:text-destructive">
              <RiAlertLine className="xe:size-4 xe:shrink-0" aria-hidden />
              {tr("documentEditor.usedIn")} {mediaRefs.total} {mediaRefs.total === 1 ? tr("documentEditor.document") : tr("documentEditor.documents")}
            </p>
            <p className="xe:text-xs xe:text-muted-foreground">
              {tr("documentEditor.deletingThisFileWillLeaveMissingMediaReferencesInTheDocuments")}
            </p>
            <ul className="xe:flex xe:max-h-40 xe:flex-col xe:gap-1 xe:overflow-y-auto xe:text-xs">
              {mediaRefs.references.map((ref) => {
                const href = ref.kind === "global"
                  ? adminRoutes.global(basePath, ref.collection)
                  : adminRoutes.edit(basePath, ref.collection, ref.id);
                return (
                  <li key={`${ref.kind}:${ref.collection}:${ref.id}`} className="xe:flex xe:items-center xe:justify-between xe:gap-2 xe:rounded xe:bg-background/80 xe:px-2 xe:py-1">
                    <AdminLink href={href} onClick={() => setConfirmDelete(false)} className="xe:truncate xe:font-medium xe:underline xe:underline-offset-4">
                      {ref.title}
                    </AdminLink>
                    <span className="xe:shrink-0 xe:text-[11px] xe:text-muted-foreground">
                      {ref.collectionLabel} ({ref.fields.join(", ")})
                    </span>
                  </li>
                );
              })}
              {mediaRefs.total > mediaRefs.references.length ? (
                <li className="xe:px-2 xe:py-0.5 xe:text-[11px] xe:text-muted-foreground">
                  +{mediaRefs.total - mediaRefs.references.length} {tr("documentEditor.more")}
                </li>
              ) : null}
            </ul>
          </div>
        ) : null
      ) : null}
      <AlertDialogFooter><AlertDialogCancel disabled={!!pending}>{tr("documentEditor.keepIt")}</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={!!pending} onClick={() => void remove()}>{pending === "remove" ? <Spinner /> : <RiDeleteBinLine data-icon="inline-start" />}{collection.trash ? (mediaRefs?.total ? tr("documentEditor.moveToTrashAnyway") : tr("common.moveToTrash")) : (mediaRefs?.total ? tr("documentEditor.deleteAnyway") : tr("documentEditor.deletePermanently"))}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </div>
  </PreviewSplitPane></FormDocumentProvider>;
}

/** Large borderless title that grows with its content; Enter moves into the body. */
function TitleInput({ id, label, value, placeholder, maxLength, disabled, error, onChange, onEnter }: {
  id: string; label: string; value: string; placeholder: string; maxLength?: number; disabled?: boolean; error?: string; onChange(value: string): void; onEnter(): void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return <>
    <textarea ref={ref} id={id} rows={1} value={value} placeholder={placeholder} maxLength={maxLength} disabled={disabled} aria-label={label}
      aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
      onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); onEnter(); } }}
      className="xe:w-full xe:resize-none xe:overflow-hidden xe:bg-transparent xe:font-serif xe:text-[2rem] xe:font-semibold xe:sm:text-[2.5rem] xe:leading-[1.15] xe:tracking-[-0.02em] xe:outline-none xe:placeholder:text-muted-foreground/45 xe:focus-visible:outline-none xe:disabled:opacity-70" />
    {error ? <p id={`${id}-error`} role="alert" className="xe:text-sm xe:text-destructive">{error}</p> : null}
  </>;
}

/** A refused save because the document has a newer version (not a slug clash). */
function isStale(result: Extract<ActionResult<unknown>, { ok: false }>): boolean {
  return result.error.code === "CONFLICT" && (result.error.issues ?? []).some((issue) => issue.path[0] === "updatedAt");
}

/** Soft-lock notice above the canvas: who holds the document, and how to get it back. */
function LockBanner({ presence, singular, dirty }: { presence: DocPresence; singular: string; dirty: boolean }) {
  const { timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { user } = useAdmin();
  const holder = presence.holder;
  const self = !!holder && holder.user.id === user.id;
  const taker = presence.takenOverBy;
  const name = holder ? displayName(holder.user) : taker ? displayName(taker.user) : "Someone";
  const title = presence.mode === "taken"
    ? tr("common.tookOverEditing", { value: taker ? displayName(taker.user) : "Someone", value2: timeAgo(new Date(taker?.at ?? Date.now()).toISOString()) })
    : self ? tr("documentEditor.youReEditingThisInAnotherTab", { singular }) : tr("documentEditor.isEditingThis", { name, singular });
  const detail = presence.mode === "taken"
    ? dirty ? "Your unsaved changes are still here. Take back editing to save them; if they saved in the meantime, you'll be asked which version to keep." : "You're viewing it read-only. Their saves appear here automatically."
    : self ? "This tab is read-only so the two copies can't overwrite each other. Take over to edit here instead."
    : "You're viewing it read-only. Their saves appear here automatically. Take over if they've stepped away.";
  const person = holder?.user ?? taker?.user;
  return (
    <div role="status" className="xe:mx-auto xe:flex xe:w-full xe:max-w-[46rem] xe:items-start xe:gap-3 xe:rounded-lg xe:border xe:border-border xe:bg-muted xe:px-4 xe:py-3">
      {person ? <PersonAvatar user={person} editing={!!holder} className="xe:mt-0.5 xe:ring-muted" /> : <RiLockLine className="xe:mt-0.5 xe:size-5 xe:text-muted-foreground" aria-hidden />}
      <div className="xe:flex xe:min-w-0 xe:flex-col xe:gap-0.5">
        <p className="xe:text-sm xe:font-medium">{title}</p>
        <p className="xe:text-[13px] xe:text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}
