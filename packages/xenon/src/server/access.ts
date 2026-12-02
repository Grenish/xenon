/**
 * Collection / global access evaluation (#19): access functions may return `boolean | Where`, and
 * API keys may be scoped to operations per collection / global.
 */
import { matchesWhere } from "../adapters/match";
import type { Where } from "../adapters/types";
import { XenonError } from "../core/errors";
import type { LocaleOptions, Locales } from "../core/localization";
import type { AccessArgs, AccessFn, AccessResult, AnyCollection, XenonUser } from "../core/types";
import { readFields } from "./localized-data";

export type AccessOp = "read" | "create" | "update" | "delete";

/** Whether an API key's scopes permit `op` on the collection / global `slug` (no key or `null` scopes: yes). */
export function scopeAllows(user: XenonUser | null, kind: "collections" | "globals", slug: string, op: AccessOp): boolean {
  const scopes = user?.apiKey?.scopes;
  if (!scopes) return true;
  const ops = scopes[kind]?.[slug] as readonly string[] | undefined;
  return !!ops && ops.includes(op);
}

export function isWhere(result: unknown): result is Where {
  return typeof result === "object" && result !== null && !Array.isArray(result);
}

export function denied(user: XenonUser | null, op: string, slug: string): XenonError {
  return user
    ? new XenonError("FORBIDDEN", `You are not allowed to ${op} "${slug}".`)
    : new XenonError("UNAUTHORIZED", "Authentication required.");
}

/**
 * Runs the access rule for `op`: the function's result, or the default (published reads are public,
 * everything else needs a signed-in user). Throws when denied; returns `true` or a `Where`.
 */
export async function evaluateAccess(
  kind: "collections" | "globals",
  slug: string,
  fn: AccessFn | undefined,
  op: AccessOp,
  args: AccessArgs,
  draft: boolean,
): Promise<true | Where> {
  const { user } = args;
  if (!scopeAllows(user, kind, slug, op)) throw denied(user, op, slug);
  let result: AccessResult;
  if (fn) {
    result = await fn(args);
  } else {
    result = op === "read" && !draft ? true : user !== null;
  }
  // Anything but `true` or a filter object denies (e.g. a forgotten `return`).
  const allowed = result === true || isWhere(result);
  if (allowed && op === "read" && draft && !user) {
    throw new XenonError("UNAUTHORIZED", "Sign in to read drafts.");
  }
  if (!allowed) throw denied(user, op, slug);
  return result as true | Where;
}

/** Evaluate a row-level create rule against the proposed document, including defaults and localized values. */
export function matchesCreateFilter(collection: AnyCollection, filter: Where, data: Record<string, unknown>, loc: Locales | undefined, ctx: LocaleOptions): boolean {
  const now = new Date();
  return matchesWhere({
    id: "",
    collection: collection.slug,
    slug: null,
    status: "draft",
    data: readFields(collection.fields, data, loc, ctx.locale === "all" ? { locale: loc?.defaultLocale, fallbackLocale: false } : ctx),
    draftData: null,
    createdAt: now,
    updatedAt: now,
  }, filter, "published");
}

/** `a AND b`, skipping missing parts. */
export function andWhere(a: Where | undefined | null, b: Where | undefined | null): Where | undefined {
  if (!a) return b ?? undefined;
  if (!b) return a;
  return { and: [a, b] };
}
