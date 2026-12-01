"use client";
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
import { formatDate, timeAgo } from "./format";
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
    ...globals.map((g) => ({ slug: g.slug, label: `${g.label} (global)` })),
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
    if (formEvents.length === 0) return void toast.error("Select at least one event.");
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
      toast.success("Webhook created.");
    } else {
      toast.success("Webhook updated.");
    }
  }

  async function toggleEnabled(ep: AdminWebhookEndpoint, enabled: boolean) {
    const res = await run({ type: "webhooks.update", id: ep.id, enabled });
    if (!res.ok) return void toast.error(res.error.message);
    setEndpoints((prev) => prev.map((item) => (item.id === ep.id ? { ...item, enabled } : item)));
    toast.success(enabled ? `${ep.name} enabled.` : `${ep.name} paused.`);
  }

  async function sendTest(ep: AdminWebhookEndpoint) {
    setTestingId(ep.id);
    const res = await run({ type: "webhooks.test", id: ep.id });
    setTestingId(null);
    if (!res.ok) return void toast.error(res.error.message);
    const delivery = res.data as AdminWebhookDelivery;
    if (delivery.status === "delivered") {
      toast.success(`Test delivered (${delivery.responseStatus ?? 200}${delivery.durationMs != null ? `, ${delivery.durationMs}ms` : ""}).`);
    } else {
      toast.error(delivery.error ?? `Test failed (HTTP ${delivery.responseStatus ?? "error"}).`);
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
    toast.success("Signing secret rotated.");
  }

  async function confirmDelete() {
    if (!removing) return;
    const target = removing;
    const res = await run({ type: "webhooks.delete", id: target.id });
    setRemoving(null);
    if (!res.ok) return void toast.error(res.error.message);
    setEndpoints((prev) => prev.filter((item) => item.id !== target.id));
    toast.success("Webhook deleted.");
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
    if (updated.status === "delivered") toast.success("Delivery succeeded.");
    else toast.error(updated.error ?? "Retry attempt failed.");
  }

  async function copySecret() {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret.secret);
      setCopiedSecret(true);
      toast.success("Signing secret copied.");
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  }

  return (
    <div className="xe:flex xe:flex-col xe:gap-6">
      <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
        <header className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:border-b xe:border-border xe:px-6 xe:py-5">
          <div className="xe:flex xe:flex-col xe:gap-1">
            <h2 className="xe:text-[15px] xe:font-semibold">Webhooks</h2>
            <p className="xe:text-sm xe:text-muted-foreground">
              Deliver signed HMAC-SHA256 payloads when content changes. Code-defined endpoints are shown read-only alongside Admin-managed webhooks.
            </p>
          </div>
          <Button onClick={openCreate}>
            <RiAddLine data-icon="inline-start" /> Add webhook
          </Button>
        </header>

        {endpoints.length === 0 ? (
          <div className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">
            No webhooks configured yet. Add one here or define endpoints under <code className="xe:font-mono xe:text-xs">webhooks.endpoints</code> in <code className="xe:font-mono xe:text-xs">xenon.config.ts</code>.
          </div>
        ) : (
          <div className="xe:divide-y xe:divide-border">
            {endpoints.map((ep) => (
              <div key={ep.id} className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:px-6 xe:py-4">
                <div className="xe:min-w-0 xe:flex-1 xe:space-y-1.5">
                  <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
                    <span className="xe:font-medium">{ep.name}</span>
                    <Badge variant={ep.source === "config" ? "outline" : "secondary"}>
                      {ep.source === "config" ? "From config" : "Admin"}
                    </Badge>
                    <Badge variant="outline" className={ep.enabled ? "xe:border-success/40 xe:text-success" : "xe:text-muted-foreground"}>
                      {ep.enabled ? "Active" : "Paused"}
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
                    Test
                  </Button>
                  {ep.source === "admin" ? (
                    <>
                      <Switch
                        checked={ep.enabled}
                        onCheckedChange={(checked) => void toggleEnabled(ep, checked)}
                        aria-label={`Toggle ${ep.name}`}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Options for ${ep.name}`} />}>
                          <RiMoreLine />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="xe:w-48">
                          <DropdownMenuItem onClick={() => openEdit(ep)}>
                            <RiEditLine /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setRotating(ep)}>
                            <RiKeyLine /> Rotate secret
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onClick={() => setRemoving(ep)}>
                            <RiDeleteBinLine /> Delete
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
            <h2 className="xe:text-[15px] xe:font-semibold">Delivery log</h2>
            <p className="xe:text-xs xe:text-muted-foreground">
              {deliveryPage.totalDocs === 1 ? "1 recorded delivery" : `${deliveryPage.totalDocs} recorded deliveries`}
            </p>
          </div>
          <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-2">
            <select
              aria-label="Filter deliveries by endpoint"
              value={filterEndpoint}
              onChange={(e) => {
                const next = e.target.value;
                setFilterEndpoint(next);
                void loadDeliveries({ endpointId: next, page: 1 });
              }}
              className="xe:h-8 xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-2.5 xe:text-xs"
            >
              <option value="">All endpoints</option>
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter deliveries by status"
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
              Refresh
            </Button>
          </div>
        </header>

        {deliveryPage.docs.length === 0 ? (
          <div className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">
            No deliveries match the current filter.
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
                          <span className="xe:font-mono xe:text-xs xe:text-muted-foreground">HTTP {d.responseStatus}</span>
                        ) : null}
                        <span className="xe:text-xs xe:text-muted-foreground">
                          Attempt {d.attempts}/{d.maxAttempts}
                          {d.durationMs !== null ? ` · ${d.durationMs}ms` : ""}
                        </span>
                      </div>
                      <p className="xe:mt-1 xe:truncate xe:text-xs xe:text-muted-foreground" title={formatDate(d.createdAt)}>
                        {d.endpointName || d.endpointUrl} · {timeAgo(d.createdAt)}
                        {d.nextAttemptAt && d.status === "pending" ? ` · next retry ${formatDate(d.nextAttemptAt)}` : ""}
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
                        Retry
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={isOpen ? "Hide delivery details" : "Show delivery details"}
                        onClick={() => setExpandedDelivery(isOpen ? null : d.id)}
                      >
                        {isOpen ? <RiArrowUpSLine /> : <RiArrowDownSLine />}
                      </Button>
                    </div>
                  </div>
                  {isOpen ? (
                    <div className="xe:mt-3 xe:space-y-2 xe:rounded-md xe:bg-muted xe:p-3 xe:text-xs">
                      <div className="xe:flex xe:flex-wrap xe:gap-x-4 xe:gap-y-1 xe:text-muted-foreground">
                        <span>Delivery ID: <code className="xe:font-mono">{d.id}</code></span>
                        <span>URL: <code className="xe:font-mono">{d.endpointUrl}</code></span>
                      </div>
                      {d.error ? <p className="xe:font-medium xe:text-destructive">{d.error}</p> : null}
                      {d.responseBody ? (
                        <div>
                          <p className="xe:mb-1 xe:font-medium xe:text-muted-foreground">Response body</p>
                          <pre className="xe:max-h-40 xe:overflow-auto xe:rounded xe:bg-background xe:p-2 xe:font-mono xe:text-[11px]">
                            {d.responseBody}
                          </pre>
                        </div>
                      ) : null}
                      <div>
                        <p className="xe:mb-1 xe:font-medium xe:text-muted-foreground">Payload</p>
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
              Page {deliveryPage.page} of {deliveryPage.totalPages}
            </span>
            <div className="xe:flex xe:gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!deliveryPage.hasPrevPage || loadingDeliveries}
                onClick={() => void loadDeliveries({ page: deliveryPage.page - 1 })}
              >
                <RiArrowLeftSLine data-icon="inline-start" /> Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!deliveryPage.hasNextPage || loadingDeliveries}
                onClick={() => void loadDeliveries({ page: deliveryPage.page + 1 })}
              >
                Next <RiArrowRightSLine data-icon="inline-end" />
              </Button>
            </div>
          </footer>
        ) : null}
      </section>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="xe:max-h-[90vh] xe:overflow-y-auto xe:sm:max-w-lg">
          <form method="post" onSubmit={saveEndpoint}>
            <DialogHeader>
              <DialogTitle>{editing ? "Edit webhook" : "Add webhook"}</DialogTitle>
              <DialogDescription>
                {editing
                  ? "Update endpoint URL, events, collection filters, or headers."
                  : "A signing secret will be generated and shown once after creation."}
              </DialogDescription>
            </DialogHeader>
            <FieldGroup className="xe:py-5">
              <Field>
                <FieldLabel htmlFor="xe-wh-name">Name</FieldLabel>
                <Input
                  id="xe-wh-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Production site rebuild"
                  required
                  autoFocus
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="xe-wh-url">Endpoint URL</FieldLabel>
                <Input
                  id="xe-wh-url"
                  type="url"
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://example.com/api/xenon-webhook"
                  required
                />
                <FieldDescription>Must be a public HTTPS URL unless allowPrivateUrls is enabled in config.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Events</FieldLabel>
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
                  <FieldLabel>Collections & globals (optional)</FieldLabel>
                  <FieldDescription>Leave unchecked to receive events for all collections and globals.</FieldDescription>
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
                <FieldLabel htmlFor="xe-wh-headers">Custom headers (optional)</FieldLabel>
                <textarea
                  id="xe-wh-headers"
                  rows={3}
                  value={formHeaders}
                  onChange={(e) => setFormHeaders(e.target.value)}
                  placeholder={"X-Environment: production"}
                  className="xe:w-full xe:rounded-md xe:border xe:border-input xe:bg-background xe:px-3 xe:py-2 xe:font-mono xe:text-xs xe:outline-none xe:focus-visible:border-ring"
                />
                <FieldDescription>One Header-Name: value per line. X-Xenon-* headers are reserved.</FieldDescription>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Spinner className="xe:size-4" />} {editing ? "Save changes" : "Create webhook"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!revealedSecret} onOpenChange={(open) => !open && setRevealedSecret(null)}>
        <DialogContent className="xe:sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Signing secret for {revealedSecret?.name}</DialogTitle>
            <DialogDescription>
              Copy this secret now — it is encrypted at rest and will not be shown again. Note: rotating your app&apos;s XENON_SECRET invalidates stored webhook secrets.
            </DialogDescription>
          </DialogHeader>
          <div className="xe:flex xe:items-center xe:gap-2 xe:py-4">
            <Input value={revealedSecret?.secret ?? ""} readOnly className="xe:font-mono xe:text-xs" />
            <Button type="button" variant="outline" onClick={() => void copySecret()}>
              {copiedSecret ? <RiCheckLine /> : <RiFileCopyLine />}
              {copiedSecret ? "Copied" : "Copy"}
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setRevealedSecret(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!rotating} onOpenChange={(o) => !o && setRotating(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate signing secret for {rotating?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Future deliveries will be signed with the new secret immediately. Update your webhook receiver so verification keeps passing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmRotate()}>Rotate secret</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              New events will no longer be delivered to this endpoint. Past delivery logs are kept for auditing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
