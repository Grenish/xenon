/**
 * Browser entry of the mounted Admin SPA (served by `createAdminHandler`). Bundled with React, so the host
 * framework needs no React of its own. Reads the route payload the server inlined and mounts `<AdminApp>`.
 * To add your own field components, bundle your own entry with `mountAdmin` from `xenon-cms/admin-app`.
 */
import { AdminApp } from "../ui/admin/app";
import { mountAdminApp } from "./mount";

mountAdminApp(AdminApp);
