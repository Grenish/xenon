/**
 * `xenon-cms/admin-app` (#27): mount the admin yourself, with your own field components, on hosts that
 * serve the prebuilt admin (`createAdminHandler`: Astro, SvelteKit, Nuxt, Hono, Express…).
 *
 * ```tsx
 * // admin-client.tsx — bundle it with your app's bundler (Vite, esbuild, Bun…), e.g. to /admin-client.js
 * import { mountAdmin } from "xenon-cms/admin-app";
 * import { ColorPicker } from "./color-picker";
 *
 * mountAdmin({ components: { "color-picker": ColorPicker } });
 * ```
 * Then `createAdminHandler(config, { clientScript: "/admin-client.js" })` serves your script instead of
 * the prebuilt one. Your bundle includes React, so install `react` and `react-dom` (19).
 */
import { AdminApp } from "xenon-cms/client";
import { type MountAdminOptions, mountAdminApp } from "./mount";

export type { MountAdminOptions };
export type { AdminComponents, AdminFieldComponent } from "../ui/shared/admin-extensions";
export type { FieldInputProps } from "../ui/form/field-types";
export type { ClientField } from "../ui/shared/client-config";

/** Mounts the admin into the page `createAdminHandler` served. Call it once. */
export function mountAdmin(options: MountAdminOptions = {}): void {
  mountAdminApp(AdminApp, options);
}
