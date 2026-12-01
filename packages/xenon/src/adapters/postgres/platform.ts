import { and, count, eq, gte, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type {
  AuditLogRecord,
  ClaimWebhookDeliveriesArgs,
  CreateAuditLogInput,
  CreateWebhookDeliveryInput,
  CreateWebhookRecordInput,
  DatabaseAdapter,
  FindAuditLogsArgs,
  FindWebhookDeliveriesArgs,
  PaginatedResult,
  StoredWebhookRecord,
  UpdateWebhookDeliveryInput,
  UpdateWebhookRecordInput,
  WebhookDeliveryRecord,
} from "../types";
import { xenonAuditLogs as a, xenonWebhookDeliveries as d, xenonWebhooks as w } from "./platform-schema";

type PgDb = PgDatabase<any, any, any>;
type WebhookRow = typeof w.$inferSelect;
type DeliveryRow = typeof d.$inferSelect;
type AuditRow = typeof a.$inferSelect;

function toWebhook(row: WebhookRow): StoredWebhookRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    secretCiphertext: row.secretCiphertext,
    secretHint: row.secretHint,
    events: structuredClone(row.events ?? ["*"]),
    collections: row.collections ? structuredClone(row.collections) : null,
    headers: row.headers ? structuredClone(row.headers) : null,
    enabled: row.enabled,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toDelivery(row: DeliveryRow): WebhookDeliveryRecord {
  return {
    id: row.id,
    endpointId: row.endpointId,
    endpointName: row.endpointName ?? null,
    endpointUrl: row.endpointUrl,
    event: row.event,
    collection: row.collection,
    documentId: row.documentId,
    payload: structuredClone(row.payload ?? {}),
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : null,
    lastAttemptAt: row.lastAttemptAt ? new Date(row.lastAttemptAt) : null,
    responseStatus: row.responseStatus ?? null,
    responseBody: row.responseBody ?? null,
    error: row.error ?? null,
    durationMs: row.durationMs ?? null,
    createdAt: new Date(row.createdAt),
    deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : null,
  };
}

function toAuditLog(row: AuditRow): AuditLogRecord {
  return {
    id: row.id,
    action: row.action,
    collection: row.collection,
    documentId: row.documentId,
    documentSlug: row.documentSlug ?? null,
    documentTitle: row.documentTitle ?? null,
    actor: row.actor ? structuredClone(row.actor) : null,
    source: row.source,
    meta: row.meta ? structuredClone(row.meta) : null,
    createdAt: new Date(row.createdAt),
  };
}

type PlatformAdapterMethods = Required<
  Pick<
    DatabaseAdapter,
    | "listWebhooks"
    | "findWebhookById"
    | "createWebhook"
    | "updateWebhook"
    | "deleteWebhook"
    | "createWebhookDelivery"
    | "findWebhookDeliveries"
    | "findWebhookDeliveryById"
    | "claimDueWebhookDeliveries"
    | "updateWebhookDelivery"
    | "pruneWebhookDeliveries"
    | "createAuditLog"
    | "findAuditLogs"
    | "pruneAuditLogs"
  >
>;

/** Postgres implementations for webhooks, delivery logs, and audit logs (#21). */
export function createPostgresPlatformMethods(db: () => PgDb): PlatformAdapterMethods {
  return {
    async listWebhooks(): Promise<StoredWebhookRecord[]> {
      const rows = await db()
        .select()
        .from(w)
        .orderBy(sql`${w.createdAt} asc, ${w.id} collate "C" asc`);
      return (rows as WebhookRow[]).map(toWebhook);
    },

    async findWebhookById(id: string): Promise<StoredWebhookRecord | null> {
      const [row] = await db().select().from(w).where(eq(w.id, id)).limit(1);
      return row ? toWebhook(row as WebhookRow) : null;
    },

    async createWebhook(input: CreateWebhookRecordInput): Promise<StoredWebhookRecord> {
      const now = new Date();
      const [row] = await db()
        .insert(w)
        .values({
          id: crypto.randomUUID(),
          name: input.name,
          url: input.url,
          secretCiphertext: input.secretCiphertext,
          secretHint: input.secretHint,
          events: [...input.events],
          collections: input.collections ? [...input.collections] : null,
          headers: input.headers ? { ...input.headers } : null,
          enabled: input.enabled,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return toWebhook(row as WebhookRow);
    },

    async updateWebhook(id: string, input: UpdateWebhookRecordInput): Promise<StoredWebhookRecord | null> {
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.url !== undefined) patch.url = input.url;
      if (input.secretCiphertext !== undefined) patch.secretCiphertext = input.secretCiphertext;
      if (input.secretHint !== undefined) patch.secretHint = input.secretHint;
      if (input.events !== undefined) patch.events = [...input.events];
      if (input.collections !== undefined) patch.collections = input.collections ? [...input.collections] : null;
      if (input.headers !== undefined) patch.headers = input.headers ? { ...input.headers } : null;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      const [row] = await db().update(w).set(patch).where(eq(w.id, id)).returning();
      return row ? toWebhook(row as WebhookRow) : null;
    },

    async deleteWebhook(id: string): Promise<boolean> {
      const deleted = await db().delete(w).where(eq(w.id, id)).returning({ id: w.id });
      return deleted.length > 0;
    },

    async createWebhookDelivery(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryRecord> {
      const now = new Date();
      const [row] = await db()
        .insert(d)
        .values({
          id: input.id ?? crypto.randomUUID(),
          endpointId: input.endpointId,
          endpointName: input.endpointName ?? null,
          endpointUrl: input.endpointUrl,
          event: input.event,
          collection: input.collection,
          documentId: input.documentId,
          payload: structuredClone(input.payload),
          status: "pending",
          attempts: 0,
          maxAttempts: input.maxAttempts,
          nextAttemptAt: input.nextAttemptAt,
          createdAt: now,
        })
        .returning();
      return toDelivery(row as DeliveryRow);
    },

    async findWebhookDeliveries(args: FindWebhookDeliveriesArgs): Promise<PaginatedResult<WebhookDeliveryRecord>> {
      const limit = Math.max(0, Math.floor(args.limit ?? 20));
      const page = Math.max(1, Math.floor(args.page ?? 1));
      const conds: SQL[] = [];
      if (args.endpointId) conds.push(eq(d.endpointId, args.endpointId));
      if (args.status) conds.push(eq(d.status, args.status));
      if (args.event) conds.push(eq(d.event, args.event));
      const where = conds.length ? and(...conds) : undefined;

      const [totalRow] = await db().select({ total: count() }).from(d).where(where);
      const totalDocs = Number(totalRow?.total ?? 0);
      const base = db()
        .select()
        .from(d)
        .where(where)
        .orderBy(sql`${d.createdAt} desc, ${d.id} collate "C" desc`);
      const rows = limit === 0 ? await base : await base.limit(limit).offset((page - 1) * limit);
      const totalPages = limit === 0 ? (totalDocs > 0 ? 1 : 0) : Math.ceil(totalDocs / limit);
      return {
        docs: (rows as DeliveryRow[]).map(toDelivery),
        totalDocs,
        limit,
        page,
        totalPages,
        hasNextPage: limit > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalDocs > 0,
      };
    },

    async findWebhookDeliveryById(id: string): Promise<WebhookDeliveryRecord | null> {
      const [row] = await db().select().from(d).where(eq(d.id, id)).limit(1);
      return row ? toDelivery(row as DeliveryRow) : null;
    },

    async claimDueWebhookDeliveries(args: ClaimWebhookDeliveriesArgs): Promise<WebhookDeliveryRecord[]> {
      const limit = Math.max(1, Math.floor(args.limit));
      const nowIso = args.now.toISOString();
      const leaseUntil = new Date(args.now.getTime() + Math.max(1_000, Math.floor(args.leaseMs)));
      const rows = await db()
        .update(d)
        .set({ nextAttemptAt: leaseUntil })
        .where(
          sql`${d.id} IN (
            SELECT "id" FROM "xenon_webhook_deliveries"
            WHERE "status" = 'pending' AND "next_attempt_at" IS NOT NULL AND "next_attempt_at" <= ${nowIso}::timestamptz
            ORDER BY "next_attempt_at" ASC, "id" COLLATE "C" ASC
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED
          )`,
        )
        .returning();
      return (rows as DeliveryRow[])
        .map(toDelivery)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    },

    async updateWebhookDelivery(id: string, input: UpdateWebhookDeliveryInput): Promise<WebhookDeliveryRecord | null> {
      const patch: Record<string, unknown> = {};
      if (input.status !== undefined) patch.status = input.status;
      if (input.attempts !== undefined) patch.attempts = input.attempts;
      if (input.nextAttemptAt !== undefined) patch.nextAttemptAt = input.nextAttemptAt;
      if (input.lastAttemptAt !== undefined) patch.lastAttemptAt = input.lastAttemptAt;
      if (input.responseStatus !== undefined) patch.responseStatus = input.responseStatus;
      if (input.responseBody !== undefined) patch.responseBody = input.responseBody;
      if (input.error !== undefined) patch.error = input.error;
      if (input.durationMs !== undefined) patch.durationMs = input.durationMs;
      if (input.deliveredAt !== undefined) patch.deliveredAt = input.deliveredAt;
      if (Object.keys(patch).length === 0) return this.findWebhookDeliveryById(id);
      const [row] = await db().update(d).set(patch).where(eq(d.id, id)).returning();
      return row ? toDelivery(row as DeliveryRow) : null;
    },

    async pruneWebhookDeliveries(before: Date): Promise<number> {
      const deleted = await db()
        .delete(d)
        .where(and(inArray(d.status, ["delivered", "failed"]), lt(d.createdAt, before)))
        .returning({ id: d.id });
      return deleted.length;
    },

    async createAuditLog(input: CreateAuditLogInput): Promise<AuditLogRecord> {
      const [row] = await db()
        .insert(a)
        .values({
          id: crypto.randomUUID(),
          action: input.action,
          collection: input.collection,
          documentId: input.documentId,
          documentSlug: input.documentSlug,
          documentTitle: input.documentTitle,
          actorId: input.actor?.id ?? null,
          actor: input.actor ? structuredClone(input.actor) : null,
          source: input.source,
          meta: input.meta ? structuredClone(input.meta) : null,
          createdAt: input.createdAt ?? new Date(),
        })
        .returning();
      return toAuditLog(row as AuditRow);
    },

    async findAuditLogs(args: FindAuditLogsArgs): Promise<PaginatedResult<AuditLogRecord>> {
      const limit = Math.max(0, Math.floor(args.limit ?? 25));
      const page = Math.max(1, Math.floor(args.page ?? 1));
      const conds: SQL[] = [];
      if (args.collection) conds.push(eq(a.collection, args.collection));
      if (args.documentId) conds.push(eq(a.documentId, args.documentId));
      if (args.actorId) conds.push(eq(a.actorId, args.actorId));
      if (args.action) conds.push(eq(a.action, args.action));
      if (args.from) conds.push(gte(a.createdAt, args.from));
      if (args.to) conds.push(lte(a.createdAt, args.to));
      const where = conds.length ? and(...conds) : undefined;

      const [totalRow] = await db().select({ total: count() }).from(a).where(where);
      const totalDocs = Number(totalRow?.total ?? 0);
      const base = db()
        .select()
        .from(a)
        .where(where)
        .orderBy(sql`${a.createdAt} desc, ${a.id} collate "C" desc`);
      const rows = limit === 0 ? await base : await base.limit(limit).offset((page - 1) * limit);
      const totalPages = limit === 0 ? (totalDocs > 0 ? 1 : 0) : Math.ceil(totalDocs / limit);
      return {
        docs: (rows as AuditRow[]).map(toAuditLog),
        totalDocs,
        limit,
        page,
        totalPages,
        hasNextPage: limit > 0 && page < totalPages,
        hasPrevPage: page > 1 && totalDocs > 0,
      };
    },

    async pruneAuditLogs(before: Date): Promise<number> {
      const deleted = await db().delete(a).where(lt(a.createdAt, before)).returning({ id: a.id });
      return deleted.length;
    },
  };
}
