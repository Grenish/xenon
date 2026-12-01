/**
 * `xenon-cms/astro` — Astro server endpoint adapter for XenonCMS.
 *
 * Imports only types from `astro` (optional peer, never bundled). Delegates all HTTP API
 * and mounted Admin SPA requests to `xenon-cms/http`.
 *
 * ```ts
 * // src/lib/xenon.ts
 * import config from "../xenon.config";
 * import { createXenonAstro } from "xenon-cms/astro";
 *
 * export const xenon = createXenonAstro(config);
 *
 * // src/pages/api/xenon/[...path].ts
 * import { xenon } from "../../../lib/xenon";
 * export const prerender = false;
 * export const ALL = xenon.api;
 *
 * // src/pages/admin/[...path].ts
 * import { xenon } from "../../lib/xenon";
 * export const prerender = false;
 * export const ALL = xenon.admin;
 * ```
 */
import type { APIContext, APIRoute } from "astro";
import type { XenonConfig } from "../core/types";
import { createAdminHandler, createHandler, getHttpXenon } from "../http";
import type { XenonInstance } from "../server/types";

export interface CreateXenonAstroOptions<Cfg extends XenonConfig = XenonConfig> {
  /** Reuse a specific Local API instance (defaults to the memoized `getHttpXenon(config)`). */
  xenon?: XenonInstance<Cfg>;
  /**
   * URL pathname prefix stripped before API routing.
   * Defaults to `config.api.path` (typically `"/api/xenon"`).
   */
  apiPath?: string;
  /**
   * URL pathname prefix stripped before Admin SPA routing.
   * Defaults to `config.admin.path` (typically `"/admin"`).
   */
  adminPath?: string;
  /** `Cache-Control` header for public, unrestricted, non-draft `GET` API responses. */
  cacheControl?: string;
  /** Document `<title>` for the mounted Admin SPA. Defaults to `"Xenon"`. */
  title?: string;
  /** Override or disable (`false`) the default Admin SPA `Content-Security-Policy` header. */
  contentSecurityPolicy?: string | false;
}

export interface XenonAstroHandlers<Cfg extends XenonConfig = XenonConfig> {
  /** Astro `APIRoute` handler for `src/pages/api/xenon/[...path].ts` (`export const ALL = xenon.api`). */
  api: APIRoute;
  /** Astro `APIRoute` handler for `src/pages/admin/[...path].ts` (`export const ALL = xenon.admin`). */
  admin: APIRoute;
  /** Shared typed Local API instance backed by the same database/storage as `api` and `admin`. */
  xenon: XenonInstance<Cfg>;
}

/**
 * Creates Astro `APIRoute` handlers for Xenon's REST/Auth API and mounted Admin SPA,
 * alongside the shared Local API `xenon` instance for `.astro` pages and endpoints.
 */
export function createXenonAstro<Cfg extends XenonConfig>(
  config: Cfg,
  options: CreateXenonAstroOptions<Cfg> = {},
): XenonAstroHandlers<Cfg> {
  const xenon = options.xenon ?? getHttpXenon(config);
  const apiHandler = createHandler(config, {
    xenon,
    basePath: options.apiPath,
    cacheControl: options.cacheControl,
  });
  const adminHandler = createAdminHandler(config, {
    xenon,
    basePath: options.adminPath,
    apiPath: options.apiPath,
    title: options.title,
    contentSecurityPolicy: options.contentSecurityPolicy,
  });

  const api: APIRoute = ({ request }: APIContext) => apiHandler(request);
  const admin: APIRoute = ({ request }: APIContext) => adminHandler(request);

  return { api, admin, xenon };
}
