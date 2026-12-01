/**
 * `xenon-cms/tanstack-start` — TanStack Start server route adapter for XenonCMS.
 *
 * Imports only types from `@tanstack/react-start` (optional peer, never bundled). Delegates all
 * HTTP API and mounted Admin SPA requests to `xenon-cms/http`.
 *
 * ```ts
 * // src/lib/xenon.ts
 * import config from "../xenon.config";
 * import { createXenonTanStack } from "xenon-cms/tanstack-start";
 *
 * export const xenon = createXenonTanStack(config);
 *
 * // src/routes/api/xenon/$.ts
 * import { createFileRoute } from "@tanstack/react-router";
 * import { xenon } from "../../../lib/xenon";
 * export const Route = createFileRoute("/api/xenon/$")({ server: { handlers: xenon.api } });
 *
 * // src/routes/admin/$.ts
 * import { createFileRoute } from "@tanstack/react-router";
 * import { xenon } from "../../lib/xenon";
 * export const Route = createFileRoute("/admin/$")({ server: { handlers: xenon.admin } });
 * ```
 */
import type { RouteMethod } from "@tanstack/react-start";
import type { XenonConfig } from "../core/types";
import { createAdminHandler, createHandler, getHttpXenon, type XenonHttpHandler } from "../http";
import type { XenonInstance } from "../server/types";

export interface CreateXenonTanStackOptions<Cfg extends XenonConfig = XenonConfig> {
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

export type TanStackMethodHandler = (ctx: { request: Request }) => Promise<Response>;
export type ServerHandlers = Record<RouteMethod, TanStackMethodHandler>;

export interface XenonTanStackHandlers<Cfg extends XenonConfig = XenonConfig> {
  /** TanStack Start `server.handlers` map for `src/routes/api/xenon/$.ts`. */
  api: ServerHandlers;
  /** TanStack Start `server.handlers` map for `src/routes/admin/$.ts`. */
  admin: ServerHandlers;
  /** Shared typed Local API instance backed by the same database/storage as `api` and `admin`. */
  xenon: XenonInstance<Cfg>;
}

function toServerHandlers(handler: XenonHttpHandler): ServerHandlers {
  const dispatch: TanStackMethodHandler = ({ request }) => handler(request);
  return {
    ANY: dispatch,
    GET: dispatch,
    HEAD: dispatch,
    POST: dispatch,
    PUT: dispatch,
    PATCH: dispatch,
    DELETE: dispatch,
    OPTIONS: dispatch,
  };
}

/**
 * Creates TanStack Start `server.handlers` maps for Xenon's REST/Auth API and mounted Admin SPA,
 * alongside the shared Local API `xenon` instance for server functions and route loaders.
 */
export function createXenonTanStack<Cfg extends XenonConfig>(
  config: Cfg,
  options: CreateXenonTanStackOptions<Cfg> = {},
): XenonTanStackHandlers<Cfg> {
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

  return {
    api: toServerHandlers(apiHandler),
    admin: toServerHandlers(adminHandler),
    xenon,
  };
}
