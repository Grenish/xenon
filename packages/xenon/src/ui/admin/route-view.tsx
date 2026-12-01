"use client";
import type { ReactNode } from "react";
import type { AdminRouteData } from "../../http/admin-loader";
import { DocumentEditor } from "../form/document-editor";
import { GlobalEditor } from "../form/global-editor";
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
  const { basePath: base } = useAdminRuntime();
  return (
    <section className="xe:flex xe:flex-col xe:items-start xe:gap-2 xe:rounded-lg xe:border xe:border-border xe:bg-card xe:p-6">
      <h1 className="xe:text-[15px] xe:font-semibold">{title}</h1>
      <p className="xe:text-sm xe:text-muted-foreground">{body}</p>
      <AdminLink href={adminRoutes.dashboard(base)} className="xe:mt-2 xe:text-sm xe:font-medium xe:underline xe:underline-offset-4">
        Back to overview
      </AdminLink>
    </section>
  );
}

/**
 * Renders the admin view for a route payload from `loadAdminData` / `GET {api}/_admin/data`.
 * Must be rendered inside `<AdminRoot>`. Shared by the Next.js `AdminPage`, the mounted SPA and React hosts.
 */
export function AdminRouteView({ data }: { data: AdminViewData }): ReactNode {
  switch (data.kind) {
    case "not-found":
      return (
        <Notice
          title="Page not found"
          body="This page doesn’t exist, or it was moved or deleted."
        />
      );
    case "auth":
      return <AuthScreen mode={data.mode} />;
    case "access-denied":
      return (
        <Notice
          title={`You don’t have access to ${data.label}`}
          body="Ask an admin if you need permission to view this collection."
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
        />
      );
    case "document-new":
      return <DocumentEditor key={`new:${data.collection.slug}`} collection={data.collection} doc={null} />;
    case "document-edit":
      return <DocumentEditor key={data.doc.id} collection={data.collection} doc={data.doc} />;
    case "global-edit":
      return <GlobalEditor key={data.global.slug} global={data.global} doc={data.doc} />;
    case "settings":
      return (
        <SettingsView
          tab={data.tab}
          users={data.users}
          sessions={data.sessions}
          webhooks={data.webhooks}
          webhookDeliveries={data.webhookDeliveries}
          auditLogs={data.auditLogs}
        />
      );
  }
}
