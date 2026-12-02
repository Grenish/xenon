/**
 * Adapter contracts (Phase 2). Semantics are specified in docs/CONTRACTS.md §2 and enforced by
 * the shared conformance suite in test/adapters/. Change only via the coordinator.
 */
import type { BetterAuthOptions } from "better-auth";
import type { ApiKeyScopes, AuditAction, AuditActor, AuditSource, DocumentStatus, WebhookDeliveryStatus, WebhookEvent } from "../core/types";

/* -------------------------------------------------------------------------- */
/*                                  Database                                  */
/* -------------------------------------------------------------------------- */

/** A raw row of the polymorphic `xenon_documents` table. */
export interface DocumentRecord {
  id: string;
  collection: string;
  slug: string | null;
  status: DocumentStatus;
  /** Live (published) data. `{}` for documents that were never published. */
  data: Record<string, unknown>;
  /** Unpublished working copy, or `null` when there are no pending changes. */
  draftData: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Scheduled publish of the working copy (#16). Absent (or `null`) when nothing is scheduled.
   * Adapters that implement `findDue` must store it and return it only when set.
   */
  publishAt?: Date | null;
  /**
   * Scheduled unpublish (#16). Absent (or `null`) when nothing is scheduled. Published reads
   * (`source: "published"`) exclude rows whose `unpublishAt` is at or before `FindArgs.now`.
   */
  unpublishAt?: Date | null;
  /**
   * When the document was moved to the trash (#18). Absent (or `null`) for live documents. Trashed
   * rows keep their slug and unique values (so a restore never collides).
   */
  deletedAt?: Date | null;
}

/** A stored API key (#19). `hash` is the hex SHA-256 of the full key; `prefix` its first characters, for display. */
export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  role: string;
  scopes: ApiKeyScopes | null;
  createdBy: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

export type CreateApiKeyInput = Pick<ApiKeyRecord, "name" | "prefix" | "hash" | "role" | "scopes" | "createdBy" | "expiresAt">;

export interface UpdateApiKeyInput {
  name?: string;
  lastUsedAt?: Date;
  revokedAt?: Date | null;
}

export interface WhereOperators {
  equals?: unknown;
  not_equals?: unknown;
  in?: readonly unknown[];
  not_in?: readonly unknown[];
  contains?: unknown;
  gt?: number | string;
  gte?: number | string;
  lt?: number | string;
  lte?: number | string;
  exists?: boolean;
}

/**
 * Filter. Keys are system keys (`id`, `slug`, `status`, `createdAt`, `updatedAt`) or top-level
 * data field names. Sibling keys and sibling operators are ANDed.
 */
export type Where = {
  and?: Where[];
  or?: Where[];
} & { [field: string]: WhereOperators | Where[] | undefined };

export type { LocaleQuery } from "./locale-query";

export interface FindArgs {
  /** Select a translation at these JSON paths for where/sort, before pagination. */
  localization?: import("./locale-query").LocaleQuery;
  collection: string;
  /**
   * `published`: only `status = "published"` documents, fields read from `data`.
   * `draft`: all documents, fields read from `draftData ?? data`.
   */
  source: "published" | "draft";
  where?: Where;
  /** Full-text search query (Postgres `tsvector` GIN index; portable token matcher in memory). */
  search?: string;
  /** Field or system key; `-` prefix = descending. Default `-createdAt` (or relevance rank when `search` is set). Ties broken by `id`. */
  sort?: string;
  /** Default 10. `0` = no limit. */
  limit?: number;
  /** 1-based. Default 1. */
  page?: number;
  /**
   * Reference instant for the scheduled-unpublish guard on `published` reads (rows with
   * `unpublishAt <= now` are excluded). Default: the current time.
   */
  now?: Date;
  /**
   * Trashed rows (`deletedAt` set): `exclude` (default) leaves them out, `only` returns nothing
   * else, `include` returns both.
   */
  trash?: "exclude" | "include" | "only";
}

export interface PaginatedResult<T> {
  docs: T[];
  totalDocs: number;
  limit: number;
  page: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface CreateRecordInput {
  /** Optional explicit document ID to preserve (e.g. during `xenon import`). Generated via UUID when omitted. */
  id?: string;
  collection: string;
  slug: string | null;
  status: DocumentStatus;
  data: Record<string, unknown>;
  draftData: Record<string, unknown> | null;
  /** `null` clears a schedule. */
  publishAt?: Date | null;
  /** `null` clears a schedule. */
  unpublishAt?: Date | null;
  /** Moves the row to the trash; `null` restores it. */
  deletedAt?: Date | null;
  /** Precomputed searchable plain text for live `data` (indexed into `search_vector`). */
  searchText?: string | null;
  /** Precomputed searchable plain text for pending `draftData` (`null` when no draft exists). */
  draftSearchText?: string | null;
}

export type UpdateRecordInput = Partial<Omit<CreateRecordInput, "collection" | "id">>;

/* ------------------------------- Versions (#15) ------------------------------ */

/** What produced a version snapshot. */
export type VersionKind = "publish" | "draft" | "restore";

/** Who saved a version (copied at write time, so it survives the user being removed). */
export interface VersionAuthor {
  id: string;
  name: string | null;
  email: string | null;
}

/** A row of `xenon_versions`: a full copy of a document's stored data at one point in time. */
export interface VersionRecord {
  id: string;
  collection: string;
  documentId: string;
  kind: VersionKind;
  /** The document's slug when the snapshot was taken. */
  slug: string | null;
  /** The stored data that was written (live data for `publish`, working copy otherwise). */
  data: Record<string, unknown>;
  author: VersionAuthor | null;
  /** Strictly increasing per document, so it orders versions without ties. */
  createdAt: Date;
}

export type CreateVersionInput = Omit<VersionRecord, "id" | "createdAt">;

export interface FindVersionsArgs {
  collection: string;
  documentId: string;
  /** Default 10. `0` = no limit. */
  limit?: number;
  /** 1-based. Default 1. */
  page?: number;
}

export interface FindDueArgs {
  /** Rows due at or before this instant. */
  now: Date;
  /** Maximum rows to return (oldest due first). */
  limit: number;
}

export interface UpdateRecordOptions {
  /**
   * Optimistic concurrency: only update when the row's `updatedAt` still equals this instant.
   * Checked in the same statement as the write (no extra query on success).
   */
  ifUpdatedAt?: Date;
}

/** Thrown by adapters when `ifUpdatedAt` no longer matches: someone else saved in between. */
export class UpdateConflictError extends Error {
  override name = "UpdateConflictError";
  constructor(
    public readonly collection: string,
    public readonly id: string,
  ) {
    super(`[xenon] Document "${id}" in "${collection}" was changed by another save.`);
  }
}

/** Thrown by adapters when `(collection, slug)` would no longer be unique. */
export class SlugConflictError extends Error {
  override name = "SlugConflictError";
  constructor(
    public readonly collection: string,
    public readonly slug: string,
  ) {
    super(`[xenon] Slug "${slug}" is already used in collection "${collection}".`);
  }
}

/** Thrown by adapters when a field marked `unique: true` collides with another document. */
export class UniqueConflictError extends Error {
  override name = "UniqueConflictError";
  public readonly path: readonly string[];
  constructor(
    public readonly collection: string,
    path: string | readonly string[],
  ) {
    const segments = typeof path === "string" ? path.split(".") : [...path];
    super(`[xenon] Field "${segments.join(".")}" must be unique in collection "${collection}".`);
    this.path = segments;
  }
}

export type FieldIndexType = "text" | "number" | "boolean";

/** Opt-in expression index or uniqueness constraint on a JSONB field path. */
export interface FieldIndexSpec {
  collection: string;
  /** Path segments from document root, e.g. `["email"]` or `["seo", "canonicalId"]`. */
  path: readonly string[];
  type: FieldIndexType;
  /** Enforce uniqueness across documents in the collection (both working copies and live published rows). */
  unique?: boolean;
}

export interface DatabaseInitOptions {
  indexes?: readonly FieldIndexSpec[];
}

export interface SummarizeArgs {
  collection: string;
  /** Start of the activity window for `edited` / `created`. */
  since: Date;
  /** How many most recently edited records to return in `recent`. */
  recent: number;
  /** How many records needing attention to return, oldest edit first. */
  attention: number;
  /** How many most recently edited image records (working-copy `mimeType` `image/*`) to return. */
  images: number;
}

/**
 * Admin dashboard figures for one collection. The "working copy" of a record is `draftData ?? data`.
 * A record "needs attention" when it is a draft or published with a pending `draftData`.
 */
export interface CollectionSummary {
  total: number;
  published: number;
  drafts: number;
  /** Published records with a pending `draftData`. */
  changed: number;
  /** Sum of numeric working-copy `filesize` values. */
  bytes: number;
  /** `updatedAt` of every record edited at or after `since`. */
  edited: Date[];
  /** `createdAt` of every record created at or after `since`. */
  created: Date[];
  /** Newest `updatedAt` first, ties by `id`. */
  recent: DocumentRecord[];
  /** Oldest `updatedAt` first, ties by `id`. */
  attention: DocumentRecord[];
  attentionTotal: number;
  /** Newest `updatedAt` first, ties by `id`. */
  images: DocumentRecord[];
}

export interface DatabaseAdapter {
  readonly name: string;
  /** Idempotent: create tables/indexes if missing. Called once before first use (and safe to call again with additional indexes). */
  init(options?: DatabaseInitOptions): Promise<void>;
  find(args: FindArgs): Promise<PaginatedResult<DocumentRecord>>;
  findById(collection: string, id: string): Promise<DocumentRecord | null>;
  /** Generates `id` and timestamps. Throws `SlugConflictError` on duplicate slug and `UniqueConflictError` on duplicate unique fields. */
  create(input: CreateRecordInput): Promise<DocumentRecord>;
  /**
   * Bumps `updatedAt` strictly (at least 1 ms past the previous value), so `updatedAt` doubles as the
   * row's version. Returns `null` when not found. Throws `SlugConflictError` on duplicate slug,
   * `UniqueConflictError` on duplicate unique fields, and `UpdateConflictError` when `options.ifUpdatedAt` no longer matches.
   */
  update(collection: string, id: string, input: UpdateRecordInput, options?: UpdateRecordOptions): Promise<DocumentRecord | null>;
  /** Returns `false` when not found. */
  delete(collection: string, id: string): Promise<boolean>;
  /**
   * Returns the BetterAuth `database` option for this backend, after ensuring the auth tables
   * described by `authOptions` exist. Called once, after `init()`.
   */
  getAuthDatabase(authOptions: BetterAuthOptions): Promise<NonNullable<BetterAuthOptions["database"]>>;
  /**
   * Optional fast path for the admin dashboard (aggregates in the database instead of loading every
   * document). When absent, Xenon computes the same figures with `summarizeRecords` over `find`.
   */
  summarize?(args: SummarizeArgs): Promise<CollectionSummary>;

  /*
   * Version history (#15). Optional: collections with `versions` enabled need an adapter that
   * implements all four. Versions are listed newest first.
   */
  createVersion?(input: CreateVersionInput): Promise<VersionRecord>;
  findVersions?(args: FindVersionsArgs): Promise<PaginatedResult<VersionRecord>>;
  findVersionById?(collection: string, id: string): Promise<VersionRecord | null>;
  /**
   * Deletes a document's versions, keeping the newest `keep` (default `0`: delete all).
   * Returns how many were deleted.
   */
  deleteVersions?(collection: string, documentId: string, options?: { keep?: number }): Promise<number>;
  /**
   * Optional JSONB schema-evolution helper (#28): replaces stored `data` on a version snapshot
   * during `xenon migrate rename/move --versions`. Returns `false` when not found.
   */
  updateVersionData?(collection: string, id: string, data: Record<string, unknown>): Promise<boolean>;

  /**
   * Scheduled publishing (#16). Optional: adapters that implement it store `publishAt` /
   * `unpublishAt` and apply the `unpublishAt` guard on published reads. Returns rows, across all
   * collections, with `publishAt <= now`, or with `unpublishAt <= now` while still `published`.
   * Trashed rows are never due. Oldest due first.
   */
  findDue?(args: FindDueArgs): Promise<DocumentRecord[]>;

  /*
   * API keys (#19). Optional: adapters that implement all five back keys created in Settings → API
   * keys. Only the SHA-256 hash of a key is stored.
   */
  createApiKey?(input: CreateApiKeyInput): Promise<ApiKeyRecord>;
  findApiKeyByHash?(hash: string): Promise<ApiKeyRecord | null>;
  /** Newest first. */
  listApiKeys?(): Promise<ApiKeyRecord[]>;
  updateApiKey?(id: string, patch: UpdateApiKeyInput): Promise<ApiKeyRecord | null>;
  deleteApiKey?(id: string): Promise<boolean>;

  /*
   * Webhooks, delivery log, and audit log (#21). All optional so custom third-party database
   * adapters remain backwards-compatible. Implemented by the Postgres and memory adapters.
   */
  listWebhooks?(): Promise<StoredWebhookRecord[]>;
  findWebhookById?(id: string): Promise<StoredWebhookRecord | null>;
  createWebhook?(input: CreateWebhookRecordInput): Promise<StoredWebhookRecord>;
  updateWebhook?(id: string, input: UpdateWebhookRecordInput): Promise<StoredWebhookRecord | null>;
  deleteWebhook?(id: string): Promise<boolean>;

  createWebhookDelivery?(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryRecord>;
  findWebhookDeliveries?(args: FindWebhookDeliveriesArgs): Promise<PaginatedResult<WebhookDeliveryRecord>>;
  findWebhookDeliveryById?(id: string): Promise<WebhookDeliveryRecord | null>;
  /**
   * Atomically claim up to `limit` pending deliveries with `nextAttemptAt <= now`, advancing their
   * `nextAttemptAt` by `leaseMs` so concurrent cron workers never deliver the same row twice.
   */
  claimDueWebhookDeliveries?(args: ClaimWebhookDeliveriesArgs): Promise<WebhookDeliveryRecord[]>;
  updateWebhookDelivery?(id: string, input: UpdateWebhookDeliveryInput): Promise<WebhookDeliveryRecord | null>;
  pruneWebhookDeliveries?(before: Date): Promise<number>;

  createAuditLog?(input: CreateAuditLogInput): Promise<AuditLogRecord>;
  findAuditLogs?(args: FindAuditLogsArgs): Promise<PaginatedResult<AuditLogRecord>>;
  pruneAuditLogs?(before: Date): Promise<number>;

  /** Release connections (tests, scripts). */
  close?(): Promise<void>;
}

/* --------------------- Webhooks & audit log records (#21) --------------------- */

/** A DB-managed webhook endpoint stored in `xenon_webhooks`. */
export interface StoredWebhookRecord {
  id: string;
  name: string;
  url: string;
  /** Encrypted signing secret (`enc:v1:...`), never returned directly to clients. */
  secretCiphertext: string;
  /** Last 4 characters of the raw secret for masked display (`whsec_••••abcd`). */
  secretHint: string;
  events: WebhookEvent[];
  collections: string[] | null;
  headers: Record<string, string> | null;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type CreateWebhookRecordInput = Omit<StoredWebhookRecord, "id" | "createdAt" | "updatedAt">;
export type UpdateWebhookRecordInput = Partial<Omit<StoredWebhookRecord, "id" | "createdAt" | "updatedAt">>;

/** A persisted webhook delivery row in `xenon_webhook_deliveries`. */
export interface WebhookDeliveryRecord {
  id: string;
  endpointId: string;
  endpointName: string | null;
  endpointUrl: string;
  event: WebhookEvent;
  collection: string;
  documentId: string;
  payload: Record<string, unknown>;
  status: WebhookDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number | null;
  createdAt: Date;
  deliveredAt: Date | null;
}

export interface CreateWebhookDeliveryInput {
  id?: string;
  endpointId: string;
  endpointName?: string | null;
  endpointUrl: string;
  event: WebhookEvent;
  collection: string;
  documentId: string;
  payload: Record<string, unknown>;
  maxAttempts: number;
  nextAttemptAt: Date;
}

export interface UpdateWebhookDeliveryInput {
  status?: WebhookDeliveryStatus;
  attempts?: number;
  nextAttemptAt?: Date | null;
  lastAttemptAt?: Date | null;
  responseStatus?: number | null;
  responseBody?: string | null;
  error?: string | null;
  durationMs?: number | null;
  deliveredAt?: Date | null;
}

export interface FindWebhookDeliveriesArgs {
  endpointId?: string;
  status?: WebhookDeliveryStatus;
  event?: WebhookEvent;
  limit?: number;
  page?: number;
}

export interface ClaimWebhookDeliveriesArgs {
  now: Date;
  limit: number;
  leaseMs: number;
}

/** One editorial audit entry stored in `xenon_audit_logs`. */
export interface AuditLogRecord {
  id: string;
  action: AuditAction;
  collection: string;
  documentId: string;
  documentSlug: string | null;
  documentTitle: string | null;
  actor: AuditActor | null;
  source: AuditSource;
  meta: Record<string, unknown> | null;
  createdAt: Date;
}

export type CreateAuditLogInput = Omit<AuditLogRecord, "id" | "createdAt"> & { createdAt?: Date };

export interface FindAuditLogsArgs {
  collection?: string;
  documentId?: string;
  actorId?: string;
  action?: AuditAction;
  from?: Date;
  to?: Date;
  limit?: number;
  page?: number;
}

/* -------------------------------------------------------------------------- */
/*                                  Presence                                  */
/* -------------------------------------------------------------------------- */

/** Who is where in the admin. Isomorphic, type-only. */
export interface PresenceUser {
  id: string;
  name: string | null;
  email: string;
}

export interface PresenceLocation {
  collection: string;
  /** Document id; omitted on a collection list. */
  id?: string;
  /** Document title as the client shows it (for "Tom is editing …"). */
  title?: string;
}

export interface PresenceBeat {
  /** Random id of one browser tab. */
  tab: string;
  user: PresenceUser;
  location: PresenceLocation | null;
  /** `edit` asks for the document's soft lock; `takeover` takes it from whoever holds it. */
  intent: "view" | "edit" | "takeover";
  /** `updatedAt` of the document version this tab has (lets viewers notice a newer save). */
  version?: string;
}

export interface PresencePeer {
  tab: string;
  user: PresenceUser;
  location: PresenceLocation | null;
  /** Holds the soft lock of `location.id`. */
  editing: boolean;
  version: string | null;
  /** When this tab arrived at its location (ms). */
  since: number;
}

export interface PresenceSnapshot {
  you: {
    editing: boolean;
    /** Set when someone took the lock from this tab; cleared once the tab sends `view` or `takeover`. */
    takenOverBy: { user: PresenceUser; at: number } | null;
  };
  /** Every other active tab (including this user's other tabs). */
  peers: PresencePeer[];
}

/**
 * Where presence lives. The default keeps it in server memory (no database traffic). Multi-instance
 * deployments that want one shared view can plug in a store backed by Redis or similar; the store
 * owns lock resolution, so it must apply each beat atomically.
 */
export interface PresenceStore {
  readonly name: string;
  beat(beat: PresenceBeat): Promise<PresenceSnapshot> | PresenceSnapshot;
  leave(userId: string, tab: string): Promise<void> | void;
}

/* -------------------------------------------------------------------------- */
/*                                   Storage                                  */
/* -------------------------------------------------------------------------- */

export interface UploadFileInput {
  /** Storage key, e.g. `media/2026/11/k3j2h-photo.jpg`. Generated by the Local API. */
  key: string;
  body: Uint8Array;
  contentType: string;
  size: number;
}

export interface StoredFile {
  body: Uint8Array | ReadableStream<Uint8Array>;
  contentType: string;
  size: number;
}

export interface PresignedUploadInput {
  /** Storage key, e.g. `media/2026/11/k3j2h-photo.jpg`. Generated by the Local API. */
  key: string;
  /** Declared MIME type enforced on the presigned upload. */
  contentType: string;
  /** Expected file size in bytes (signed when supported so storage rejects mismatched sizes). */
  size?: number;
  /** Presigned URL lifetime in seconds (default 900). */
  expiresIn?: number;
}

export interface PresignedUploadResult {
  /** Storage key the presigned request writes to. */
  key: string;
  /** Direct-to-storage presigned URL. */
  url: string;
  /** HTTP method the client must use (`"PUT"` for S3/R2). */
  method: "PUT" | "POST";
  /** Headers the client must send with the direct upload request. */
  headers: Record<string, string>;
  /** ISO-8601 timestamp when the presigned URL expires. */
  expiresAt: string;
}

export interface StoredFileHead {
  /** Exact object size in bytes (`Content-Length`). */
  size: number;
  /** Object `Content-Type` reported by storage, or `null`. */
  contentType: string | null;
  /** Object `ETag` reported by storage, or `null`. */
  etag?: string | null;
}

export interface StorageAdapter {
  readonly name: string;
  upload(file: UploadFileInput): Promise<{ key: string; url: string }>;
  /** Must not throw when the key does not exist. */
  delete(key: string): Promise<void>;
  /** Public URL for a stored key. */
  getUrl(key: string): string;
  /**
   * Optional: stream a stored file. Adapters without a public origin (local disk) implement this;
   * the REST handler then serves files at `{api.path}/_files/{key}`.
   */
  read?(key: string): Promise<StoredFile | null>;
  /**
   * Optional: mint a short-lived direct upload URL (e.g. S3/R2 SigV4 presigned PUT).
   * Adapters implementing this should also implement `head` and `readRange` so `_complete`
   * can enforce size, magic-byte, active-content, and image-dimension checks before saving.
   */
  createPresignedUpload?(input: PresignedUploadInput): Promise<PresignedUploadResult>;
  /** Optional: read an object's metadata (`Content-Length`, `Content-Type`) without downloading it. Returns `null` on 404. */
  head?(key: string): Promise<StoredFileHead | null>;
  /**
   * Optional: read an inclusive byte range `[start, end]` from a stored object for magic-byte
   * sniffing, active-markup blocking, and image dimension detection. Returns `null` on 404.
   */
  readRange?(key: string, start: number, end: number): Promise<Uint8Array | null>;
}
