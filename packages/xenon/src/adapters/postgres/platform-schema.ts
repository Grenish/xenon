import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { AuditAction, AuditActor, AuditSource, WebhookDeliveryStatus, WebhookEvent } from "../../core/types";
import type { PresenceSnapshot, PresenceUser } from "../types";

/** DB-managed webhook endpoints (#21). Secrets are encrypted at rest (AES-256-GCM). */
export const xenonWebhooks = pgTable(
  "xenon_webhooks",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretHint: text("secret_hint").notNull(),
    events: jsonb("events").$type<WebhookEvent[]>().notNull(),
    collections: jsonb("collections").$type<string[] | null>(),
    headers: jsonb("headers").$type<Record<string, string> | null>(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("xenon_webhooks_created_idx").on(t.createdAt, t.id)],
);

/** Persisted webhook delivery queue & audit history (#21). */
export const xenonWebhookDeliveries = pgTable(
  "xenon_webhook_deliveries",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id").notNull(),
    endpointName: text("endpoint_name"),
    endpointUrl: text("endpoint_url").notNull(),
    event: text("event").$type<WebhookEvent>().notNull(),
    collection: text("collection").notNull(),
    documentId: text("document_id").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<WebhookDeliveryStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true, mode: "date" }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "date" }),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    index("xenon_webhook_deliveries_due_idx")
      .on(t.nextAttemptAt, t.id)
      .where(sql`${t.status} = 'pending' and ${t.nextAttemptAt} is not null`),
    index("xenon_webhook_deliveries_endpoint_created_idx").on(t.endpointId, t.createdAt),
    index("xenon_webhook_deliveries_created_idx").on(t.createdAt, t.id),
  ],
);

/** Cross-collection editorial audit timeline (#21). */
export const xenonAuditLogs = pgTable(
  "xenon_audit_logs",
  {
    id: text("id").primaryKey(),
    action: text("action").$type<AuditAction>().notNull(),
    collection: text("collection").notNull(),
    documentId: text("document_id").notNull(),
    documentSlug: text("document_slug"),
    documentTitle: text("document_title"),
    actorId: text("actor_id"),
    actor: jsonb("actor").$type<AuditActor | null>(),
    source: text("source").$type<AuditSource>().notNull().default("local"),
    meta: jsonb("meta").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    index("xenon_audit_logs_created_idx").on(t.createdAt, t.id),
    index("xenon_audit_logs_doc_idx").on(t.collection, t.documentId, t.createdAt),
    index("xenon_audit_logs_actor_idx").on(t.actorId, t.createdAt),
    index("xenon_audit_logs_action_idx").on(t.action, t.createdAt),
  ],
);

/** Multi-instance admin presence and soft edit locks (#21). */
export const xenonPresence = pgTable(
  "xenon_presence",
  {
    userId: text("user_id").notNull(),
    tab: text("tab").notNull(),
    userData: jsonb("user_data").$type<PresenceUser>().notNull(),
    collection: text("collection"),
    docId: text("doc_id"),
    docTitle: text("doc_title"),
    docKey: text("doc_key"),
    editing: boolean("editing").notNull().default(false),
    version: text("version"),
    sinceMs: bigint("since_ms", { mode: "number" }).notNull(),
    seenAtMs: bigint("seen_at_ms", { mode: "number" }).notNull(),
    takenOverBy: jsonb("taken_over_by").$type<PresenceSnapshot["you"]["takenOverBy"]>(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.tab] }),
    index("xenon_presence_seen_at_idx").on(t.seenAtMs),
    index("xenon_presence_doc_key_idx").on(t.docKey).where(sql`${t.docKey} is not null`),
    uniqueIndex("xenon_presence_one_editor_per_doc_idx")
      .on(t.docKey)
      .where(sql`${t.editing} = true and ${t.docKey} is not null`),
  ],
);

/** Idempotent DDL for `xenon_presence` (also runnable standalone by `postgresPresence`). */
export const PRESENCE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "xenon_presence" (
    "user_id" text NOT NULL,
    "tab" text NOT NULL,
    "user_data" jsonb NOT NULL,
    "collection" text,
    "doc_id" text,
    "doc_title" text,
    "doc_key" text,
    "editing" boolean NOT NULL DEFAULT false,
    "version" text,
    "since_ms" bigint NOT NULL,
    "seen_at_ms" bigint NOT NULL,
    "taken_over_by" jsonb,
    PRIMARY KEY ("user_id", "tab")
  )`,
  `CREATE INDEX IF NOT EXISTS "xenon_presence_seen_at_idx"
    ON "xenon_presence" ("seen_at_ms")`,
  `CREATE INDEX IF NOT EXISTS "xenon_presence_doc_key_idx"
    ON "xenon_presence" ("doc_key") WHERE "doc_key" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "xenon_presence_one_editor_per_doc_idx"
    ON "xenon_presence" ("doc_key") WHERE "editing" = true AND "doc_key" IS NOT NULL`,
];

/** Idempotent DDL for webhooks, delivery logs, audit logs, and Postgres presence (#21). */
export const PLATFORM_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "xenon_webhooks" (
    "id" text PRIMARY KEY,
    "name" text NOT NULL,
    "url" text NOT NULL,
    "secret_ciphertext" text NOT NULL,
    "secret_hint" text NOT NULL,
    "events" jsonb NOT NULL DEFAULT '["*"]'::jsonb,
    "collections" jsonb,
    "headers" jsonb,
    "enabled" boolean NOT NULL DEFAULT true,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS "xenon_webhooks_created_idx"
    ON "xenon_webhooks" ("created_at", "id")`,
  `CREATE TABLE IF NOT EXISTS "xenon_webhook_deliveries" (
    "id" text PRIMARY KEY,
    "endpoint_id" text NOT NULL,
    "endpoint_name" text,
    "endpoint_url" text NOT NULL,
    "event" text NOT NULL,
    "collection" text NOT NULL,
    "document_id" text NOT NULL,
    "payload" jsonb NOT NULL,
    "status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'delivered', 'failed')),
    "attempts" integer NOT NULL DEFAULT 0,
    "max_attempts" integer NOT NULL DEFAULT 5,
    "next_attempt_at" timestamptz,
    "last_attempt_at" timestamptz,
    "response_status" integer,
    "response_body" text,
    "error" text,
    "duration_ms" integer,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "delivered_at" timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS "xenon_webhook_deliveries_due_idx"
    ON "xenon_webhook_deliveries" ("next_attempt_at", "id")
    WHERE "status" = 'pending' AND "next_attempt_at" IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS "xenon_webhook_deliveries_endpoint_created_idx"
    ON "xenon_webhook_deliveries" ("endpoint_id", "created_at")`,
  `CREATE INDEX IF NOT EXISTS "xenon_webhook_deliveries_created_idx"
    ON "xenon_webhook_deliveries" ("created_at", "id")`,
  `CREATE TABLE IF NOT EXISTS "xenon_audit_logs" (
    "id" text PRIMARY KEY,
    "action" text NOT NULL CHECK ("action" IN ('create', 'update', 'publish', 'unpublish', 'delete', 'restore', 'purge')),
    "collection" text NOT NULL,
    "document_id" text NOT NULL,
    "document_slug" text,
    "document_title" text,
    "actor_id" text,
    "actor" jsonb,
    "source" text NOT NULL DEFAULT 'local' CHECK ("source" IN ('admin', 'api', 'local', 'cron')),
    "meta" jsonb,
    "created_at" timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS "xenon_audit_logs_created_idx"
    ON "xenon_audit_logs" ("created_at", "id")`,
  `CREATE INDEX IF NOT EXISTS "xenon_audit_logs_doc_idx"
    ON "xenon_audit_logs" ("collection", "document_id", "created_at")`,
  `CREATE INDEX IF NOT EXISTS "xenon_audit_logs_actor_idx"
    ON "xenon_audit_logs" ("actor_id", "created_at")`,
  `CREATE INDEX IF NOT EXISTS "xenon_audit_logs_action_idx"
    ON "xenon_audit_logs" ("action", "created_at")`,
  ...PRESENCE_DDL,
];
