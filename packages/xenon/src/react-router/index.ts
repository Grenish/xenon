/**
 * `xenon-cms/react-router` — React Router v7 framework mode adapter for XenonCMS.
 *
 * Imports only types from `react-router` (optional peer, never bundled). Delegates all HTTP API
 * and mounted Admin SPA requests to `xenon-cms/http`.
 *
 * ```ts
 * // app/lib/xenon.ts
 * import config from "../../xenon.config";
 * import { createXenonReactRouter } from "xenon-cms/react-router";
 *
 * export const xenon = createXenonReactRouter(config);
 *
 * // app/routes/api.xenon.ts  (mounted at `api/xenon/*` in app/routes.ts)
 * import { xenon } from "../lib/xenon";
 * export const loader = xenon.api.loader;
 * export const action = xenon.api.action;
 *
 * // app/routes/admin.ts      (mounted at `admin/*` in app/routes.ts)
 * import { xenon } from "../lib/xenon";
 * export const loader = xenon.admin.loader;
 * export const action = xenon.admin.action;
 * ```
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import type { XenonConfig } from "../core/types";
import { createAdminHandler, createHandler, getHttpXenon, type XenonHttpHandler } from "../http";
import type { XenonInstance } from "../server/types";

export interface CreateXenonReactRouterOptions<Cfg extends XenonConfig = XenonConfig> {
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

export interface ReactRouterRouteHandlers {
  /** React Router resource route `loader` (handles `GET` and `HEAD`). */
  loader: (args: LoaderFunctionArgs) => Promise<Response>;
  /** React Router resource route `action` (handles `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`). */
  action: (args: ActionFunctionArgs) => Promise<Response>;
}

export interface XenonReactRouterHandlers<Cfg extends XenonConfig = XenonConfig> {
  /** React Router resource route `{ loader, action }` for the REST & Auth API (`api/xenon/*`). */
  api: ReactRouterRouteHandlers;
  /** React Router resource route `{ loader, action }` for the mounted Admin SPA (`admin/*`). */
  admin: ReactRouterRouteHandlers;
  /** Raw Web Fetch handler for the REST & Auth API (useful in custom server entries). */
  fetchApi: XenonHttpHandler;
  /** Raw Web Fetch handler for the mounted Admin SPA. */
  fetchAdmin: XenonHttpHandler;
  /** Shared typed Local API instance backed by the same database/storage as `api` and `admin`. */
  xenon: XenonInstance<Cfg>;
}

function toRouteHandlers(handler: XenonHttpHandler): ReactRouterRouteHandlers {
  return {
    loader: ({ request }: LoaderFunctionArgs) => handler(request),
    action: ({ request }: ActionFunctionArgs) => handler(request),
  };
}

/**
 * Creates React Router v7 framework-mode resource route handlers (`loader` & `action`)
 * for Xenon's REST/Auth API and mounted Admin SPA, alongside the shared Local API `xenon` instance.
 */
export function createXenonReactRouter<Cfg extends XenonConfig>(
  config: Cfg,
  options: CreateXenonReactRouterOptions<Cfg> = {},
): XenonReactRouterHandlers<Cfg> {
  const xenon = options.xenon ?? getHttpXenon(config);
  const fetchApi = createHandler(config, {
    xenon,
    basePath: options.apiPath,
    cacheControl: options.cacheControl,
  });
  const fetchAdmin = createAdminHandler(config, {
    xenon,
    basePath: options.adminPath,
    apiPath: options.apiPath,
    title: options.title,
    contentSecurityPolicy: options.contentSecurityPolicy,
  });

  return {
    api: toRouteHandlers(fetchApi),
    admin: toRouteHandlers(fetchAdmin),
    fetchApi,
    fetchAdmin,
    xenon,
  };
}
