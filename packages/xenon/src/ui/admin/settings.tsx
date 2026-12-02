"use client";
import { AdminLanguageSelect, useTranslation } from "./language";
import {
  RiCheckLine,
  RiComputerLine,
  RiHistoryLine,
  RiKey2Line,
  RiLogoutBoxRLine,
  RiPaletteLine,
  RiSmartphoneLine,
  RiTeamLine,
  RiUserLine,
  RiWebhookLine,
} from "@remixicon/react";
import { type ComponentType, type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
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
import { Avatar, AvatarFallback } from "../components/avatar";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { cn } from "../lib/utils";
import { useAdmin } from "../shared/admin-context";
import { AdminLink as Link } from "../shared/router";
import {
  type AccountSession,
  type AdminAuditLogPage,
  adminRoutes,
  type AdminWebhookDeliveryPage,
  type AdminWebhookEndpoint,
  type SettingsTab,
} from "../shared/services";
import { AuditLogView } from "./audit-log";
import { initials, useAdminDates } from "./format";
import { type AdminTheme, useAdminRuntime, useRoleLabel } from "./runtime";
import type { ApiKeyInfo } from "../../server/types";
import { ApiKeysView } from "./api-keys";
import { TwoFactorSection } from "./two-factor";
import { type TeamMember, UsersView } from "./users";
import { WebhooksView } from "./webhooks";

type Icon = ComponentType<{ className?: string }>;

const TABS: { id: SettingsTab; label: string; icon: Icon; adminOnly?: boolean; needsApiKeys?: boolean }[] = [
  { id: "profile", label: "shell.profileSecurity", icon: RiUserLine },
  { id: "appearance", label: "common.appearance", icon: RiPaletteLine },
  { id: "team", label: "common.team", icon: RiTeamLine, adminOnly: true },
  { id: "api-keys", label: "apiKeys.apiKeys", icon: RiKey2Line, adminOnly: true, needsApiKeys: true },
  { id: "webhooks", label: "webhooks.webhooks", icon: RiWebhookLine, adminOnly: true },
  { id: "audit", label: "auditLog.auditLog", icon: RiHistoryLine, adminOnly: true },
];

export function SettingsView({
  tab,
  users,
  sessions,
  apiKeys,
  webhooks = [],
  webhookDeliveries = null,
  auditLogs = null,
}: {
  tab: SettingsTab;
  users: TeamMember[];
  sessions: AccountSession[];
  apiKeys?: ApiKeyInfo[];
  webhooks?: AdminWebhookEndpoint[];
  webhookDeliveries?: AdminWebhookDeliveryPage | null;
  auditLogs?: AdminAuditLogPage | null;
}) {
  const tr = useTranslation();
  const { basePath, user } = useAdmin();
  const { apiKeys: canManageKeys } = useAdminRuntime();
  const isAdmin = String(user.role) === "admin";
  const tabs = TABS.filter((t) => (!t.adminOnly || isAdmin) && (!t.needsApiKeys || canManageKeys));
  return (
    <div className="xe:flex xe:flex-col xe:gap-5">
      <header className="xe:flex xe:flex-col xe:gap-1">
        <h1 className="xe:text-[22px] xe:font-semibold xe:leading-tight xe:tracking-[-0.01em]">{tr("common.settings")}</h1>
        <p className="xe:text-sm xe:text-muted-foreground">{tr(isAdmin ? "settings.teamDescription" : "settings.profileDescription")}</p>
      </header>
      <nav aria-label={tr("common.settings")} className="xe:flex xe:gap-5 xe:overflow-x-auto xe:overflow-y-hidden xe:border-b xe:border-border">
        {tabs.map((t) => (
          <Link
            key={t.id}
            href={adminRoutes.settings(basePath, t.id)}
            aria-current={t.id === tab ? "page" : undefined}
            className={cn(
              "xe:-mb-px xe:flex xe:h-10 xe:shrink-0 xe:items-center xe:gap-2 xe:border-b-2 xe:text-sm xe:transition-colors",
              t.id === tab ? "xe:border-brand xe:font-medium xe:text-foreground" : "xe:border-transparent xe:text-muted-foreground xe:hover:text-foreground",
            )}
          >
            {tr(t.label)}
          </Link>
        ))}
      </nav>
      <div className="xe:flex xe:min-w-0 xe:flex-col xe:pt-3">
        {tab === "profile" ? (
          <ProfileSettings sessions={sessions} />
        ) : tab === "appearance" ? (
          <><AppearanceSettings /><AdminLanguageSelect /></>
        ) : tab === "api-keys" ? (
          <ApiKeysView keys={apiKeys ?? []} />
        ) : tab === "webhooks" ? (
          <WebhooksView webhooks={webhooks} deliveries={webhookDeliveries} />
        ) : tab === "audit" ? (
          <AuditLogView initialPage={auditLogs} />
        ) : (
          <UsersView users={users} />
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- building blocks */

/**
 * One settings section is one row: what it is (title + description) on the left, the controls in a
 * tinted panel on the right. Sections are split by a full-width rule.
 */
function Section({ title, description, children, footer, onSubmit, danger }: {
  title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode; onSubmit?: (e: FormEvent<HTMLFormElement>) => void; danger?: boolean;
}) {
  const panel = (
    <>
      <div className="xe:p-5">{children}</div>
      {footer ? <div className="xe:flex xe:items-center xe:justify-end xe:gap-2 xe:px-5 xe:pb-5">{footer}</div> : null}
    </>
  );
  const panelClass = cn("xe:min-w-0 xe:rounded-[10px] xe:bg-muted", danger && "xe:ring-1 xe:ring-destructive/30");
  return (
    <section className="xe:grid xe:gap-4 xe:border-b xe:border-border xe:py-8 xe:first:pt-2 xe:last:border-b-0 xe:md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] xe:md:gap-10">
      <div className="xe:flex xe:flex-col xe:gap-1 xe:md:pt-1">
        <h2 className={cn("xe:text-[15px] xe:font-semibold", danger && "xe:text-destructive")}>{title}</h2>
        {description ? <p className="xe:text-sm xe:text-muted-foreground">{description}</p> : null}
      </div>
      {onSubmit ? <form method="post" onSubmit={onSubmit} className={panelClass}>{panel}</form> : <div className={panelClass}>{panel}</div>}
    </section>
  );
}

/* ---------------------------------------------------------------- profile & security */

function ProfileSettings({ sessions }: { sessions: AccountSession[] }) {
  const tr = useTranslation();
  const { user } = useAdmin();
  const { run, auth } = useAdminRuntime();
  const twoFactorAvailable = auth.twoFactor;
  const roleLabel = useRoleLabel();
  const [saving, setSaving] = useState<"profile" | "password" | null>(null);
  const [name, setName] = useState(user.name ?? "");

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving("profile");
    const res = await run({ type: "account.update", name }, { refresh: true });
    setSaving(null);
    if (res.ok) toast.success(tr("settings.profileSaved"));
    else toast.error(res.error.message);
  }

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    if (form.get("newPassword") !== form.get("confirm")) return void toast.error(tr("settings.theNewPasswordsDonTMatch"));
    setSaving("password");
    const res = await run(
      { type: "account.changePassword", currentPassword: String(form.get("currentPassword")), newPassword: String(form.get("newPassword")) },
      { refresh: true },
    );
    setSaving(null);
    if (!res.ok) return void toast.error(res.error.message);
    formEl.reset();
    toast.success(tr("settings.passwordChangedYourOtherSessionsWereSignedOut"));
  }

  return (
    <>
      <Section
        title={tr("settings.profile")}
        description={tr("settings.howYouAppearToYourTeam")}
        onSubmit={saveProfile}
        footer={<Button type="submit" disabled={saving === "profile" || !name.trim() || name.trim() === (user.name ?? "")}>{saving === "profile" && <Spinner />}{tr("common.saveChanges")}</Button>}
      >
        <div className="xe:flex xe:flex-col xe:gap-6 xe:sm:flex-row xe:sm:items-start">
          <Avatar className="xe:size-14">
            <AvatarFallback className="xe:bg-brand-soft xe:text-base xe:font-semibold xe:text-brand">{initials(name || user.name, user.email)}</AvatarFallback>
          </Avatar>
          <FieldGroup className="xe:flex-1">
            <Field>
              <FieldLabel htmlFor="xe-acc-name">{tr("common.name")}</FieldLabel>
              <Input id="xe-acc-name" name="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="xe-acc-email">{tr("common.email")}</FieldLabel>
              <Input id="xe-acc-email" value={user.email} readOnly disabled />
              <FieldDescription>{tr("settings.youSignInWithThisAddressAskAnAdminIfIt")}</FieldDescription>
            </Field>
            <div className="xe:flex xe:items-center xe:gap-2 xe:text-sm">
              <span className="xe:text-muted-foreground">{tr("common.role")}</span>
              <Badge variant="secondary">{roleLabel(user.role)}</Badge>
            </div>
          </FieldGroup>
        </div>
      </Section>

      <Section
        title={tr("common.password")}
        description={tr("settings.useAtLeast8CharactersChangingItSignsYouOutEverywhere")}
        onSubmit={changePassword}
        footer={<Button type="submit" disabled={saving === "password"}>{saving === "password" && <Spinner />}{tr("settings.updatePassword")}</Button>}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="xe-acc-current">{tr("settings.currentPassword")}</FieldLabel>
            <Input id="xe-acc-current" name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <div className="xe:grid xe:gap-5 xe:sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="xe-acc-new">{tr("common.newPassword")}</FieldLabel>
              <Input id="xe-acc-new" name="newPassword" type="password" autoComplete="new-password" minLength={8} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="xe-acc-confirm">{tr("settings.confirmNewPassword")}</FieldLabel>
              <Input id="xe-acc-confirm" name="confirm" type="password" autoComplete="new-password" minLength={8} required />
            </Field>
          </div>
        </FieldGroup>
      </Section>

      {twoFactorAvailable ? <TwoFactorSection section={(p) => <Section {...p} />} /> : null}

      <SessionsSection sessions={sessions} />
    </>
  );
}

function describeAgent(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: "Unknown device", mobile: false };
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|bun|node/i.test(ua) ? "Script" : "Browser";
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS"
    : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : null;
  return { label: os ? `${browser} on ${os}` : browser, mobile: /Mobile|iPhone|Android/.test(ua) };
}

function SessionsSection({ sessions }: { sessions: AccountSession[] }) {
  const { formatDate, timeAgo } = useAdminDates();
  const tr = useTranslation();
  const { run } = useAdminRuntime();
  const [pending, setPending] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const others = sessions.filter((s) => !s.current).length;

  async function revoke(id: string) {
    setPending(id);
    const res = await run({ type: "account.revokeSession", sessionId: id }, { refresh: true });
    setPending(null);
    if (res.ok) toast.success(tr("settings.sessionSignedOut"));
    else toast.error(res.error.message);
  }
  async function revokeOthers() {
    setPending("others");
    const res = await run({ type: "account.revokeOtherSessions" }, { refresh: true });
    setPending(null);
    setConfirmAll(false);
    if (res.ok) toast.success(tr("settings.signedOutOfAllOtherSessions"));
    else toast.error(res.error.message);
  }

  return (
    <Section
      title={tr("settings.activeSessions")}
      description={tr("settings.devicesWhereYouReSignedInSignOutAnyYouDonTRecognize")}
      footer={others > 0 ? <Button type="button" variant="outline" onClick={() => setConfirmAll(true)} disabled={pending !== null}><RiLogoutBoxRLine data-icon="inline-start" />{tr("settings.signOutOfOtherSessions")}</Button> : undefined}
    >
      <ul className="xe:-my-2 xe:divide-y xe:divide-border">
        {sessions.map((s) => {
          const agent = describeAgent(s.userAgent);
          const DeviceIcon = agent.mobile ? RiSmartphoneLine : RiComputerLine;
          return (
            <li key={s.id} className="xe:flex xe:items-center xe:gap-4 xe:py-3">
              <DeviceIcon className="xe:size-5 xe:shrink-0 xe:text-muted-foreground" />
              <div className="xe:min-w-0 xe:flex-1">
                <p className="xe:flex xe:items-center xe:gap-2 xe:text-sm xe:font-medium">
                  {agent.label}
                  {s.current ? <Badge variant="secondary" className="xe:gap-1"><span className="xe:size-1.5 xe:rounded-full xe:bg-success" aria-hidden />{tr("settings.thisDevice")}</Badge> : null}
                </p>
                <p className="xe:truncate xe:text-xs xe:text-muted-foreground" title={tr("settings.signedIn", { value: formatDate(s.createdAt) })}>
                  {[s.ipAddress, s.current ? "Active now" : `Last active ${timeAgo(s.updatedAt)}`].filter(Boolean).join(" · ")}
                </p>
              </div>
              {!s.current ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => void revoke(s.id)} disabled={pending !== null}>
                  {pending === s.id && <Spinner />}{tr("common.signOut")}
                </Button>
              ) : null}
            </li>
          );
        })}
        {sessions.length === 0 ? <li className="xe:py-3 xe:text-sm xe:text-muted-foreground">{tr("settings.sessionsCouldnTBeLoaded")}</li> : null}
      </ul>
      <AlertDialog open={confirmAll} onOpenChange={(open) => { if (pending === null) setConfirmAll(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("settings.signOutOf")} {others === 1 ? tr("settings.1OtherSession") : tr("settings.otherSessions", { others })}?</AlertDialogTitle>
            <AlertDialogDescription>{tr("settings.youLlStaySignedInOnThisDeviceAnyoneUsingTheOther")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending !== null}>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void revokeOthers()} disabled={pending !== null}>{pending === "others" && <Spinner />}{tr("common.signOut")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}

/* ---------------------------------------------------------------- appearance */

function ThemePreview({ variant }: { variant: "light" | "dark" }) {
  const dark = variant === "dark";
  const frame = dark ? "#0c0d0f" : "#f1f3f5";
  const sheet = dark ? "#141518" : "#ffffff";
  const edge = dark ? "#25282c" : "#e6e8eb";
  const line = dark ? "#2c2f34" : "#e3e6ea";
  const ink = dark ? "#d9dce0" : "#2a2c30";
  const brand = dark ? "#5fb4c8" : "#1b6c80";
  return (
    <svg viewBox="0 0 120 72" className="xe:h-full xe:w-full" aria-hidden>
      <rect width="120" height="72" fill={frame} />
      <rect x="5" y="5" width="7" height="7" rx="1.5" fill={brand} />
      <rect x="5" y="20" width="18" height="3" rx="1.5" fill={line} />
      <rect x="5" y="27" width="14" height="3" rx="1.5" fill={line} />
      <rect x="5" y="34" width="16" height="3" rx="1.5" fill={line} />
      <rect x="29.5" y="12.5" width="87" height="56" rx="4" fill={sheet} stroke={edge} />
      <rect x="37" y="20" width="34" height="4.5" rx="2" fill={ink} />
      <rect x="37" y="31" width="72" height="4" rx="2" fill={line} />
      <rect x="37" y="31" width="40" height="4" rx="2" fill={brand} />
      <rect x="37" y="42" width="66" height="3" rx="1.5" fill={line} />
      <rect x="37" y="49" width="58" height="3" rx="1.5" fill={line} />
      <rect x="37" y="56" width="62" height="3" rx="1.5" fill={line} />
    </svg>
  );
}

const THEMES: { id: AdminTheme; label: string; description: string }[] = [
  { id: "light", label: "shell.light", description: "settings.brightAndNeutral" },
  { id: "dark", label: "shell.dark", description: "settings.easierOnTheEyesAtNight" },
  { id: "system", label: "common.system", description: "settings.followsYourDeviceSetting" },
];

function AppearanceSettings() {
  const tr = useTranslation();
  const { theme, setTheme } = useAdminRuntime();
  return (
    <Section title={tr("settings.theme2")} description={tr("settings.chooseHowTheAdminLooksToYouSavedInThisBrowser")}>
      <div role="radiogroup" aria-label={tr("settings.theme2")} className="xe:grid xe:gap-4 xe:sm:grid-cols-3">
        {THEMES.map((t) => {
          const selected = theme === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => { setTheme(t.id); toast.success(tr("settings.theme", { label: tr(t.label) })); }}
              className={cn(
                "xe:group xe:flex xe:flex-col xe:gap-3 xe:rounded-lg xe:border xe:p-2 xe:text-left xe:transition-colors",
                selected ? "xe:border-brand xe:bg-background xe:outline xe:outline-1 xe:outline-brand" : "xe:border-border xe:bg-background xe:hover:border-input",
              )}
            >
              <span className="xe:relative xe:block xe:aspect-[5/3] xe:overflow-hidden xe:rounded-md xe:border xe:border-border">
                {t.id === "system" ? (
                  <>
                    <span className="xe:absolute xe:inset-0"><ThemePreview variant="light" /></span>
                    <span className="xe:absolute xe:inset-0 xe:[clip-path:polygon(100%_0,100%_100%,0_100%)]"><ThemePreview variant="dark" /></span>
                  </>
                ) : (
                  <ThemePreview variant={t.id} />
                )}
              </span>
              <span className="xe:flex xe:items-start xe:justify-between xe:gap-2 xe:px-1 xe:pb-1">
                <span>
                  <span className="xe:block xe:text-sm xe:font-medium">{tr(t.label)}</span>
                  <span className="xe:block xe:text-xs xe:text-muted-foreground">{tr(t.description)}</span>
                </span>
                {selected ? <RiCheckLine className="xe:size-4 xe:shrink-0 xe:text-brand" aria-hidden /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </Section>
  );
}
