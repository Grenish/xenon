/**
 * `redirects()` (#27): a `redirects` collection editors manage in the admin, and `findRedirect()` to
 * look a request path up in it (from middleware, a catch-all route or a 404 handler).
 *
 * A redirect points at a path/URL, or at a document of one of the collections you name; a document
 * target follows that collection's `url(doc)`, so renaming a slug never breaks the redirect.
 */
import { defineCollection } from "../core/collection";
import { relation, select, text } from "../core/fields";
import { definePlugin, type XenonPlugin } from "../core/plugins";
import type { AnyCollection, Field, XenonConfigInput } from "../core/types";

/** Status codes a redirect can use. */
export const REDIRECT_STATUSES = ["301", "302", "307", "308"] as const;
export type RedirectStatus = (typeof REDIRECT_STATUSES)[number];

/**
 * The path a redirect matches: pathname only (no origin, query or hash), with a leading `/` and
 * no trailing `/` (except the root). `https://x.com/Old/?a=1` → `/Old`.
 */
export function normalizeRedirectPath(input: string): string {
  let path = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      // Not a URL after all; treat it as a path.
    }
  }
  path = path.replace(/[?#].*$/, "");
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/{2,}/g, "/");
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function redirectFields(targets: readonly AnyCollection[]) {
  const documentTargets = targets.length > 0;
  const fields: Record<string, Field> = {
    from: text({
      required: true,
      unique: true,
      label: "From",
      admin: { description: "The old path, e.g. /blog/old-post. Query strings are ignored." },
      hooks: { beforeValidate: [({ value }) => (typeof value === "string" && value.trim() ? normalizeRedirectPath(value) : value)] },
    }) as Field,
  };
  if (documentTargets) {
    fields.type = select({
      label: "Redirect to",
      required: true,
      defaultValue: "url",
      options: [{ label: "Path or URL", value: "url" }, ...targets.map((c) => ({ label: c.labels?.singular ?? c.slug, value: c.slug }))],
    }) as Field;
  }
  fields.to = text({
    label: "To",
    required: true,
    admin: {
      description: "A path on this site (/new-page) or a full URL.",
      ...(documentTargets ? { condition: { type: { equals: "url" } } } : {}),
    },
  }) as Field;
  for (const target of targets) {
    fields[target.slug] = relation({
      relationTo: target.slug,
      required: true,
      label: target.labels?.singular ?? target.slug,
      admin: { description: "Follows the document's URL when its slug changes.", condition: { type: { equals: target.slug } } },
    }) as Field;
  }
  fields.statusCode = select({
    label: "Status code",
    required: true,
    defaultValue: "301",
    options: [
      { label: "301 · Moved permanently", value: "301" },
      { label: "302 · Found (temporary)", value: "302" },
      { label: "307 · Temporary, keeps the method", value: "307" },
      { label: "308 · Permanent, keeps the method", value: "308" },
    ],
  }) as Field;
  return fields;
}

/** The redirects collection's shape, for types: the base fields plus one relation per target collection. */
type TypedRedirects<S extends string, C extends readonly string[]> = ReturnType<typeof baseRedirects<S>> extends infer Base
  ? Omit<Base, "fields"> & { fields: ReturnType<typeof baseRedirects<S>>["fields"] & { [K in C[number]]: ReturnType<typeof relation<{ relationTo: K }>> } }
  : never;

function baseRedirects<S extends string>(slug: S) {
  return defineCollection({
    slug,
    drafts: false,
    fields: {
      from: text({ required: true, unique: true }),
      type: select({ options: ["url"] as string[] }),
      to: text(),
      statusCode: select({ required: true, options: REDIRECT_STATUSES }),
    },
  });
}

export interface RedirectsOptions<S extends string = "redirects", C extends readonly string[] = readonly string[]> {
  /** Collection slug. Default `"redirects"`. */
  slug?: S;
  /** Collections a redirect may point at by document (each needs `url(doc)`). */
  collections?: C;
  /** Admin sidebar group. Default `"Settings"`. */
  group?: string;
}

/** Adds the redirects collection. */
export function redirects<const S extends string = "redirects", const C extends readonly string[] = readonly []>(
  options: RedirectsOptions<S, C> = {},
): XenonPlugin<{ collections: readonly [TypedRedirects<S, C>] }> {
  return definePlugin("redirects", (config: XenonConfigInput) => {
    const slug = options.slug ?? "redirects";
    const fail = (message: string) => new Error(`[xenon] redirects(): ${message}`);
    if (config.collections.some((c) => c.slug === slug)) throw fail(`a collection named "${slug}" already exists; pass redirects({ slug }).`);
    const targets = (options.collections ?? []).map((target) => {
      const collection = config.collections.find((c) => c.slug === target);
      if (!collection) throw fail(`unknown collection "${target}".`);
      if (typeof collection.url !== "function") throw fail(`collection "${target}" has no url(doc), so its documents have no address to redirect to.`);
      if (["from", "to", "type", "statusCode"].includes(target)) throw fail(`collection "${target}" clashes with a redirect field name.`);
      return collection;
    });
    const collection = defineCollection({
      slug,
      labels: { singular: "Redirect", plural: "Redirects" },
      drafts: false,
      admin: {
        useAsTitle: "from",
        defaultColumns: ["from", "to", "statusCode", "updatedAt"],
        group: options.group ?? "Settings",
        description: "Send old addresses to new ones.",
      },
      fields: redirectFields(targets),
    }) as unknown as AnyCollection;
    return { ...config, collections: [...config.collections, collection] };
  }) as never;
}

/* ------------------------------------------------------------------------- lookup */

export interface ResolvedRedirect {
  /** Where to send the request: a path, or an absolute URL. */
  destination: string;
  /** 301, 302, 307 or 308. */
  statusCode: number;
  /** 301 or 308. */
  permanent: boolean;
}

/** Any Local API instance (typed or not). */
interface LookupXenon {
  config: { collections: readonly AnyCollection[] };
  // biome-ignore lint/suspicious/noExplicitAny: accepts every typed instance.
  find(args: any): Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: accepts every typed instance.
  findById(args: any): Promise<any>;
}

/**
 * Looks up `path` (a pathname or full URL) in the redirects collection. Returns `null` when there's
 * no redirect, or when it points at a document that's gone or unpublished.
 *
 * ```ts
 * const hit = await findRedirect(getXenon(config), request.nextUrl.pathname);
 * if (hit) return NextResponse.redirect(new URL(hit.destination, request.url), hit.statusCode);
 * ```
 */
export async function findRedirect(xenon: LookupXenon, path: string, options: { collection?: string } = {}): Promise<ResolvedRedirect | null> {
  const slug = options.collection ?? "redirects";
  const from = normalizeRedirectPath(path);
  const { docs } = await xenon.find({ collection: slug, where: { from: { equals: from } }, limit: 1, overrideAccess: true });
  const redirect = docs[0];
  if (!redirect) return null;
  const statusCode = Number(redirect.statusCode) || 301;
  const type = typeof redirect.type === "string" ? redirect.type : "url";
  let destination: string | null = null;
  if (type === "url") {
    destination = typeof redirect.to === "string" && redirect.to.trim() ? redirect.to.trim() : null;
  } else {
    const id = redirect[type];
    const target = xenon.config.collections.find((c) => c.slug === type);
    if (typeof id === "string" && target?.url) {
      const doc = await xenon.findById({ collection: type, id, overrideAccess: true });
      const href = doc ? target.url(doc) : null;
      destination = typeof href === "string" && href ? href : null;
    }
  }
  // Never redirect a path to itself.
  const absolute = destination !== null && /^[a-z][a-z0-9+.-]*:\/\//i.test(destination);
  if (!destination || (!absolute && normalizeRedirectPath(destination) === from)) return null;
  return { destination, statusCode, permanent: statusCode === 301 || statusCode === 308 };
}
