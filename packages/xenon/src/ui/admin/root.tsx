"use client";
import { AdminLanguageProvider } from "./language";
import type { ClientLocalization } from "../shared/client-config";
import type { RoleOption } from "../../core/roles";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Toaster } from "../components/sonner";
import { TooltipProvider } from "../components/tooltip";
import { PortalContainerProvider } from "../lib/portal-container";
import { AdminProvider } from "../shared/admin-context";
import type { ClientCollection, ClientGlobal } from "../shared/client-config";
import { type AdminRouter, AdminRouterProvider } from "../shared/router";
import type { AdminAiFeatures, AdminUserInfo } from "../shared/services";
import { type AdminAction, AdminRuntimeProvider, useServices, type AdminAuthFeatures } from "./runtime";
import { TwoFactorReminder } from "./two-factor";
import { acquireColorScheme, type AdminTheme, applyColorScheme, useAdminTheme, useSystemDark } from "./theme-store";
import { PresenceHeartbeat } from "./presence";
import { AdminShell } from "./shell";
import { type AdminBranding, type AdminComponents, AdminExtensionsProvider } from "../shared/admin-extensions";

/**
 * Branded browser tab (#27): the title's "Xenon" becomes `admin.title`, and `admin.icon` becomes the
 * favicon. Only when branding is set, so a host's own <title> / metadata is left alone otherwise.
 */
function useBrandingHead(branding: AdminBranding | null) {
  const title = branding?.title ?? null;
  const icon = branding?.icon ?? null;
  useEffect(() => {
    if (!title) return;
    if (!document.title || /\bXenon\b/.test(document.title)) document.title = document.title ? document.title.replace(/\bXenon\b/g, title) : title;
  }, [title]);
  useEffect(() => {
    if (!icon) return;
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"][data-xenon]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      link.dataset.xenon = "";
      document.head.appendChild(link);
    }
    link.href = icon;
  }, [icon]);
}

export interface AdminRootProps {
  localization?: ClientLocalization;
  translations?: Record<string, Record<string, string>>;
  theme: AdminTheme;
  basePath: string;
  apiPath: string;
  /** Optional host action transport (e.g. Next.js Server Action). Defaults to HTTP `POST {apiPath}/_admin/action`. */
  action?: AdminAction;
  /** Optional host router adapter (defaults to an outer `<AdminRouterProvider>` or the built-in History API router). */
  router?: AdminRouter;
  collections: ClientCollection[];
  globals?: ClientGlobal[];
  user: AdminUserInfo | null;
  /** Signed presence token (null when presence is off). */
  presenceToken?: string | null;
  /** `true` when the configured storage adapter supports direct presigned uploads (`_presign` → PUT → `_complete`). */
  presignedUploads?: boolean;
  /** Roles users and API keys can have (shell `roles`). */
  roles?: RoleOption[];
  /** `true` when API keys can be managed (shell `apiKeys`). */
  apiKeys?: boolean;
  /** Auth features (shell `auth`). */
  auth?: AdminAuthFeatures;
  /** White-label branding (shell `branding`, #27). */
  branding?: AdminBranding | null;
  /** Custom field inputs by key, for fields with `admin.component` (#27). */
  components?: AdminComponents;
  /** Enabled AI field actions (shell `ai`, #28). */
  ai?: AdminAiFeatures | null;
  children: ReactNode;
}

const EMPTY_GLOBALS: ClientGlobal[] = [];

function SignedIn({ basePath, apiPath, collections, globals, user, presenceToken, ai, children }: Omit<AdminRootProps, "theme" | "action" | "router" | "user" | "presignedUploads" | "roles" | "apiKeys" | "auth" | "branding" | "components"> & { user: AdminUserInfo }) {
  const services = useServices();
  const safeGlobals = globals ?? EMPTY_GLOBALS;
  const value = useMemo(
    () => ({ basePath, apiPath, collections, globals: safeGlobals, user, services, ai: ai ?? null }),
    [basePath, apiPath, collections, safeGlobals, user, services, ai],
  );
  return (
    <AdminProvider value={value}>
      <PresenceHeartbeat token={presenceToken ?? null} />
      <TwoFactorReminder />
      <AdminShell>{children}</AdminShell>
    </AdminProvider>
  );
}

/** Root of the admin: scoped `.xenon-admin` element, theme, portals, toasts and runtime services. */
export function AdminRoot({ theme, basePath, apiPath, action, router, collections, globals, user, presenceToken, presignedUploads, roles, apiKeys, auth, branding, components, ai, localization, translations, children }: AdminRootProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const current = useAdminTheme(theme);
  const systemDark = useSystemDark();

  useEffect(() => setPortal(rootRef.current), []);

  // "system" is handled in CSS (prefers-color-scheme on [data-theme="system"]); this feeds the Toaster
  // and the page's color-scheme (scrollbars, form controls, overscroll area).
  const dark = current === "dark" || (current === "system" && systemDark);
  useEffect(() => acquireColorScheme(document.documentElement), []);
  useEffect(() => {
    applyColorScheme(document.documentElement, dark);
  }, [dark]);

  useBrandingHead(branding ?? null);

  const runtime = (
    <AdminLanguageProvider root={rootRef} localization={localization} translations={translations}>
      <AdminExtensionsProvider components={components} branding={branding}>
        <AdminRuntimeProvider basePath={basePath} apiPath={apiPath} action={action} theme={theme} presignedUploads={presignedUploads} roles={roles} apiKeys={apiKeys} auth={auth}>
          {user ? (
            <SignedIn basePath={basePath} apiPath={apiPath} collections={collections} globals={globals} user={user} presenceToken={presenceToken} ai={ai}>
              {children}
            </SignedIn>
          ) : (
            children
          )}
        </AdminRuntimeProvider>
      </AdminExtensionsProvider>
    </AdminLanguageProvider>
  );

  return (
    <div
      ref={rootRef}
      lang="en"
      data-theme={current}
      className={`xenon-admin${current === "dark" ? " dark" : ""} xe:min-h-dvh xe:bg-frame xe:text-foreground`}
    >
      <PortalContainerProvider value={portal}>
        <TooltipProvider delay={400}>
          {router ? <AdminRouterProvider router={router}>{runtime}</AdminRouterProvider> : runtime}
        </TooltipProvider>
        <Toaster theme={dark ? "dark" : "light"} position="bottom-right" />
      </PortalContainerProvider>
    </div>
  );
}
