/**
 * Field-level access (#19). Each field's `access.read|create|update` function runs once per
 * document; the result applies to the field wherever it occurs (every array row / block of it).
 */
import { XenonError } from "../core/errors";
import type { Field, FieldAccessArgs, FieldsMap } from "../core/types";
import type { Where } from "../adapters/types";

type AnyDoc = Record<string, unknown>;
export type FieldAccessMode = "read" | "create" | "update";

const isRecord = (v: unknown): v is AnyDoc => typeof v === "object" && v !== null && !Array.isArray(v);

/** Nested field maps of a container field (a group's / array's fields, each block's fields). */
function childMaps(field: Field): FieldsMap[] {
  if (field.type === "group" || field.type === "array") return [field.fields];
  if (field.type === "blocks") return field.blocks.map((b) => b.fields);
  return [];
}

function* walk(fields: FieldsMap): Generator<Field> {
  for (const field of Object.values(fields) as Field[]) {
    yield field;
    for (const map of childMaps(field)) yield* walk(map);
  }
}

const withAccessCache = new WeakMap<FieldsMap, boolean>();

/** Whether any field (at any depth) declares `access`. Cached per field map. */
export function hasFieldAccess(fields: FieldsMap): boolean {
  let cached = withAccessCache.get(fields);
  if (cached === undefined) {
    cached = false;
    for (const field of walk(fields)) {
      if ((field as { access?: unknown }).access) {
        cached = true;
        break;
      }
    }
    withAccessCache.set(fields, cached);
  }
  return cached;
}

/** Fields whose `access[mode]` denies `args` (functions run once each; a throw denies). */
export async function deniedFields(fields: FieldsMap, mode: FieldAccessMode, args: FieldAccessArgs): Promise<Set<Field>> {
  const denied = new Set<Field>();
  if (!hasFieldAccess(fields)) return denied;
  const checks: Promise<void>[] = [];
  for (const field of walk(fields)) {
    const fn = (field as { access?: Partial<Record<FieldAccessMode, (a: FieldAccessArgs) => unknown>> }).access?.[mode];
    if (!fn) continue;
    checks.push(
      (async () => {
        if ((await fn(args)) !== true) denied.add(field);
      })(),
    );
  }
  await Promise.all(checks);
  return denied;
}

/** Calls `visit(fields, key, field, container)` for every denied field in `data`, descending into containers. */
function eachDenied(
  fields: FieldsMap,
  data: AnyDoc,
  denied: Set<Field>,
  visit: (key: string, container: AnyDoc, field: Field, path: (string | number)[]) => void,
  path: (string | number)[] = [],
): void {
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    if (denied.has(field)) {
      visit(key, data, field, [...path, key]);
      continue;
    }
    const value = data[key];
    if (field.type === "group" && isRecord(value)) {
      eachDenied(field.fields, value, denied, visit, [...path, key]);
    } else if (field.type === "array" && Array.isArray(value)) {
      value.forEach((row, i) => {
        if (isRecord(row)) eachDenied(field.fields, row, denied, visit, [...path, key, i]);
      });
    } else if (field.type === "blocks" && Array.isArray(value)) {
      value.forEach((row, i) => {
        if (!isRecord(row)) return;
        const block = field.blocks.find((b) => b.slug === row.blockType);
        if (block) eachDenied(block.fields, row, denied, visit, [...path, key, i]);
      });
    }
  }
}

/** Removes denied fields from a document (in place) and returns it. */
export function stripFields(fields: FieldsMap, doc: AnyDoc, denied: Set<Field>): AnyDoc {
  if (denied.size) eachDenied(fields, doc, denied, (key, container) => void delete container[key]);
  return doc;
}

/** A deep copy of `data` without denied fields (submitted values on create are ignored). */
export function withoutDenied(fields: FieldsMap, data: AnyDoc, denied: Set<Field>): AnyDoc {
  if (!denied.size) return data;
  return stripFields(fields, structuredClone(data), denied);
}

/**
 * The merged update with every denied field put back to its stored value (or removed when nothing
 * was stored). Rows of arrays / blocks are matched by their `id`; a new row loses denied values.
 * `unreadable` fields (the user can't read them, so they were never sent back) keep their stored
 * value when the submitted data leaves them out (e.g. inside a replaced array row).
 */
export function restoreDenied(fields: FieldsMap, merged: AnyDoc, stored: AnyDoc, denied: Set<Field>, unreadable: Set<Field> = new Set()): AnyDoc {
  if (!denied.size && !unreadable.size) return merged;
  const out = structuredClone(merged);
  restoreInto(fields, out, stored, denied, unreadable);
  return out;
}

function restoreInto(fields: FieldsMap, target: AnyDoc, stored: AnyDoc | undefined, denied: Set<Field>, unreadable: Set<Field>): void {
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    const before = stored?.[key];
    if (denied.has(field) || (unreadable.has(field) && !Object.hasOwn(target, key))) {
      if (before === undefined) delete target[key];
      else target[key] = structuredClone(before);
      continue;
    }
    const value = target[key];
    if (field.type === "group" && isRecord(value)) {
      restoreInto(field.fields, value, isRecord(before) ? before : undefined, denied, unreadable);
    } else if ((field.type === "array" || field.type === "blocks") && Array.isArray(value)) {
      const oldRows = new Map<unknown, AnyDoc>();
      if (Array.isArray(before)) for (const row of before) if (isRecord(row) && row.id !== undefined) oldRows.set(row.id, row);
      for (const row of value) {
        if (!isRecord(row)) continue;
        const map = field.type === "array" ? field.fields : field.blocks.find((b) => b.slug === row.blockType)?.fields;
        if (!map) continue;
        const old = row.id !== undefined ? oldRows.get(row.id) : undefined;
        restoreInto(map, row, old && (field.type === "array" || old.blockType === row.blockType) ? old : undefined, denied, unreadable);
      }
    }
  }
}

/**
 * Dot paths (schema paths, no row indexes: `seo.title`, `items.caption`) of the denied fields, for the
 * admin form (hidden / read-only fields).
 */
export function deniedPaths(fields: FieldsMap, denied: Set<Field>, prefix = ""): string[] {
  if (!denied.size) return [];
  const out: string[] = [];
  for (const [key, field] of Object.entries(fields) as [string, Field][]) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (denied.has(field)) {
      out.push(path);
      continue;
    }
    if (field.type === "group" || field.type === "array") out.push(...deniedPaths(field.fields, denied, path));
    else if (field.type === "blocks") {
      for (const block of field.blocks) out.push(...deniedPaths(block.fields, denied, `${path}.${block.slug}`));
    }
  }
  return [...new Set(out)];
}

/** Throws when `where` or `sort` reference a field the user can't read (it would leak its values). */
export function assertQueryable(fields: FieldsMap, denied: Set<Field>, where: Where | undefined, sort: string | undefined): void {
  if (!denied.size) return;
  const blocked = deniedPaths(fields, denied);
  const check = (path: string) => {
    const hit = blocked.find((p) => path === p || path.startsWith(`${p}.`));
    if (hit) throw new XenonError("FORBIDDEN", `You can't filter or sort by "${path}".`);
  };
  const visit = (w: Where | undefined) => {
    if (!w) return;
    for (const [key, value] of Object.entries(w)) {
      if (value === undefined) continue;
      if (key === "and" || key === "or") (value as Where[]).forEach(visit);
      else check(key);
    }
  };
  visit(where);
  if (sort) check(sort.replace(/^-/, ""));
}
