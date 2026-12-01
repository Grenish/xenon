import { and, eq, lt, not, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { PRESENCE_TTL_MS } from "../../server/presence";
import type {
  DatabaseAdapter,
  PresenceBeat,
  PresenceLocation,
  PresencePeer,
  PresenceSnapshot,
  PresenceStore,
} from "../types";
import { cached } from "./database";
import { PRESENCE_DDL, xenonPresence as p } from "./platform-schema";

type AnyPgDatabase = PgDatabase<any, any, any>;
type PresenceRow = typeof p.$inferSelect;

interface PgAdapterWithDb extends DatabaseAdapter {
  readonly db: AnyPgDatabase;
}

/** Internal hook allowing `handlePresence` to bind a zero-arg `postgresPresence()` to `config.db`. */
export const BIND_PRESENCE_DB = Symbol.for("xenon.presence.bindDb");

export interface PostgresPresenceOptions {
  /**
   * Reuse an existing Xenon Postgres/PGlite/Drizzle `DatabaseAdapter` or Drizzle `PgDatabase`.
   * When omitted inside `defineConfig({ db, presence: postgresPresence() })`, Xenon binds it
   * automatically to `config.db`.
   */
  db?: DatabaseAdapter | AnyPgDatabase;
  /** Optional standalone Postgres connection string (dynamically imports `postgres`). */
  connectionString?: string;
  /** Pool size when `connectionString` is provided. Default `5`. */
  max?: number;
  /** Expiry window for silent tabs in ms. Default `PRESENCE_TTL_MS` (90_000). */
  ttlMs?: number;
  /** Clock override for tests. Default `Date.now`. */
  now?: () => number;
}

export interface PostgresPresenceStore extends PresenceStore {
  beat(beat: PresenceBeat): Promise<PresenceSnapshot>;
  leave(userId: string, tab: string): Promise<void>;
  /** Release any standalone connection opened via `connectionString`. */
  close(): Promise<void>;
  /** @internal */
  [BIND_PRESENCE_DB]?: (db: DatabaseAdapter | undefined) => void;
}

function isDatabaseAdapter(value: unknown): value is PgAdapterWithDb {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DatabaseAdapter).init === "function" &&
    typeof (value as DatabaseAdapter).find === "function"
  );
}

function isDrizzlePgDatabase(value: unknown): value is AnyPgDatabase {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AnyPgDatabase).select === "function" &&
    typeof (value as AnyPgDatabase).transaction === "function"
  );
}

const docKeyOf = (loc: PresenceLocation | null): string | null =>
  loc?.id ? `${loc.collection}/${loc.id}` : null;

const sameLocation = (a: PresenceLocation | null, b: PresenceLocation | null): boolean =>
  (a?.collection ?? null) === (b?.collection ?? null) && (a?.id ?? null) === (b?.id ?? null);

function rowLocation(row: PresenceRow): PresenceLocation | null {
  if (!row.collection) return null;
  return {
    collection: row.collection,
    ...(row.docId ? { id: row.docId } : {}),
    ...(row.docTitle ? { title: row.docTitle } : {}),
  };
}

function rowToPeer(row: PresenceRow): PresencePeer {
  return {
    tab: row.tab,
    user: structuredClone(row.userData),
    location: rowLocation(row),
    editing: row.editing,
    version: row.version ?? null,
    since: Number(row.sinceMs),
  };
}

async function ensurePresenceSchema(pg: AnyPgDatabase): Promise<void> {
  const body = `BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('xenon-cms'), hashtext('presence-init'));
    ${PRESENCE_DDL.join(";\n")};
  END`;
  await pg.execute(sql.raw(`DO $xenon_presence_ddl$${body}$xenon_presence_ddl$`));
}

/**
 * Postgres-backed `PresenceStore` for multi-instance and serverless deployments (#21).
 * Uses `xenon_presence`, per-document transactional advisory locks, and a partial unique index
 * so lock acquisition and takeover are strictly atomic across instances.
 */
export function postgresPresence(options: PostgresPresenceOptions = {}): PostgresPresenceStore {
  const ttl = options.ttlMs ?? PRESENCE_TTL_MS;
  const clock = options.now ?? Date.now;

  let boundAdapter: DatabaseAdapter | null = isDatabaseAdapter(options.db) ? options.db : null;
  let directDb: AnyPgDatabase | null = !boundAdapter && isDrizzlePgDatabase(options.db) ? options.db : null;
  let ownedConn: { db: AnyPgDatabase; close: () => Promise<void> } | null = null;
  let schemaReady: Promise<void> | null = null;

  async function resolvePg(): Promise<AnyPgDatabase> {
    if (boundAdapter) {
      await boundAdapter.init();
      const adapterDb = (boundAdapter as Partial<PgAdapterWithDb>).db;
      if (!isDrizzlePgDatabase(adapterDb)) {
        throw new Error(
          `[xenon] postgresPresence() requires a Postgres, PGlite, or Drizzle database adapter (got "${boundAdapter.name}").`,
        );
      }
      return adapterDb;
    }
    if (directDb) {
      schemaReady ??= ensurePresenceSchema(directDb).catch((err) => {
        schemaReady = null;
        throw err;
      });
      await schemaReady;
      return directDb;
    }
    if (options.connectionString) {
      if (!ownedConn) {
        const connectionString = options.connectionString;
        const max = options.max ?? 5;
        ownedConn = await cached(`pg-presence:${connectionString}`, async () => {
          const [{ default: postgres }, { drizzle }] = await Promise.all([
            import("postgres"),
            import("drizzle-orm/postgres-js"),
          ]);
          const client = postgres(connectionString, { max, onnotice: () => {} });
          return { db: drizzle(client), close: () => client.end() };
        });
      }
      schemaReady ??= ensurePresenceSchema(ownedConn.db).catch((err) => {
        schemaReady = null;
        throw err;
      });
      await schemaReady;
      return ownedConn.db;
    }
    throw new Error(
      "[xenon] postgresPresence() is not bound to a database. Pass `{ db }` or `{ connectionString }`, or use it inside `defineConfig({ db, presence: postgresPresence() })`.",
    );
  }

  return {
    name: "postgres",

    [BIND_PRESENCE_DB](db: DatabaseAdapter | undefined) {
      if (!boundAdapter && !directDb && !options.connectionString && db) {
        boundAdapter = db;
      }
    },

    async beat(beat: PresenceBeat): Promise<PresenceSnapshot> {
      const pg = await resolvePg();
      const now = clock();
      const cutoff = now - ttl;
      const doc = docKeyOf(beat.location);

      return pg.transaction(async (tx) => {
        if (doc) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('xenon-presence'), hashtext(${doc}))`);
        }

        // Prune silent tabs before evaluating locks or listing peers.
        await tx.delete(p).where(lt(p.seenAtMs, cutoff));

        const selfCond = and(eq(p.userId, beat.user.id), eq(p.tab, beat.tab))!;
        const [previous] = (await tx.select().from(p).where(selfCond).limit(1)) as PresenceRow[];
        const prevLoc = previous ? rowLocation(previous) : null;
        const moved = !previous || !sameLocation(prevLoc, beat.location);

        let editing = moved ? false : previous.editing;
        let version = beat.version ?? (moved ? null : (previous.version ?? null));
        let since = moved ? now : Number(previous.sinceMs);
        let takenOverBy: PresenceSnapshot["you"]["takenOverBy"] = moved ? null : (previous.takenOverBy ?? null);

        if (!doc || beat.intent === "view") {
          editing = false;
          takenOverBy = null;
        } else if (beat.intent === "takeover") {
          await tx
            .update(p)
            .set({
              editing: false,
              takenOverBy: { user: beat.user, at: now },
            })
            .where(and(eq(p.docKey, doc), eq(p.editing, true), not(selfCond)));
          editing = true;
          takenOverBy = null;
          since = now;
        } else if (!takenOverBy) {
          const [holder] = await tx
            .select({ userId: p.userId, tab: p.tab })
            .from(p)
            .where(and(eq(p.docKey, doc), eq(p.editing, true), not(selfCond)))
            .limit(1);
          if (!holder) {
            if (!editing) since = now;
            editing = true;
          } else {
            editing = false;
          }
        }

        const values = {
          userId: beat.user.id,
          tab: beat.tab,
          userData: beat.user,
          collection: beat.location?.collection ?? null,
          docId: beat.location?.id ?? null,
          docTitle: beat.location?.title ?? null,
          docKey: doc,
          editing,
          version,
          sinceMs: since,
          seenAtMs: now,
          takenOverBy,
        };

        await tx
          .insert(p)
          .values(values)
          .onConflictDoUpdate({
            target: [p.userId, p.tab],
            set: {
              userData: values.userData,
              collection: values.collection,
              docId: values.docId,
              docTitle: values.docTitle,
              docKey: values.docKey,
              editing: values.editing,
              version: values.version,
              sinceMs: values.sinceMs,
              seenAtMs: values.seenAtMs,
              takenOverBy: values.takenOverBy,
            },
          });

        const others = (await tx
          .select()
          .from(p)
          .where(not(selfCond))
          .orderBy(sql`${p.sinceMs} asc, ${p.userId} collate "C" asc, ${p.tab} collate "C" asc`)) as PresenceRow[];

        return {
          you: { editing, takenOverBy },
          peers: others.map(rowToPeer),
        };
      });
    },

    async leave(userId: string, tab: string): Promise<void> {
      const pg = await resolvePg();
      await pg.delete(p).where(and(eq(p.userId, userId), eq(p.tab, tab)));
    },

    async close(): Promise<void> {
      if (ownedConn) {
        await ownedConn.close();
        ownedConn = null;
        schemaReady = null;
      }
    },
  };
}
