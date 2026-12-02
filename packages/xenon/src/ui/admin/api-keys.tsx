"use client";
import type { Translate } from "./messages";
import { useTranslation } from "./language";
import { RiCheckLine, RiDeleteBinLine, RiFileCopyLine, RiForbidLine, RiKey2Line, RiMoreLine } from "@remixicon/react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import type { ApiKeyOperation, ApiKeyScopes } from "../../core/types";
import type { ApiKeyInfo } from "../../server/types";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "../components/select";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import { useAdminDates } from "./format";
import { useAdminRuntime } from "./runtime";

const COLLECTION_OPS: ApiKeyOperation[] = ["read", "create", "update", "delete"];
const GLOBAL_OPS = ["read", "update"] as const;
const OP_LABEL: Record<string, string> = { read: "apiKeys.read", create: "commandPalette.create", update: "apiKeys.update", delete: "common.delete" };

const EXPIRY = [
  { value: "never", label: "apiKeys.never" },
  { value: "30", label: "apiKeys.in30Days" },
  { value: "90", label: "apiKeys.in90Days" },
  { value: "365", label: "apiKeys.inAYear" },
];

type Grid = Record<string, Set<string>>;

function scopeSummary(tr: Translate, scopes: ApiKeyScopes | null, labelOf: (kind: "collections" | "globals", slug: string) => string): string {
  if (!scopes) return tr("apiKeys.everythingItsRoleAllows");
  const parts: string[] = [];
  for (const kind of ["collections", "globals"] as const) {
    for (const [slug, ops] of Object.entries(scopes[kind] ?? {})) {
      if (ops.length) parts.push(`${labelOf(kind, slug)}: ${ops.map((o) => tr(OP_LABEL[o] ?? o).toLowerCase()).join(", ")}`);
    }
  }
  return parts.length ? parts.join(" · ") : tr("apiKeys.noAccess");
}

function toScopes(collections: Grid, globals: Grid): ApiKeyScopes {
  const pick = (grid: Grid) =>
    Object.fromEntries(Object.entries(grid).filter(([, ops]) => ops.size).map(([slug, ops]) => [slug, [...ops]]));
  return { collections: pick(collections) as ApiKeyScopes["collections"], globals: pick(globals) as ApiKeyScopes["globals"] };
}

export function ApiKeysView({ keys }: { keys: ApiKeyInfo[] }) {
  const { formatDate, timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { collections, globals } = useAdmin();
  const { run, roles } = useAdminRuntime();
  const [createOpen, setCreateOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [role, setRole] = useState<string>("editor");
  const [expiry, setExpiry] = useState("never");
  const [limited, setLimited] = useState(false);
  const [collectionGrid, setCollectionGrid] = useState<Grid>({});
  const [globalGrid, setGlobalGrid] = useState<Grid>({});
  const [created, setCreated] = useState<{ key: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ApiKeyInfo | null>(null);
  const [deleting, setDeleting] = useState<ApiKeyInfo | null>(null);

  const roleLabel = (id: string) => roles.find((r) => r.id === id)?.label ?? id;
  const labelOf = (kind: "collections" | "globals", slug: string) =>
    kind === "collections"
      ? (collections.find((c) => c.slug === slug)?.labels.plural ?? slug)
      : (globals.find((g) => g.slug === slug)?.label ?? slug);
  const roleItems = roles.map((r) => ({ value: r.id, label: r.label }));

  function openCreate() {
    setRole("editor");
    setExpiry("never");
    setLimited(false);
    setCollectionGrid({});
    setGlobalGrid({});
    setCreateOpen(true);
  }

  function toggle(setGrid: (fn: (g: Grid) => Grid) => void, slug: string, op: string, on: boolean) {
    setGrid((grid) => {
      const ops = new Set(grid[slug] ?? []);
      if (on) ops.add(op);
      else ops.delete(op);
      return { ...grid, [slug]: ops };
    });
  }

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const expiresAt = expiry === "never" ? null : new Date(Date.now() + Number(expiry) * 86_400_000).toISOString();
    setPending(true);
    const res = await run<{ key: string; apiKey: ApiKeyInfo }>(
      { type: "apiKeys.create", name, role, scopes: limited ? toScopes(collectionGrid, globalGrid) : null, expiresAt },
      { refresh: true },
    );
    setPending(false);
    if (!res.ok) return void toast.error(res.error.message);
    setCreateOpen(false);
    setCopied(false);
    setCreated({ key: res.data.key, name: res.data.apiKey.name });
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
    } catch {
      toast.error(tr("apiKeys.couldnTCopySelectTheKeyAndCopyItByHand"));
    }
  }

  async function revoke() {
    if (!revoking) return;
    const res = await run({ type: "apiKeys.revoke", id: revoking.id }, { refresh: true });
    if (res.ok) toast.success(tr("apiKeys.isRevokedRequestsWithItFailFromNowOn", { name: revoking.name }));
    else toast.error(res.error.message);
    setRevoking(null);
  }

  async function remove() {
    if (!deleting) return;
    const res = await run({ type: "apiKeys.delete", id: deleting.id }, { refresh: true });
    if (res.ok) toast.success(tr("apiKeys.apiKeyDeleted"));
    else toast.error(res.error.message);
    setDeleting(null);
  }

  return (
    <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
      <header className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:border-b xe:border-border xe:px-6 xe:py-5">
        <div className="xe:flex xe:flex-col xe:gap-1">
          <h2 className="xe:text-[15px] xe:font-semibold">{tr("apiKeys.apiKeys")}</h2>
          <p className="xe:text-sm xe:text-muted-foreground">
            {tr("apiKeys.letScriptsAppsAndAiAgentsUseTheApiWith")} <code className="xe:font-mono xe:text-[13px]">Authorization: Bearer &lt;key&gt;</code>. {tr("apiKeys.roleScopes")}
          </p>
        </div>
        <Button onClick={openCreate}>
          <RiKey2Line data-icon="inline-start" /> {tr("apiKeys.createKey")}
        </Button>
      </header>

      {keys.length === 0 ? (
        <p className="xe:px-6 xe:py-10 xe:text-center xe:text-sm xe:text-muted-foreground">{tr("apiKeys.noApiKeysYet")}</p>
      ) : (
        <div className="xe:divide-y xe:divide-border">
          {keys.map((k) => (
            <div key={k.id} className="xe:flex xe:items-center xe:gap-4 xe:px-6 xe:py-3.5">
              <div className="xe:min-w-0 xe:flex-1">
                <p className="xe:flex xe:flex-wrap xe:items-center xe:gap-2 xe:font-medium">
                  <span className="xe:truncate">{k.name}</span>
                  <code className="xe:rounded xe:bg-muted xe:px-1.5 xe:py-0.5 xe:font-mono xe:text-xs xe:font-normal xe:text-muted-foreground">{k.prefix}…</code>
                  {k.status !== "active" ? (
                    <Badge variant={k.status === "revoked" ? "destructive" : "outline"}>{k.status === "revoked" ? tr("apiKeys.revoked") : tr("apiKeys.expired")}</Badge>
                  ) : null}
                </p>
                <p className="xe:truncate xe:text-sm xe:text-muted-foreground">{scopeSummary(tr, k.scopes, labelOf)}</p>
                <p className="xe:truncate xe:text-xs xe:text-muted-foreground">
                  {tr("common.created")} {timeAgo(k.createdAt)}
                  {" · "}
                  {k.lastUsedAt ? tr("apiKeys.lastUsed", { value: timeAgo(k.lastUsedAt) }) : tr("apiKeys.neverUsed")}
                  {k.expiresAt && k.status === "active" ? tr("apiKeys.expires", { value: formatDate(k.expiresAt) }) : ""}
                </p>
              </div>
              <Badge variant={k.role === "admin" ? "outline" : "secondary"}>{roleLabel(k.role)}</Badge>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={tr("common.optionsFor", { name: k.name })} />}>
                  <RiMoreLine />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="xe:w-48">
                  {k.status === "active" ? (
                    <DropdownMenuItem onClick={() => setRevoking(k)}>
                      <RiForbidLine /> {tr("apiKeys.revoke")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleting(k)}>
                    <RiDeleteBinLine /> {tr("common.delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="xe:sm:max-w-lg">
          <form method="post" onSubmit={create}>
            <DialogHeader>
              <DialogTitle>{tr("apiKeys.createAnApiKey")}</DialogTitle>
              <DialogDescription>{tr("apiKeys.youLlSeeTheKeyOnceRightAfterCreatingIt")}</DialogDescription>
            </DialogHeader>
            <FieldGroup className="xe:max-h-[60vh] xe:overflow-y-auto xe:py-5">
              <Field>
                <FieldLabel htmlFor="xe-k-name">{tr("common.name")}</FieldLabel>
                <Input id="xe-k-name" name="name" required maxLength={100} autoFocus placeholder={tr("apiKeys.eGWebsiteBuildClaudeAgent")} />
              </Field>
              <Field>
                <FieldLabel>{tr("common.role")}</FieldLabel>
                <Select items={roleItems} value={role} onValueChange={(v) => setRole((v as string | null) ?? "editor")}>
                  <SelectTrigger aria-label={tr("common.role")} className="xe:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>{roleItems.map((i) => <SelectItem key={i.value} value={i.value}>{tr(i.label)}</SelectItem>)}</SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription>{tr("apiKeys.theKeyFollowsTheSameAccessRulesAsAUserWith")}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel>{tr("apiKeys.access")}</FieldLabel>
                <div className="xe:grid xe:grid-cols-2 xe:gap-2" role="radiogroup">
                  {[
                    { on: false, title: tr("apiKeys.everything"), body: "All the role allows." },
                    { on: true, title: tr("apiKeys.onlySelected"), body: "Pick collections and actions." },
                  ].map((o) => (
                    <button
                      key={o.title}
                      type="button"
                      role="radio"
                      aria-checked={limited === o.on}
                      onClick={() => setLimited(o.on)}
                      className="xe:rounded-lg xe:border xe:border-input xe:p-3 xe:text-left xe:transition-colors xe:hover:bg-muted/60 xe:aria-checked:border-primary xe:aria-checked:bg-accent xe:aria-checked:ring-1 xe:aria-checked:ring-primary"
                    >
                      <span className="xe:block xe:text-sm xe:font-medium">{o.title}</span>
                      <span className="xe:block xe:text-xs xe:text-muted-foreground">{o.body}</span>
                    </button>
                  ))}
                </div>
              </Field>
              {limited ? (
                <div className="xe:shrink-0 xe:overflow-x-auto xe:rounded-lg xe:border xe:border-border">
                  <table className="xe:w-full xe:text-sm">
                    <thead>
                      <tr className="xe:border-b xe:border-border xe:text-xs xe:text-muted-foreground">
                        <th className="xe:px-3 xe:py-2 xe:text-left xe:font-medium">{tr("common.content")}</th>
                        {COLLECTION_OPS.map((op) => <th key={op} className="xe:px-2 xe:py-2 xe:font-medium">{tr(OP_LABEL[op]!)}</th>)}
                      </tr>
                    </thead>
                    <tbody className="xe:divide-y xe:divide-border">
                      {collections.map((c) => (
                        <tr key={c.slug}>
                          <td className="xe:px-3 xe:py-2">{c.labels.plural}</td>
                          {COLLECTION_OPS.map((op) => (
                            <td key={op} className="xe:px-2 xe:py-2 xe:text-center">
                              <Checkbox
                                aria-label={`${tr(OP_LABEL[op]!)} ${c.labels.plural}`}
                                checked={collectionGrid[c.slug]?.has(op) ?? false}
                                onCheckedChange={(on) => toggle(setCollectionGrid, c.slug, op, on === true)}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                      {globals.map((g) => (
                        <tr key={`g:${g.slug}`}>
                          <td className="xe:px-3 xe:py-2">{g.label}</td>
                          {COLLECTION_OPS.map((op) => (
                            <td key={op} className="xe:px-2 xe:py-2 xe:text-center">
                              {(GLOBAL_OPS as readonly string[]).includes(op) ? (
                                <Checkbox
                                  aria-label={`${tr(OP_LABEL[op]!)} ${g.label}`}
                                  checked={globalGrid[g.slug]?.has(op) ?? false}
                                  onCheckedChange={(on) => toggle(setGlobalGrid, g.slug, op, on === true)}
                                />
                              ) : null}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <Field>
                <FieldLabel>{tr("apiKeys.expires2")}</FieldLabel>
                <Select items={EXPIRY.map(e => ({ ...e, label: tr(e.label) }))} value={expiry} onValueChange={(v) => setExpiry((v as string | null) ?? "never")}>
                  <SelectTrigger aria-label={tr("apiKeys.expires2")} className="xe:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>{EXPIRY.map((i) => <SelectItem key={i.value} value={i.value}>{tr(i.label)}</SelectItem>)}</SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                {tr("common.cancel")}
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Spinner className="xe:size-4" />} {tr("apiKeys.createKey")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!created} onOpenChange={(o) => !o && setCreated(null)}>
        <DialogContent className="xe:sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tr("apiKeys.copyYourNewKey")}</DialogTitle>
            <DialogDescription>
              {tr("apiKeys.thisIsTheOnlyTime")}{created?.name}{tr("apiKeys.isShownStoreItSomewhereSafeLikeYourHostSEnvironment")}
            </DialogDescription>
          </DialogHeader>
          <div className="xe:flex xe:items-center xe:gap-2 xe:py-5">
            <Input readOnly value={created?.key ?? ""} aria-label={tr("apiKeys.apiKey")} className="xe:font-mono xe:text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="outline" onClick={copy}>
              {copied ? <RiCheckLine data-icon="inline-start" /> : <RiFileCopyLine data-icon="inline-start" />}
              {copied ? tr("common.copied") : tr("common.copy")}
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setCreated(null)}>
              {tr("common.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("apiKeys.revoke2")}{revoking?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>{tr("apiKeys.requestsUsingThisKeyFailImmediatelyThisCanTBeUndone")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={revoke}>
              {tr("apiKeys.revoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("apiKeys.delete")}{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>{tr("apiKeys.itSRemovedFromThisList")}{deleting?.status === "active" ? tr("apiKeys.andStopsWorkingImmediately") : ""}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              {tr("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
