import { XenonConfigError } from "./errors";
import { validateLocalization } from "./localization";
import type { AnyGlobal } from "./global";
import { validateGlobalsConfig } from "./global";
import type { AnyBlock, AnyCollection, Field, XenonAuthConfig, XenonConfig, XenonConfigInput } from "./types";
import { SYSTEM_KEYS, UPLOAD_KEYS } from "./types";
import { AI_TASKS, AI_TEXT_FIELD_TYPES, isAiTask } from "./ai";
import { MIN_AUTOSAVE_INTERVAL } from "./collection";
import { applyPlugins, type PluginCollections, type PluginGlobals, type XenonPlugin } from "./plugins";
import { CONDITION_OPERATORS } from "./condition";
import { COLLECTION_HOOK_NAMES, FIELD_HOOK_NAMES } from "./hooks";
import { isJsonValue, selectOptionValues, validateFieldValue } from "./validation";

export { XenonConfigError } from "./errors";

const SLUG_RE = /^[a-z][a-z0-9-]*$/;
const RESERVED_KEYS = new Set<string>(SYSTEM_KEYS);
/** Collide with REST routes (`{api}/auth/*`, `{api}/globals/*`). `_`-prefixed slugs are already invalid. */
const RESERVED_COLLECTION_SLUGS = new Set(["auth", "globals"]);
const UPLOAD_KEY_SET = new Set<string>(UPLOAD_KEYS);

function fail(collection: string, path: string | null, message: string): never {
  const where = path ? `collection "${collection}" → field "${path}"` : `collection "${collection}"`;
  throw new XenonConfigError(`[xenon] Invalid config in ${where}: ${message}`);
}

function isUploadCollection(c: AnyCollection): boolean {
  return c.upload !== undefined && c.upload !== false;
}

const BLOCK_SLUG_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const ROW_KEYS = new Set(["id"]);
const BLOCK_KEYS = new Set(["id", "blockType"]);
const INDEXABLE_FIELD_TYPES = new Set([
  "text",
  "number",
  "boolean",
  "select",
  "date",
  "email",
  "url",
  "media",
  "relation",
]);

/** `hooks` must be an object of known hook names, each a function or an array of functions. */
function validateHooks(slug: string, at: string | null, hooks: unknown, names: readonly string[]): void {
  if (hooks === undefined) return;
  const label = at ? "hooks" : "collection hooks";
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) fail(slug, at, `${label} must be an object.`);
  for (const [name, value] of Object.entries(hooks)) {
    if (!names.includes(name)) fail(slug, at, `unknown hook "${name}" (expected ${names.join(", ")}).`);
    if (value === undefined) continue;
    const list = Array.isArray(value) ? value : [value];
    if (list.some((fn) => typeof fn !== "function")) fail(slug, at, `hooks.${name} must be a function or an array of functions.`);
  }
}

function validateRows(slug: string, path: string, field: { minRows?: number; maxRows?: number }): void {
  for (const k of ["minRows", "maxRows"] as const) {
    const v = field[k];
    if (v !== undefined && (!Number.isInteger(v) || v < 0)) fail(slug, path, `${k} must be a non-negative integer.`);
  }
  if (field.minRows !== undefined && field.maxRows !== undefined && field.minRows > field.maxRows) {
    fail(slug, path, `minRows (${field.minRows}) is greater than maxRows (${field.maxRows}).`);
  }
}

function validateCondition(slug: string, at: string, self: string, condition: unknown, siblings: Record<string, Field>, depth = 0): void {
  const bad = (message: string) => fail(slug, at, `invalid admin.condition: ${message}`);
  if (depth > 8) bad("nested too deeply.");
  if (typeof condition !== "object" || condition === null || Array.isArray(condition)) bad("expected an object like { status: { equals: \"live\" } }.");
  if (depth === 0 && !isJsonValue(condition)) bad("must be plain JSON (no functions, dates or undefined), so the admin can evaluate it.");
  for (const [key, value] of Object.entries(condition as Record<string, unknown>)) {
    if (key === "and" || key === "or") {
      if (!Array.isArray(value) || value.length === 0) bad(`"${key}" must be a non-empty array of conditions.`);
      for (const part of value as unknown[]) validateCondition(slug, at, self, part, siblings, depth + 1);
      continue;
    }
    if (key === self) bad(`a field cannot depend on itself ("${key}").`);
    if (!Object.hasOwn(siblings, key)) {
      bad(`"${key}" is not a sibling field. Conditions refer to fields next to this one (${Object.keys(siblings).filter((k) => k !== self).join(", ") || "none"}).`);
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) bad(`"${key}" needs operators, e.g. { equals: ... }.`);
    const ops = value as Record<string, unknown>;
    if (Object.keys(ops).length === 0) bad(`"${key}" needs at least one operator.`);
    for (const [op, operand] of Object.entries(ops)) {
      if (!CONDITION_OPERATORS.has(op)) bad(`unknown operator "${op}" on "${key}" (use ${[...CONDITION_OPERATORS].join(", ")}).`);
      if ((op === "in" || op === "not_in") && !Array.isArray(operand)) bad(`"${op}" on "${key}" needs an array.`);
      if (op === "exists" && typeof operand !== "boolean") bad(`"exists" on "${key}" needs true or false.`);
    }
  }
}

/**
 * Validates a map of fields. `path` is the dotted path of the containing field (`""` at the top level);
 * `reserved` are keys the container manages itself (system fields, row `id`, `blockType`).
 */
function validateFields(
  slug: string,
  fields: Record<string, Field>,
  path: string,
  reserved: Set<string>,
  bySlug: Map<string, AnyCollection>,
  inRepeater = false,
): void {
  if (path && Object.keys(fields).length === 0) fail(slug, path, `needs at least one field.`);
  for (const [key, field] of Object.entries(fields)) {
    const at = path ? `${path}.${key}` : key;
    if (typeof field !== "object" || field === null || typeof field.type !== "string") {
      fail(slug, at, `not a field: use a field helper such as text().`);
    }
    if (reserved.has(key)) {
      fail(slug, at, `"${key}" is reserved here (${[...reserved].join(", ")}).`);
    }
    if (key.startsWith("_")) {
      fail(slug, at, `field names starting with "_" are reserved.`);
    }
    if (key.includes(".")) {
      fail(slug, at, `field names cannot contain ".".`);
    }

    const indexable = field as { index?: unknown; unique?: unknown; hasMany?: unknown };
    if (indexable.index !== undefined && typeof indexable.index !== "boolean") {
      fail(slug, at, `index must be a boolean.`);
    }
    if (indexable.unique !== undefined && typeof indexable.unique !== "boolean") {
      fail(slug, at, `unique must be a boolean.`);
    }
    if (indexable.index === true || indexable.unique === true) {
      const opt = indexable.unique === true ? "unique" : "index";
      if (inRepeater) {
        fail(slug, at, `${opt} cannot be set on fields inside array or blocks.`);
      }
      if (!INDEXABLE_FIELD_TYPES.has(field.type)) {
        fail(slug, at, `${opt} is not supported on "${field.type}" fields.`);
      }
      if (indexable.hasMany === true) {
        fail(slug, at, `${opt} cannot be set on hasMany fields.`);
      }
    }

    if (field.admin?.condition !== undefined) validateCondition(slug, at, key, field.admin.condition, fields);
    const component = field.admin?.component;
    if (component !== undefined && (typeof component !== "string" || !/^[\w:./-]{1,100}$/.test(component))) {
      fail(slug, at, `admin.component must be a component key such as "color-picker" (letters, digits, "-", "_", ":", "." or "/").`);
    }
    if (field.admin?.ai !== undefined) validateFieldAi(slug, at, field);
    validateHooks(slug, at, (field as { hooks?: unknown }).hooks, FIELD_HOOK_NAMES);

    switch (field.type) {
      case "select": {
        const values = selectOptionValues(field.options);
        if (values.length === 0) fail(slug, at, `select fields need at least one option.`);
        const dup = values.find((v, i) => values.indexOf(v) !== i);
        if (dup !== undefined) fail(slug, at, `duplicate select option value "${dup}".`);
        break;
      }
      case "relation":
      case "media": {
        const target = bySlug.get(field.relationTo);
        if (!target) fail(slug, at, `relationTo "${field.relationTo}" does not match any collection.`);
        if (field.type === "media" && !isUploadCollection(target)) {
          fail(slug, at, `media fields must target an upload collection; "${field.relationTo}" is not one.`);
        }
        break;
      }
      case "date":
        for (const k of ["min", "max"] as const) {
          const v = field[k];
          if (v !== undefined && validateFieldValue({ type: "date", time: field.time } as Field, v)) {
            fail(slug, at, `${k} "${v}" is not a valid ${field.time ? "ISO-8601 date-time" : "YYYY-MM-DD date"}.`);
          }
        }
        break;
      case "url":
        if (field.protocols !== undefined && field.protocols.length === 0) fail(slug, at, `protocols cannot be empty.`);
        break;
      case "json":
        if (field.schema !== undefined && typeof field.schema?.["~standard"]?.validate !== "function") {
          fail(slug, at, `schema must be a Standard Schema (e.g. a Zod schema).`);
        }
        break;
      case "group":
        if ("defaultValue" in field && field.defaultValue !== undefined) fail(slug, at, `groups cannot have a defaultValue; set defaults on their fields.`);
        validateFields(slug, field.fields as Record<string, Field>, at, new Set(), bySlug, inRepeater);
        break;
      case "array":
        validateRows(slug, at, field);
        validateFields(slug, field.fields as Record<string, Field>, at, ROW_KEYS, bySlug, true);
        break;
      case "blocks": {
        validateRows(slug, at, field);
        if (field.blocks.length === 0) fail(slug, at, `blocks fields need at least one block.`);
        validateBlockList(slug, at, field.blocks, BLOCK_KEYS, bySlug);
        break;
      }
      case "richText": {
        const blocks = (field as { blocks?: unknown }).blocks;
        if (blocks === undefined) break;
        if (!Array.isArray(blocks)) fail(slug, at, `richText blocks must be an array of defineBlock() blocks.`);
        validateBlockList(slug, at, blocks as readonly AnyBlock[], new Set(), bySlug);
        for (const block of blocks as readonly AnyBlock[]) assertPlainBlockFields(slug, `${at}[${block.slug}]`, block.fields as Record<string, Field>);
        break;
      }
    }

    if (field.defaultValue !== undefined) {
      const error = validateFieldValue(field, field.defaultValue);
      if (error) fail(slug, at, `invalid defaultValue: ${error}`);
    }
  }
}

function validateBlockList(slug: string, at: string, blocks: readonly AnyBlock[], reserved: Set<string>, bySlug: Map<string, AnyCollection>): void {
  const seen = new Set<string>();
  for (const block of blocks) {
    if (typeof block !== "object" || block === null || typeof block.fields !== "object") {
      fail(slug, at, `not a block: use defineBlock().`);
    }
    if (typeof block.slug !== "string" || !BLOCK_SLUG_RE.test(block.slug)) {
      fail(slug, at, `invalid block slug "${String(block.slug)}": use letters, digits, "-" and "_", starting with a letter.`);
    }
    if (seen.has(block.slug)) fail(slug, at, `duplicate block slug "${block.slug}".`);
    seen.add(block.slug);
    validateFields(slug, block.fields as Record<string, Field>, `${at}[${block.slug}]`, reserved, bySlug, true);
  }
}

/**
 * Blocks embedded in rich text are plain data inside one JSON value: field hooks and field-level
 * access don't run there, so they're rejected instead of being silently ignored.
 */
function assertPlainBlockFields(slug: string, at: string, fields: Record<string, Field>): void {
  for (const [key, field] of Object.entries(fields)) {
    const path = `${at}.${key}`;
    if ((field as { hooks?: unknown }).hooks !== undefined) fail(slug, path, `field hooks aren't supported inside rich text blocks.`);
    if ((field as { access?: unknown }).access !== undefined) fail(slug, path, `field access isn't supported inside rich text blocks.`);
    if (field.type === "group" || field.type === "array") assertPlainBlockFields(slug, path, field.fields as Record<string, Field>);
    if (field.type === "blocks") for (const b of field.blocks) assertPlainBlockFields(slug, `${path}[${b.slug}]`, b.fields as Record<string, Field>);
  }
}

function validateCollection(c: AnyCollection, bySlug: Map<string, AnyCollection>): void {
  const slug = c.slug;
  const fields = c.fields as Record<string, Field>;
  const reserved = new Set<string>(RESERVED_KEYS);
  if (isUploadCollection(c)) for (const k of UPLOAD_KEY_SET) reserved.add(k);
  validateFields(slug, fields, "", reserved, bySlug);
  validateHooks(slug, null, c.hooks, COLLECTION_HOOK_NAMES);

  if (c.slugFrom !== undefined) {
    const f = fields[c.slugFrom];
    if (!f || f.type !== "text") {
      fail(slug, null, `slugFrom "${c.slugFrom}" must reference a text field.`);
    }
  }
  if (c.admin?.useAsTitle !== undefined && !(c.admin.useAsTitle in fields)) {
    fail(slug, null, `admin.useAsTitle "${c.admin.useAsTitle}" is not a field.`);
  }
  for (const col of c.admin?.defaultColumns ?? []) {
    if (!(col in fields) && !RESERVED_KEYS.has(col)) {
      fail(slug, null, `admin.defaultColumns entry "${col}" is not a field or system field.`);
    }
  }
  if (c.admin?.previewUrl !== undefined && typeof c.admin.previewUrl !== "function") {
    fail(slug, null, `admin.previewUrl must be a function.`);
  }
  if (c.url !== undefined && typeof c.url !== "function") {
    fail(slug, null, `url must be a function that returns the document's public URL.`);
  }
  validateVersioning(c);
}

function validateVersioning(c: AnyCollection): void {
  const slug = c.slug;
  const versions = c.versions as unknown;
  if (versions !== undefined && typeof versions !== "boolean") {
    if (typeof versions !== "object" || versions === null || Array.isArray(versions)) {
      fail(slug, null, "versions must be a boolean or { max?: number }.");
    }
    for (const key of Object.keys(versions)) {
      if (key !== "max") fail(slug, null, `unknown versions option "${key}".`);
    }
    const max = (versions as { max?: unknown }).max;
    if (max !== undefined && (typeof max !== "number" || !Number.isInteger(max) || max < 1)) {
      fail(slug, null, "versions.max must be a positive integer.");
    }
  }
  if (versions && isUploadCollection(c)) fail(slug, null, "versions are not supported on upload collections.");
  if (c.trash !== undefined && typeof c.trash !== "boolean") fail(slug, null, "trash must be a boolean.");

  const autosave = c.admin?.autosave as unknown;
  if (autosave === undefined || autosave === false) return;
  if (autosave !== true) {
    if (typeof autosave !== "object" || autosave === null || Array.isArray(autosave)) {
      fail(slug, null, "admin.autosave must be a boolean or { interval?: number }.");
    }
    for (const key of Object.keys(autosave)) {
      if (key !== "interval") fail(slug, null, `unknown admin.autosave option "${key}".`);
    }
    const interval = (autosave as { interval?: unknown }).interval;
    if (interval !== undefined && (typeof interval !== "number" || !Number.isInteger(interval) || interval < MIN_AUTOSAVE_INTERVAL)) {
      fail(slug, null, `admin.autosave.interval must be an integer of at least ${MIN_AUTOSAVE_INTERVAL} (ms).`);
    }
  }
  if (c.drafts === false || isUploadCollection(c)) fail(slug, null, "admin.autosave needs drafts (it saves drafts).");
}

/**
 * Defines the XenonCMS config. Validates the collection graph eagerly so mistakes
 * surface at boot (or build) time instead of on the first request.
 */
export function defineConfig<
  const Cs extends readonly AnyCollection[],
  // No default: with one, TypeScript stops inferring plugin tuples built from generic calls.
  // biome-ignore lint/suspicious/noExplicitAny: any plugin, whatever it adds.
  const Ps extends readonly XenonPlugin<any>[],
  const Gs extends readonly AnyGlobal[] = readonly [],
>(
  input: Omit<XenonConfigInput<Cs, Gs>, "plugins"> & { plugins?: Ps },
): XenonConfig<PluginCollections<Cs, Ps>, PluginGlobals<Gs, Ps>> {
  // Plugins first, so what they add is validated like everything else.
  const config = applyPlugins(input as XenonConfigInput, (message) => new XenonConfigError(message)) as XenonConfigInput<Cs, Gs>;
  const bySlug = new Map<string, AnyCollection>();
  for (const c of config.collections) {
    if (typeof c.slug !== "string" || !SLUG_RE.test(c.slug)) {
      throw new XenonConfigError(
        `[xenon] Invalid collection slug "${String(c.slug)}": use lowercase letters, digits and dashes, starting with a letter.`,
      );
    }
    if (RESERVED_COLLECTION_SLUGS.has(c.slug)) {
      throw new XenonConfigError(`[xenon] Collection slug "${c.slug}" is reserved.`);
    }
    if (bySlug.has(c.slug)) {
      throw new XenonConfigError(`[xenon] Duplicate collection slug "${c.slug}".`);
    }
    bySlug.set(c.slug, c);
  }
  for (const c of config.collections) validateCollection(c, bySlug);
  validateGlobalsConfig(config.globals, bySlug, validateFields, (msg) => new XenonConfigError(msg));
  validateLocalization(config);
  validateRoles(config.auth?.roles);
  validateAiConfig(config.ai);
  validateOpenApiConfig(config.openapi);
  const mcpPath = config.mcp?.path;
  if (mcpPath && bySlug.has(mcpPath)) {
    throw new XenonConfigError(
      `[xenon] Collection slug "${mcpPath}" clashes with the MCP endpoint ({api}/${mcpPath}). Rename the collection or pass \`mcpServer({ path })\`.`,
    );
  }

  validateAdminOptions(config.admin);

  return {
    ...config,
    globals: (config.globals ?? []) as Gs,
    admin: { ...config.admin, path: normalizePath(config.admin?.path ?? "/admin") },
    api: { path: normalizePath(config.api?.path ?? "/api/xenon") },
  } as unknown as XenonConfig<PluginCollections<Cs, Ps>, PluginGlobals<Gs, Ps>>;
}

/** Branding options (#27): strings that end up in the admin's HTML. */
function validateAdminOptions(admin: XenonConfigInput["admin"]): void {
  if (admin === undefined) return;
  const fail = (message: string) => {
    throw new XenonConfigError(`[xenon] Invalid admin config: ${message}`);
  };
  const isText = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (admin.title !== undefined && (!isText(admin.title) || admin.title.length > 60)) fail("admin.title must be a non-empty string of at most 60 characters.");
  if (admin.icon !== undefined && !isText(admin.icon)) fail("admin.icon must be an image URL.");
  const logo = admin.logo;
  if (logo !== undefined) {
    const ok = isText(logo) || (typeof logo === "object" && logo !== null && isText(logo.light) && (logo.dark === undefined || isText(logo.dark)));
    if (!ok) fail("admin.logo must be an image URL or { light, dark? } image URLs.");
  }
}

function validateFieldAi(slug: string, at: string, field: Field): void {
  const ai = field.admin?.ai;
  if (ai === undefined || ai === false) return;
  if (!AI_TEXT_FIELD_TYPES.has(field.type)) {
    fail(slug, at, `admin.ai is only supported on text, textarea, and richText fields.`);
  }
  if (ai === true) return;
  if (Array.isArray(ai)) {
    if (ai.length === 0) fail(slug, at, `admin.ai task list cannot be empty.`);
    for (const task of ai) {
      if (!isAiTask(task)) fail(slug, at, `unknown AI task "${String(task)}" (use ${AI_TASKS.join(", ")}).`);
    }
    return;
  }
  if (typeof ai !== "object" || ai === null) {
    fail(slug, at, `admin.ai must be a boolean, task array, or { tasks?, sourceField? }.`);
  }
  const obj = ai as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (k !== "tasks" && k !== "sourceField") fail(slug, at, `unknown admin.ai option "${k}".`);
  }
  if (obj.tasks !== undefined) {
    if (!Array.isArray(obj.tasks) || obj.tasks.length === 0) {
      fail(slug, at, `admin.ai.tasks must be a non-empty array of AI tasks.`);
    }
    for (const task of obj.tasks) {
      if (!isAiTask(task)) fail(slug, at, `unknown AI task "${String(task)}" (use ${AI_TASKS.join(", ")}).`);
    }
  }
  if (obj.sourceField !== undefined && (typeof obj.sourceField !== "string" || !obj.sourceField.trim())) {
    fail(slug, at, `admin.ai.sourceField must be a non-empty string.`);
  }
}

function validateAiConfig(ai: unknown): void {
  if (ai === undefined) return;
  if (typeof ai !== "object" || ai === null || Array.isArray(ai)) {
    throw new XenonConfigError("[xenon] `ai` must be an object with a `generate` function.");
  }
  const obj = ai as Record<string, unknown>;
  if (typeof obj.generate !== "function") {
    throw new XenonConfigError("[xenon] `ai.generate` must be a function.");
  }
  if (obj.tasks !== undefined) {
    if (!Array.isArray(obj.tasks) || obj.tasks.length === 0) {
      throw new XenonConfigError("[xenon] `ai.tasks` must be a non-empty array of AI tasks.");
    }
    for (const task of obj.tasks) {
      if (!isAiTask(task)) {
        throw new XenonConfigError(`[xenon] Unknown AI task "${String(task)}" in \`ai.tasks\` (use ${AI_TASKS.join(", ")}).`);
      }
    }
  }
  if (obj.access !== undefined && typeof obj.access !== "function") {
    throw new XenonConfigError("[xenon] `ai.access` must be a function.");
  }
}

function validateOpenApiConfig(openapi: unknown): void {
  if (openapi === undefined || openapi === false) return;
  if (typeof openapi !== "object" || openapi === null || Array.isArray(openapi)) {
    throw new XenonConfigError("[xenon] `openapi` must be `false` or an options object.");
  }
  const obj = openapi as Record<string, unknown>;
  if (obj.public !== undefined && typeof obj.public !== "boolean") {
    throw new XenonConfigError("[xenon] `openapi.public` must be a boolean.");
  }
  if (obj.servers !== undefined && !Array.isArray(obj.servers)) {
    throw new XenonConfigError("[xenon] `openapi.servers` must be an array of { url, description? } objects.");
  }
}

const ROLE_RE = /^[a-z][a-z0-9_-]{0,63}$/;

/** Custom role names: stored comma-free in BetterAuth's `role` column; `admin`/`editor` may only be relabeled. */
function validateRoles(roles: XenonAuthConfig["roles"]): void {
  if (roles === undefined) return;
  if (typeof roles !== "object" || roles === null || Array.isArray(roles)) {
    throw new XenonConfigError("[xenon] `auth.roles` must be an object keyed by role name.");
  }
  for (const name of Object.keys(roles)) {
    if (!ROLE_RE.test(name)) {
      throw new XenonConfigError(
        `[xenon] Invalid role name "${name}": use lowercase letters, digits, "-" and "_", starting with a letter.`,
      );
    }
  }
}

function normalizePath(p: string): string {
  const withSlash = p.startsWith("/") ? p : `/${p}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

/** Looks up a collection by slug, or `undefined`. */
export function getCollection<Cfg extends XenonConfig>(
  config: Cfg,
  slug: string,
): Cfg["collections"][number] | undefined {
  return config.collections.find((c) => c.slug === slug);
}
