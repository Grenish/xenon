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
} from "./types";

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function paginate<T>(rows: T[], limit: number, page: number): PaginatedResult<T> {
  const lim = Math.max(0, Math.floor(limit));
  const p = Math.max(1, Math.floor(page));
  const totalDocs = rows.length;
  const totalPages = lim === 0 ? (totalDocs > 0 ? 1 : 0) : Math.ceil(totalDocs / lim);
  const docs = lim === 0 ? rows : rows.slice((p - 1) * lim, p * lim);
  return {
    docs: structuredClone(docs),
    totalDocs,
    limit: lim,
    page: p,
    totalPages,
    hasNextPage: lim > 0 && p < totalPages,
    hasPrevPage: p > 1 && totalDocs > 0,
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

/** In-memory implementations for webhooks, delivery logs, and audit logs (#21). */
export function createMemoryPlatformMethods(): PlatformAdapterMethods {
  const webhooks = new Map<string, StoredWebhookRecord>();
  const deliveries = new Map<string, WebhookDeliveryRecord>();
  const auditLogs = new Map<string, AuditLogRecord>();
  let lastDeliveryTs = 0;
  let lastAuditTs = 0;

  return {
    async listWebhooks(): Promise<StoredWebhookRecord[]> {
      const rows = [...webhooks.values()].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compareStrings(a.id, b.id),
      );
      return structuredClone(rows);
    },

    async findWebhookById(id: string): Promise<StoredWebhookRecord | null> {
      const row = webhooks.get(id);
      return row ? structuredClone(row) : null;
    },

    async createWebhook(input: CreateWebhookRecordInput): Promise<StoredWebhookRecord> {
      const now = new Date();
      const record: StoredWebhookRecord = {
        ...structuredClone(input),
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      webhooks.set(record.id, record);
      return structuredClone(record);
    },

    async updateWebhook(id: string, input: UpdateWebhookRecordInput): Promise<StoredWebhookRecord | null> {
      const existing = webhooks.get(id);
      if (!existing) return null;
      const updated: StoredWebhookRecord = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.secretCiphertext !== undefined ? { secretCiphertext: input.secretCiphertext } : {}),
        ...(input.secretHint !== undefined ? { secretHint: input.secretHint } : {}),
        ...(input.events !== undefined ? { events: structuredClone(input.events) } : {}),
        ...(input.collections !== undefined ? { collections: structuredClone(input.collections) } : {}),
        ...(input.headers !== undefined ? { headers: structuredClone(input.headers) } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
      };
      webhooks.set(id, updated);
      return structuredClone(updated);
    },

    async deleteWebhook(id: string): Promise<boolean> {
      return webhooks.delete(id);
    },

    async createWebhookDelivery(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryRecord> {
      const ts = Math.max(Date.now(), lastDeliveryTs + 1);
      lastDeliveryTs = ts;
      const record: WebhookDeliveryRecord = {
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
        nextAttemptAt: new Date(input.nextAttemptAt),
        lastAttemptAt: null,
        responseStatus: null,
        responseBody: null,
        error: null,
        durationMs: null,
        createdAt: new Date(ts),
        deliveredAt: null,
      };
      deliveries.set(record.id, record);
      return structuredClone(record);
    },

    async findWebhookDeliveries(args: FindWebhookDeliveriesArgs): Promise<PaginatedResult<WebhookDeliveryRecord>> {
      const rows = [...deliveries.values()]
        .filter((r) => {
          if (args.endpointId && r.endpointId !== args.endpointId) return false;
          if (args.status && r.status !== args.status) return false;
          if (args.event && r.event !== args.event) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareStrings(b.id, a.id));
      return paginate(rows, args.limit ?? 20, args.page ?? 1);
    },

    async findWebhookDeliveryById(id: string): Promise<WebhookDeliveryRecord | null> {
      const row = deliveries.get(id);
      return row ? structuredClone(row) : null;
    },

    async claimDueWebhookDeliveries(args: ClaimWebhookDeliveriesArgs): Promise<WebhookDeliveryRecord[]> {
      const at = args.now.getTime();
      const limit = Math.max(1, Math.floor(args.limit));
      const leaseUntil = new Date(at + Math.max(1_000, Math.floor(args.leaseMs)));
      const due = [...deliveries.values()]
        .filter((r) => r.status === "pending" && r.nextAttemptAt !== null && r.nextAttemptAt.getTime() <= at)
        .sort((a, b) => a.nextAttemptAt!.getTime() - b.nextAttemptAt!.getTime() || compareStrings(a.id, b.id))
        .slice(0, limit);
      for (const row of due) {
        row.nextAttemptAt = leaseUntil;
      }
      return structuredClone(due);
    },

    async updateWebhookDelivery(id: string, input: UpdateWebhookDeliveryInput): Promise<WebhookDeliveryRecord | null> {
      const existing = deliveries.get(id);
      if (!existing) return null;
      const updated: WebhookDeliveryRecord = {
        ...existing,
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
        ...(input.nextAttemptAt !== undefined ? { nextAttemptAt: input.nextAttemptAt ? new Date(input.nextAttemptAt) : null } : {}),
        ...(input.lastAttemptAt !== undefined ? { lastAttemptAt: input.lastAttemptAt ? new Date(input.lastAttemptAt) : null } : {}),
        ...(input.responseStatus !== undefined ? { responseStatus: input.responseStatus } : {}),
        ...(input.responseBody !== undefined ? { responseBody: input.responseBody } : {}),
        ...(input.error !== undefined ? { error: input.error } : {}),
        ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
        ...(input.deliveredAt !== undefined ? { deliveredAt: input.deliveredAt ? new Date(input.deliveredAt) : null } : {}),
      };
      deliveries.set(id, updated);
      return structuredClone(updated);
    },

    async pruneWebhookDeliveries(before: Date): Promise<number> {
      const cutoff = before.getTime();
      let removed = 0;
      for (const [id, row] of deliveries) {
        if ((row.status === "delivered" || row.status === "failed") && row.createdAt.getTime() < cutoff) {
          deliveries.delete(id);
          removed++;
        }
      }
      return removed;
    },

    async createAuditLog(input: CreateAuditLogInput): Promise<AuditLogRecord> {
      const ts = input.createdAt ? input.createdAt.getTime() : Math.max(Date.now(), lastAuditTs + 1);
      if (!input.createdAt) lastAuditTs = ts;
      const record: AuditLogRecord = {
        id: crypto.randomUUID(),
        action: input.action,
        collection: input.collection,
        documentId: input.documentId,
        documentSlug: input.documentSlug,
        documentTitle: input.documentTitle,
        actor: input.actor ? structuredClone(input.actor) : null,
        source: input.source,
        meta: input.meta ? structuredClone(input.meta) : null,
        createdAt: new Date(ts),
      };
      auditLogs.set(record.id, record);
      return structuredClone(record);
    },

    async findAuditLogs(args: FindAuditLogsArgs): Promise<PaginatedResult<AuditLogRecord>> {
      const fromMs = args.from?.getTime();
      const toMs = args.to?.getTime();
      const rows = [...auditLogs.values()]
        .filter((r) => {
          if (args.collection && r.collection !== args.collection) return false;
          if (args.documentId && r.documentId !== args.documentId) return false;
          if (args.actorId && r.actor?.id !== args.actorId) return false;
          if (args.action && r.action !== args.action) return false;
          if (fromMs !== undefined && r.createdAt.getTime() < fromMs) return false;
          if (toMs !== undefined && r.createdAt.getTime() > toMs) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareStrings(b.id, a.id));
      return paginate(rows, args.limit ?? 25, args.page ?? 1);
    },

    async pruneAuditLogs(before: Date): Promise<number> {
      const cutoff = before.getTime();
      let removed = 0;
      for (const [id, row] of auditLogs) {
        if (row.createdAt.getTime() < cutoff) {
          auditLogs.delete(id);
          removed++;
        }
      }
      return removed;
    },
  };
}
