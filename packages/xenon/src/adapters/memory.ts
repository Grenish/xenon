import { getSchema } from "better-auth/db";
import { compareStrings, compareValues, getPathValue, matchesWhere as matches, valueFor } from "./match";
import { createMemoryPlatformMethods } from "./memory-platform";
import { fallbackSearchText, scoreMemorySearch } from "./search";
import { SlugConflictError, UniqueConflictError, UpdateConflictError } from "./types";
import type { ApiKeyRecord, DatabaseAdapter, DatabaseInitOptions, DocumentRecord, FieldIndexSpec, VersionRecord } from "./types";

function uniqueFieldValue(data: Record<string, unknown>, spec: FieldIndexSpec): string | number | boolean | null {
  const raw = getPathValue(data, spec.path);
  if (spec.type === "text") return typeof raw === "string" ? raw : null;
  if (spec.type === "number") return typeof raw === "number" && Number.isFinite(raw) ? (Object.is(raw, -0) ? 0 : raw) : null;
  if (spec.type === "boolean") return typeof raw === "boolean" ? raw : null;
  return null;
}

/** Sets or clears an optional schedule column (kept absent when `null`, like the Postgres adapter). */
function setSchedule(record: DocumentRecord, key: "publishAt" | "unpublishAt" | "deletedAt", value: Date | null | undefined) {
  if (value === undefined) return;
  if (value === null) delete record[key];
  else record[key] = new Date(value);
}

/** Published reads hide rows whose scheduled unpublish time has passed (even before cron runs). */
function inTrashScope(record: DocumentRecord, trash: "exclude" | "include" | "only"): boolean {
  if (trash === "include") return true;
  return (record.deletedAt != null) === (trash === "only");
}

function expired(record: DocumentRecord, now: Date): boolean {
  return record.unpublishAt != null && record.unpublishAt.getTime() <= now.getTime();
}

function paginate<T>(rows: T[], limit: number, page: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(page) || page < 1) {
    throw new Error("[xenon] limit must be a nonnegative integer and page a positive integer.");
  }
  const totalDocs = rows.length;
  const totalPages = limit === 0 ? 1 : Math.max(1, Math.ceil(totalDocs / limit));
  const docs = page > totalPages ? [] : limit === 0 ? rows : rows.slice((page - 1) * limit, page * limit);
  return { docs: structuredClone(docs), totalDocs, limit, page, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 };
}

/** A deterministic, isolated adapter for development and interface conformance tests. */
export function memoryAdapter(): DatabaseAdapter {
  const records = new Map<string, DocumentRecord>();
  const versions = new Map<string, VersionRecord>();
  const apiKeys = new Map<string, ApiKeyRecord>();
  const searchIndex = new Map<string, { live: string; draft: string | null }>();
  const authRows: Record<string, Record<string, unknown>[]> = Object.create(null);
  const uniqueSpecs = new Map<string, FieldIndexSpec>();

  function assertUnique(
    candidate: Pick<DocumentRecord, "collection" | "slug" | "status" | "data" | "draftData">,
    id?: string,
  ) {
    if (candidate.slug !== null && [...records.values()].some((row) => row.collection === candidate.collection && row.slug === candidate.slug && row.id !== id)) {
      throw new SlugConflictError(candidate.collection, candidate.slug);
    }
    const candidateWorking = candidate.draftData ?? candidate.data;
    for (const spec of uniqueSpecs.values()) {
      if (spec.collection !== candidate.collection) continue;
      const workingVal = uniqueFieldValue(candidateWorking, spec);
      const liveVal = candidate.status === "published" ? uniqueFieldValue(candidate.data, spec) : null;
      if (workingVal === null && liveVal === null) continue;
      for (const row of records.values()) {
        if (row.collection !== candidate.collection || row.id === id) continue;
        if (workingVal !== null) {
          const otherWorking = uniqueFieldValue(row.draftData ?? row.data, spec);
          if (otherWorking === workingVal) throw new UniqueConflictError(spec.collection, spec.path);
        }
        if (liveVal !== null && row.status === "published") {
          const otherLive = uniqueFieldValue(row.data, spec);
          if (otherLive === liveVal) throw new UniqueConflictError(spec.collection, spec.path);
        }
      }
    }
  }

  return {
    name: "memory",
    async init(options?: DatabaseInitOptions) {
      for (const spec of options?.indexes ?? []) {
        if (!spec.unique) continue;
        const key = `${spec.collection}\0${spec.path.join(".")}`;
        uniqueSpecs.set(key, { ...spec, path: [...spec.path] });
      }
    },
    async find(args) {
      const { collection, source, where = {}, search, sort, limit = 10, page = 1 } = args;
      const now = args.now ?? new Date();
      const trash = args.trash ?? "exclude";
      const query = search?.trim() ?? "";
      const scores = query ? new Map<string, number>() : null;
      const rows = [...records.values()].filter((row) => {
        if (row.collection !== collection || !inTrashScope(row, trash)) return false;
        // Published reads skip drafts and documents whose scheduled unpublish has passed.
        if (source !== "draft" && (row.status !== "published" || expired(row, now))) return false;
        if (!matches(row, where, source, args.localization)) return false;
        if (!query) return true;
        const entry = searchIndex.get(row.id);
        const text = source === "draft" ? (entry?.draft ?? entry?.live ?? "") : (entry?.live ?? "");
        const score = scoreMemorySearch(text, query);
        if (score <= 0) return false;
        scores!.set(row.id, score);
        return true;
      });
      if (scores && !sort?.trim()) {
        rows.sort((left, right) => {
          const scoreDiff = (scores.get(right.id) ?? 0) - (scores.get(left.id) ?? 0);
          if (scoreDiff !== 0) return scoreDiff;
          const dateDiff = right.createdAt.getTime() - left.createdAt.getTime();
          return dateDiff || compareStrings(left.id, right.id);
        });
      } else {
        const effectiveSort = sort?.trim() || "-createdAt";
        const descending = effectiveSort.startsWith("-");
        const key = descending ? effectiveSort.slice(1) : effectiveSort;
        rows.sort((left, right) => {
          const a = valueFor(left, key, source, args.localization);
          const b = valueFor(right, key, source, args.localization);
          if (a == null && b != null) return 1;
          if (a != null && b == null) return -1;
          const comparison = compareValues(a, b) ?? 0;
          return (descending ? -comparison : comparison) || compareStrings(left.id, right.id);
        });
      }
      return paginate(rows, limit, page);
    },
    async findById(collection, id) {
      const record = records.get(id);
      return record?.collection === collection ? structuredClone(record) : null;
    },
    async create(input) {
      const id = input.id?.trim() ? input.id.trim() : crypto.randomUUID();
      if (records.has(id)) {
        throw new Error(`[xenon] Document ID "${id}" already exists.`);
      }
      assertUnique(input);
      const timestamp = new Date();
      const { publishAt, unpublishAt, deletedAt } = input;
      const record: DocumentRecord = {
        id,
        collection: input.collection,
        slug: input.slug,
        status: input.status,
        data: structuredClone(input.data),
        draftData: structuredClone(input.draftData),
        createdAt: timestamp,
        updatedAt: new Date(timestamp),
      };
      setSchedule(record, "publishAt", publishAt);
      setSchedule(record, "unpublishAt", unpublishAt);
      setSchedule(record, "deletedAt", deletedAt);
      records.set(record.id, record);
      searchIndex.set(record.id, {
        live: input.searchText !== undefined ? (input.searchText ?? "") : fallbackSearchText(record.slug, record.data),
        draft: input.draftSearchText !== undefined
          ? input.draftSearchText
          : record.draftData !== null
            ? fallbackSearchText(record.slug, record.draftData)
            : null,
      });
      return structuredClone(record);
    },
    async update(collection, id, input, options) {
      const previous = records.get(id);
      if (!previous || previous.collection !== collection) return null;
      if (options?.ifUpdatedAt && previous.updatedAt.getTime() !== options.ifUpdatedAt.getTime()) {
        throw new UpdateConflictError(collection, id);
      }
      const record = structuredClone(previous);
      if (input.slug !== undefined) record.slug = input.slug;
      if (input.status !== undefined) record.status = input.status;
      if (input.data !== undefined) record.data = structuredClone(input.data);
      if (input.draftData !== undefined) record.draftData = structuredClone(input.draftData);
      setSchedule(record, "publishAt", input.publishAt);
      setSchedule(record, "unpublishAt", input.unpublishAt);
      setSchedule(record, "deletedAt", input.deletedAt);
      assertUnique(record, id);
      // Strictly increasing, so updatedAt works as the record's version (see DatabaseAdapter.update).
      record.updatedAt = new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1));
      records.set(id, record);
      const prevSearch = searchIndex.get(id) ?? { live: "", draft: null };
      const live = input.searchText !== undefined
        ? (input.searchText ?? "")
        : input.data !== undefined
          ? fallbackSearchText(record.slug, record.data)
          : prevSearch.live;
      const draft = input.draftSearchText !== undefined
        ? input.draftSearchText
        : input.draftData !== undefined
          ? (record.draftData !== null ? fallbackSearchText(record.slug, record.draftData) : null)
          : prevSearch.draft;
      searchIndex.set(id, { live, draft });
      return structuredClone(record);
    },
    async delete(collection, id) {
      if (records.get(id)?.collection !== collection) return false;
      searchIndex.delete(id);
      return records.delete(id);
    },
    async createVersion(input) {
      let last = 0;
      for (const v of versions.values()) {
        if (v.collection === input.collection && v.documentId === input.documentId) last = Math.max(last, v.createdAt.getTime());
      }
      const version: VersionRecord = {
        ...structuredClone(input),
        id: crypto.randomUUID(),
        // Strictly increasing per document, so versions order without ties.
        createdAt: new Date(Math.max(Date.now(), last + 1)),
      };
      versions.set(version.id, version);
      return structuredClone(version);
    },
    async findVersions({ collection, documentId, limit = 10, page = 1 }) {
      const rows = [...versions.values()]
        .filter((v) => v.collection === collection && v.documentId === documentId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return paginate(rows, limit, page);
    },
    async findVersionById(collection, id) {
      const version = versions.get(id);
      return version?.collection === collection ? structuredClone(version) : null;
    },
    async deleteVersions(collection, documentId, options) {
      const keep = Math.max(0, Math.floor(options?.keep ?? 0));
      const rows = [...versions.values()]
        .filter((v) => v.collection === collection && v.documentId === documentId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const doomed = rows.slice(keep);
      for (const v of doomed) versions.delete(v.id);
      return doomed.length;
    },
    async updateVersionData(collection, id, data) {
      const existing = versions.get(id);
      if (!existing || existing.collection !== collection) return false;
      existing.data = structuredClone(data);
      return true;
    },
    async findDue({ now, limit }) {
      const at = now.getTime();
      const dueAt = (r: DocumentRecord) => Math.min(
        r.publishAt ? r.publishAt.getTime() : Infinity,
        r.unpublishAt && r.status === "published" ? r.unpublishAt.getTime() : Infinity,
      );
      const rows = [...records.values()]
        .filter((r) => r.deletedAt == null && dueAt(r) <= at)
        .sort((a, b) => dueAt(a) - dueAt(b) || compareStrings(a.id, b.id));
      return structuredClone(limit > 0 ? rows.slice(0, limit) : rows);
    },
    async createApiKey(input) {
      if ([...apiKeys.values()].some((k) => k.hash === input.hash)) throw new Error("[xenon] Duplicate API key hash.");
      const record: ApiKeyRecord = {
        ...structuredClone(input),
        id: crypto.randomUUID(),
        createdAt: new Date(),
        lastUsedAt: null,
        revokedAt: null,
      };
      apiKeys.set(record.id, record);
      return structuredClone(record);
    },
    async findApiKeyByHash(hash) {
      for (const key of apiKeys.values()) if (key.hash === hash) return structuredClone(key);
      return null;
    },
    async listApiKeys() {
      return structuredClone(
        [...apiKeys.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareStrings(a.id, b.id)),
      );
    },
    async updateApiKey(id, patch) {
      const key = apiKeys.get(id);
      if (!key) return null;
      if (patch.name !== undefined) key.name = patch.name;
      if (patch.lastUsedAt !== undefined) key.lastUsedAt = new Date(patch.lastUsedAt);
      if (patch.revokedAt !== undefined) key.revokedAt = patch.revokedAt === null ? null : new Date(patch.revokedAt);
      return structuredClone(key);
    },
    async deleteApiKey(id) {
      return apiKeys.delete(id);
    },
    async getAuthDatabase(options) {
      for (const model of Object.keys(getSchema(options))) authRows[model] ??= [];
      // Dynamic, like better-auth's own import of it: a static import of this `sideEffects: false` module is
      // dropped by esbuild (wrangler) when the module is also imported dynamically, leaving it undefined on Workers.
      const { memoryAdapter: betterAuthMemoryAdapter } = await import("better-auth/adapters/memory");
      return betterAuthMemoryAdapter(authRows);
    },
    ...createMemoryPlatformMethods(),
  };
}
