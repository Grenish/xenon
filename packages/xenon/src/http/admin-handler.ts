import type { XenonConfig } from "../core/types";
import type { XenonInstance } from "../server/types";
import { type AdminAssetBundle, type AdminAssetFile, ASSET_SEGMENT, DATA_ELEMENT_ID, ROOT_ELEMENT_ID } from "../spa/constants";
import { getHttpXenon } from "./admin-action";
import { type AdminRouteData, loadAdminData } from "./admin-loader";
import { matchesIfNoneMatch, PRIVATE_NO_STORE } from "./cache";
import { extractRouteSegments } from "./handler";

export type { AdminAssetBundle, AdminAssetFile };

export interface CreateAdminHandlerOptions<Cfg extends XenonConfig = XenonConfig> {
  /** Reuse a specific Local API instance (e.g. a test instance). */
  xenon?: XenonInstance<Cfg>;
  /**
   * URL pathname prefix stripped before routing. Defaults to `config.admin.path` (typically `"/admin"`).
   * Pass `""` when the host framework strips the mount prefix beforehand.
   */
  basePath?: string;
  /** Public URL of the Xenon HTTP handler (`createHandler`). Defaults to `config.api.path`. */
  apiPath?: string;
  /** Document `<title>`. Default: `config.admin.title`, else `"Xenon"`. */
  title?: string;
  /**
   * URL of your own admin script (#27), built from an entry that calls `mountAdmin({ components })`
   * from `xenon-cms/admin-app`. Served instead of the prebuilt script; must be same-origin under the
   * default Content-Security-Policy. The prebuilt stylesheet is still used.
   */
  clientScript?: string;
  /**
   * `Content-Security-Policy` header for the HTML shell. `false` sends none. The default allows only same-origin
   * scripts (no inline script runs), and images, uploads and preview frames over http(s).
   */
  contentSecurityPolicy?: string | false;
  /** @internal Override the prebuilt asset bundle (tests). */
  assets?: AdminAssetBundle | (() => Promise<AdminAssetBundle>);
}

export const DEFAULT_ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' https: http:",
  "frame-src 'self' https: http:",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const IMMUTABLE = "public, max-age=31536000, immutable";

let defaultBundle: Promise<AdminAssetBundle> | null = null;

/** Loads the generated SPA bundle once, on the first admin request (API-only deployments never load it). */
function loadDefaultBundle(): Promise<AdminAssetBundle> {
  defaultBundle ??= import("xenon-cms/admin-assets").then(
    (mod) => mod.default as AdminAssetBundle,
    (error: unknown) => {
      defaultBundle = null;
      throw error;
    },
  );
  return defaultBundle;
}

const JSON_ESCAPES: Record<string, string> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

/** JSON that is safe inside a `<script type="application/json">` element. */
export function serializeForScript(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => JSON_ESCAPES[ch]!);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function normalizePrefix(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function renderShell(options: { title: string; icon?: string; clientScript?: string; assetBase: string; bundle: AdminAssetBundle; apiPath: string; data: AdminRouteData }): string {
  const { title, icon, clientScript, assetBase, bundle, apiPath, data } = options;
  const script = clientScript ?? `${assetBase}/${bundle.script}`;
  const theme = data.kind !== "redirect" && data.shell ? data.shell.theme : "system";
  return `<!doctype html>
<html lang="en" data-xenon-theme="${escapeHtml(theme)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="same-origin">
<title>${escapeHtml(title)}</title>${icon ? `\n<link rel="icon" href="${escapeHtml(icon)}">` : ""}
<link rel="stylesheet" href="${escapeHtml(`${assetBase}/${bundle.style}`)}">
<script type="module" src="${escapeHtml(script)}"></script>
</head>
<body>
<div id="${ROOT_ELEMENT_ID}"></div>
<script type="application/json" id="${DATA_ELEMENT_ID}">${serializeForScript({ apiPath, data })}</script>
</body>
</html>
`;
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface LoadedAsset {
  body: Uint8Array<ArrayBuffer>;
  gzip?: Promise<Uint8Array<ArrayBuffer> | null>;
}

// Decoded bodies, keyed by the asset file object (content-hashed, so never stale).
const loadedAssets = new WeakMap<AdminAssetFile, Promise<LoadedAsset>>();

function loadAsset(file: AdminAssetFile): Promise<LoadedAsset> {
  let pending = loadedAssets.get(file);
  if (!pending) {
    pending = file.load().then((raw) => ({
      body: file.encoding === "base64" ? decodeBase64(raw) : new TextEncoder().encode(raw),
    }));
    pending.catch(() => loadedAssets.delete(file));
    loadedAssets.set(file, pending);
  }
  return pending;
}

const COMPRESSIBLE = /^(text\/|application\/(javascript|json))/;

async function gzip(body: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([body]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function acceptsGzip(request: Request): boolean {
  return /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "");
}

async function assetResponse(request: Request, file: AdminAssetFile): Promise<Response> {
  const compressible = COMPRESSIBLE.test(file.type);
  const headers = new Headers({
    "content-type": file.type,
    "cache-control": IMMUTABLE,
    etag: file.etag,
    "x-content-type-options": "nosniff",
  });
  if (compressible) headers.set("vary", "Accept-Encoding");
  // HEAD and revalidation are answered from the manifest without loading the body.
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), file.etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    headers.set("content-length", String(file.size));
    return new Response(null, { status: 200, headers });
  }
  const asset = await loadAsset(file);
  let body = asset.body;
  if (compressible && acceptsGzip(request)) {
    asset.gzip ??= gzip(asset.body);
    const compressed = await asset.gzip;
    if (compressed) {
      body = compressed;
      headers.set("content-encoding", "gzip");
    }
  }
  headers.set("content-length", String(body.byteLength));
  // `encodeBody: "manual"` tells Cloudflare Workers the body is already encoded; without it workerd gzips it again.
  // Other runtimes ignore the field.
  const init: ResponseInit & { encodeBody?: "manual" | "automatic" } = { status: 200, headers };
  if (headers.has("content-encoding")) init.encodeBody = "manual";
  return new Response(body, init);
}

function plain(status: number, message: string, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("content-type", "text/plain; charset=utf-8");
  headers.set("cache-control", PRIVATE_NO_STORE);
  return new Response(message, { status, headers });
}

export type XenonAdminHandler = (request: Request) => Promise<Response>;

/**
 * Serves the full Xenon Admin UI as a prebuilt single-page app from any Web-standard host (Hono, Bun, Deno,
 * Cloudflare Workers, SvelteKit, Nuxt, Express, Astro, …). The host needs no React.
 *
 * - `GET {admin}/_xenon/{file}` → content-hashed SPA assets (immutable caching).
 * - `GET {admin}/**` → HTML shell with the route payload inlined (same `loadAdminData` as `GET {api}/_admin/data`).
 *
 * The SPA talks to `createHandler` (mounted at `apiPath`) for data and actions.
 */
export function createAdminHandler<Cfg extends XenonConfig>(
  config: Cfg,
  options: CreateAdminHandlerOptions<Cfg> = {},
): XenonAdminHandler {
  const xenon = (options.xenon ?? getHttpXenon(config)) as XenonInstance;
  const basePath = options.basePath ?? config.admin.path;
  const publicBase = normalizePrefix(config.admin.path);
  const apiPath = normalizePrefix(options.apiPath ?? config.api.path);
  const title = options.title ?? config.admin.title ?? "Xenon";
  const csp = options.contentSecurityPolicy ?? DEFAULT_ADMIN_CSP;
  const assets = options.assets;
  const getBundle = (): Promise<AdminAssetBundle> =>
    typeof assets === "function" ? assets() : assets ? Promise.resolve(assets) : loadDefaultBundle();

  return async function handleAdmin(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return plain(405, "Method not allowed.", { allow: "GET, HEAD" });
    }
    const url = new URL(request.url);
    let segments: string[] | null;
    try {
      segments = extractRouteSegments(url.pathname, basePath);
    } catch {
      return plain(400, "Malformed URL.");
    }
    if (segments === null) return plain(404, "Not found.");

    if (segments[0] === ASSET_SEGMENT) {
      const bundle = await getBundle();
      const name = segments.length === 2 ? segments[1]! : "";
      if (!Object.hasOwn(bundle.files, name)) return plain(404, "Not found.");
      return await assetResponse(request, bundle.files[name]!);
    }
    if (segments.some((s) => s === "." || s === "..")) return plain(404, "Not found.");

    const data = await loadAdminData({ config, xenon, segments, query: url.searchParams, headers: request.headers, apiPath });

    const headers = new Headers({
      "cache-control": PRIVATE_NO_STORE,
      vary: "Cookie",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
    });
    if (csp) headers.set("content-security-policy", csp);

    if (data.kind === "redirect") {
      headers.set("location", data.to);
      return new Response(null, { status: data.status, headers });
    }
    headers.set("content-type", "text/html; charset=utf-8");
    const status = data.kind === "not-found" ? 404 : 200;
    if (request.method === "HEAD") return new Response(null, { status, headers });
    const bundle = await getBundle();
    const html = renderShell({ title, icon: config.admin.icon, clientScript: options.clientScript, assetBase: `${publicBase}/${ASSET_SEGMENT}`, bundle, apiPath, data });
    return new Response(html, { status, headers });
  };
}
