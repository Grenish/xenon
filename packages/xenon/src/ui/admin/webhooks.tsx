"use client";
import { useTranslation } from "./language";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiArrowUpSLine,
  RiCheckLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileCopyLine,
  RiKeyLine,
  RiMoreLine,
  RiRefreshLine,
  RiSendPlaneLine,
} from "@remixicon/react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import type { WebhookDeliveryStatus, WebhookEvent } from "../../core/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/alert-dialog";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { Switch } from "../components/switch";
import { cn } from "../lib/utils";
import { useAdmin } from "../shared/admin-context";
import type {
  AdminCreatedWebhook,
  AdminWebhookDelivery,
  AdminWebhookDeliveryPage,
  AdminWebhookEndpoint,
} from "../shared/services";
import { useAdminDates } from "./format";
import { useAdminRuntime } from "./runtime";

const SUBSCRIBABLE_EVENTS: { value: WebhookEvent; label: string }[] = [
  { value: "*", label: "All events (*)" },
  { value: "document.created", label: "document.created" },
  { value: "document.updated", label: "document.updated" },
  { value: "document.published", label: "document.published" },
  { value: "document.unpublished", label: "document.unpublished" },
  { value: "document.deleted", label: "document.deleted" },
  { value: "document.restored", label: "document.restored" },
  { value: "document.purged", label: "document.purged" },
  { value: "global.updated", label: "global.updated" },
  { value: "global.published", label: "global.published" },
  { value: "global.unpublished", label: "global.unpublished" },
];

const DELIVERY_STATUSES: { value: "" | WebhookDeliveryStatus; label: string }[] = [
  { value: "", label: "All statuses" },
  { value: "delivered", label: "Delivered" },
  { value: "pending", label: "Pending retry" },
  { value: "failed", label: "Failed" },
];

function statusBadgeClass(status: WebhookDeliveryStatus): string {
  if (status === "delivered") return "xe:border-success/40 xe:text-success";
  if (status === "failed") return "xe:border-destructive/40 xe:text-destructive";
  return "xe:border-warning/40 xe:text-warning";
}

function formatHeadersInput(headers: Record<string, string> | null): string {
  if (!headers) return "";
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function parseHeadersInput(raw: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function WebhooksView({
  webhooks: initialWebhooks,
  deliveries: initialDeliveries,
}: {
  webhooks: AdminWebhookEndpoint[];
  deliveries: AdminWebhookDeliveryPage | null;
}) {
  const { formatDate, timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { collections, globals } = useAdmin();
  const { run } = useAdminRuntime();

  const [endpoints, setEndpoints] = useState<AdminWebhookEndpoint[]>(initialWebhooks);
  const [deliveryPage, setDeliveryPage] = useState<AdminWebhookDeliveryPage>(
    initialDeliveries ?? { docs: [], totalDocs: 0, page: 1, totalPages: 0, hasNextPage: false, hasPrevPage: false },
  );
  const [filterEndpoint, setFilterEndpoint] = useState("");
  const [filterStatus, setFilterStatus] = useState<"" | WebhookDeliveryStatus>("");
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [expandedDelivery, setExpandedDelivery] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AdminWebhookEndpoint | null>(null);
  const [formName, setFormName] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formEvents, setFormEvents] = useState<WebhookEvent[]>(["document.published", "document.unpublished", "document.deleted"]);
  const [formCollections, setFormCollections] = useState<string[]>([]);
  const [formHeaders, setFormHeaders] = useState("");
  const [saving, setSaving] = useState(false);

  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [rotating, setRotating] = useState<AdminWebhookEndpoint | null>(null);
  const [removing, setRemoving] = useState<AdminWebhookEndpoint | null>(null);

  const scopeOptions = [
    ...collections.map((c) => ({ slug: c.slug, label: c.labels.plural })),
    ...globals.map((g) => ({ slug: g.slug, label: tr("webhooks.global", { label: g.label }) })),
  ];

  async function refreshEndpoints() {
    const res = await run({ type: "webhooks.list" });
    if (res.ok) setEndpoints(res.data as AdminWebhookEndpoint[]);
  }

  async function loadDeliveries(opts?: { endpointId?: string; status?: "" | WebhookDeliveryStatus; page?: number }) {
    const endpointId = opts?.endpointId ?? filterEndpoint;
    const status = opts?.status ?? filterStatus;
    const page = opts?.page ?? 1;
    setLoadingDeliveries(true);
    const res = await run({
      type: "webhooks.deliveries",
      endpointId: endpointId || undefined,
      status: status || undefined,
      page,
      limit: 20,
    });
    setLoadingDeliveries(false);
    if (res.ok) setDeliveryPage(res.data as AdminWebhookDeliveryPage);
    else toast.error(res.error.message);
  }

  function openCreate() {
    setEditing(null);
    setFormName("");
    setFormUrl("");
    setFormEvents(["document.published", "document.unpublished", "document.deleted"]);
    setFormCollections([]);
    setFormHeaders("");
    setEditorOpen(true);
  }

  function openEdit(ep: AdminWebhookEndpoint) {
    setEditing(ep);
    setFormName(ep.name);
    setFormUrl(ep.url);
    setFormEvents([...ep.events]);
    setFormCollections(ep.collections ? [...ep.collections] : []);
    setFormHeaders(formatHeadersInput(ep.headers));
    setEditorOpen(true);
  }

  function toggleEvent(ev: WebhookEvent) {
    setFormEvents((prev) => {
      if (ev === "*") return prev.includes("*") ? [] : ["*"];
      const withoutWildcard = prev.filter((e) => e !== "*");
      return withoutWildcard.includes(ev) ? withoutWildcard.filter((e) => e !== ev) : [...withoutWildcard, ev];
    });
  }

  function toggleCollection(slug: string) {
    setFormCollections((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
  }

  async function saveEndpoint(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (formEvents.length === 0) return void toast.error(tr("webhooks.selectAtLeastOneEvent"));
    setSaving(true);
    const collectionsPayload = formCollections.length > 0 ? formCollections : null;
    const headersPayload = parseHeadersInput(formHeaders);
    const res = editing
      ? await run({
          type: "webhooks.update",
          id: editing.id,
          name: formName,
          url: formUrl,
          events: formEvents,
          collections: collectionsPayload,
          headers: headersPayload,
        })
      : await run({
          type: "webhooks.create",
          name: formName,
          url: formUrl,
          events: formEvents,
          collections: collectionsPayload,
          headers: headersPayload,
        });
    setSaving(false);
    if (!res.ok) return void toast.error(res.error.message);
    setEditorOpen(false);
    await refreshEndpoints();
    if (!editing) {
      const created = res.data as AdminCreatedWebhook;
      setCopiedSecret(false);
      setRevealedSecret({ name: created.name, secret: created.secret });
      toast.success(tr("webhooks.webhookCreated"));
    } else {
      toast.success(tr("webhooks.webhookUpdated"));
    }
  }

  async function toggleEnabled(ep: AdminWebhookEndpoint, enabled: boolean) {
    const res = await run({ type: "webhooks.update", id: ep.id, enabled });
    if (!res.ok) return void toast.error(res.error.message);
    setEndpoints((prev) => prev.map((item) => (item.id === ep.id ? { ...item, enabled } : item)));
    toast.success(enabled ? tr("webhooks.enabled", { name: ep.name }) : tr("webhooks.paused", { name: ep.name }));
  }

  async function sendTest(ep: AdminWebhookEndpoint) {
    setTestingId(ep.id);
    const res = await run({ type: "webhooks.test", id: ep.id });
    setTestingId(null);
    if (!res.ok) return void toast.error(res.error.message);
    const delivery = res.data as AdminWebhookDelivery;
    if (delivery.status === "delivered") {
      toast.success(tr("webhooks.testDelivered", { value: delivery.responseStatus ?? 200, value2: delivery.durationMs != null ? `, ${delivery.durationMs}ms` : "" }));
    } else {
      toast.error(delivery.error ?? tr("webhooks.testFailedHttp", { value: delivery.responseStatus ?? "error" }));
    }
    await loadDeliveries({ page: 1 });
  }

  async function confirmRotate() {
    if (!rotating) return;
    const target = rotating;
    const res = await run({ type: "webhooks.rotateSecret", id: target.id });
    setRotating(null);
    if (!res.ok) return void toast.error(res.error.message);
    const updated = res.data as AdminCreatedWebhook;
    setCopiedSecret(false);
    setRevealedSecret({ name: updated.name, secret: updated.secret });
    await refreshEndpoints();
    toast.success(tr("webhooks.signingSecretRotated"));
  }

  async function confirmDelete() {
    if (!removing) return;
    const target = removing;
    const res = await run({ type: "webhooks.delete", id: target.id });
    setRemoving(null);
    if (!res.ok) return void toast.error(res.error.message);
    setEndpoints((prev) => prev.filter((item) => item.id !== target.id));
    toast.success(tr("webhooks.webhookDeleted"));
  }

  async function retryDelivery(deliveryId: string) {
    setRetryingId(deliveryId);
    const res = await run({ type: "webhooks.retryDelivery", deliveryId });
    setRetryingId(null);
    if (!res.ok) return void toast.error(res.error.message);
    const updated = res.data as AdminWebhookDelivery;
    setDeliveryPage((prev) => ({
      ...prev,
      docs: prev.docs.map((d) => (d.id === deliveryId ? updated : d)),
    }));
    if (updated.status === "delivered") toast.success(tr("webhooks.deliverySucceeded"));
    else toast.error(updated.error ?? tr("webhooks.retryAttemptFailed"));
  }

  async function copySecret() {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret.secret);
      setCopiedSecret(true);
      toast.success(tr("webhooks.signingSecretCopied"));
    } catch {
      toast.error(tr("webhooks.couldNotCopyToClipboard"));
    }
  }

  return (
    <div className="xe:flex xe:flex-col xe:gap-6">
      <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
        <header className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:border-b xe:border-border xe:px-6 xe:py-5">
          <div className="xe:flex xe:flex-col xe:gap-1">
            <h2 className="xe:text-[15px] xe:font-semibold">{tr("webhooks.webhooks")}</h2>
            <p className="xe:text-sm xe:text-muted-foreground">
              {tr("webhooks.deliverSignedHmacSha256PayloadsWhenContentChangesCodeDefinedEndpointsAreShown")}
            </p>
          </div>
          <Button onClick={openCreate}>
            <RiAddLine data-icon="inline-start" /> {tr("webhooks.addWebhook")}
          </Button>
        </header>

        {endpoints.length === 0 ? (
          <div className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">
            {tr("webhooks.noWebhooksConfiguredYetAddOneHereOrDefineEndpointsUnder")} <code className="xe:font-mono xe:text-xs">webhooks.endpoints</code> {tr("webhooks.in")} <code className="xe:font-mono xe:text-xs">xenon.config.ts</code>.
          </div>
        ) : (
          <div className="xe:divide-y xe:divide-border">
            {endpoints.map((ep) => (
              <div key={ep.id} className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:px-6 xe:py-4">
                <div className="xe:min-w-0 xe:flex-1 xe:space-y-1.5">
                  <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
                    <span className="xe:font-medium">{ep.name}</span>
                    <Badge variant={ep.source === "config" ? "outline" : "secondary"}>
                      {ep.source === "config" ? tr("webhooks.fromConfig") : tr("webhooks.admin")}
                    </Badge>
                    <Badge variant="outline" className={ep.enabled ? "xe:border-success/40 xe:text-success" : "xe:text-muted-foreground"}>
                      {ep.enabled ? tr("webhooks.active") : tr("webhooks.paused2")}
                    </Badge>
                    {ep.secretHint ? (
                      <code className="xe:rounded xe:bg-muted xe:px-1.5 xe:py-0.5 xe:font-mono xe:text-xs xe:text-muted-foreground">
                        {ep.secretHint}
                      </code>
                    ) : null}
                  </div>
                  <p className="xe:truncate xe:font-mono xe:text-xs xe:text-muted-foreground">{ep.url}</p>
                  <div className="xe:flex xe:flex-wrap xe:gap-1.5 xe:pt-0.5">
                    {ep.events.map((ev) => (
                      <Badge key={ev} variant="secondary" className="xe:font-mono xe:text-[11px]">
                        {ev}
                      </Badge>
                    ))}
                    {ep.collections?.map((c) => (
                      <Badge key={c} variant="outline" className="xe:text-[11px]">
                        {c}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="xe:flex xe:items-center xe:gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void sendTest(ep)}
                    disabled={testingId === ep.id}
                  >
                    {testingId === ep.id ? <Spinner /> : <RiSendPlaneLine data-icon="inline-start" />}
                    {tr("webhooks.test")}
                  </Button>
                  {ep.source === "admin" ? (
                    <>
                      <Switch
                        checked={ep.enabled}
                        onCheckedChange={(checked) => void toggleEnabled(ep, checked)}
                        aria-label={tr("webhooks.toggle", { name: ep.name })}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={tr("common.optionsFor", { name: ep.name })} />}>
                          <RiMoreLine />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="xe:w-48">
                          <DropdownMenuItem onClick={() => openEdit(ep)}>
                            <RiEditLine /> {tr("common.edit")}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setRotating(ep)}>
                            <RiKeyLine /> {tr("webhooks.rotateSecret")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onClick={() => setRemoving(ep)}>
                            <RiDeleteBinLine /> {tr("common.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
        <header className="xe:flex xe:flex-wrap xe:items-center xe:justify-between xe:gap-3 xe:border-b xe:border-border xe:px-6 xe:py-4">
          <div>
            <h2 className="xe:text-[15px] xe:font-semibold">{tr("webhooks.deliveryLog")}</h2>
            <p className="xe:text-xs xe:text-muted-foreground">
              {deliveryPage.totalDocs === 1 ? tr("webhooks.1RecordedDelivery") : tr("webhooks.recordedDeliveries", { totalDocs: deliveryPage.totalDocs })}
            </p>
          </div>
          <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
            <select
              aria-label={tr("webhooks.filterDeliveriesByEndpoint")}
              value={filterEndpoint}
              onChange={(e) => {
                const next = e.target.value;
                setFilterEndpoint(next);
                void loadDeliveries({ endpointId: next, page: 1 });
              }}
              className="xe:h-8 xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-2.5 xe:text-xs"
            >
              <option value="">{tr("webhooks.allEndpoints")}</option>
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name}
                </option>
              ))}
            </select>
            <select
              aria-label={tr("webhooks.filterDeliveriesByStatus")}
              value={filterStatus}
              onChange={(e) => {
                const next = e.target.value as "" | WebhookDeliveryStatus;
                setFilterStatus(next);
                void loadDeliveries({ status: next, page: 1 });
              }}
              className="xe:h-8 xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-2.5 xe:text-xs"
            >
              {DELIVERY_STATUSES.map((s) => (
                <option key={s.value || "all"} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadDeliveries({ page: deliveryPage.page })}
              disabled={loadingDeliveries}
            >
              {loadingDeliveries ? <Spinner /> : <RiRefreshLine data-icon="inline-start" />}
              {tr("common.refresh")}
            </Button>
          </div>
        </header>

        {deliveryPage.docs.length === 0 ? (
          <div className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">
            {tr("webhooks.noDeliveriesMatchTheCurrentFilter")}
          </div>
        ) : (
          <div className="xe:divide-y xe:divide-border">
            {deliveryPage.docs.map((d) => {
              const isOpen = expandedDelivery === d.id;
              return (
                <div key={d.id} className="xe:px-6 xe:py-3.5">
                  <div className="xe:flex xe:flex-wrap xe:items-center xe:justify-between xe:gap-3">
                    <div className="xe:min-w-0 xe:flex-1">
                      <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
                        <Badge variant="outline" className={cn("xe:capitalize", statusBadgeClass(d.status))}>
                          {d.status}
                        </Badge>
                        <code className="xe:font-mono xe:text-xs xe:font-medium">{d.event}</code>
                        {d.responseStatus !== null ? (
                          <span className="xe:font-mono xe:text-xs xe:text-muted-foreground">{tr("webhooks.http")} {d.responseStatus}</span>
                        ) : null}
                        <span className="xe:text-xs xe:text-muted-foreground">
                          {tr("webhooks.attempt")} {d.attempts}/{d.maxAttempts}
                          {d.durationMs !== null ? tr("webhooks.ms", { durationMs: d.durationMs }) : ""}
                        </span>
                      </div>
                      <p className="xe:mt-1 xe:truncate xe:text-xs xe:text-muted-foreground" title={formatDate(d.createdAt)}>
                        {d.endpointName || d.endpointUrl} · {timeAgo(d.createdAt)}
                        {d.nextAttemptAt && d.status === "pending" ? tr("webhooks.nextRetry", { value: formatDate(d.nextAttemptAt) }) : ""}
                      </p>
                    </div>
                    <div className="xe:flex xe:items-center xe:gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void retryDelivery(d.id)}
                        disabled={retryingId === d.id}
                      >
                        {retryingId === d.id ? <Spinner /> : <RiRefreshLine data-icon="inline-start" />}
                        {tr("common.retry")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={isOpen ? tr("webhooks.hideDeliveryDetails") : tr("webhooks.showDeliveryDetails")}
                        onClick={() => setExpandedDelivery(isOpen ? null : d.id)}
                      >
                        {isOpen ? <RiArrowUpSLine /> : <RiArrowDownSLine />}
                      </Button>
                    </div>
                  </div>
                  {isOpen ? (
                    <div className="xe:mt-3 xe:space-y-2 xe:rounded-md xe:bg-muted xe:p-3 xe:text-xs">
                      <div className="xe:flex xe:flex-wrap xe:gap-x-4 xe:gap-y-1 xe:text-muted-foreground">
                        <span>{tr("webhooks.deliveryId")} <code className="xe:font-mono">{d.id}</code></span>
                        <span>{tr("webhooks.url")} <code className="xe:font-mono">{d.endpointUrl}</code></span>
                      </div>
                      {d.error ? <p className="xe:font-medium xe:text-destructive">{d.error}</p> : null}
                      {d.responseBody ? (
                        <div>
                          <p className="xe:mb-1 xe:font-medium xe:text-muted-foreground">{tr("webhooks.responseBody")}</p>
                          <pre className="xe:max-h-40 xe:overflow-auto xe:rounded xe:bg-background xe:p-2 xe:font-mono xe:text-[11px]">
                            {d.responseBody}
                          </pre>
                        </div>
                      ) : null}
                      <div>
                        <p className="xe:mb-1 xe:font-medium xe:text-muted-foreground">{tr("webhooks.payload")}</p>
                        <pre className="xe:max-h-48 xe:overflow-auto xe:rounded xe:bg-background xe:p-2 xe:font-mono xe:text-[11px]">
                          {JSON.stringify(d.payload, null, 2)}
                        </pre>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {deliveryPage.totalPages > 1 ? (
          <footer className="xe:flex xe:items-center xe:justify-between xe:border-t xe:border-border xe:px-6 xe:py-3 xe:text-xs xe:text-muted-foreground">
            <span>
              {tr("common.page")} {deliveryPage.page} {tr("common.of")} {deliveryPage.totalPages}
            </span>
            <div className="xe:flex xe:gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!deliveryPage.hasPrevPage || loadingDeliveries}
                onClick={() => void loadDeliveries({ page: deliveryPage.page - 1 })}
              >
                <RiArrowLeftSLine data-icon="inline-start" /> {tr("common.previous")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!deliveryPage.hasNextPage || loadingDeliveries}
                onClick={() => void loadDeliveries({ page: deliveryPage.page + 1 })}
              >
                {tr("common.next")} <RiArrowRightSLine data-icon="inline-end" />
              </Button>
            </div>
          </footer>
        ) : null}
      </section>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="xe:max-h-[90vh] xe:overflow-y-auto xe:sm:max-w-lg">
          <form method="post" onSubmit={saveEndpoint}>
            <DialogHeader>
              <DialogTitle>{editing ? tr("webhooks.editWebhook") : tr("webhooks.addWebhook")}</DialogTitle>
              <DialogDescription>
                {editing
                  ? tr("webhooks.updateEndpointUrlEventsCollectionFiltersOrHeaders")
                  : tr("webhooks.aSigningSecretWillBeGeneratedAndShownOnceAfterCreation")}
              </DialogDescription>
            </DialogHeader>
            <FieldGroup className="xe:py-5">
              <Field>
                <FieldLabel htmlFor="xe-wh-name">{tr("common.name")}</FieldLabel>
                <Input
                  id="xe-wh-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={tr("webhooks.productionSiteRebuild")}
                  required
                  autoFocus
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="xe-wh-url">{tr("webhooks.endpointUrl")}</FieldLabel>
                <Input
                  id="xe-wh-url"
                  type="url"
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://example.com/api/xenon-webhook"
                  required
                />
                <FieldDescription>{tr("webhooks.mustBeAPublicHttpsUrlUnlessAllowprivateurlsIsEnabledIn")}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel>{tr("webhooks.events")}</FieldLabel>
                <div className="xe:grid xe:grid-cols-2 xe:gap-2 xe:pt-1">
                  {SUBSCRIBABLE_EVENTS.map((ev) => {
                    const checked = formEvents.includes(ev.value);
                    return (
                      <label key={ev.value} className="xe:flex xe:cursor-pointer xe:items-center xe:gap-2 xe:text-xs">
                        <Checkbox checked={checked} onCheckedChange={() => toggleEvent(ev.value)} />
                        <span className="xe:font-mono">{ev.label}</span>
                      </label>
                    );
                  })}
                </div>
              </Field>
              {scopeOptions.length > 0 ? (
                <Field>
                  <FieldLabel>{tr("webhooks.collectionsGlobalsOptional")}</FieldLabel>
                  <FieldDescription>{tr("webhooks.leaveUncheckedToReceiveEventsForAllCollectionsAndGlobals")}</FieldDescription>
                  <div className="xe:flex xe:flex-wrap xe:gap-3 xe:pt-1">
                    {scopeOptions.map((item) => (
                      <label key={item.slug} className="xe:flex xe:cursor-pointer xe:items-center xe:gap-2 xe:text-xs">
                        <Checkbox
                          checked={formCollections.includes(item.slug)}
                          onCheckedChange={() => toggleCollection(item.slug)}
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </Field>
              ) : null}
              <Field>
                <FieldLabel htmlFor="xe-wh-headers">{tr("webhooks.customHeadersOptional")}</FieldLabel>
                <textarea
                  id="xe-wh-headers"
                  rows={3}
                  value={formHeaders}
                  onChange={(e) => setFormHeaders(e.target.value)}
                  placeholder={tr("webhooks.xEnvironmentProduction")}
                  className="xe:w-full xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-3 xe:py-2 xe:font-mono xe:text-xs xe:outline-none xe:focus-visible:border-ring"
                />
                <FieldDescription>{tr("webhooks.oneHeaderNameValuePerLineXXenonHeadersAreReserved")}</FieldDescription>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                {tr("common.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Spinner className="xe:size-4" />} {editing ? tr("common.saveChanges") : tr("webhooks.createWebhook")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!revealedSecret} onOpenChange={(open) => !open && setRevealedSecret(null)}>
        <DialogContent className="xe:sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tr("webhooks.signingSecretFor")} {revealedSecret?.name}</DialogTitle>
            <DialogDescription>
              {tr("webhooks.copyThisSecretNowItIsEncryptedAtRestAnd")}
            </DialogDescription>
          </DialogHeader>
          <div className="xe:flex xe:items-center xe:gap-2 xe:py-4">
            <Input value={revealedSecret?.secret ?? ""} readOnly className="xe:font-mono xe:text-xs" />
            <Button type="button" variant="outline" onClick={() => void copySecret()}>
              {copiedSecret ? <RiCheckLine /> : <RiFileCopyLine />}
              {copiedSecret ? tr("common.copied") : tr("common.copy")}
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setRevealedSecret(null)}>
              {tr("common.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!rotating} onOpenChange={(o) => !o && setRotating(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("webhooks.rotateSigningSecretFor")} {rotating?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {tr("webhooks.futureDeliveriesWillBeSignedWithTheNewSecretImmediatelyUpdate")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmRotate()}>{tr("webhooks.rotateSecret")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("common.delete")} {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {tr("webhooks.newEventsWillNoLongerBeDeliveredToThisEndpointPast")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>
              {tr("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
