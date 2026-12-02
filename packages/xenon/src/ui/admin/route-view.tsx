"use client";
import { useTranslation } from "./language";
import { type ReactNode, useMemo } from "react";
import type { AdminRouteData } from "../../http/admin-loader";
import { DocumentEditor } from "../form/document-editor";
import { GlobalEditor } from "../form/global-editor";
import { applyFieldAccess, type ClientCollection, type ClientFieldAccess, type ClientGlobal } from "../shared/client-config";
import { AdminLink } from "../shared/router";
import { adminRoutes } from "../shared/services";
import { AuthScreen } from "./auth-screen";
import { CollectionListView } from "./collection-list";
import { DashboardView } from "./dashboard";
import { useAdminRuntime } from "./runtime";
import { SettingsView } from "./settings";

type ViewPayload = Exclude<AdminRouteData, { kind: "redirect" }>;
type WithoutShell<T> = T extends unknown ? Omit<T, "shell"> : never;

/** Route payloads that render a view (everything but `redirect`); `shell` is optional and ignored. */
export type AdminViewData = WithoutShell<ViewPayload> & { shell?: unknown };

function Notice({ title, body }: { title: string; body: string }): ReactNode {
  const tr = useTranslation();
  const { basePath: base } = useAdminRuntime();
  return (
    <section className="xe:flex xe:flex-col xe:items-start xe:gap-2 xe:rounded-lg xe:border xe:border-border xe:bg-card xe:p-6">
      <h1 className="xe:text-[15px] xe:font-semibold">{title}</h1>
      <p className="xe:text-sm xe:text-muted-foreground">{body}</p>
      <AdminLink href={adminRoutes.dashboard(base)} className="xe:mt-2 xe:text-sm xe:font-medium xe:underline xe:underline-offset-4">
        {tr("routeView.backToOverview")}
      </AdminLink>
    </section>
  );
}

/** The collection / global with the user's field-level access applied (hidden / read-only fields). */
function useFieldAccess<T extends ClientCollection | ClientGlobal>(config: T, access: ClientFieldAccess | undefined): T {
  return useMemo(() => {
    const fields = applyFieldAccess(config.fields, access);
    return fields === config.fields ? config : { ...config, fields };
  }, [config, access]);
}

function DocumentView({ collection, doc, access }: { collection: ClientCollection; doc: Parameters<typeof DocumentEditor>[0]["doc"]; access?: ClientFieldAccess }): ReactNode {
  return <DocumentEditor collection={useFieldAccess(collection, access)} doc={doc} />;
}

function GlobalView({ global, doc, access }: { global: ClientGlobal; doc: Parameters<typeof GlobalEditor>[0]["doc"]; access?: ClientFieldAccess }): ReactNode {
  return <GlobalEditor global={useFieldAccess(global, access)} doc={doc} />;
}

/**
 * Renders the admin view for a route payload from `loadAdminData` / `GET {api}/_admin/data`.
 * Must be rendered inside `<AdminRoot>`. Shared by the Next.js `AdminPage`, the mounted SPA and React hosts.
 */
export function AdminRouteView({ data }: { data: AdminViewData }): ReactNode {
  const tr = useTranslation();
  switch (data.kind) {
    case "not-found":
      return (
        <Notice
          title={tr("routeView.pageNotFound")}
          body={tr("routeView.thisPageDoesnTExistOrItWasMovedOrDeleted")}
        />
      );
    case "auth":
      return <AuthScreen mode={data.mode} options={data.options} token={data.token} account={data.account} error={data.error} />;
    case "access-denied":
      return (
        <Notice
          title={tr("routeView.youDonTHaveAccessTo", { label: data.label })}
          body={tr("routeView.askAnAdminIfYouNeedPermissionToViewThisCollection")}
        />
      );
    case "dashboard":
      return <DashboardView data={data.data} />;
    case "collection-list":
      return (
        <CollectionListView
          key={data.collection.slug}
          collection={data.collection}
          rows={data.rows}
          totalDocs={data.totalDocs}
          page={data.page}
          totalPages={data.totalPages}
          query={data.query}
          canCreate={data.canCreate !== false}
        />
      );
    case "document-new":
      return <DocumentView key={`new:${data.collection.slug}`} collection={data.collection} doc={null} access={data.fieldAccess} />;
    case "document-edit":
      return <DocumentView key={data.doc.id} collection={data.collection} doc={data.doc} access={data.fieldAccess} />;
    case "global-edit":
      return <GlobalView key={data.global.slug} global={data.global} doc={data.doc} access={data.fieldAccess} />;
    case "settings":
      return (
        <SettingsView
          tab={data.tab}
          users={data.users}
          sessions={data.sessions}
          apiKeys={data.apiKeys}
          webhooks={data.webhooks}
          webhookDeliveries={data.webhookDeliveries}
          auditLogs={data.auditLogs}
        />
      );
  }
}
