/**
 * Typed, isomorphic HTTP client (`createXenonClient<typeof config>()`) for external frontends,
 * mobile apps, edge workers, and scripts (#28).
 * Zero Node, React, or Next.js dependencies — runs on any runtime with Web Fetch.
 */
import type { PaginatedResult, Where } from "../adapters/types";
import { XenonError, type XenonErrorCode } from "../core/errors";
import type {
  GlobalBySlug,
  GlobalSlug,
  InferGlobalDraftInput,
  InferGlobalType,
  InferGlobalUpdateInput,
  InferQueryGlobalType,
  PopulateGlobalInput,
  SelectGlobalInput,
} from "../core/global";
import type {
  CollectionBySlug,
  CollectionSlug,
  InferCollectionType,
  InferCreateInput,
  InferDraftInput,
  InferQueryCollectionType,
  InferUpdateInput,
  PopulateInput,
  RuntimePopulate,
  RuntimeSelect,
  SelectInput,
  XenonConfig,
} from "../core/types";
import type { OpenApiDocument } from "../openapi";

export type ClientHeadersInit = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

export interface XenonClientOptions {
  /** Base URL of the Xenon REST API (e.g. `"https://cms.example.com/api/xenon"` or `"/api/xenon"`). */
  baseURL: string;
  /** Optional Xenon API key sent as `Authorization: Bearer <apiKey>`. */
  apiKey?: string;
  /** Default headers (or async factory) merged into every request. */
  headers?: ClientHeadersInit;
  /** Custom `fetch` implementation (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch;
  /** Default `RequestCredentials` (e.g. `"include"` or `"same-origin"` for cookie auth). */
  credentials?: RequestCredentials;
}

export interface ClientRequestOptions {
  /** Additional per-request headers (override client defaults). */
  headers?: HeadersInit;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  /** Extra `RequestInit` properties passed through to `fetch` (e.g. Next.js `next: { revalidate }`). */
  fetchOptions?: Omit<RequestInit, "method" | "headers" | "body" | "signal" | "credentials">;
  /**
   * Content language (#26, with `localization` configured): reads return that language, writes go to
   * it. `"all"` reads and writes whole locale maps. Default: the default locale.
   */
  locale?: string;
  /** Reads: a locale whose fallback chain to use, or `false` for no fallback (missing translations read as null). */
  fallbackLocale?: string | false;
}

export interface ClientReadQueryParams {
  draft?: boolean;
  select?: RuntimeSelect;
  populate?: RuntimePopulate;
  locale?: string;
  fallbackLocale?: string | false;
}

/**
 * Serializes shared read query parameters (`draft`, `select`, `populate`) onto `URLSearchParams`.
 * Kept as a single function so localization (#26) can append `locale` and `fallbackLocale` in one place.
 */
export function appendReadParams(params: URLSearchParams, options: ClientReadQueryParams): void {
  if (options.draft === true) params.set("draft", "true");
  if (options.select !== undefined) params.set("select", JSON.stringify(options.select));
  if (options.populate !== undefined) params.set("populate", JSON.stringify(options.populate));
  appendLocaleParams(params, options);
}

/** `locale` / `fallbackLocale` (#26). Added to every request that carries them. */
export function appendLocaleParams(params: URLSearchParams, options: { locale?: string; fallbackLocale?: string | false }): void {
  if (options.locale !== undefined) params.set("locale", options.locale);
  if (options.fallbackLocale !== undefined) params.set("fallbackLocale", String(options.fallbackLocale));
}

export type ClientUploadFile =
  | File
  | {
      data: Blob | Uint8Array | ArrayBuffer;
      name: string;
      type?: string;
    };

export interface ClientMediaReference {
  kind: "collection" | "global";
  collection: string;
  collectionLabel: string;
  id: string;
  title: string;
  status: "draft" | "published";
  fields: string[];
}

export interface ClientMediaReferencesResult {
  collection: string;
  id: string;
  total: number;
  references: ClientMediaReference[];
}

export interface ClientPresignedUpload {
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  key: string;
  token: string;
  expiresAt: string;
}

export interface ClientFindOptions<
  Cfg extends XenonConfig,
  S extends CollectionSlug<Cfg>,
  Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
  Pop extends PopulateInput<Cfg, S> | undefined = undefined,
> extends ClientRequestOptions {
  collection: S;
  where?: Where;
  search?: string;
  sort?: string;
  limit?: number;
  page?: number;
  draft?: boolean;
  trash?: boolean;
  select?: Sel;
  populate?: Pop;
}

export interface ClientFindByIdOptions<
  Cfg extends XenonConfig,
  S extends CollectionSlug<Cfg>,
  Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
  Pop extends PopulateInput<Cfg, S> | undefined = undefined,
> extends ClientRequestOptions {
  collection: S;
  id: string;
  draft?: boolean;
  select?: Sel;
  populate?: Pop;
}

export interface ClientFindBySlugOptions<
  Cfg extends XenonConfig,
  S extends CollectionSlug<Cfg>,
  Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
  Pop extends PopulateInput<Cfg, S> | undefined = undefined,
> extends ClientRequestOptions {
  collection: S;
  slug: string;
  draft?: boolean;
  select?: Sel;
  populate?: Pop;
}

export type ClientCreateOptions<
  Cfg extends XenonConfig,
  S extends CollectionSlug<Cfg>,
> = ClientRequestOptions &
  (
    | {
        collection: S;
        draft?: false;
        data: InferCreateInput<CollectionBySlug<Cfg, S>>;
        slug?: string | null;
        file?: ClientUploadFile;
      }
    | {
        collection: S;
        draft: true;
        data: InferDraftInput<CollectionBySlug<Cfg, S>>;
        slug?: string | null;
        file?: ClientUploadFile;
      }
  );

export type ClientUpdateOptions<
  Cfg extends XenonConfig,
  S extends CollectionSlug<Cfg>,
> = ClientRequestOptions &
  (
    | {
        collection: S;
        id: string;
        draft?: false;
        data: InferUpdateInput<CollectionBySlug<Cfg, S>>;
        slug?: string | null;
        file?: ClientUploadFile;
        expectedUpdatedAt?: string;
      }
    | {
        collection: S;
        id: string;
        draft: true;
        data: InferDraftInput<CollectionBySlug<Cfg, S>>;
        slug?: string | null;
        file?: ClientUploadFile;
        expectedUpdatedAt?: string;
      }
  );

export interface ClientDeleteOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  id: string;
  /** Permanently purge a soft-deleted document instead of moving to the trash. */
  permanent?: boolean;
}

export interface ClientIdActionOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  id: string;
}

export interface ClientDuplicateOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  id: string;
  data?: InferUpdateInput<CollectionBySlug<Cfg, S>>;
}

export interface ClientMediaReferencesOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  id: string;
  limit?: number;
}

export interface ClientPresignUploadOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  filename: string;
  size: number;
  mimeType?: string;
  id?: string;
  expiresIn?: number;
  expectedUpdatedAt?: string;
}

export interface ClientCompleteUploadOptions<Cfg extends XenonConfig, S extends CollectionSlug<Cfg>> extends ClientRequestOptions {
  collection: S;
  token: string;
  key?: string;
  id?: string;
  data?: InferCreateInput<CollectionBySlug<Cfg, S>> | InferUpdateInput<CollectionBySlug<Cfg, S>>;
  expectedUpdatedAt?: string;
}

export interface ClientGlobalGetOptions<
  Cfg extends XenonConfig,
  S extends GlobalSlug<Cfg>,
  Sel extends SelectGlobalInput<GlobalBySlug<Cfg, S>> | undefined = undefined,
  Pop extends PopulateGlobalInput<Cfg, GlobalBySlug<Cfg, S>> | undefined = undefined,
> extends ClientRequestOptions {
  slug: S;
  draft?: boolean;
  select?: Sel;
  populate?: Pop;
}

export type ClientGlobalUpdateOptions<
  Cfg extends XenonConfig,
  S extends GlobalSlug<Cfg>,
> = ClientRequestOptions &
  (
    | {
        slug: S;
        draft?: false;
        data: InferGlobalUpdateInput<GlobalBySlug<Cfg, S>>;
        expectedUpdatedAt?: string;
      }
    | {
        slug: S;
        draft: true;
        data: InferGlobalDraftInput<GlobalBySlug<Cfg, S>>;
        expectedUpdatedAt?: string;
      }
  );

export interface ClientGlobalUnpublishOptions<Cfg extends XenonConfig, S extends GlobalSlug<Cfg>> extends ClientRequestOptions {
  slug: S;
}

export interface XenonClient<Cfg extends XenonConfig = XenonConfig> {
  find<
    S extends CollectionSlug<Cfg>,
    const Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
    const Pop extends PopulateInput<Cfg, S> | undefined = undefined,
  >(
    options: ClientFindOptions<Cfg, S, Sel, Pop>,
  ): Promise<PaginatedResult<InferQueryCollectionType<Cfg, CollectionBySlug<Cfg, S>, Sel, Pop>>>;

  findById<
    S extends CollectionSlug<Cfg>,
    const Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
    const Pop extends PopulateInput<Cfg, S> | undefined = undefined,
  >(
    options: ClientFindByIdOptions<Cfg, S, Sel, Pop>,
  ): Promise<InferQueryCollectionType<Cfg, CollectionBySlug<Cfg, S>, Sel, Pop> | null>;

  findBySlug<
    S extends CollectionSlug<Cfg>,
    const Sel extends SelectInput<CollectionBySlug<Cfg, S>> | undefined = undefined,
    const Pop extends PopulateInput<Cfg, S> | undefined = undefined,
  >(
    options: ClientFindBySlugOptions<Cfg, S, Sel, Pop>,
  ): Promise<InferQueryCollectionType<Cfg, CollectionBySlug<Cfg, S>, Sel, Pop> | null>;

  create<S extends CollectionSlug<Cfg>>(
    options: ClientCreateOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  update<S extends CollectionSlug<Cfg>>(
    options: ClientUpdateOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  delete<S extends CollectionSlug<Cfg>>(options: ClientDeleteOptions<Cfg, S>): Promise<{ id: string }>;

  unpublish<S extends CollectionSlug<Cfg>>(
    options: ClientIdActionOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  restore<S extends CollectionSlug<Cfg>>(
    options: ClientIdActionOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  duplicate<S extends CollectionSlug<Cfg>>(
    options: ClientDuplicateOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  mediaReferences<S extends CollectionSlug<Cfg>>(
    options: ClientMediaReferencesOptions<Cfg, S>,
  ): Promise<ClientMediaReferencesResult>;

  presignUpload<S extends CollectionSlug<Cfg>>(
    options: ClientPresignUploadOptions<Cfg, S>,
  ): Promise<ClientPresignedUpload>;

  completeUpload<S extends CollectionSlug<Cfg>>(
    options: ClientCompleteUploadOptions<Cfg, S>,
  ): Promise<InferCollectionType<CollectionBySlug<Cfg, S>>>;

  getGlobal<
    S extends GlobalSlug<Cfg>,
    const Sel extends SelectGlobalInput<GlobalBySlug<Cfg, S>> | undefined = undefined,
    const Pop extends PopulateGlobalInput<Cfg, GlobalBySlug<Cfg, S>> | undefined = undefined,
  >(
    options: ClientGlobalGetOptions<Cfg, S, Sel, Pop>,
  ): Promise<InferQueryGlobalType<Cfg, GlobalBySlug<Cfg, S>, Sel, Pop> | null>;

  updateGlobal<S extends GlobalSlug<Cfg>>(
    options: ClientGlobalUpdateOptions<Cfg, S>,
  ): Promise<InferGlobalType<GlobalBySlug<Cfg, S>>>;

  unpublishGlobal<S extends GlobalSlug<Cfg>>(
    options: ClientGlobalUnpublishOptions<Cfg, S>,
  ): Promise<InferGlobalType<GlobalBySlug<Cfg, S>>>;

  /** Fetches the OpenAPI 3.1.0 specification from `{baseURL}/_openapi.json`. */
  openApi(options?: ClientRequestOptions): Promise<OpenApiDocument>;
}

function statusToErrorCode(status: number, hasFieldIssues: boolean): XenonErrorCode | null {
  switch (status) {
    case 400:
      return hasFieldIssues ? "VALIDATION" : "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 415:
      return "UNSUPPORTED_MEDIA_TYPE";
    case 501:
      return "NOT_IMPLEMENTED";
    default:
      return status >= 500 ? null : "BAD_REQUEST";
  }
}

async function parseError(res: Response): Promise<Error> {
  const json = (await res.json().catch(() => null)) as {
    errors?: { message?: string; path?: (string | number)[] }[];
  } | null;
  const errors = Array.isArray(json?.errors) ? json.errors : [];
  const issues = errors
    .filter((e): e is { message: string; path: (string | number)[] } => typeof e?.message === "string" && Array.isArray(e?.path))
    .map((e) => ({ path: e.path, message: e.message }));
  const message =
    (typeof errors[0]?.message === "string" && errors[0].message) ||
    res.statusText ||
    `Request failed with status ${res.status}.`;
  const code = statusToErrorCode(res.status, issues.length > 0);
  if (!code) return new Error(message);
  return new XenonError(code, message, issues.length ? issues : undefined);
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

function toUploadFormData(data: Record<string, unknown>, file: ClientUploadFile): FormData {
  const form = new FormData();
  form.set("data", JSON.stringify(data));
  if (typeof File !== "undefined" && file instanceof File) {
    form.set("file", file, file.name);
  } else {
    const f = file as { data: Blob | Uint8Array | ArrayBuffer; name: string; type?: string };
    let blob: Blob;
    if (f.data instanceof Blob) {
      blob = f.data;
    } else if (f.data instanceof Uint8Array) {
      const copy = new Uint8Array(f.data.byteLength);
      copy.set(f.data);
      blob = new Blob([copy.buffer], { type: f.type ?? "application/octet-stream" });
    } else {
      blob = new Blob([f.data], { type: f.type ?? "application/octet-stream" });
    }
    form.set("file", blob, f.name);
  }
  return form;
}

/**
 * Creates a typed, framework-agnostic HTTP client for a XenonCMS REST API.
 * Pass your config type (`createXenonClient<typeof config>({ baseURL })`) for end-to-end typed
 * collection, global, `select`, and `populate` inference across mobile apps, workers, and external frontends.
 */
export function createXenonClient<Cfg extends XenonConfig = XenonConfig>(
  options: XenonClientOptions,
): XenonClient<Cfg> {
  const baseURL = options.baseURL.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;

  async function buildHeaders(extra?: HeadersInit, isJson?: boolean): Promise<Headers> {
    const headers = new Headers();
    if (options.apiKey) headers.set("authorization", `Bearer ${options.apiKey}`);
    if (options.headers) {
      const resolved = typeof options.headers === "function" ? await options.headers() : options.headers;
      new Headers(resolved).forEach((v, k) => headers.set(k, v));
    }
    if (extra) {
      new Headers(extra).forEach((v, k) => headers.set(k, v));
    }
    if (isJson && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return headers;
  }

  async function request<T>(
    method: string,
    path: string,
    opts: {
      params?: URLSearchParams;
      json?: unknown;
      formData?: FormData;
      expectedUpdatedAt?: string;
      allowNotFound?: boolean;
      req?: ClientRequestOptions;
    } = {},
  ): Promise<T> {
    const params = new URLSearchParams(opts.params);
    // Writes (and anything else) carry the content language too; reads already added it.
    if (opts.req) appendLocaleParams(params, opts.req);
    const qs = params.toString();
    const url = `${baseURL}${path}${qs ? `?${qs}` : ""}`;
    const headers = await buildHeaders(opts.req?.headers, opts.json !== undefined);
    if (opts.expectedUpdatedAt) headers.set("if-match", `"${opts.expectedUpdatedAt}"`);

    const init: RequestInit = {
      ...(opts.req?.fetchOptions ?? {}),
      method,
      headers,
      ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
      ...(opts.formData !== undefined ? { body: opts.formData } : {}),
      ...(opts.req?.signal ? { signal: opts.req.signal } : {}),
      ...((opts.req?.credentials ?? options.credentials) ? { credentials: opts.req?.credentials ?? options.credentials } : {}),
    };

    const res = await fetchImpl(url, init);
    if (opts.allowNotFound && res.status === 404) {
      return null as T;
    }
    if (!res.ok) {
      throw await parseError(res);
    }
    return (await res.json()) as T;
  }

  return {
    async find(opts) {
      const params = new URLSearchParams();
      if (opts.where !== undefined) params.set("where", JSON.stringify(opts.where));
      if (opts.search !== undefined && opts.search.trim()) params.set("search", opts.search);
      if (opts.sort !== undefined) params.set("sort", opts.sort);
      if (opts.limit !== undefined) params.set("limit", String(opts.limit));
      if (opts.page !== undefined) params.set("page", String(opts.page));
      if (opts.trash === true) params.set("trash", "true");
      appendReadParams(params, {
        draft: opts.draft,
        select: opts.select as RuntimeSelect | undefined,
        populate: opts.populate as RuntimePopulate | undefined,
      });
      return await request("GET", `/${encodeSegment(opts.collection)}`, { params, req: opts });
    },

    async findById(opts) {
      const params = new URLSearchParams();
      appendReadParams(params, {
        draft: opts.draft,
        select: opts.select as RuntimeSelect | undefined,
        populate: opts.populate as RuntimePopulate | undefined,
      });
      return await request("GET", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}`, {
        params,
        allowNotFound: true,
        req: opts,
      });
    },

    async findBySlug(opts) {
      const params = new URLSearchParams();
      params.set("where", JSON.stringify({ slug: { equals: opts.slug } }));
      params.set("limit", "1");
      appendReadParams(params, {
        draft: opts.draft,
        select: opts.select as RuntimeSelect | undefined,
        populate: opts.populate as RuntimePopulate | undefined,
      });
      const res = await request<PaginatedResult<any>>("GET", `/${encodeSegment(opts.collection)}`, {
        params,
        req: opts,
      });
      return (res.docs[0] ?? null) as any;
    },

    async create(opts) {
      const params = new URLSearchParams();
      if (opts.draft === true) params.set("draft", "true");
      const payload: Record<string, unknown> = { ...(opts.data as Record<string, unknown>) };
      if (opts.slug !== undefined) payload.slug = opts.slug;
      return await request("POST", `/${encodeSegment(opts.collection)}`, {
        params,
        ...(opts.file ? { formData: toUploadFormData(payload, opts.file) } : { json: payload }),
        req: opts,
      });
    },

    async update(opts) {
      const params = new URLSearchParams();
      if (opts.draft === true) params.set("draft", "true");
      const payload: Record<string, unknown> = { ...(opts.data as Record<string, unknown>) };
      if (opts.slug !== undefined) payload.slug = opts.slug;
      return await request("PATCH", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}`, {
        params,
        ...(opts.file ? { formData: toUploadFormData(payload, opts.file) } : { json: payload }),
        expectedUpdatedAt: opts.expectedUpdatedAt,
        req: opts,
      });
    },

    async delete(opts) {
      const params = new URLSearchParams();
      if (opts.permanent === true) params.set("permanent", "true");
      return await request("DELETE", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}`, {
        params,
        req: opts,
      });
    },

    async unpublish(opts) {
      return await request("POST", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}/unpublish`, {
        req: opts,
      });
    },

    async restore(opts) {
      return await request("POST", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}/restore`, {
        req: opts,
      });
    },

    async duplicate(opts) {
      return await request("POST", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}/duplicate`, {
        ...(opts.data !== undefined ? { json: { data: opts.data } } : {}),
        req: opts,
      });
    },

    async mediaReferences(opts) {
      const params = new URLSearchParams();
      if (opts.limit !== undefined) params.set("limit", String(opts.limit));
      return await request("GET", `/${encodeSegment(opts.collection)}/${encodeSegment(opts.id)}/references`, {
        params,
        req: opts,
      });
    },

    async presignUpload(opts) {
      return await request("POST", `/${encodeSegment(opts.collection)}/_presign`, {
        json: {
          filename: opts.filename,
          size: opts.size,
          ...(opts.mimeType !== undefined ? { mimeType: opts.mimeType } : {}),
          ...(opts.id !== undefined ? { id: opts.id } : {}),
          ...(opts.expiresIn !== undefined ? { expiresIn: opts.expiresIn } : {}),
          ...(opts.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: opts.expectedUpdatedAt } : {}),
        },
        expectedUpdatedAt: opts.expectedUpdatedAt,
        req: opts,
      });
    },

    async completeUpload(opts) {
      return await request("POST", `/${encodeSegment(opts.collection)}/_complete`, {
        json: {
          token: opts.token,
          ...(opts.key !== undefined ? { key: opts.key } : {}),
          ...(opts.id !== undefined ? { id: opts.id } : {}),
          ...(opts.data !== undefined ? { data: opts.data } : {}),
          ...(opts.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: opts.expectedUpdatedAt } : {}),
        },
        expectedUpdatedAt: opts.expectedUpdatedAt,
        req: opts,
      });
    },

    async getGlobal(opts) {
      const params = new URLSearchParams();
      appendReadParams(params, {
        draft: opts.draft,
        select: opts.select as RuntimeSelect | undefined,
        populate: opts.populate as RuntimePopulate | undefined,
      });
      return await request("GET", `/globals/${encodeSegment(opts.slug)}`, {
        params,
        allowNotFound: true,
        req: opts,
      });
    },

    async updateGlobal(opts) {
      const params = new URLSearchParams();
      if (opts.draft === true) params.set("draft", "true");
      return await request("PATCH", `/globals/${encodeSegment(opts.slug)}`, {
        params,
        json: opts.data,
        expectedUpdatedAt: opts.expectedUpdatedAt,
        req: opts,
      });
    },

    async unpublishGlobal(opts) {
      return await request("POST", `/globals/${encodeSegment(opts.slug)}/unpublish`, {
        req: opts,
      });
    },

    async openApi(req) {
      return await request("GET", "/_openapi.json", { req });
    },
  };
}
