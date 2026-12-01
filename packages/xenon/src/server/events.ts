import type { DatabaseAdapter } from "../adapters/types";
import type {
  AuditAction,
  AuditSource,
  DocumentStatus,
  WebhookEvent,
  XenonConfig,
  XenonUser,
} from "../core/types";
import { extractDocumentTitle, recordAuditEvent, toAuditActor } from "./audit";
import type { CallContext } from "./types";
import { dispatchWebhookEvents } from "./webhooks";

/** Internal non-enumerable symbol tagging where a Local API call originated (keeps `context` clean for user hooks). */
export const CALL_SOURCE = Symbol.for("xenon.callSource");

export type TaggedCallContext = CallContext & { [CALL_SOURCE]?: AuditSource };

export interface CmsWriteEvent {
  auditAction: AuditAction;
  webhookEvents: readonly WebhookEvent[];
  collection: string;
  global?: string;
  documentId: string;
  slug: string | null;
  titleField?: string | null;
  status?: DocumentStatus;
  draft?: boolean;
  user: XenonUser | null;
  source: AuditSource;
  previousDoc?: Record<string, unknown> | null;
  doc?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
}

/** Resolve the audit source for a Local API call (`cron` > explicit tag > API key > `local`). */
export function resolveCallSource(ctx: TaggedCallContext): AuditSource {
  if (ctx.context?.scheduled === true) return "cron";
  const tagged = ctx[CALL_SOURCE];
  if (tagged) return tagged;
  if (ctx.user?.id.startsWith("apikey:")) return "api";
  return "local";
}

/**
 * Fan out a committed write event to both the audit log and matching webhook endpoints.
 * Errors are isolated and logged so neither consumer blocks the other or fails the CMS write.
 */
export async function emitCmsEvent(
  config: XenonConfig,
  db: DatabaseAdapter | undefined,
  event: CmsWriteEvent,
): Promise<void> {
  const actor = toAuditActor(event.user);
  const documentTitle = extractDocumentTitle(event.doc ?? event.previousDoc, event.titleField, event.global ?? event.slug);

  try {
    await recordAuditEvent(db, config, {
      action: event.auditAction,
      collection: event.collection,
      documentId: event.documentId,
      documentSlug: event.global ?? event.slug,
      documentTitle,
      actor,
      source: event.source,
      previousDoc: event.previousDoc,
      doc: event.doc,
      meta: event.meta,
    });
  } catch (err) {
    console.warn("[xenon] audit log write failed:", err);
  }

  try {
    await dispatchWebhookEvents(config, db, {
      events: event.webhookEvents,
      collection: event.collection,
      global: event.global,
      documentId: event.documentId,
      slug: event.global ?? event.slug,
      status: event.status,
      draft: event.draft,
      actor,
      data: event.doc ?? event.previousDoc ?? null,
    });
  } catch (err) {
    console.warn("[xenon] webhook dispatch failed:", err);
  }
}
