import { isXenonError } from "../core/errors";
import type { AnyGlobal } from "../core/global";
import type { AccessFn, AnyCollection, Field, FieldsMap, XenonUser } from "../core/types";
import { type AccessOp, evaluateAccess } from "../server/access";
import { type FieldAccessMode, hasFieldAccess } from "../server/field-access";

export function isUploadCollection(collection: AnyCollection): boolean {
  return collection.upload !== undefined && collection.upload !== false;
}

export function draftsEnabledCollection(collection: AnyCollection): boolean {
  return collection.drafts !== false && !isUploadCollection(collection);
}

export function draftsEnabledGlobal(global: AnyGlobal): boolean {
  return global.drafts !== false;
}

/** Whether `user` (role access function + API-key scopes) can run `op` on at least some documents. */
export async function allowsAccessOp(
  kind: "collections" | "globals",
  slug: string,
  fn: AccessFn | undefined,
  op: AccessOp,
  user: XenonUser,
): Promise<boolean> {
  try {
    await evaluateAccess(kind, slug, fn, op, { user }, false);
    return true;
  } catch (err) {
    if (isXenonError(err) && (err.code === "FORBIDDEN" || err.code === "UNAUTHORIZED")) {
      return false;
    }
    throw err;
  }
}

function childFieldMaps(field: Field): FieldsMap[] {
  if (field.type === "group" || field.type === "array") return [field.fields];
  if (field.type === "blocks") return field.blocks.map((b) => b.fields);
  return [];
}

function* walkFields(fields: FieldsMap): Generator<Field> {
  for (const field of Object.values(fields) as Field[]) {
    yield field;
    for (const child of childFieldMaps(field)) yield* walkFields(child);
  }
}

/**
 * Evaluates field-level `access[mode]` for `user` at schema-introspection time (no document yet).
 * Any function that returns a non-`true` value or throws (e.g. dereferencing `doc`) fails closed.
 */
export async function deniedFieldsForUser(
  fields: FieldsMap,
  mode: FieldAccessMode,
  user: XenonUser,
): Promise<Set<Field>> {
  const denied = new Set<Field>();
  if (!hasFieldAccess(fields)) return denied;
  const checks: Promise<void>[] = [];
  for (const field of walkFields(fields)) {
    const fn = field.access?.[mode];
    if (!fn) continue;
    checks.push(
      (async () => {
        try {
          if ((await fn({ user })) !== true) denied.add(field);
        } catch {
          denied.add(field);
        }
      })(),
    );
  }
  await Promise.all(checks);
  return denied;
}

export interface CollectionPermissions {
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canPublish: boolean;
  canUnpublish: boolean;
  deniedRead: Set<Field>;
  deniedCreate: Set<Field>;
  deniedUpdate: Set<Field>;
}

export interface GlobalPermissions {
  canRead: boolean;
  canUpdate: boolean;
  canPublish: boolean;
  canUnpublish: boolean;
  deniedRead: Set<Field>;
  deniedUpdate: Set<Field>;
}

export interface PermissionFlags {
  allowPublish: boolean;
  allowDelete: boolean;
}

/** Computes all effective MCP collection permissions and field denials for a single API-key principal. */
export async function resolveCollectionPermissions(
  collection: AnyCollection,
  user: XenonUser,
  flags: PermissionFlags,
): Promise<CollectionPermissions> {
  const upload = isUploadCollection(collection);
  const [canRead, canCreateRaw, canUpdate, canDelete] = await Promise.all([
    allowsAccessOp("collections", collection.slug, collection.access?.read, "read", user),
    upload ? Promise.resolve(false) : allowsAccessOp("collections", collection.slug, collection.access?.create, "create", user),
    allowsAccessOp("collections", collection.slug, collection.access?.update, "update", user),
    flags.allowDelete
      ? allowsAccessOp("collections", collection.slug, collection.access?.delete, "delete", user)
      : Promise.resolve(false),
  ]);

  const canCreate = canCreateRaw && !upload;
  const drafts = draftsEnabledCollection(collection);
  const canPublish = flags.allowPublish && drafts && canUpdate;
  const canUnpublish = canPublish;

  const [deniedRead, deniedCreate, deniedUpdate] = await Promise.all([
    canRead ? deniedFieldsForUser(collection.fields, "read", user) : Promise.resolve(new Set<Field>()),
    canCreate ? deniedFieldsForUser(collection.fields, "create", user) : Promise.resolve(new Set<Field>()),
    canUpdate || canRead ? deniedFieldsForUser(collection.fields, "update", user) : Promise.resolve(new Set<Field>()),
  ]);

  return {
    canRead,
    canCreate,
    canUpdate,
    canDelete,
    canPublish,
    canUnpublish,
    deniedRead,
    deniedCreate,
    deniedUpdate,
  };
}

/** Computes all effective MCP global permissions and field denials for a single API-key principal. */
export async function resolveGlobalPermissions(
  global: AnyGlobal,
  user: XenonUser,
  flags: Pick<PermissionFlags, "allowPublish">,
): Promise<GlobalPermissions> {
  const [canRead, canUpdate] = await Promise.all([
    allowsAccessOp("globals", global.slug, global.access?.read, "read", user),
    allowsAccessOp("globals", global.slug, global.access?.update, "update", user),
  ]);

  const drafts = draftsEnabledGlobal(global);
  const canPublish = flags.allowPublish && drafts && canUpdate;
  const canUnpublish = canPublish;

  const [deniedRead, deniedUpdate] = await Promise.all([
    canRead ? deniedFieldsForUser(global.fields, "read", user) : Promise.resolve(new Set<Field>()),
    canUpdate || canRead ? deniedFieldsForUser(global.fields, "update", user) : Promise.resolve(new Set<Field>()),
  ]);

  return {
    canRead,
    canUpdate,
    canPublish,
    canUnpublish,
    deniedRead,
    deniedUpdate,
  };
}
