/**
 * Contract between the admin shell (server + client glue, owned by the coordinator) and the UI
 * feature components (DocumentEditor, fields). Components get these through `useAdmin()`.
 * Isomorphic types only.
 */
import type {
  AiTask,
  AuditAction,
  AuditActor,
  AuditSource,
  DocumentStatus,
  WebhookDeliveryStatus,
  WebhookEvent,
  XenonRole,
} from "../../core/types";
import type { ValidationIssue } from "../../core/validation";
import type { ClientCollection, ClientGlobal } from "./client-config";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; issues?: ValidationIssue[] } };

/** A document as the admin sees it: the working copy (`draftData ?? data`) plus meta. */
export interface AdminDoc {
  id: string;
  slug: string | null;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
  /** Published doc with unpublished changes in its working copy. */
  hasUnpublishedChanges: boolean;
  /** The slug currently in use (differs from `slug` while a slug change awaits publishing). */
  liveSlug?: string | null;
  /** The slug was set by hand and no longer follows `slugFrom`. */
  slugManual?: boolean;
  /** Field values of the working copy (+ upload metadata for upload collections). */
  data: Record<string, unknown>;
  /** Scheduled publish of the working copy (ISO), if any (#16). */
  publishAt?: string | null;
  /** Scheduled unpublish (ISO), if any (#16). */
  unpublishAt?: string | null;
}

/** One saved version of a document, as the history drawer shows it (#15). */
export interface AdminVersion {
  id: string;
  kind: "publish" | "draft" | "restore";
  createdAt: string;
  author: { id: string; name: string | null; email: string | null } | null;
  /** Field values of the version (read with current defaults). */
  data: Record<string, unknown>;
}

export interface AdminVersionPage {
  docs: AdminVersion[];
  totalDocs: number;
  page: number;
  hasNextPage: boolean;
}

/** Lightweight row for lists, pickers and relation chips. */
export interface DocSummary {
  id: string;
  title: string;
  status: DocumentStatus;
  updatedAt: string;
  /** Upload collections: file URL (images can be previewed). */
  url?: string | null;
  mimeType?: string | null;
  filename?: string | null;
  /** Collections with `url(doc)`: the document's public URL (rich text links, #24). */
  href?: string | null;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  blurDataURL?: string | null;
  focalX?: number | null;
  focalY?: number | null;
}

/** One document or global referencing a media asset (#25). */
export interface AdminMediaReference {
  kind: "collection" | "global";
  collection: string;
  collectionLabel: string;
  id: string;
  title: string;
  status: DocumentStatus;
  fields: string[];
}

export interface AdminMediaReferencesResult {
  collection: string;
  id: string;
  total: number;
  references: AdminMediaReference[];
}

export interface SearchInput {
  collection: string;
  query?: string;
  /** Restrict results and pagination totals to uploads with an image MIME type. */
  imagesOnly?: boolean;
  page?: number;
  limit?: number;
  /** A relation picker may check whether the editor can create this proposed document. */
  createData?: Record<string, unknown>;
  /** Resolve exactly these ids (order preserved, missing ids omitted). */
  ids?: string[];
}

/** Display the same title in search results and immediately after an upload. */
export function documentSummaryTitle(data: Record<string, unknown>, titleKey: string | null | undefined, fallback = "Untitled"): string {
  const title = titleKey ? data[titleKey] : undefined;
  if (typeof title === "string" && title.trim()) return title;
  return typeof data.filename === "string" && data.filename.trim() ? data.filename : fallback;
}

export interface SearchResult {
  canCreate?: boolean;
  docs: DocSummary[];
  totalDocs: number;
  page: number;
  hasNextPage: boolean;
}

export interface PreviewInfo {
  /** Resolved preview URL displayed in the toolbar. */
  url: string;
  /** Signed entry endpoint URL (`{api}/_preview?token=...`) loaded by the iframe / new tab. */
  enterUrl: string;
  /** Target origin for strict `postMessage` delivery (`null` falls back to `window.location.origin`). */
  targetOrigin: string | null;
}

export interface AdminServices {
  /** Create (no `id`) or update. `draft: true` = save draft, otherwise publish. */
  /** `slug`: a string sets it by hand, `null` switches back to automatic, omitted leaves it alone. */
  /** `autosave`: a background draft save (no version is recorded). */
  save(input: { collection: string; id?: string; data: Record<string, unknown>; draft: boolean; expectedUpdatedAt?: string; slug?: string | null; autosave?: boolean }): Promise<ActionResult<AdminDoc>>;
  /** Fresh copy of one document (after someone else saved it). */
  get(input: { collection: string; id: string }): Promise<ActionResult<AdminDoc>>;
  unpublish(input: { collection: string; id: string }): Promise<ActionResult<AdminDoc>>;
  /** A document's versions, newest first. */
  versions(input: { collection: string; id: string; page?: number }): Promise<ActionResult<AdminVersionPage>>;
  /** Restore a version as the document's draft (publishes it when the collection has no drafts). */
  restoreVersion(input: { collection: string; id: string; versionId: string; expectedUpdatedAt?: string }): Promise<ActionResult<AdminDoc>>;
  /** Set (ISO string) or clear (`null`) a scheduled publish / unpublish; omitted keys stay as they are. */
  schedule(input: { collection: string; id: string; publishAt?: string | null; unpublishAt?: string | null }): Promise<ActionResult<AdminDoc>>;
  remove(input: { collection: string; id: string }): Promise<ActionResult<{ id: string }>>;
  /** Copy a document into a new draft ("… (copy)"). */
  duplicate(input: { collection: string; id: string }): Promise<ActionResult<AdminDoc>>;
  /** Run one action over several documents of a collection (at most 100). */
  bulk(input: { collection: string; ids: string[]; action: BulkAction }): Promise<ActionResult<BulkResult>>;
  search(input: SearchInput): Promise<ActionResult<SearchResult>>;
  /** Upload to an upload collection (create, or replace the file when `id` is given). */
  upload(input: {
    collection: string;
    id?: string;
    file: File;
    data: Record<string, unknown>;
    expectedUpdatedAt?: string;
    onProgress?: (percent: number) => void;
  }): Promise<ActionResult<AdminDoc>>;
  /** Look up collection documents and globals referencing an upload asset (#25). */
  references?(input: { collection: string; id: string; limit?: number }): Promise<ActionResult<AdminMediaReferencesResult>>;
  /** Save a global (`draft: true` = save draft, otherwise publish). */
  saveGlobal(input: { slug: string; data: Record<string, unknown>; draft: boolean; expectedUpdatedAt?: string }): Promise<ActionResult<AdminDoc>>;
  /** Fresh working copy of a global (or `null` if never saved). */
  getGlobal(input: { slug: string }): Promise<ActionResult<AdminDoc | null>>;
  /** Unpublish a global (requires drafts enabled). */
  unpublishGlobal(input: { slug: string }): Promise<ActionResult<AdminDoc>>;
  /** Resolve a signed Live Preview URL for a collection document or global. */
  previewUrl?(input: { kind: "collection" | "global"; slug: string; id?: string; data?: Record<string, unknown>; docSlug?: string | null }): Promise<ActionResult<PreviewInfo | null>>;
  /**
   * Creates (and publishes) a document from a relation picker, e.g. a new tag while writing a post.
   * Unlike `save`, the current view isn't refreshed, so the form being edited keeps its state.
   */
  quickCreate?(input: { collection: string; data: Record<string, unknown> }): Promise<ActionResult<AdminDoc | null>>;
  /** Invoke an opt-in server-side AI field action (#28). Only usable when `config.ai` is configured. */
  aiGenerate?(input: {
    kind: "collection" | "global";
    collection: string;
    documentId?: string;
    field: string;
    task: AiTask;
    document?: Record<string, unknown>;
    input?: string;
    locale?: string;
  }): Promise<ActionResult<{ text: string }>>;
}

export interface AdminUserInfo {
  id: string;
  email: string;
  name: string | null;
  role: XenonRole;
  /** Two-factor authentication is on (#22). */
  twoFactorEnabled?: boolean;
  /** Invited by email and hasn't chosen a password yet (#22). */
  invited?: boolean;
}

export type AdminTheme = "light" | "dark" | "system";

export interface AdminListRow extends DocSummary {
  changed?: boolean;
  values: Record<string, unknown>;
  /** Trash view: when it was moved to the trash (ISO). */
  deletedAt?: string;
}

/** What a bulk action did to each selected document (#18). */
export interface BulkResult {
  done: string[];
  failed: { id: string; message: string }[];
}

export type BulkAction = "publish" | "unpublish" | "delete" | "restore" | "purge";

export interface AdminTeamMember extends AdminUserInfo {
  createdAt: string;
}

export interface AdminAiFeatures {
  tasks: AiTask[];
}

export interface AdminContextValue {
  /** e.g. `/admin` */
  basePath: string;
  /** e.g. `/api/xenon` */
  apiPath: string;
  collections: ClientCollection[];
  globals: ClientGlobal[];
  user: AdminUserInfo;
  services: AdminServices;
  /** Enabled AI field action tasks when `config.ai` is configured; `null` / omitted otherwise (#28). */
  ai?: AdminAiFeatures | null;
}

/** Admin URL helpers (keep in sync with the shared admin loader in src/http/admin-loader). */
/** Dashboard payload (built on the server by `loadDashboard`). */
export interface DashboardDoc {
  id: string;
  collection: string;
  title: string;
  status: DocumentStatus;
  /** Published, with unpublished changes in its working copy. */
  changed: boolean;
  updatedAt: string;
}
export interface DashboardCollection {
  slug: string;
  total: number;
  published: number;
  drafts: number;
  changed: number;
  /** Upload collections: total file size in bytes; otherwise null. */
  bytes: number | null;
}
export interface DashboardMedia {
  id: string;
  collection: string;
  url: string;
  alt: string;
  updatedAt: string;
}
export interface DashboardData {
  collections: DashboardCollection[];
  /** Latest images across upload collections, newest first. */
  media: DashboardMedia[];
  recent: DashboardDoc[];
  attention: DashboardDoc[];
  attentionTotal: number;
  /** ISO timestamps within the last `days` days (last edit per document / creation). */
  activity: { days: number; edited: string[]; created: string[] };
}

export type SettingsTab = "profile" | "appearance" | "team" | "api-keys" | "webhooks" | "audit";

export interface AdminWebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  collections: string[] | null;
  headers: Record<string, string> | null;
  enabled: boolean;
  source: "config" | "admin";
  secretHint: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminCreatedWebhook extends AdminWebhookEndpoint {
  secret: string;
}

export interface AdminWebhookDelivery {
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
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface AdminWebhookDeliveryPage {
  docs: AdminWebhookDelivery[];
  totalDocs: number;
  page: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface AdminAuditLogEntry {
  id: string;
  action: AuditAction;
  collection: string;
  documentId: string;
  documentSlug: string | null;
  documentTitle: string | null;
  actor: AuditActor | null;
  source: AuditSource;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export interface AdminAuditLogPage {
  docs: AdminAuditLogEntry[];
  totalDocs: number;
  page: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/** A signed-in session of the current user (no token: revocation is resolved on the server by id). */
export interface AccountSession {
  id: string;
  current: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  updatedAt: string;
}

export const adminRoutes = {
  dashboard: (base: string) => base,
  list: (base: string, collection: string) => `${base}/collections/${collection}`,
  create: (base: string, collection: string) => `${base}/collections/${collection}/new`,
  edit: (base: string, collection: string, id: string) => `${base}/collections/${collection}/${id}`,
  global: (base: string, slug: string) => `${base}/globals/${slug}`,
  settings: (base: string, tab: SettingsTab = "profile") => (tab === "profile" ? `${base}/settings` : `${base}/settings/${tab}`),
  users: (base: string) => `${base}/settings/team`,
  account: (base: string) => `${base}/settings`,
  login: (base: string) => `${base}/login`,
  setup: (base: string) => `${base}/setup`,
} as const;
