import type { AuditLogRecord, DatabaseAdapter } from "../adapters/types";
import { SYSTEM_KEYS, type AuditAction, type AuditActor, type AuditSource, type XenonConfig, type XenonUser } from "../core/types";

export const DEFAULT_AUDIT_RETENTION_DAYS = 90;

export interface ResolvedAuditConfig {
  enabled: boolean;
  retentionDays: number | null;
  excludeCollections: ReadonlySet<string>;
  trackChanges: boolean;
}

/** Wire-safe audit log entry returned by the Local API, REST `{api}/_audit`, and Admin UI. */
export interface AuditLogEntry {
  id: string;
  action: AuditAction;
  collection: string;
  documentId: string;
  documentSlug: string | null;
  documentTitle: string | null;
  actor: AuditActor | null;
  source: AuditSource;
  meta: Record<string, unknown> | null;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

export interface AuditEventInput {
  action: AuditAction;
  collection: string;
  documentId: string;
  documentSlug: string | null;
  documentTitle: string | null;
  actor: AuditActor | null;
  source: AuditSource;
  previousDoc?: Record<string, unknown> | null;
  doc?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
}

const SYSTEM_KEY_SET = new Set<string>(SYSTEM_KEYS);

export function resolveAuditConfig(config: XenonConfig): ResolvedAuditConfig {
  const raw = config.auditLog;
  if (raw === false) {
    return { enabled: false, retentionDays: null, excludeCollections: new Set(), trackChanges: true };
  }
  if (raw === undefined || raw === true) {
    return {
      enabled: true,
      retentionDays: DEFAULT_AUDIT_RETENTION_DAYS,
      excludeCollections: new Set(),
      trackChanges: true,
    };
  }
  const retentionRaw = raw.retentionDays === undefined ? DEFAULT_AUDIT_RETENTION_DAYS : raw.retentionDays;
  const retentionDays = retentionRaw !== null && retentionRaw > 0 ? retentionRaw : null;
  return {
    enabled: raw.enabled !== false,
    retentionDays,
    excludeCollections: new Set(raw.excludeCollections ?? []),
    trackChanges: raw.trackChanges !== false,
  };
}

/** Convert any user principal (including custom roles & API-key actors) into an `AuditActor`. */
export function toAuditActor(user: XenonUser | null | undefined): AuditActor | null {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    role: String(user.role),
  };
}

export function toAuditLogEntry(record: AuditLogRecord): AuditLogEntry {
  return {
    id: record.id,
    action: record.action,
    collection: record.collection,
    documentId: record.documentId,
    documentSlug: record.documentSlug,
    documentTitle: record.documentTitle,
    actor: record.actor ? structuredClone(record.actor) : null,
    source: record.source,
    meta: record.meta ? structuredClone(record.meta) : null,
    createdAt: record.createdAt.toISOString(),
  };
}

/** Compute sorted top-level field keys whose values differ between two document snapshots. */
export function diffChangedFields(
  previousDoc: Record<string, unknown> | null | undefined,
  nextDoc: Record<string, unknown> | null | undefined,
): string[] {
  if (!previousDoc || !nextDoc) return [];
  const keys = new Set([...Object.keys(previousDoc), ...Object.keys(nextDoc)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (SYSTEM_KEY_SET.has(key) || key.startsWith("_")) continue;
    const before = previousDoc[key];
    const after = nextDoc[key];
    if (before === after) continue;
    try {
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
    } catch {
      // Non-JSON values treated as changed.
    }
    changed.push(key);
  }
  return changed.sort();
}

export function extractDocumentTitle(
  doc: Record<string, unknown> | null | undefined,
  titleKey?: string | null,
  fallbackSlug?: string | null,
): string | null {
  if (doc) {
    const candidates = [titleKey, "title", "name", "filename"];
    for (const key of candidates) {
      if (!key) continue;
      const value = doc[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
    }
  }
  return fallbackSlug ? fallbackSlug.slice(0, 200) : null;
}

/** Persist one compact editorial audit entry if audit logging is enabled and supported. */
export async function recordAuditEvent(
  db: DatabaseAdapter | undefined,
  config: XenonConfig,
  event: AuditEventInput,
): Promise<AuditLogRecord | null> {
  if (!db?.createAuditLog) return null;
  const settings = resolveAuditConfig(config);
  if (!settings.enabled) return null;
  if (settings.excludeCollections.has(event.collection)) return null;

  const meta: Record<string, unknown> = { ...(event.meta ?? {}) };
  if (settings.trackChanges && event.previousDoc && event.doc) {
    const changedFields = diffChangedFields(event.previousDoc, event.doc);
    if (changedFields.length > 0) meta.changedFields = changedFields;
  }

  return db.createAuditLog({
    action: event.action,
    collection: event.collection,
    documentId: event.documentId,
    documentSlug: event.documentSlug,
    documentTitle: event.documentTitle,
    actor: event.actor,
    source: event.source,
    meta: Object.keys(meta).length > 0 ? meta : null,
  });
}
