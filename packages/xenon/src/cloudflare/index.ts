/**
 * `xenon-cms/cloudflare` — Cloudflare Workers adapter.
 *
 * Workers forbid reusing a socket across requests, so a long-lived Postgres pool can't be shared between them.
 * `createXenonWorker` keeps one Xenon instance per isolate (config, auth, schema setup run once) but sends every
 * query through a Drizzle client created for the current request (e.g. via Hyperdrive), closed when it ends.
 *
 * ```ts
 * import { drizzle } from "drizzle-orm/postgres-js";
 * import postgres from "postgres";
 * import { createXenonWorker } from "xenon-cms/cloudflare";
 * import config from "./xenon.config"; // no `db` needed
 *
 * const xenon = createXenonWorker(config, {
 *   database: (env: Env) => drizzle(postgres(env.HYPERDRIVE.connectionString, { max: 1 })),
 * });
 * export default { fetch: xenon.fetch };
 * ```
 *
 * Requires the `nodejs_compat` compatibility flag.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { drizzleAdapter } from "../adapters/postgres/drizzle";
import type { XenonConfig } from "../core/types";
import { createAdminHandler, type CreateAdminHandlerOptions } from "../http/admin-handler";
import { createHandler, extractRouteSegments } from "../http/handler";
import type { XenonInstance } from "../server/types";
import { createXenon } from "../server/xenon";

// biome-ignore lint/suspicious/noExplicitAny: any Drizzle Postgres driver
type AnyPgDatabase = PgDatabase<any, any, any>;

/** The subset of the Workers `ExecutionContext` Xenon uses. */
export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** A per-request database: a Drizzle Postgres client, or one with an explicit `close`. */
export type WorkerDatabase = AnyPgDatabase | { db: AnyPgDatabase; close?: () => Promise<void> };

export interface CreateXenonWorkerOptions<Env> {
  /**
   * Creates the Drizzle Postgres client for one request (e.g. `drizzle(postgres(env.HYPERDRIVE.connectionString))`).
   * Called at most once per request, lazily, and closed after the response via `ctx.waitUntil`.
   * When omitted, `config.db` is used as-is (only safe for adapters that hold no sockets, e.g. `xenon-cms/memory`).
   */
  database?: (env: Env, ctx: WorkerExecutionContext | undefined) => WorkerDatabase;
  /** Public URL of the API. Defaults to `config.api.path`. */
  apiPath?: string;
  /** Public URL of the admin. Defaults to `config.admin.path`. */
  adminPath?: string;
  /** `Cache-Control` for public, unrestricted, non-draft API reads. */
  cacheControl?: string;
  /** Admin `<title>`. */
  title?: CreateAdminHandlerOptions["title"];
  /** Admin `Content-Security-Policy` override (`false` disables it). */
  contentSecurityPolicy?: CreateAdminHandlerOptions["contentSecurityPolicy"];
}

export interface XenonWorker<Cfg extends XenonConfig, Env> {
  /** Worker `fetch` handler: serves the API and the admin, 404 for anything else. */
  fetch: (request: Request, env: Env, ctx?: WorkerExecutionContext) => Promise<Response>;
  /** Like `fetch`, but resolves `null` for URLs outside the API and admin (to compose with your own routes). */
  handle: (request: Request, env: Env, ctx?: WorkerExecutionContext) => Promise<Response | null>;
  /** Runs Local API code (your own pages and endpoints) inside a request's database scope. */
  run: <T>(env: Env, ctx: WorkerExecutionContext | undefined, fn: (xenon: XenonInstance<Cfg>) => Promise<T>) => Promise<T>;
}

interface Scope {
  open: () => AnyPgDatabase;
  db?: AnyPgDatabase;
  close?: () => Promise<void>;
}

function toClose(db: AnyPgDatabase): (() => Promise<void>) | undefined {
  const client = (db as { $client?: { end?: () => Promise<void> } }).$client;
  return typeof client?.end === "function" ? () => client.end!() : undefined;
}

/**
 * A Drizzle database stand-in that forwards every access to the current request's client. Xenon's adapter (and
 * BetterAuth's) hold this one object for the isolate's lifetime; the real connection changes per request.
 */
function requestScopedDb(storage: AsyncLocalStorage<Scope>): AnyPgDatabase {
  const current = (): AnyPgDatabase => {
    const scope = storage.getStore();
    if (!scope) {
      throw new Error("[xenon] Database used outside a request. Use `xenonWorker.run(env, ctx, fn)` for your own code.");
    }
    if (!scope.db) {
      scope.db = scope.open();
    }
    return scope.db;
  };
  return new Proxy({} as AnyPgDatabase, {
    get(_target, prop) {
      const db = current();
      const value = Reflect.get(db, prop, db) as unknown;
      // Bind methods to the real client (Drizzle relies on `this`), but leave `constructor` intact for `is()` checks.
      return typeof value === "function" && prop !== "constructor" ? (value as (...a: unknown[]) => unknown).bind(db) : value;
    },
    has: (_target, prop) => Reflect.has(current(), prop),
    getPrototypeOf: () => Object.getPrototypeOf(current()),
  });
}

/** Cloudflare Workers entry point for Xenon: API + mounted admin, with a database client per request. */
export function createXenonWorker<Cfg extends XenonConfig, Env = unknown>(
  config: Cfg,
  options: CreateXenonWorkerOptions<Env> = {},
): XenonWorker<Cfg, Env> {
  const storage = new AsyncLocalStorage<Scope>();
  const factory = options.database;
  const effective = (factory ? { ...config, db: drizzleAdapter({ db: requestScopedDb(storage) }) } : config) as Cfg;
  if (!effective.db) throw new Error("[xenon] createXenonWorker needs `options.database` or `config.db`.");

  const xenon = createXenon(effective);
  const apiPath = options.apiPath ?? config.api.path;
  const adminPath = options.adminPath ?? config.admin.path;
  const api = createHandler(effective, { xenon, basePath: apiPath, cacheControl: options.cacheControl });
  const admin = createAdminHandler(effective, {
    xenon,
    basePath: adminPath,
    apiPath,
    title: options.title,
    contentSecurityPolicy: options.contentSecurityPolicy,
  });

  async function run<T>(env: Env, ctx: WorkerExecutionContext | undefined, fn: (x: XenonInstance<Cfg>) => Promise<T>): Promise<T> {
    if (!factory) return fn(xenon);
    const scope: Scope = {
      open: () => {
        const made = factory(env, ctx);
        const wrapped = typeof (made as { select?: unknown }).select !== "function";
        const db = wrapped ? (made as { db: AnyPgDatabase }).db : (made as AnyPgDatabase);
        scope.close = wrapped ? (made as { close?: () => Promise<void> }).close : toClose(db);
        return db;
      },
    };
    try {
      return await storage.run(scope, () => fn(xenon));
    } finally {
      const closing = scope.close?.().catch(() => {});
      if (closing) {
        if (ctx) ctx.waitUntil(closing);
        else await closing;
      }
    }
  }

  async function handle(request: Request, env: Env, ctx?: WorkerExecutionContext): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    let target: ((r: Request) => Promise<Response>) | null = null;
    try {
      if (extractRouteSegments(pathname, apiPath) !== null) target = api;
      else if (extractRouteSegments(pathname, adminPath) !== null) target = admin;
    } catch {
      target = api; // malformed encoding: let the API handler answer 400
    }
    if (!target) return null;
    const handler = target;
    return run(env, ctx, () => handler(request));
  }

  return {
    handle,
    run,
    fetch: async (request, env, ctx) => (await handle(request, env, ctx)) ?? new Response("Not found", { status: 404 }),
  };
}
