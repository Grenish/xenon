/**
 * Browser entry of the mounted Admin SPA (served by `createAdminHandler`). Bundled with React, so the host
 * framework needs no React of its own. Reads the route payload the server inlined and mounts `<AdminApp>`.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { AdminRouteData } from "../http/admin-loader";
import { AdminApp } from "../ui/admin/app";
import { DATA_ELEMENT_ID, ROOT_ELEMENT_ID } from "./constants";

interface InlinedPayload {
  apiPath: string;
  data: AdminRouteData;
}

function boot(): void {
  const script = document.getElementById(DATA_ELEMENT_ID);
  const root = document.getElementById(ROOT_ELEMENT_ID);
  if (!script || !root) throw new Error("[xenon] Admin SPA: missing mount point or data element.");
  const payload = JSON.parse(script.textContent ?? "null") as InlinedPayload;
  createRoot(root).render(
    <StrictMode>
      <AdminApp initialData={payload.data} apiPath={payload.apiPath} />
    </StrictMode>,
  );
}

boot();
