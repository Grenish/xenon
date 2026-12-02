"use client";
import { useTranslation } from "./language";
import { RiArrowLeftSLine, RiArrowRightSLine, RiRefreshLine } from "@remixicon/react";
import { useState } from "react";
import { toast } from "sonner";
import type { AuditAction } from "../../core/types";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { cn } from "../lib/utils";
import { useAdmin } from "../shared/admin-context";
import { AdminLink as Link } from "../shared/router";
import { type AdminAuditLogEntry, type AdminAuditLogPage, adminRoutes } from "../shared/services";
import { useAdminDates } from "./format";
import { useAdminRuntime } from "./runtime";

const AUDIT_ACTIONS: { value: "" | AuditAction; label: string }[] = [
  { value: "", label: "auditLog.allActions" },
  { value: "create", label: "common.created" },
  { value: "update", label: "common.updated" },
  { value: "publish", label: "common.published" },
  { value: "unpublish", label: "common.unpublished" },
  { value: "delete", label: "collectionList.deleted" },
  { value: "restore", label: "auditLog.restored" },
  { value: "purge", label: "auditLog.purged" },
];

function actionBadgeClass(action: AuditAction): string {
  switch (action) {
    case "publish":
    case "create":
    case "restore":
      return "xe:border-success/40 xe:text-success";
    case "delete":
    case "purge":
      return "xe:border-destructive/40 xe:text-destructive";
    case "unpublish":
      return "xe:border-warning/40 xe:text-warning";
    default:
      return "";
  }
}

function docLinkFor(basePath: string, entry: AdminAuditLogEntry): string | null {
  if (entry.action === "delete" || entry.action === "purge") return null;
  if (entry.collection === "_xenon_globals") {
    const slug = typeof entry.meta?.global === "string" ? entry.meta.global : entry.documentSlug;
    return slug ? adminRoutes.global(basePath, slug) : null;
  }
  return adminRoutes.edit(basePath, entry.collection, entry.documentId);
}

export function AuditLogView({ initialPage }: { initialPage: AdminAuditLogPage | null }) {
  const { formatDate, timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { basePath, collections } = useAdmin();
  const { run } = useAdminRuntime();

  const [pageData, setPageData] = useState<AdminAuditLogPage>(
    initialPage ?? { docs: [], totalDocs: 0, page: 1, totalPages: 0, hasNextPage: false, hasPrevPage: false },
  );
  const [collectionFilter, setCollectionFilter] = useState("");
  const [actionFilter, setActionFilter] = useState<"" | AuditAction>("");
  const [actorIdFilter, setActorIdFilter] = useState("");
  const [loading, setLoading] = useState(false);

  async function load(opts?: { collection?: string; action?: "" | AuditAction; actorId?: string; page?: number }) {
    const collection = opts?.collection ?? collectionFilter;
    const action = opts?.action ?? actionFilter;
    const actorId = opts?.actorId ?? actorIdFilter;
    const page = opts?.page ?? 1;
    setLoading(true);
    const res = await run({
      type: "audit.list",
      collection: collection || undefined,
      action: action || undefined,
      actorId: actorId.trim() || undefined,
      page,
      limit: 25,
    });
    setLoading(false);
    if (res.ok) setPageData(res.data as AdminAuditLogPage);
    else toast.error(res.error.message);
  }

  return (
    <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
      <header className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:border-b xe:border-border xe:px-6 xe:py-5">
        <div className="xe:flex xe:flex-col xe:gap-1">
          <h2 className="xe:text-[15px] xe:font-semibold">{tr("auditLog.auditLog")}</h2>
          <p className="xe:text-sm xe:text-muted-foreground">
            {pageData.totalDocs === 1 ? tr("auditLog.1RecordedEvent") : tr("auditLog.recordedEvents", { totalDocs: pageData.totalDocs })} {tr("auditLog.acrossCollectionsAndGlobals")}
          </p>
        </div>
        <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
          <select
            aria-label={tr("auditLog.filterAuditLogByCollection")}
            value={collectionFilter}
            onChange={(e) => {
              const next = e.target.value;
              setCollectionFilter(next);
              void load({ collection: next, page: 1 });
            }}
            className="xe:h-8 xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-2.5 xe:text-xs"
          >
            <option value="">{tr("auditLog.allCollections")}</option>
            {collections.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.labels.plural}
              </option>
            ))}
            <option value="_xenon_globals">{tr("common.globals")}</option>
          </select>
          <select
            aria-label={tr("auditLog.filterAuditLogByAction")}
            value={actionFilter}
            onChange={(e) => {
              const next = e.target.value as "" | AuditAction;
              setActionFilter(next);
              void load({ action: next, page: 1 });
            }}
            className="xe:h-8 xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-2.5 xe:text-xs"
          >
            {AUDIT_ACTIONS.map((a) => (
              <option key={a.value || "all"} value={a.value}>
                {tr(a.label)}
              </option>
            ))}
          </select>
          <Input
            aria-label={tr("auditLog.filterByActorId")}
            value={actorIdFilter}
            onChange={(e) => setActorIdFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void load({ page: 1 });
            }}
            placeholder={tr("auditLog.actorId")}
            className="xe:h-8 xe:w-36 xe:text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void load({ page: pageData.page })}
            disabled={loading}
          >
            {loading ? <Spinner /> : <RiRefreshLine data-icon="inline-start" />}
            {tr("common.refresh")}
          </Button>
        </div>
      </header>

      {pageData.docs.length === 0 ? (
        <div className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">
          {tr("auditLog.noAuditEntriesMatchTheCurrentFilters")}
        </div>
      ) : (
        <div className="xe:divide-y xe:divide-border">
          {pageData.docs.map((entry) => {
            const href = docLinkFor(basePath, entry);
            const changedFields = Array.isArray(entry.meta?.changedFields)
              ? (entry.meta.changedFields as string[])
              : [];
            const label = entry.documentTitle || entry.documentSlug || entry.documentId;
            return (
              <div key={entry.id} className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-3 xe:px-6 xe:py-3.5">
                <div className="xe:min-w-0 xe:flex-1 xe:space-y-1">
                  <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
                    <Badge variant="outline" className={cn("xe:capitalize", actionBadgeClass(entry.action))}>
                      {entry.action}
                    </Badge>
                    <Badge variant="secondary" className="xe:font-mono xe:text-[11px]">
                      {entry.collection === "_xenon_globals" ? tr("auditLog.global") : entry.collection}
                    </Badge>
                    {href ? (
                      <Link href={href} className="xe:truncate xe:text-sm xe:font-medium xe:underline-offset-4 xe:hover:underline">
                        {label}
                      </Link>
                    ) : (
                      <span className="xe:truncate xe:text-sm xe:font-medium">{label}</span>
                    )}
                  </div>
                  <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-x-2 xe:gap-y-1 xe:text-xs xe:text-muted-foreground">
                    <span>
                      {entry.actor
                        ? `${entry.actor.name || entry.actor.email || entry.actor.id} (${entry.actor.role})`
                        : tr("common.system")}
                    </span>
                    <span>·</span>
                    <span className="xe:uppercase xe:tracking-wide">{entry.source}</span>
                    {changedFields.length > 0 ? (
                      <>
                        <span>·</span>
                        <span>{tr("auditLog.changed")} {changedFields.join(", ")}</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <span className="xe:shrink-0 xe:text-xs xe:text-muted-foreground" title={formatDate(entry.createdAt)}>
                  {timeAgo(entry.createdAt)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {pageData.totalPages > 1 ? (
        <footer className="xe:flex xe:items-center xe:justify-between xe:border-t xe:border-border xe:px-6 xe:py-3 xe:text-xs xe:text-muted-foreground">
          <span>
            {tr("common.page")} {pageData.page} {tr("common.of")} {pageData.totalPages}
          </span>
          <div className="xe:flex xe:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!pageData.hasPrevPage || loading}
              onClick={() => void load({ page: pageData.page - 1 })}
            >
              <RiArrowLeftSLine data-icon="inline-start" /> {tr("common.previous")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!pageData.hasNextPage || loading}
              onClick={() => void load({ page: pageData.page + 1 })}
            >
              {tr("common.next")} <RiArrowRightSLine data-icon="inline-end" />
            </Button>
          </div>
        </footer>
      ) : null}
    </section>
  );
}
