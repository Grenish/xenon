import { type ReactNode, Suspense } from "react";
import { cookies, headers as nextHeaders } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AdminRoot, AdminRouteView } from "xenon-cms/client";
import { NextAdminRouter } from "xenon-cms/next-client";
import type { XenonConfig } from "../../core/types";
import {
  canReadCollection,
  canReadGlobal,
  filterReadableCollections,
  filterReadableGlobals,
  loadAdminData,
  resolveAdminSort,
  unpublishedChangesOnPage,
} from "../../http/admin-loader";
import type { AdminTheme } from "../../ui/shared/services";
import type { AdminComponents } from "../../ui/shared/admin-extensions";
import { getXenon } from "../xenon";
import { type AdminActionInput, type AdminActionResult, mergeSessionHeaders } from "./action";

export { canReadCollection, canReadGlobal, filterReadableCollections, filterReadableGlobals, resolveAdminSort, unpublishedChangesOnPage };
export type { AdminTheme };

export interface AdminPageProps {
  config: XenonConfig;
  /** Optional user-land Server Action that calls `runAdminAction(config, input)`. Omit to use HTTP `/_admin/action`. */
  action?: (input: AdminActionInput) => Promise<AdminActionResult>;
  params: Promise<{ segments?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  /**
   * Custom field inputs by key (#27), for fields with `admin: { component: "color-picker" }`.
   * Import them from a `"use client"` module: `components={{ "color-picker": ColorPicker }}`.
   */
  components?: AdminComponents;
}

/**
 * Metadata for the admin route (#27): `export const metadata = adminMetadata(config);`. Uses the
 * branding from `config.admin` (title, icon) and keeps the admin out of search engines.
 */
export function adminMetadata(config: Pick<XenonConfig, "admin">): { title: string; icons?: { icon: string }; robots: { index: false; follow: false } } {
  return {
    title: `${config.admin.title ?? "Xenon"} Admin`,
    ...(config.admin.icon ? { icons: { icon: config.admin.icon } } : {}),
    robots: { index: false, follow: false },
  };
}

/**
 * The XenonCMS admin (Server Component). Mount at `app/admin/[[...segments]]/page.tsx`.
 * Wrapped in Suspense so it works with or without `cacheComponents` (it reads cookies/headers).
 */
export function AdminPage(props: AdminPageProps) {
  return (
    <Suspense fallback={null}>
      <AdminPageContent {...props} />
    </Suspense>
  );
}

async function AdminPageContent({ config, action, params, searchParams, components }: AdminPageProps) {
  const [{ segments = [] }, query, headers, cookieStore] = await Promise.all([params, searchParams, nextHeaders(), cookies()]);
  const theme = (cookieStore.get("xenon-theme")?.value as AdminTheme | undefined) ?? "system";

  // `headers()` is the original request, but when this render follows a Server Action that rotated the
  // session (e.g. change password revokes sessions and issues a new cookie), only `cookies()` reflects
  // the new cookie. Reading the stale header would bounce the user through the login screen.
  const sessionHeaders = mergeSessionHeaders(headers, cookieStore.toString());
  const payload = await loadAdminData({
    config,
    xenon: getXenon(config),
    segments,
    query,
    headers: sessionHeaders,
    theme,
  });

  if (payload.kind === "redirect") redirect(payload.to);
  if (payload.kind === "not-found") notFound();

  const renderShell = (children: ReactNode) => (
    <NextAdminRouter>
      <AdminRoot
        localization={payload.shell.localization}
        translations={payload.shell.translations}
        theme={payload.shell.theme}
        basePath={payload.shell.basePath}
        apiPath={payload.shell.apiPath}
        action={action}
        collections={payload.shell.collections}
        globals={payload.shell.globals}
        user={payload.shell.user}
        presenceToken={payload.shell.presenceToken}
        presignedUploads={payload.shell.presignedUploads}
        roles={payload.shell.roles}
        apiKeys={payload.shell.apiKeys}
        auth={payload.shell.auth}
        branding={payload.shell.branding}
        components={components}
        ai={payload.shell.ai}
      >
        {children}
      </AdminRoot>
    </NextAdminRouter>
  );

  // The shell already went to <AdminRoot>; don't serialize it into the RSC payload twice.
  const { shell: _shell, ...view } = payload;
  return renderShell(<AdminRouteView data={view} />);
}
