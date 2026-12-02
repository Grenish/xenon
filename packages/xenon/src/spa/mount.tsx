/**
 * Mounts `<AdminApp>` into the page `createAdminHandler` served (shared by the prebuilt SPA entry and
 * `xenon-cms/admin-app`, which pass in their own copy of the app).
 */
import { type ComponentType, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { AdminRouteData } from "../http/admin-loader";
import type { AdminAppProps } from "../ui/admin/app";
import type { AdminComponents } from "../ui/shared/admin-extensions";
import { DATA_ELEMENT_ID, ROOT_ELEMENT_ID } from "./constants";

export interface MountAdminOptions {
  /** Custom field inputs by key, for fields with `admin: { component: "…" }`. */
  components?: AdminComponents;
}

interface InlinedPayload {
  apiPath: string;
  data: AdminRouteData;
}

export function mountAdminApp(App: ComponentType<AdminAppProps>, options: MountAdminOptions = {}): void {
  const script = document.getElementById(DATA_ELEMENT_ID);
  const root = document.getElementById(ROOT_ELEMENT_ID);
  if (!script || !root) throw new Error("[xenon] mountAdmin(): missing mount point or data element. Is this page served by createAdminHandler?");
  const payload = JSON.parse(script.textContent ?? "null") as InlinedPayload;
  createRoot(root).render(
    <StrictMode>
      <App initialData={payload.data} apiPath={payload.apiPath} components={options.components} />
    </StrictMode>,
  );
}
