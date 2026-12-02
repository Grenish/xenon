/**
 * Local API surface (CONTRACTS §3). The REST handler and the admin UI build on this interface only.
 */
import type { LocaleResult } from "../core/localized-types";
import type { LocaleOptions } from "../core/localization";
import type { PaginatedResult, StoredFile, VersionAuthor, VersionKind, Where } from "../adapters/types";
import type { AuditLogEntry } from "./audit";
import type { MediaReference, MediaReferencesOptions, MediaReferencesResult } from "./media-refs";
import type {
  CreatedWebhook,
  CreateWebhookOptions,
  DeliverWebhooksOptions,
  DeliverWebhooksResult,
  FindAuditLogsOptions,
  FindWebhookDeliveriesOptions,
  PruneAuditLogsOptions,
  PruneWebhookDeliveriesOptions,
  UpdateWebhookOptions,
  WebhookDelivery,
  WebhookEndpoint,
} from "./webhooks";
import type {
  AnyGlobal,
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
  AnyCollection,
  CollectionBySlug,
  HookContext,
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
  ApiKeyScopes,
  XenonConfig,
  XenonRole,
  XenonUser,
} from "../core/types";

export type XenonOperation = "create" | "update" | "delete";

/** A stored API key as the Local API and admin show it (no key or hash). */
export interface ApiKeyInfo {
  id: string;
  name: string;
  /** The key's first characters, e.g. `xe_Ab12Cd`. */
  prefix: string;
  role: XenonRole;
  scopes: ApiKeyScopes | null;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** `active`, `expired` or `revoked`. */
  status: "active" | "expired" | "revoked";
}

export interface CreateApiKeyOptions {
  name: string;
  /** `admin`, `editor` or a role from `auth.roles`. */
  role: XenonRole;
  /** Narrow the key to some collections / globals and operations (default: the role's full access). */
  scopes?: ApiKeyScopes | null;
  /** When the key stops working (default: never). */
  expiresAt?: Date | string | null;
  /** The user creating the key (recorded as `createdBy`). */
  user?: XenonUser | null;
}

export interface XenonChangeEvent {
  collection: string;
  /** Set when the change is to a global singleton (its global slug). */
  global?: string;
  id: string;
  op: XenonOperation | "unpublish";
  /** `true` when the write only touched the draft (`draft: true` save): published content is unchanged. */
  draft?: boolean;
}

export interface CreateXenonOptions {
  /** Called after every successful write (used by `xenon-cms/next` for revalidateTag). */
  onChange?: (event: XenonChangeEvent) => void | Promise<void>;
}

/** Common per-call options. */
export interface CallContext extends LocaleOptions {
  /** Acting user; used when `overrideAccess` is `false`. */
  user?: XenonUser | null;
  /** Skip access control. Default `true` for the Local API, `false` in REST. */
  overrideAccess?: boolean;
  /** Mutable bag shared by every hook of this call (and nested calls made through the hooks' `xenon`). */
  context?: HookContext;
}

type Slug<Cfg> = CollectionSlug<Cfg> & string;
// Narrow via `infer … extends` (an `& AnyCollection` intersection would widen `fields` to an index signature).
type Coll<Cfg, S extends Slug<Cfg>> = CollectionBySlug<Cfg, S> extends infer C extends AnyCollection ? C : never;
export type DocOf<Cfg, S extends Slug<Cfg>> = InferCollectionType<Coll<Cfg, S>>;
export type QueryDocOf<Cfg, S extends Slug<Cfg>, Sel = undefined, Pop = undefined> = InferQueryCollectionType<
  Cfg,
  Coll<Cfg, S>,
  Sel,
  Pop
>;

type SelectArg<Cfg, S extends Slug<Cfg>> = string extends S ? RuntimeSelect : SelectInput<Coll<Cfg, S>>;
type PopulateArg<Cfg, S extends Slug<Cfg>> = string extends S ? RuntimePopulate : PopulateInput<Cfg, S>;

type ContentLocaleArg = string | undefined;
type LocalDoc<Cfg, S extends Slug<Cfg>, L> = LocaleResult<Cfg, Coll<Cfg, S>, DocOf<Cfg, S>, L>;
type LocalGlobal<Cfg, S extends GSlug<Cfg>, L> = LocaleResult<Cfg, Glob<Cfg, S>, GlobalDocOf<Cfg, S>, L>;

type GSlug<Cfg> = GlobalSlug<Cfg> & string;
type Glob<Cfg, S extends GSlug<Cfg>> = GlobalBySlug<Cfg, S> extends infer G extends AnyGlobal ? G : never;
export type GlobalDocOf<Cfg, S extends GSlug<Cfg>> = InferGlobalType<Glob<Cfg, S>>;
export type QueryGlobalDocOf<Cfg, S extends GSlug<Cfg>, Sel = undefined, Pop = undefined> = InferQueryGlobalType<
  Cfg,
  Glob<Cfg, S>,
  Sel,
  Pop
>;

type SelectGlobalArg<Cfg, S extends GSlug<Cfg>> = string extends Glob<Cfg, S>["slug"] ? RuntimeSelect : SelectGlobalInput<Glob<Cfg, S>>;
type PopulateGlobalArg<Cfg, S extends GSlug<Cfg>> = string extends Glob<Cfg, S>["slug"] ? RuntimePopulate : PopulateGlobalInput<Cfg, S>;

export interface GetGlobalOptions<
  Cfg,
  S extends GSlug<Cfg>,
  Sel extends SelectGlobalArg<Cfg, S> | undefined = undefined,
  Pop extends PopulateGlobalArg<Cfg, S> | undefined = undefined,
> extends CallContext {
  slug: S;
  /** Read working copy (`draftData ?? data`) even when not yet published. Default `false`. */
  draft?: boolean;
  /** Inclusion projection over returned global fields (`id` is always preserved). */
  select?: Sel;
  /** Explicit batched population of `relation` / `media` fields (zero N+1). */
  populate?: Pop;
}

export interface UpdateGlobalOptions<Cfg, S extends GSlug<Cfg>, L extends ContentLocaleArg = undefined> extends CallContext {
  locale?: L;
  slug: S;
  data: LocaleResult<Cfg, Glob<Cfg, S>, InferGlobalUpdateInput<Glob<Cfg, S>> | InferGlobalDraftInput<Glob<Cfg, S>>, NoInfer<L>>;
  draft?: boolean;
  /**
   * Optimistic concurrency: the `updatedAt` of the version the caller edited. When the global has
   * been saved since, the update is refused with a `CONFLICT` error instead of overwriting.
   */
  expectedUpdatedAt?: string | Date;
}

export interface UnpublishGlobalOptions<Cfg, S extends GSlug<Cfg>> extends CallContext {
  slug: S;
}

export interface FindOptions<
  Cfg,
  S extends Slug<Cfg>,
  Sel extends SelectArg<Cfg, S> | undefined = undefined,
  Pop extends PopulateArg<Cfg, S> | undefined = undefined,
> extends CallContext {
  collection: S;
  where?: Where;
  /** Full-text search across text fields, rich text bodies, slug, and upload filename (Postgres `tsvector` GIN index; portable fallback in memory). */
  search?: string;
  sort?: string;
  limit?: number;
  page?: number;
  /** Read working copies (`draftData ?? data`) of all documents. Default `false`. */
  draft?: boolean;
  /**
   * List the trash instead (collections with `trash`): only trashed documents, read as working
   * copies (needs draft read access). Default `false`.
   */
  trash?: boolean;
  /** Inclusion projection over returned document fields (`id` is always preserved). */
  select?: Sel;
  /** Explicit batched population of `relation` / `media` fields (zero N+1). */
  populate?: Pop;
}

export interface FindByIdOptions<
  Cfg,
  S extends Slug<Cfg>,
  Sel extends SelectArg<Cfg, S> | undefined = undefined,
  Pop extends PopulateArg<Cfg, S> | undefined = undefined,
> extends CallContext {
  collection: S;
  id: string;
  draft?: boolean;
  /** Also return the document when it is in the trash (otherwise a trashed document reads as `null`). */
  trash?: boolean;
  /** Inclusion projection over returned document fields (`id` is always preserved). */
  select?: Sel;
  /** Explicit batched population of `relation` / `media` fields (zero N+1). */
  populate?: Pop;
}

export interface FindBySlugOptions<
  Cfg,
  S extends Slug<Cfg>,
  Sel extends SelectArg<Cfg, S> | undefined = undefined,
  Pop extends PopulateArg<Cfg, S> | undefined = undefined,
> extends CallContext {
  collection: S;
  slug: string;
  draft?: boolean;
  /** Inclusion projection over returned document fields (`id` is always preserved). */
  select?: Sel;
  /** Explicit batched population of `relation` / `media` fields (zero N+1). */
  populate?: Pop;
}

export interface UploadFile {
  data: Uint8Array | Blob;
  name: string;
  type: string;
}

export interface CreateOptions<Cfg, S extends Slug<Cfg>, L extends ContentLocaleArg = undefined> extends CallContext {
  locale?: L;
  collection: S;
  /** Validated in `draft` mode when `draft: true`, otherwise `create` mode. */
  data: LocaleResult<Cfg, Coll<Cfg, S>, InferCreateInput<Coll<Cfg, S>> | InferDraftInput<Coll<Cfg, S>>, NoInfer<L>>;
  draft?: boolean;
  /** Required for upload collections. */
  file?: UploadFile;
  /**
   * Set the slug by hand: normalized with `slugify`, and refused with `CONFLICT` (issue path `slug`)
   * if another document uses it. A hand-set slug no longer follows `slugFrom`. `null` switches back to
   * the automatic slug. On a published document, a draft save keeps the change pending: the live slug
   * changes when the document is next published.
   */
  slug?: string | null;
}

export interface UpdateOptions<Cfg, S extends Slug<Cfg>, L extends ContentLocaleArg = undefined> extends CallContext {
  locale?: L;
  collection: S;
  id: string;
  data: LocaleResult<Cfg, Coll<Cfg, S>, InferUpdateInput<Coll<Cfg, S>> | InferDraftInput<Coll<Cfg, S>>, NoInfer<L>>;
  draft?: boolean;
  /** Replace the stored file (upload collections). */
  file?: UploadFile;
  /**
   * Set the slug by hand: normalized with `slugify`, and refused with `CONFLICT` (issue path `slug`)
   * if another document uses it. A hand-set slug no longer follows `slugFrom`. `null` switches back to
   * the automatic slug. On a published document, a draft save keeps the change pending: the live slug
   * changes when the document is next published.
   */
  slug?: string | null;
  /**
   * Optimistic concurrency: the `updatedAt` of the version the caller edited. When the document has
   * been saved since, the update is refused with a `CONFLICT` error instead of overwriting.
   */
  expectedUpdatedAt?: string | Date;
  /**
   * A background draft save (admin autosave): with `draft: true`, the write does not create a
   * version (collections with `versions`). Ignored on publishes.
   */
  autosave?: boolean;
}

export interface ByIdOptions<Cfg, S extends Slug<Cfg>> extends CallContext {
  collection: S;
  id: string;
}

export interface DuplicateOptions<Cfg, S extends Slug<Cfg>, L extends ContentLocaleArg = undefined> extends CallContext {
  locale?: L;
  collection: S;
  /** The document to copy. */
  id: string;
  /** Values to change on the copy (e.g. a new title), merged like an `update`. */
  data?: LocaleResult<Cfg, Coll<Cfg, S>, InferUpdateInput<Coll<Cfg, S>>, NoInfer<L>>;
}

/* ------------------------------- Versions (#15) ------------------------------- */

export type { VersionAuthor, VersionKind };

/** One saved version of a document. */
export interface DocumentVersion<Doc = Record<string, unknown>> {
  /** Version id. */
  id: string;
  documentId: string;
  /** `publish`: what went live; `draft`: a manual draft save; `restore`: a restored version. */
  kind: VersionKind;
  /** When the version was saved (ISO). */
  createdAt: string;
  author: VersionAuthor | null;
  /** The document as it was (field values read with current defaults; `updatedAt` = `createdAt`). */
  doc: Doc;
}

export interface FindVersionsOptions<Cfg, S extends Slug<Cfg>> extends CallContext {
  collection: S;
  /** Document id. */
  id: string;
  /** Default 10, max 100. */
  limit?: number;
  page?: number;
}

export interface RestoreVersionOptions<Cfg, S extends Slug<Cfg>> extends CallContext {
  collection: S;
  /** Version id. */
  id: string;
  /**
   * `true` (default when the collection uses drafts): the version becomes the working copy and
   * live content is untouched. `false` publishes it.
   */
  draft?: boolean;
  /** Optimistic concurrency against the document (see `UpdateOptions.expectedUpdatedAt`). */
  expectedUpdatedAt?: string | Date;
}

/* ---------------------------- Scheduling (#16) ---------------------------- */

/** A document's pending schedule (ISO instants, `null` when not scheduled). */
export interface DocumentSchedule {
  /** When the working copy is published. */
  publishAt: string | null;
  /** When the document is unpublished. Published reads hide it from this instant on. */
  unpublishAt: string | null;
}

export interface ScheduleOptions<Cfg, S extends Slug<Cfg>> extends CallContext {
  collection: S;
  id: string;
  /** Omitted: unchanged. `null`: cleared. Needs unpublished changes (a draft, or a published document's pending draft). */
  publishAt?: string | Date | null;
  /** Omitted: unchanged. `null`: cleared. Must be after `publishAt` when both are set. */
  unpublishAt?: string | Date | null;
}

export interface RunScheduledOptions {
  /** Process work due at or before this instant. Default: now. */
  now?: Date;
  /** Maximum documents per run (default 100). */
  limit?: number;
  context?: HookContext;
}

export interface ScheduledRunResult {
  published: { collection: string; id: string }[];
  unpublished: { collection: string; id: string }[];
  /** Publishes that failed (e.g. the draft does not pass validation). Their `publishAt` is cleared. */
  failed: { collection: string; id: string; action: "publish" | "unpublish"; message: string }[];
}

export interface PresignUploadOptions<Cfg, S extends Slug<Cfg>> extends CallContext {
  collection: S;
  /** Original filename (sanitized into the storage key and stored as `filename`). */
  filename: string;
  /** Declared MIME type (e.g. `"image/png"`). Re-verified against bytes on `completeUpload`. */
  mimeType: string;
  /** File size in bytes. */
  size: number;
  /** Optional existing document ID when replacing an upload document's file. */
  id?: string;
  /** Optimistic concurrency guard checked early when replacing an existing document. */
  expectedUpdatedAt?: string | Date;
  /** Presigned URL lifetime in seconds (default 900). */
  expiresIn?: number;
}

export interface PresignUploadOutput {
  /** Storage key that the presigned request writes to. */
  key: string;
  /** Signed upload token to submit to `completeUpload` / `POST /{api}/{collection}/_complete`. */
  token: string;
  /** Direct-to-storage upload target (`PUT` URL, required headers, expiration). */
  upload: {
    url: string;
    method: "PUT" | "POST";
    headers: Record<string, string>;
    expiresAt: string;
  };
  /** Final public URL of the uploaded object. */
  url: string;
}

export interface CompleteUploadOptions<Cfg, S extends Slug<Cfg>, L extends ContentLocaleArg = undefined> extends CallContext {
  locale?: L;
  collection: S;
  /** Signed upload token returned by `presignUpload` / `POST /{api}/{collection}/_presign`. */
  token: string;
  /** Optional explicit storage key check (must match the signed token when provided). */
  key?: string;
  /** Document field values (validated identically to `create` / `update`). */
  data: LocaleResult<Cfg, Coll<Cfg, S>, InferCreateInput<Coll<Cfg, S>> | InferUpdateInput<Coll<Cfg, S>>, NoInfer<L>>;
  /** Document ID when replacing an existing upload document's file (must match the signed token). */
  id?: string;
  /** Optimistic concurrency guard when replacing an existing document. */
  expectedUpdatedAt?: string | Date;
}

/** Minimal BetterAuth surface used by Xenon (avoids leaking BetterAuth's huge generic types). */
export interface XenonAuth {
  handler(request: Request): Promise<Response>;
  /** BetterAuth context (internal adapter etc.). */
  $context: Promise<{ internalAdapter: { countTotalUsers(): Promise<number> } }>;
  api: {
    getSession(args: { headers: Headers }): Promise<{
      user: { id: string; email: string; name?: string | null; role?: string | null };
      session: { id: string; expiresAt: Date };
    } | null>;
  } & Record<string, unknown>;
}

export interface XenonInstance<Cfg extends XenonConfig = XenonConfig> {
  readonly config: Cfg;
  /** Idempotent. Runs the adapter's `init()`; auth is set up lazily on first `getAuth()`. */
  init(): Promise<void>;

  find<
    S extends Slug<Cfg>,
    const Sel extends SelectArg<Cfg, S> | undefined = undefined,
    const Pop extends PopulateArg<Cfg, S> | undefined = undefined,
    const L extends ContentLocaleArg = undefined,
  >(
    options: FindOptions<Cfg, S, Sel, Pop> & { locale?: L },
  ): Promise<PaginatedResult<LocaleResult<Cfg, Coll<Cfg, S>, QueryDocOf<Cfg, S, Sel, Pop>, L>>>;
  findById<
    S extends Slug<Cfg>,
    const Sel extends SelectArg<Cfg, S> | undefined = undefined,
    const Pop extends PopulateArg<Cfg, S> | undefined = undefined,
    const L extends ContentLocaleArg = undefined,
  >(
    options: FindByIdOptions<Cfg, S, Sel, Pop> & { locale?: L },
  ): Promise<LocaleResult<Cfg, Coll<Cfg, S>, QueryDocOf<Cfg, S, Sel, Pop>, L> | null>;
  findBySlug<
    S extends Slug<Cfg>,
    const Sel extends SelectArg<Cfg, S> | undefined = undefined,
    const Pop extends PopulateArg<Cfg, S> | undefined = undefined,
    const L extends ContentLocaleArg = undefined,
  >(
    options: FindBySlugOptions<Cfg, S, Sel, Pop> & { locale?: L },
  ): Promise<LocaleResult<Cfg, Coll<Cfg, S>, QueryDocOf<Cfg, S, Sel, Pop>, L> | null>;
  create<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: CreateOptions<Cfg, S, L>): Promise<LocalDoc<Cfg, S, L>>;
  /** Throws `XenonError("NOT_FOUND")`. */
  update<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: UpdateOptions<Cfg, S, L>): Promise<LocalDoc<Cfg, S, L>>;
  unpublish<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: ByIdOptions<Cfg, S> & { locale?: L }): Promise<LocalDoc<Cfg, S, L>>;
  /**
   * Returns the deleted document. Collections with `trash` move it to the trash instead (it stops
   * appearing in reads and can be restored). Throws `XenonError("NOT_FOUND")`.
   */
  delete<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: ByIdOptions<Cfg, S> & { locale?: L }): Promise<LocalDoc<Cfg, S, L>>;
  /** Brings a document back from the trash (`update` access). Returns its working copy. */
  restore<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: ByIdOptions<Cfg, S> & { locale?: L }): Promise<LocalDoc<Cfg, S, L>>;
  /** Deletes a document for good, from the trash or not (`delete` access), with its file and versions. */
  purge<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: ByIdOptions<Cfg, S> & { locale?: L }): Promise<LocalDoc<Cfg, S, L>>;
  /**
   * Copies a document into a new one (a draft when the collection uses drafts) through `create`.
   * Values of `unique` fields are left out, and the slug is generated afresh. Not for upload collections.
   */
  duplicate<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: DuplicateOptions<Cfg, S, L>): Promise<LocalDoc<Cfg, S, L>>;

  /** A document's versions, newest first (collections with `versions`). Needs draft read access. */
  findVersions<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: FindVersionsOptions<Cfg, S> & { locale?: L }): Promise<PaginatedResult<DocumentVersion<LocalDoc<Cfg, S, L>>>>;
  /** One version by its id, or `null`. */
  findVersionById<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: ByIdOptions<Cfg, S> & { locale?: L }): Promise<DocumentVersion<LocalDoc<Cfg, S, L>> | null>;
  /** Restore a version (by version id) onto its document; runs as an `update` (hooks, access, onChange). */
  restoreVersion<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: RestoreVersionOptions<Cfg, S> & { locale?: L }): Promise<LocalDoc<Cfg, S, L>>;

  /** A document's pending schedule (draft-enabled collections). */
  getSchedule<S extends Slug<Cfg>>(options: ByIdOptions<Cfg, S>): Promise<DocumentSchedule>;
  /** Schedule a publish and/or unpublish. Needs `update` access and an adapter with `findDue`. */
  schedule<S extends Slug<Cfg>>(options: ScheduleOptions<Cfg, S>): Promise<DocumentSchedule>;
  /**
   * Runs due scheduled publishes and unpublishes through `update` / `unpublish` (hooks, versions,
   * `onChange`). Trusted (no access checks). Call it from a cron job, or use `{api}/_cron/publish`.
   */
  runScheduled(options?: RunScheduledOptions): Promise<ScheduledRunResult>;
  /** `true` when the database adapter supports scheduled publishing (`findDue`). */
  readonly supportsScheduling: boolean;

  /** Collection definition by slug, or `undefined`. */
  getCollection(slug: string): AnyCollection | undefined;

  /** Read a singleton global document (`null` when never saved or unpublished and `draft` is false). */
  getGlobal<
    S extends GSlug<Cfg>,
    const Sel extends SelectGlobalArg<Cfg, S> | undefined = undefined,
    const Pop extends PopulateGlobalArg<Cfg, S> | undefined = undefined,
    const L extends ContentLocaleArg = undefined,
  >(
    options: GetGlobalOptions<Cfg, S, Sel, Pop> & { locale?: L },
  ): Promise<LocaleResult<Cfg, Glob<Cfg, S>, QueryGlobalDocOf<Cfg, S, Sel, Pop>, L> | null>;
  /** Create (first write) or update a singleton global document. */
  updateGlobal<S extends GSlug<Cfg>, const L extends ContentLocaleArg = undefined>(options: UpdateGlobalOptions<Cfg, S, L>): Promise<LocalGlobal<Cfg, S, L>>;
  /** Unpublish a singleton global document (requires drafts enabled). */
  unpublishGlobal<S extends GSlug<Cfg>, const L extends ContentLocaleArg = undefined>(options: UnpublishGlobalOptions<Cfg, S> & { locale?: L }): Promise<LocalGlobal<Cfg, S, L>>;

  /** BetterAuth instance; `null` if the config has no `db`. */
  getAuth(): Promise<XenonAuth | null>;
  /** Resolve the acting user from a session cookie or `Authorization: Bearer <apiKey>`. */
  getUser(headers: Headers): Promise<XenonUser | null>;
  /** Handle a BetterAuth request (`{api.path}/auth/*`). 404 when auth is not configured. */
  handleAuthRequest(request: Request): Promise<Response>;

  /** `true` when the database adapter stores API keys (Settings → API keys). */
  readonly supportsApiKeys: boolean;
  /**
   * Creates an API key (#19). Returns the full key once: only its hash is stored. Trusted (no access
   * check): gate callers yourself; the admin and REST allow it to admins signed in with a session.
   */
  createApiKey(options: CreateApiKeyOptions): Promise<{ key: string; apiKey: ApiKeyInfo }>;
  /** Every stored API key, newest first (never the key itself). */
  listApiKeys(): Promise<ApiKeyInfo[]>;
  /** Revokes a key at once (it stays listed, marked revoked). */
  revokeApiKey(id: string): Promise<ApiKeyInfo>;
  /** Deletes a key for good. */
  deleteApiKey(id: string): Promise<void>;
  /** Stream an uploaded file (`{api.path}/_files/{key}`); `null` if missing or unsupported. */
  readFile(key: string): Promise<StoredFile | null>;
  /** `true` when the configured storage adapter supports direct presigned uploads (`createPresignedUpload` + `head` + `readRange`). */
  readonly supportsPresignedUploads: boolean;
  /** Mint a presigned direct-to-storage upload URL and signed completion token for an upload collection. */
  presignUpload<S extends Slug<Cfg>>(options: PresignUploadOptions<Cfg, S>): Promise<PresignUploadOutput>;
  /**
   * Verify a presigned upload via `HEAD` + Range `GET` (size, magic bytes, active-content block, image dimensions)
   * and create (or replace, when `id` is bound) the document record. Deletes the object immediately on any failure.
   */
  completeUpload<S extends Slug<Cfg>, const L extends ContentLocaleArg = undefined>(options: CompleteUploadOptions<Cfg, S, L>): Promise<LocalDoc<Cfg, S, L>>;
  /**
   * Lists non-trashed collection documents and globals referencing an upload asset across
   * `media` fields, `relation` fields targeting the upload collection, and `richText` nodes (#25).
   */
  mediaReferences<S extends Slug<Cfg>>(
    collection: S,
    id: string,
    options?: MediaReferencesOptions,
  ): Promise<MediaReferencesResult>;

  /* -------------------- Webhooks & audit log (#21) -------------------- */

  /** Query editorial audit log entries (newest first). Admin-only when `overrideAccess: false`. */
  findAuditLogs(options?: FindAuditLogsOptions): Promise<PaginatedResult<AuditLogEntry>>;
  /** Prune audit log entries older than `before` or `auditLog.retentionDays`. Returns count deleted. */
  pruneAuditLogs(options?: PruneAuditLogsOptions): Promise<number>;

  /** List all webhook endpoints (code-defined + DB-managed, secrets never returned). Admin-only when `overrideAccess: false`. */
  listWebhooks(options?: CallContext): Promise<WebhookEndpoint[]>;
  /** Create a DB-managed webhook endpoint; returns the raw signing `secret` once. */
  createWebhook(options: CreateWebhookOptions): Promise<CreatedWebhook>;
  /** Update a DB-managed webhook endpoint (code-defined endpoints are read-only). */
  updateWebhook(options: UpdateWebhookOptions): Promise<WebhookEndpoint>;
  /** Delete a DB-managed webhook endpoint. */
  deleteWebhook(options: CallContext & { id: string }): Promise<{ id: string }>;
  /** Rotate a DB-managed webhook's signing secret; returns the new raw `secret` once. */
  rotateWebhookSecret(options: CallContext & { id: string; secret?: string }): Promise<CreatedWebhook>;
  /** Query webhook delivery log rows (newest first). */
  findWebhookDeliveries(options?: FindWebhookDeliveriesOptions): Promise<PaginatedResult<WebhookDelivery>>;
  /** Immediately re-attempt a persisted webhook delivery (failed, pending, or delivered). */
  retryWebhookDelivery(options: CallContext & { id: string }): Promise<WebhookDelivery>;
  /** Send a signed `webhook.test` ping to a webhook endpoint and record it in the delivery log. */
  testWebhook(options: CallContext & { id: string }): Promise<WebhookDelivery>;
  /** Deliver due pending webhooks (called by `{api}/_cron/webhooks` or `{api}/_cron`). */
  deliverWebhooks(options?: DeliverWebhooksOptions): Promise<DeliverWebhooksResult>;
  /** Prune finished/failed delivery rows older than `before` or `webhooks.retentionDays`. */
  pruneWebhookDeliveries(options?: PruneWebhookDeliveriesOptions): Promise<number>;
}

export type {
  AuditLogEntry,
  CreatedWebhook,
  CreateWebhookOptions,
  DeliverWebhooksOptions,
  DeliverWebhooksResult,
  FindAuditLogsOptions,
  FindWebhookDeliveriesOptions,
  MediaReference,
  MediaReferencesOptions,
  MediaReferencesResult,
  PruneAuditLogsOptions,
  PruneWebhookDeliveriesOptions,
  UpdateWebhookOptions,
  WebhookDelivery,
  WebhookEndpoint,
};
