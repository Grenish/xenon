import type { DatabaseAdapter, PaginatedResult, StoredWebhookRecord, WebhookDeliveryRecord } from "../adapters/types";
import { resolveSecret } from "../auth";
import { XenonError } from "../core/errors";
import { GLOBALS_COLLECTION } from "../core/global";
import type {
  AuditAction,
  AuditActor,
  DocumentStatus,
  WebhookDeliveryStatus,
  WebhookEndpointConfig,
  WebhookEvent,
  WebhookPayload,
  XenonConfig,
} from "../core/types";
import {
  signWebhookPayload,
  WEBHOOK_ATTEMPT_HEADER,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "../core/webhook-signature";
import { resolveAuditConfig, toAuditLogEntry, type AuditLogEntry } from "./audit";
import type { CallContext } from "./types";
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  webhookSecretHint,
} from "./webhook-crypto";

export const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 5;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 5_000;
export const DEFAULT_WEBHOOK_RETENTION_DAYS = 30;

const MAX_RESPONSE_BODY_CHARS = 2_048;
const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;
const BACKOFF_SECONDS = [60, 300, 1_800, 7_200] as const;

export const ALL_WEBHOOK_EVENTS: readonly WebhookEvent[] = [
  "document.created",
  "document.updated",
  "document.published",
  "document.unpublished",
  "document.deleted",
  "document.restored",
  "document.purged",
  "global.updated",
  "global.published",
  "global.unpublished",
  "webhook.test",
  "*",
];

const VALID_EVENT_SET = new Set<string>(ALL_WEBHOOK_EVENTS);
const VALID_AUDIT_ACTION_SET = new Set<string>(["create", "update", "publish", "unpublish", "delete", "restore", "purge"]);
const VALID_DELIVERY_STATUS_SET = new Set<string>(["pending", "delivered", "failed"]);
const RESERVED_HEADERS = new Set(["content-type", "content-length", "host", "user-agent"]);

/** Wire-safe webhook endpoint metadata (never includes the raw signing secret). */
export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  collections: string[] | null;
  headers: Record<string, string> | null;
  enabled: boolean;
  source: "config" | "admin";
  /** Masked display hint (e.g. `whsec_••••1234`), or `null` when unsigned. */
  secretHint: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Returned once when creating a DB-backed webhook or rotating its signing secret. */
export interface CreatedWebhook extends WebhookEndpoint {
  /** Raw signing secret (shown once; store it on the receiving server). */
  secret: string;
}

/** Wire-safe webhook delivery log entry (ISO-8601 timestamps). */
export interface WebhookDelivery {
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

export interface DeliverWebhooksResult {
  attempted: number;
  delivered: number;
  rescheduled: number;
  failed: number;
}

export interface WebhookDispatchInput {
  events: readonly WebhookEvent[];
  collection: string;
  global?: string;
  documentId: string;
  slug: string | null;
  status?: DocumentStatus;
  draft?: boolean;
  actor: AuditActor | null;
  data: Record<string, unknown> | null;
}

interface ResolvedEndpoint {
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
  resolveSigningSecret: () => Promise<string | null>;
}

/* ------------------------------ URL & header validation ------------------------------ */

function shortStableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function isPrivateIpv4(octets: readonly number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function parseDottedIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (!lower) return true;
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  // Reject integer / hex / octal single-label IPv4 encodings (e.g. 2130706433 or 0x7f000001).
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(lower)) return true;

  const ipv4 = parseDottedIpv4(lower);
  if (ipv4) return isPrivateIpv4(ipv4);

  // IPv6 literals come bracketed from URL.hostname (e.g. `[::1]`).
  if (lower.startsWith("[") && lower.endsWith("]")) {
    const raw = lower.slice(1, -1);
    if (raw === "::" || raw === "::1" || raw === "0:0:0:0:0:0:0:1" || raw === "0:0:0:0:0:0:0:0") return true;
    // IPv4-mapped IPv6 (`::ffff:127.0.0.1` or `::ffff:7f00:1`).
    if (raw.startsWith("::ffff:")) {
      const mapped = raw.slice(7);
      const dotted = parseDottedIpv4(mapped);
      if (dotted) return isPrivateIpv4(dotted);
      const hexParts = mapped.split(":");
      if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]!) && /^[0-9a-f]{1,4}$/.test(hexParts[1]!)) {
        const hi = Number.parseInt(hexParts[0]!, 16);
        const lo = Number.parseInt(hexParts[1]!, 16);
        return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
      }
      return true;
    }
    const first = raw.split(":")[0] ?? "";
    const firstNum = Number.parseInt(first || "0", 16);
    if ((firstNum & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstNum & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstNum & 0xff00) === 0xff00) return true; // multicast
  }
  return false;
}

/** Validate a webhook URL (SSRF-hardened: requires public `https://` unless `allowPrivateUrls: true`). */
export function validateWebhookUrl(rawUrl: string, options: { allowPrivateUrls?: boolean } = {}): string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new XenonError("VALIDATION", "Webhook URL is required.", [{ path: ["url"], message: "URL is required" }]);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new XenonError("VALIDATION", "Webhook URL must be a valid URL.", [{ path: ["url"], message: "Invalid URL" }]);
  }
  if (parsed.username || parsed.password) {
    throw new XenonError("VALIDATION", "Webhook URL must not include embedded credentials.", [
      { path: ["url"], message: "Credentials in URL are not allowed" },
    ]);
  }
  const allowPrivate = options.allowPrivateUrls === true;
  if (allowPrivate) {
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new XenonError("VALIDATION", "Webhook URL must use http or https.", [
        { path: ["url"], message: "Expected http:// or https://" },
      ]);
    }
  } else {
    if (parsed.protocol !== "https:") {
      throw new XenonError("VALIDATION", "Webhook URL must use https://.", [
        { path: ["url"], message: "Only https:// URLs are allowed" },
      ]);
    }
    if (isPrivateHost(parsed.hostname)) {
      throw new XenonError("VALIDATION", "Webhook URL must point to a public host.", [
        { path: ["url"], message: "Private and loopback hosts are not allowed" },
      ]);
    }
  }
  return parsed.toString();
}

export function validateWebhookEvents(events: unknown): WebhookEvent[] {
  if (!Array.isArray(events) || events.length === 0) {
    throw new XenonError("VALIDATION", "Select at least one webhook event.", [
      { path: ["events"], message: "At least one event is required" },
    ]);
  }
  const out: WebhookEvent[] = [];
  for (const ev of events) {
    if (typeof ev !== "string" || !VALID_EVENT_SET.has(ev)) {
      throw new XenonError("VALIDATION", `Unknown webhook event "${String(ev)}".`, [
        { path: ["events"], message: `Unknown event "${String(ev)}"` },
      ]);
    }
    if (!out.includes(ev as WebhookEvent)) out.push(ev as WebhookEvent);
  }
  return out;
}

export function validateWebhookCollections(collections: unknown): string[] | null {
  if (collections === undefined || collections === null) return null;
  if (!Array.isArray(collections)) {
    throw new XenonError("VALIDATION", "collections must be an array of slugs or null.", [
      { path: ["collections"], message: "Expected an array of collection slugs" },
    ]);
  }
  const cleaned = [...new Set(collections.map((c) => (typeof c === "string" ? c.trim() : "")).filter(Boolean))];
  if (cleaned.length === 0 || cleaned.includes("*")) return null;
  return cleaned;
}

export function validateWebhookHeaders(headers: unknown): Record<string, string> | null {
  if (headers === undefined || headers === null) return null;
  if (typeof headers !== "object" || Array.isArray(headers)) {
    throw new XenonError("VALIDATION", "headers must be a key-value object.", [
      { path: ["headers"], message: "Expected a header object" },
    ]);
  }
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(headers as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || !/^[!#$%&'*+\-.^_`|~0-9a-z]+$/i.test(key)) {
      throw new XenonError("VALIDATION", `Invalid webhook header name "${rawKey}".`, [
        { path: ["headers", rawKey], message: "Invalid HTTP header name" },
      ]);
    }
    const lower = key.toLowerCase();
    if (RESERVED_HEADERS.has(lower) || lower.startsWith("x-xenon-")) {
      throw new XenonError("VALIDATION", `Header "${key}" is reserved by XenonCMS.`, [
        { path: ["headers", rawKey], message: "Reserved header" },
      ]);
    }
    if (typeof rawValue !== "string" || /[\r\n]/.test(rawValue)) {
      throw new XenonError("VALIDATION", `Invalid value for header "${key}".`, [
        { path: ["headers", rawKey], message: "Header values must be single-line strings" },
      ]);
    }
    out[key] = rawValue;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/* ------------------------------ Helpers & mappers ------------------------------ */

function configEndpointId(ep: WebhookEndpointConfig, index: number): string {
  if (ep.id && ep.id.trim()) return ep.id.trim();
  return `cfg_${shortStableHash(`${index}:${ep.url}`)}`;
}

function toPublicEndpoint(ep: ResolvedEndpoint): WebhookEndpoint {
  return {
    id: ep.id,
    name: ep.name,
    url: ep.url,
    events: [...ep.events],
    collections: ep.collections ? [...ep.collections] : null,
    headers: ep.headers ? { ...ep.headers } : null,
    enabled: ep.enabled,
    source: ep.source,
    secretHint: ep.secretHint,
    createdAt: ep.createdAt,
    updatedAt: ep.updatedAt,
  };
}

export function toWebhookDelivery(record: WebhookDeliveryRecord): WebhookDelivery {
  return {
    id: record.id,
    endpointId: record.endpointId,
    endpointName: record.endpointName,
    endpointUrl: record.endpointUrl,
    event: record.event,
    collection: record.collection,
    documentId: record.documentId,
    payload: structuredClone(record.payload),
    status: record.status,
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    nextAttemptAt: record.nextAttemptAt ? record.nextAttemptAt.toISOString() : null,
    lastAttemptAt: record.lastAttemptAt ? record.lastAttemptAt.toISOString() : null,
    responseStatus: record.responseStatus,
    responseBody: record.responseBody,
    error: record.error,
    durationMs: record.durationMs,
    createdAt: record.createdAt.toISOString(),
    deliveredAt: record.deliveredAt ? record.deliveredAt.toISOString() : null,
  };
}

function configEndpointsOf(config: XenonConfig): ResolvedEndpoint[] {
  const list = config.webhooks?.endpoints ?? [];
  const fallbackSecret = config.webhooks?.secret;
  return list.map((ep, index) => {
    const id = configEndpointId(ep, index);
    const rawSecret = ep.secret ?? fallbackSecret ?? null;
    const events: WebhookEvent[] = ep.events && ep.events.length > 0 ? [...ep.events] : ["*"];
    const collections =
      ep.collections && ep.collections.length > 0 && !ep.collections.includes("*") ? [...ep.collections] : null;
    return {
      id,
      name: ep.name?.trim() || ep.id?.trim() || ep.url,
      url: ep.url,
      events,
      collections,
      headers: ep.headers ? { ...ep.headers } : null,
      enabled: ep.enabled !== false,
      source: "config",
      secretHint: rawSecret ? webhookSecretHint(rawSecret) : null,
      createdAt: null,
      updatedAt: null,
      resolveSigningSecret: async () => rawSecret,
    };
  });
}

function storedToResolved(record: StoredWebhookRecord, config: XenonConfig): ResolvedEndpoint {
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    events: [...record.events],
    collections: record.collections ? [...record.collections] : null,
    headers: record.headers ? { ...record.headers } : null,
    enabled: record.enabled,
    source: "admin",
    secretHint: record.secretHint,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    resolveSigningSecret: () => decryptWebhookSecret(record.secretCiphertext, resolveSecret(config)),
  };
}

async function resolveAllEndpoints(config: XenonConfig, db: DatabaseAdapter | undefined): Promise<ResolvedEndpoint[]> {
  const fromConfig = configEndpointsOf(config);
  const fromDb = db?.listWebhooks ? (await db.listWebhooks()).map((r) => storedToResolved(r, config)) : [];
  return [...fromConfig, ...fromDb];
}

function endpointMatches(ep: ResolvedEndpoint, event: WebhookEvent, collection: string, globalSlug?: string): boolean {
  if (!ep.enabled) return false;
  if (!ep.events.includes("*") && !ep.events.includes(event)) return false;
  if (ep.collections && ep.collections.length > 0) {
    const target = globalSlug ?? collection;
    if (!ep.collections.includes(target) && !ep.collections.includes(collection)) return false;
  }
  return true;
}

/** Compute retry backoff delay in ms (honoring `Retry-After` on 429/503 up to 24h). */
export function computeWebhookBackoffMs(failedAttemptNumber: number, response?: Response | null, nowMs = Date.now()): number {
  if (response && (response.status === 429 || response.status === 503)) {
    const retryAfter = response.headers.get("retry-after")?.trim();
    if (retryAfter) {
      if (/^\d+$/.test(retryAfter)) {
        const secs = Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Number.parseInt(retryAfter, 10)));
        return secs * 1000;
      }
      const dateMs = Date.parse(retryAfter);
      if (Number.isFinite(dateMs) && dateMs > nowMs) {
        return Math.min(MAX_RETRY_AFTER_SECONDS * 1000, dateMs - nowMs);
      }
    }
  }
  const idx = Math.max(0, failedAttemptNumber - 1);
  if (idx < BACKOFF_SECONDS.length) return BACKOFF_SECONDS[idx]! * 1000;
  const computed = Math.min(MAX_RETRY_AFTER_SECONDS, 60 * 5 ** idx);
  return computed * 1000;
}

async function readTruncatedBody(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    if (!text) return null;
    return text.length > MAX_RESPONSE_BODY_CHARS ? `${text.slice(0, MAX_RESPONSE_BODY_CHARS)}…` : text;
  } catch {
    return null;
  }
}

/* ------------------------------ Delivery execution ------------------------------ */

export async function executeWebhookDeliveryAttempt(
  config: XenonConfig,
  db: DatabaseAdapter,
  delivery: WebhookDeliveryRecord,
  endpoint: ResolvedEndpoint | null,
  options: { now?: Date; forceRetry?: boolean } = {},
): Promise<WebhookDeliveryRecord> {
  const now = options.now ?? new Date();
  const attemptNumber = delivery.attempts + 1;
  const maxAttempts = options.forceRetry ? Math.max(delivery.maxAttempts, attemptNumber) : delivery.maxAttempts;

  if (!endpoint) {
    const updated = await db.updateWebhookDelivery?.(delivery.id, {
      status: "failed",
      attempts: attemptNumber,
      nextAttemptAt: null,
      lastAttemptAt: now,
      error: "Webhook endpoint no longer exists.",
    });
    return updated ?? delivery;
  }

  let validatedUrl: string;
  let signingSecret: string | null;
  try {
    validatedUrl = validateWebhookUrl(endpoint.url, { allowPrivateUrls: config.webhooks?.allowPrivateUrls });
    signingSecret = await endpoint.resolveSigningSecret();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const updated = await db.updateWebhookDelivery?.(delivery.id, {
      status: "failed",
      attempts: attemptNumber,
      nextAttemptAt: null,
      lastAttemptAt: now,
      error: message,
    });
    return updated ?? delivery;
  }

  const rawBody = JSON.stringify(delivery.payload);
  const headers = new Headers();
  if (endpoint.headers) {
    for (const [k, v] of Object.entries(endpoint.headers)) {
      const lower = k.toLowerCase();
      if (!RESERVED_HEADERS.has(lower) && !lower.startsWith("x-xenon-")) {
        headers.set(k, v);
      }
    }
  }
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("user-agent", "XenonCMS-Webhooks/1");
  headers.set(WEBHOOK_EVENT_HEADER, delivery.event);
  headers.set(WEBHOOK_DELIVERY_HEADER, delivery.id);
  headers.set(WEBHOOK_ATTEMPT_HEADER, String(attemptNumber));
  if (signingSecret) {
    const signed = await signWebhookPayload(rawBody, signingSecret, Math.floor(now.getTime() / 1000));
    headers.set(WEBHOOK_SIGNATURE_HEADER, signed.header);
  }

  const timeoutMs = Math.max(100, config.webhooks?.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS);
  const fetchFn = config.webhooks?.fetch ?? globalThis.fetch;
  const startedAt = Date.now();

  let response: Response | null = null;
  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let errorMessage: string | null = null;

  try {
    response = await fetchFn(validatedUrl, {
      method: "POST",
      headers,
      body: rawBody,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    responseStatus = response.status;
    responseBody = await readTruncatedBody(response);
    if (response.status < 200 || response.status >= 300) {
      errorMessage = `Endpoint responded with HTTP ${response.status}.`;
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
  }

  const durationMs = Math.max(0, Date.now() - startedAt);

  if (responseStatus !== null && responseStatus >= 200 && responseStatus < 300) {
    const updated = await db.updateWebhookDelivery?.(delivery.id, {
      status: "delivered",
      attempts: attemptNumber,
      nextAttemptAt: null,
      lastAttemptAt: now,
      responseStatus,
      responseBody,
      error: null,
      durationMs,
      deliveredAt: now,
    });
    return updated ?? delivery;
  }

  const exhausted = attemptNumber >= maxAttempts;
  const nextAttemptAt = exhausted
    ? null
    : new Date(now.getTime() + computeWebhookBackoffMs(attemptNumber, response, now.getTime()));

  const updated = await db.updateWebhookDelivery?.(delivery.id, {
    status: exhausted ? "failed" : "pending",
    attempts: attemptNumber,
    nextAttemptAt,
    lastAttemptAt: now,
    responseStatus,
    responseBody,
    error: errorMessage ?? "Webhook delivery failed.",
    durationMs,
  });
  return updated ?? delivery;
}

/** Fan out a CMS write event to every matching webhook endpoint. */
export async function dispatchWebhookEvents(
  config: XenonConfig,
  db: DatabaseAdapter | undefined,
  input: WebhookDispatchInput,
): Promise<void> {
  if (!db?.createWebhookDelivery) return;
  const endpoints = await resolveAllEndpoints(config, db);
  if (endpoints.length === 0) return;

  const maxAttempts = Math.max(1, Math.floor(config.webhooks?.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS));
  const mode = config.webhooks?.deliveryMode ?? "inline";
  const now = new Date();
  const timestamp = now.toISOString();

  const queued: { delivery: WebhookDeliveryRecord; endpoint: ResolvedEndpoint }[] = [];

  for (const eventName of input.events) {
    for (const endpoint of endpoints) {
      if (!endpointMatches(endpoint, eventName, input.collection, input.global)) continue;
      const deliveryId = crypto.randomUUID();
      const payload: WebhookPayload = {
        id: deliveryId,
        event: eventName,
        timestamp,
        collection: input.collection,
        ...(input.global ? { global: input.global } : {}),
        documentId: input.documentId,
        slug: input.slug,
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.draft !== undefined ? { draft: input.draft } : {}),
        actor: input.actor,
        data: input.data,
      };
      const delivery = await db.createWebhookDelivery({
        id: deliveryId,
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        endpointUrl: endpoint.url,
        event: eventName,
        collection: input.collection,
        documentId: input.documentId,
        payload: payload as unknown as Record<string, unknown>,
        maxAttempts,
        nextAttemptAt: now,
      });
      queued.push({ delivery, endpoint });
    }
  }

  if (mode === "queue" || queued.length === 0) return;

  await Promise.allSettled(
    queued.map(({ delivery, endpoint }) => executeWebhookDeliveryAttempt(config, db, delivery, endpoint, { now })),
  );
}

/** Process due pending webhook deliveries (called from cron or `xenon.deliverWebhooks()`). */
export async function deliverDueWebhooks(
  config: XenonConfig,
  db: DatabaseAdapter,
  options: { now?: Date; limit?: number } = {},
): Promise<DeliverWebhooksResult> {
  if (!db.claimDueWebhookDeliveries) {
    throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support webhook delivery queues.");
  }
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.floor(options.limit ?? 50));
  const timeoutMs = Math.max(100, config.webhooks?.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS);
  const leaseMs = Math.max(timeoutMs * 2, 30_000);

  const claimed = await db.claimDueWebhookDeliveries({ now, limit, leaseMs });
  if (claimed.length === 0) {
    return { attempted: 0, delivered: 0, rescheduled: 0, failed: 0 };
  }

  const endpoints = await resolveAllEndpoints(config, db);
  const byId = new Map(endpoints.map((e) => [e.id, e]));
  const result: DeliverWebhooksResult = { attempted: 0, delivered: 0, rescheduled: 0, failed: 0 };

  for (const delivery of claimed) {
    const endpoint = byId.get(delivery.endpointId) ?? null;
    if (endpoint && !endpoint.enabled) {
      await db.updateWebhookDelivery?.(delivery.id, {
        status: "failed",
        attempts: delivery.attempts + 1,
        nextAttemptAt: null,
        lastAttemptAt: now,
        error: "Webhook endpoint is disabled.",
      });
      result.attempted++;
      result.failed++;
      continue;
    }
    const updated = await executeWebhookDeliveryAttempt(config, db, delivery, endpoint, { now });
    result.attempted++;
    if (updated.status === "delivered") result.delivered++;
    else if (updated.status === "pending") result.rescheduled++;
    else result.failed++;
  }

  return result;
}

/* ------------------------------ Local API methods ------------------------------ */

export interface FindAuditLogsOptions extends CallContext {
  collection?: string;
  documentId?: string;
  actorId?: string;
  action?: AuditAction;
  from?: string | Date;
  to?: string | Date;
  limit?: number;
  page?: number;
}

export interface PruneAuditLogsOptions extends CallContext {
  /** Delete entries created strictly before this instant (defaults to `now - retentionDays`). */
  before?: Date;
  now?: Date;
}

export interface CreateWebhookOptions extends CallContext {
  name: string;
  url: string;
  /** Optional raw signing secret (auto-generated as `whsec_...` if omitted). */
  secret?: string;
  events: readonly WebhookEvent[];
  collections?: readonly string[] | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
}

export interface UpdateWebhookOptions extends CallContext {
  id: string;
  name?: string;
  url?: string;
  events?: readonly WebhookEvent[];
  collections?: readonly string[] | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
}

export interface FindWebhookDeliveriesOptions extends CallContext {
  endpointId?: string;
  status?: WebhookDeliveryStatus;
  event?: WebhookEvent;
  limit?: number;
  page?: number;
}

export interface DeliverWebhooksOptions {
  now?: Date;
  limit?: number;
}

export interface PruneWebhookDeliveriesOptions extends CallContext {
  before?: Date;
  now?: Date;
}

export interface PlatformRuntime {
  config: XenonConfig;
  init(): Promise<void>;
  requireDb(): DatabaseAdapter;
}

function requireAdminCall(ctx: CallContext, message: string): void {
  if (ctx.overrideAccess !== false) return;
  if (!ctx.user) throw new XenonError("UNAUTHORIZED", "Authentication required.");
  if (String(ctx.user.role) !== "admin") throw new XenonError("FORBIDDEN", message);
}

function parseOptionalDate(value: string | Date | undefined, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new XenonError("BAD_REQUEST", `${field} must be a valid ISO-8601 date.`);
  }
  return date;
}

export function createPlatformMethods(rt: PlatformRuntime) {
  return {
    async findAuditLogs(o: FindAuditLogsOptions = {}): Promise<PaginatedResult<AuditLogEntry>> {
      await rt.init();
      requireAdminCall(o, "Only admins can view the audit log.");
      const db = rt.requireDb();
      if (!db.findAuditLogs) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support audit logs.");
      }
      if (o.action !== undefined && !VALID_AUDIT_ACTION_SET.has(o.action)) {
        throw new XenonError("BAD_REQUEST", `Unknown audit action "${String(o.action)}".`);
      }
      const limit = Math.min(Math.max(1, Math.floor(o.limit ?? 25)), 100);
      const page = Math.max(1, Math.floor(o.page ?? 1));
      const res = await db.findAuditLogs({
        collection: o.collection || undefined,
        documentId: o.documentId || undefined,
        actorId: o.actorId || undefined,
        action: o.action,
        from: parseOptionalDate(o.from, "from"),
        to: parseOptionalDate(o.to, "to"),
        limit,
        page,
      });
      return {
        ...res,
        docs: res.docs.map(toAuditLogEntry),
      };
    },

    async pruneAuditLogs(o: PruneAuditLogsOptions = {}): Promise<number> {
      await rt.init();
      requireAdminCall(o, "Only admins can prune audit logs.");
      const db = rt.requireDb();
      if (!db.pruneAuditLogs) return 0;
      if (o.before) return db.pruneAuditLogs(o.before);
      const { retentionDays } = resolveAuditConfig(rt.config);
      if (!retentionDays) return 0;
      const now = o.now ?? new Date();
      const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
      return db.pruneAuditLogs(cutoff);
    },

    async listWebhooks(o: CallContext = {}): Promise<WebhookEndpoint[]> {
      await rt.init();
      requireAdminCall(o, "Only admins can manage webhooks.");
      const db = rt.config.db;
      const all = await resolveAllEndpoints(rt.config, db);
      return all.map(toPublicEndpoint);
    },

    async createWebhook(o: CreateWebhookOptions): Promise<CreatedWebhook> {
      await rt.init();
      requireAdminCall(o, "Only admins can create webhooks.");
      const db = rt.requireDb();
      if (!db.createWebhook) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support DB-managed webhooks.");
      }
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (!name) {
        throw new XenonError("VALIDATION", "Webhook name is required.", [
          { path: ["name"], message: "Name is required" },
        ]);
      }
      const url = validateWebhookUrl(o.url, { allowPrivateUrls: rt.config.webhooks?.allowPrivateUrls });
      const events = validateWebhookEvents(o.events);
      const collections = validateWebhookCollections(o.collections);
      const headers = validateWebhookHeaders(o.headers);
      const rawSecret = typeof o.secret === "string" && o.secret.trim() ? o.secret.trim() : generateWebhookSecret();
      if (rawSecret.length < 16) {
        throw new XenonError("VALIDATION", "Webhook secret must be at least 16 characters.", [
          { path: ["secret"], message: "Must be at least 16 characters" },
        ]);
      }
      const secretCiphertext = await encryptWebhookSecret(rawSecret, resolveSecret(rt.config));
      const secretHint = webhookSecretHint(rawSecret);

      const record = await db.createWebhook({
        name,
        url,
        secretCiphertext,
        secretHint,
        events,
        collections,
        headers,
        enabled: o.enabled !== false,
      });
      return {
        ...toPublicEndpoint(storedToResolved(record, rt.config)),
        secret: rawSecret,
      };
    },

    async updateWebhook(o: UpdateWebhookOptions): Promise<WebhookEndpoint> {
      await rt.init();
      requireAdminCall(o, "Only admins can update webhooks.");
      const db = rt.requireDb();
      if (!db.updateWebhook || !db.findWebhookById) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support DB-managed webhooks.");
      }
      const configIds = new Set(configEndpointsOf(rt.config).map((e) => e.id));
      if (configIds.has(o.id)) {
        throw new XenonError("BAD_REQUEST", "Code-defined webhooks are read-only; edit them in xenon.config.ts.");
      }
      const existing = await db.findWebhookById(o.id);
      if (!existing) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);

      const patch: Parameters<NonNullable<DatabaseAdapter["updateWebhook"]>>[1] = {};
      if (o.name !== undefined) {
        const name = typeof o.name === "string" ? o.name.trim() : "";
        if (!name) {
          throw new XenonError("VALIDATION", "Webhook name is required.", [
            { path: ["name"], message: "Name is required" },
          ]);
        }
        patch.name = name;
      }
      if (o.url !== undefined) {
        patch.url = validateWebhookUrl(o.url, { allowPrivateUrls: rt.config.webhooks?.allowPrivateUrls });
      }
      if (o.events !== undefined) patch.events = validateWebhookEvents(o.events);
      if (o.collections !== undefined) patch.collections = validateWebhookCollections(o.collections);
      if (o.headers !== undefined) patch.headers = validateWebhookHeaders(o.headers);
      if (o.enabled !== undefined) patch.enabled = Boolean(o.enabled);

      const updated = await db.updateWebhook(o.id, patch);
      if (!updated) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);
      return toPublicEndpoint(storedToResolved(updated, rt.config));
    },

    async deleteWebhook(o: CallContext & { id: string }): Promise<{ id: string }> {
      await rt.init();
      requireAdminCall(o, "Only admins can delete webhooks.");
      const db = rt.requireDb();
      if (!db.deleteWebhook) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support DB-managed webhooks.");
      }
      const configIds = new Set(configEndpointsOf(rt.config).map((e) => e.id));
      if (configIds.has(o.id)) {
        throw new XenonError("BAD_REQUEST", "Code-defined webhooks cannot be deleted from the admin.");
      }
      const deleted = await db.deleteWebhook(o.id);
      if (!deleted) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);
      return { id: o.id };
    },

    async rotateWebhookSecret(o: CallContext & { id: string; secret?: string }): Promise<CreatedWebhook> {
      await rt.init();
      requireAdminCall(o, "Only admins can rotate webhook secrets.");
      const db = rt.requireDb();
      if (!db.updateWebhook || !db.findWebhookById) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support DB-managed webhooks.");
      }
      const configIds = new Set(configEndpointsOf(rt.config).map((e) => e.id));
      if (configIds.has(o.id)) {
        throw new XenonError("BAD_REQUEST", "Code-defined webhook secrets are managed in xenon.config.ts.");
      }
      const existing = await db.findWebhookById(o.id);
      if (!existing) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);
      const rawSecret = typeof o.secret === "string" && o.secret.trim() ? o.secret.trim() : generateWebhookSecret();
      if (rawSecret.length < 16) {
        throw new XenonError("VALIDATION", "Webhook secret must be at least 16 characters.", [
          { path: ["secret"], message: "Must be at least 16 characters" },
        ]);
      }
      const secretCiphertext = await encryptWebhookSecret(rawSecret, resolveSecret(rt.config));
      const secretHint = webhookSecretHint(rawSecret);
      const updated = await db.updateWebhook(o.id, { secretCiphertext, secretHint });
      if (!updated) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);
      return {
        ...toPublicEndpoint(storedToResolved(updated, rt.config)),
        secret: rawSecret,
      };
    },

    async findWebhookDeliveries(o: FindWebhookDeliveriesOptions = {}): Promise<PaginatedResult<WebhookDelivery>> {
      await rt.init();
      requireAdminCall(o, "Only admins can view webhook deliveries.");
      const db = rt.requireDb();
      if (!db.findWebhookDeliveries) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support webhook delivery logs.");
      }
      if (o.status !== undefined && !VALID_DELIVERY_STATUS_SET.has(o.status)) {
        throw new XenonError("BAD_REQUEST", `Unknown delivery status "${String(o.status)}".`);
      }
      if (o.event !== undefined && !VALID_EVENT_SET.has(o.event)) {
        throw new XenonError("BAD_REQUEST", `Unknown webhook event "${String(o.event)}".`);
      }
      const limit = Math.min(Math.max(1, Math.floor(o.limit ?? 20)), 100);
      const page = Math.max(1, Math.floor(o.page ?? 1));
      const res = await db.findWebhookDeliveries({
        endpointId: o.endpointId || undefined,
        status: o.status,
        event: o.event,
        limit,
        page,
      });
      return {
        ...res,
        docs: res.docs.map(toWebhookDelivery),
      };
    },

    async retryWebhookDelivery(o: CallContext & { id: string }): Promise<WebhookDelivery> {
      await rt.init();
      requireAdminCall(o, "Only admins can retry webhook deliveries.");
      const db = rt.requireDb();
      if (!db.findWebhookDeliveryById || !db.updateWebhookDelivery) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support webhook delivery logs.");
      }
      const delivery = await db.findWebhookDeliveryById(o.id);
      if (!delivery) throw new XenonError("NOT_FOUND", `Webhook delivery "${o.id}" not found.`);
      const all = await resolveAllEndpoints(rt.config, db);
      const endpoint = all.find((e) => e.id === delivery.endpointId) ?? null;
      const updated = await executeWebhookDeliveryAttempt(rt.config, db, delivery, endpoint, { forceRetry: true });
      return toWebhookDelivery(updated);
    },

    async testWebhook(o: CallContext & { id: string }): Promise<WebhookDelivery> {
      await rt.init();
      requireAdminCall(o, "Only admins can send test webhooks.");
      const db = rt.requireDb();
      if (!db.createWebhookDelivery) {
        throw new XenonError("NOT_IMPLEMENTED", "The database adapter does not support webhook delivery logs.");
      }
      const all = await resolveAllEndpoints(rt.config, db);
      const endpoint = all.find((e) => e.id === o.id);
      if (!endpoint) throw new XenonError("NOT_FOUND", `Webhook "${o.id}" not found.`);
      const now = new Date();
      const deliveryId = crypto.randomUUID();
      const payload: WebhookPayload = {
        id: deliveryId,
        event: "webhook.test",
        timestamp: now.toISOString(),
        collection: "_xenon_webhooks",
        documentId: endpoint.id,
        slug: null,
        actor: o.user
          ? { id: o.user.id, email: o.user.email, name: o.user.name ?? null, role: String(o.user.role) }
          : null,
        data: { message: "Test event from XenonCMS.", endpointId: endpoint.id, endpointName: endpoint.name },
      };
      const created = await db.createWebhookDelivery({
        id: deliveryId,
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        endpointUrl: endpoint.url,
        event: "webhook.test",
        collection: "_xenon_webhooks",
        documentId: endpoint.id,
        payload: payload as unknown as Record<string, unknown>,
        maxAttempts: 1,
        nextAttemptAt: now,
      });
      const attempted = await executeWebhookDeliveryAttempt(rt.config, db, created, endpoint, { now });
      return toWebhookDelivery(attempted);
    },

    async deliverWebhooks(o: DeliverWebhooksOptions = {}): Promise<DeliverWebhooksResult> {
      await rt.init();
      return deliverDueWebhooks(rt.config, rt.requireDb(), o);
    },

    async pruneWebhookDeliveries(o: PruneWebhookDeliveriesOptions = {}): Promise<number> {
      await rt.init();
      requireAdminCall(o, "Only admins can prune webhook deliveries.");
      const db = rt.requireDb();
      if (!db.pruneWebhookDeliveries) return 0;
      if (o.before) return db.pruneWebhookDeliveries(o.before);
      const raw = rt.config.webhooks?.retentionDays;
      const days = raw === undefined ? DEFAULT_WEBHOOK_RETENTION_DAYS : raw;
      if (!days || days <= 0) return 0;
      const now = o.now ?? new Date();
      return db.pruneWebhookDeliveries(new Date(now.getTime() - days * 86_400_000));
    },
  };
}

export { GLOBALS_COLLECTION };
