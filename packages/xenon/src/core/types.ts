/**
 * Core type definitions + the type-level inference engine.
 * Everything here is erased at runtime — no imports with side effects.
 */
import type { LocaleResult } from "./localized-types";
import type { DatabaseAdapter, PresenceStore, StorageAdapter, Where, WhereOperators } from "../adapters/types";
import type { AnyGlobal } from "./global";
import type { XenonPlugin } from "./plugins";
import type { AnyCollectionHooks, CollectionHooks, FieldHooks } from "./hooks";

/* -------------------------------------------------------------------------- */
/*                                   Utils                                    */
/* -------------------------------------------------------------------------- */

/** Flattens intersections so editor hovers show a single object. */
export type Prettify<T> = { [K in keyof T]: T[K] } & {};

/* -------------------------------------------------------------------------- */
/*                                  Rich text                                 */
/* -------------------------------------------------------------------------- */

/** Mark/node attributes. JSON values (what `editor.getJSON()` produces), so documents are serializable as-is
 * (e.g. TanStack Start `createServerFn` return types, RSC props). */
export type RichTextAttrs = { [key: string]: JsonValue };

export type RichTextMark = {
  type: string;
  attrs?: RichTextAttrs;
};

/** A ProseMirror / Tiptap JSON node. (Type aliases, not interfaces, so documents are `JsonValue`s too.) */
export type RichTextNode = {
  type: string;
  attrs?: RichTextAttrs;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
};

/** A ProseMirror / Tiptap JSON document (`editor.getJSON()`). */
export type RichTextDocument = {
  type: "doc";
  content?: RichTextNode[];
};

/**
 * Node and mark attributes Xenon adds to rich text (#24). All optional, so older documents still
 * read and validate.
 *
 * - **Embedded block** (`richText({ blocks })`): `{ type: "xenonBlock", attrs: { id, blockType, data } }`,
 *   where `data` holds the block's field values.
 * - **Library image**: `{ type: "image", attrs: { src, alt, title, mediaId, mediaCollection, width,
 *   height, blurDataURL, focalX, focalY } }`. `src` is a snapshot; when `mediaId` is set the API
 *   refreshes it (and the size/placeholder fields) from the live media document on every read.
 * - **Internal link** (mark `link`): `{ href, docId, docCollection }`. `href` is a snapshot; the API
 *   replaces it with the target collection's `url(doc)` on read, so links survive slug changes.
 * - **Tables**: `table` > `tableRow` > `tableHeader` | `tableCell` (`attrs: { colspan, rowspan,
 *   colwidth }`, `colwidth` being an array of pixel widths or `null`).
 */
export interface RichTextBlockAttrs {
  id: string;
  blockType: string;
  data: { [key: string]: JsonValue };
}

export interface RichTextImageAttrs {
  src: string;
  alt?: string | null;
  title?: string | null;
  mediaId?: string | null;
  mediaCollection?: string | null;
  width?: number | null;
  height?: number | null;
  blurDataURL?: string | null;
  focalX?: number | null;
  focalY?: number | null;
}

export interface RichTextLinkAttrs {
  href: string;
  docId?: string | null;
  docCollection?: string | null;
}

/* -------------------------------------------------------------------------- */
/*                                   Fields                                   */
/* -------------------------------------------------------------------------- */

export type FieldType =
  | "text"
  | "textarea"
  | "number"
  | "boolean"
  | "select"
  | "richText"
  | "media"
  | "relation"
  | "date"
  | "email"
  | "url"
  | "json"
  | "group"
  | "array"
  | "blocks";

/** Any JSON-serializable value. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * Minimal [Standard Schema](https://standardschema.dev) v1 interface (Zod, Valibot, ArkType…), used to
 * type and validate `json()` fields. Validation must be synchronous.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: Output; readonly issues?: undefined }
      | { readonly issues: readonly { readonly message: string; readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] }[] }
      | Promise<unknown>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

/**
 * Shows a field only when its sibling data matches, e.g. `{ type: { equals: "video" } }`. Keys name
 * sibling fields (the fields next to it in the same collection, group, array row or block); values use
 * the `where` operators (`equals`, `not_equals`, `in`, `not_in`, `contains`, `gt`, `gte`, `lt`, `lte`,
 * `exists`), combinable with `and` / `or`. Plain data, so the admin evaluates it as you type and the
 * server applies the same rule: a hidden field keeps its value but skips `required`, row minimums and
 * custom `validate` (its value's type and format are still checked).
 */
export type FieldCondition = {
  and?: FieldCondition[];
  or?: FieldCondition[];
} & { [field: string]: WhereOperators | FieldCondition[] | undefined };

export type AiTask = "summarize" | "translate" | "alt-text";

export interface FieldAiOptions {
  /** Which AI tasks are enabled on this field. Defaults to `["summarize", "translate"]` (plus `"alt-text"` on upload image text/textarea fields). */
  tasks?: readonly AiTask[];
  /**
   * Optional sibling field name (or dotted top-level path) to read source text from when invoking AI actions
   * (e.g. `summarize` on an `excerpt` field reading from `body`). Defaults to the field's own current value.
   */
  sourceField?: string;
}

export interface FieldAdminOptions {
  description?: string;
  hidden?: boolean;
  readOnly?: boolean;
  position?: "main" | "sidebar";
  placeholder?: string;
  /** Show this field only when sibling data matches. See `FieldCondition`. */
  condition?: FieldCondition;
  /**
   * A custom input registered on the client under this key (#27), e.g. `"color-picker"`:
   * `<AdminPage components={{ "color-picker": ColorPicker }} />` in Next.js, `mountAdmin({ components })`
   * for the mounted admin. Unknown keys fall back to the built-in input.
   */
  component?: string;
  /** Opt-in in-editor AI field actions (#28). Requires `config.ai` to be configured. */
  ai?: boolean | readonly AiTask[] | FieldAiOptions;
  /**
   * Relation fields: offer "Create …" in the picker, which creates a document in the target collection
   * from the typed name and selects it. Enabled by default when the target can be created from
   * its text title field alone. Set `false` to only pick existing documents.
   */
  allowCreate?: boolean;
}

export interface FieldValidateContext {
  /** The (parsed) sibling data of the document being validated. */
  data: Record<string, unknown>;
}

/** Return `true` when valid, or an error message. */
export type FieldValidateFn<V> = (value: V, ctx: FieldValidateContext) => true | string;

export interface BaseFieldOptions<V> {
  localized?: boolean;
  label?: string;
  required?: boolean;
  defaultValue?: V;
  admin?: FieldAdminOptions;
  validate?: FieldValidateFn<V>;
  /** Field lifecycle hooks (see `FieldHooks`). Server-only: never sent to the admin client. */
  hooks?: FieldHooks<V>;
  /** Field-level access (see `FieldAccess`). Server-only. */
  access?: FieldAccess;
}

/**
 * Indexing options for single-value scalar fields (including inside `group` fields,
 * excluding `hasMany: true` and fields inside `array` / `blocks`).
 */
export interface IndexableFieldOptions {
  /** Create a Postgres B-tree expression index for faster range/sort/equality queries. */
  index?: boolean;
  /** Enforce uniqueness across documents in the collection (backed by Postgres partial unique indexes). Implies `index`. */
  unique?: boolean;
}

export interface TextFieldOptions extends BaseFieldOptions<string>, IndexableFieldOptions {
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
}

export interface TextareaFieldOptions extends BaseFieldOptions<string> {
  minLength?: number;
  maxLength?: number;
  rows?: number;
}

export interface NumberFieldOptions extends BaseFieldOptions<number>, IndexableFieldOptions {
  min?: number;
  max?: number;
  integer?: boolean;
}

export interface BooleanFieldOptions extends BaseFieldOptions<boolean>, IndexableFieldOptions {
  admin?: FieldAdminOptions & {
    /** Control shown in the admin. Default `"switch"`. */
    display?: "switch" | "checkbox";
  };
}

export interface DateFieldOptions extends BaseFieldOptions<string>, IndexableFieldOptions {
  /** Earliest allowed value (ISO-8601, same format as the field). */
  min?: string;
  /** Latest allowed value (ISO-8601, same format as the field). */
  max?: string;
}

export interface EmailFieldOptions extends BaseFieldOptions<string>, IndexableFieldOptions {}

export interface UrlFieldOptions extends BaseFieldOptions<string>, IndexableFieldOptions {
  /** Allowed URL schemes, without the colon. Default `["http", "https"]`. */
  protocols?: readonly string[];
}

export interface JsonFieldOptions extends BaseFieldOptions<unknown> {
  /** Optional Standard Schema (e.g. a Zod schema) that types and validates the value. */
  schema?: StandardSchemaV1;
}

/** Options shared by `group`, `array` and `blocks`: they hold nested fields, so no `defaultValue` on the container. */
interface ContainerFieldOptions<V> {
  localized?: boolean;
  label?: string;
  admin?: FieldAdminOptions;
  validate?: FieldValidateFn<V>;
  /** Field lifecycle hooks; a container's hook runs after the hooks of its nested fields. */
  hooks?: FieldHooks<V>;
  /** Field-level access (see `FieldAccess`); applies to the whole container. Server-only. */
  access?: FieldAccess;
}

export interface GroupFieldOptions<Fs extends FieldsMap = FieldsMap> extends ContainerFieldOptions<Record<string, unknown>> {
  fields: Fs;
  /** Not supported: a group is required exactly when one of its fields is. */
  required?: never;
  /** Not supported: set defaults on the group's fields. */
  defaultValue?: never;
}

export interface ArrayFieldOptions<Fs extends FieldsMap = FieldsMap> extends ContainerFieldOptions<Record<string, unknown>[]> {
  fields: Fs;
  /** `true` → at least one row. */
  required?: boolean;
  minRows?: number;
  maxRows?: number;
  labels?: { singular?: string; plural?: string };
  defaultValue?: readonly Record<string, unknown>[];
}

/** A block type for `blocks()`, created with `defineBlock()`. */
export interface BlockConfig<Slug extends string = string, Fs extends FieldsMap = FieldsMap> {
  slug: Slug;
  labels?: { singular?: string; plural?: string };
  fields: Fs;
  admin?: { description?: string };
}

/** Any block, regardless of its generics. */
export interface AnyBlock {
  slug: string;
  labels?: { singular?: string; plural?: string };
  fields: FieldsMap;
  admin?: { description?: string };
}

export interface BlocksFieldOptions<Bs extends readonly AnyBlock[] = readonly AnyBlock[]>
  extends ContainerFieldOptions<Record<string, unknown>[]> {
  blocks: Bs;
  /** `true` → at least one block. */
  required?: boolean;
  minRows?: number;
  maxRows?: number;
  defaultValue?: readonly Record<string, unknown>[];
}

export type SelectOption = string | { readonly label: string; readonly value: string };

export interface SelectFieldOptions extends BaseFieldOptions<string | readonly string[]>, IndexableFieldOptions {
  options: readonly SelectOption[];
  hasMany?: boolean;
}

export interface RichTextFieldOptions extends BaseFieldOptions<RichTextDocument> {
  /**
   * Blocks editors can embed in the text (#24), made with `defineBlock()`. Stored as
   * `{ type: "xenonBlock", attrs: { id, blockType, data } }` nodes; their `data` is validated against the
   * block's fields. Render them with `<RichText blocks={...} />` or `renderRichTextToHtml(value, { blocks })`.
   */
  blocks?: readonly AnyBlock[];
}

export interface RelationshipFieldOptions extends BaseFieldOptions<string | readonly string[]>, IndexableFieldOptions {
  /** Slug of the target collection. */
  relationTo: string;
  hasMany?: boolean;
}

export type TextField<O extends TextFieldOptions = TextFieldOptions> = { readonly type: "text" } & O;
export type TextareaField<O extends TextareaFieldOptions = TextareaFieldOptions> = {
  readonly type: "textarea";
} & O;
export type NumberField<O extends NumberFieldOptions = NumberFieldOptions> = {
  readonly type: "number";
} & O;
export type BooleanField<O extends BooleanFieldOptions = BooleanFieldOptions> = {
  readonly type: "boolean";
} & O;
export type SelectField<O extends SelectFieldOptions = SelectFieldOptions> = {
  readonly type: "select";
} & O;
export type RichTextField<O extends RichTextFieldOptions = RichTextFieldOptions> = {
  readonly type: "richText";
} & O;
export type MediaField<O extends RelationshipFieldOptions = RelationshipFieldOptions> = {
  readonly type: "media";
} & O;
export type RelationField<O extends RelationshipFieldOptions = RelationshipFieldOptions> = {
  readonly type: "relation";
} & O;
export type DateField<O extends DateFieldOptions = DateFieldOptions> = {
  readonly type: "date";
  /** `true` (via `datetime()`): a full ISO-8601 timestamp, stored in UTC. Otherwise `YYYY-MM-DD`. */
  readonly time?: boolean;
} & O;
export type EmailField<O extends EmailFieldOptions = EmailFieldOptions> = { readonly type: "email" } & O;
export type UrlField<O extends UrlFieldOptions = UrlFieldOptions> = { readonly type: "url" } & O;
export type JsonField<O extends JsonFieldOptions = JsonFieldOptions> = { readonly type: "json" } & O;
export type GroupField<O extends GroupFieldOptions = GroupFieldOptions> = { readonly type: "group" } & O;
export type ArrayField<O extends ArrayFieldOptions = ArrayFieldOptions> = { readonly type: "array" } & O;
export type BlocksField<O extends BlocksFieldOptions = BlocksFieldOptions> = { readonly type: "blocks" } & O;

export type Field =
  | TextField
  | TextareaField
  | NumberField
  | BooleanField
  | SelectField
  | RichTextField
  | MediaField
  | RelationField
  | DateField
  | EmailField
  | UrlField
  | JsonField
  | GroupField
  | ArrayField
  | BlocksField;

export type FieldsMap = { readonly [key: string]: Field };

/* -------------------------------------------------------------------------- */
/*                                 Collections                                */
/* -------------------------------------------------------------------------- */

export type DocumentStatus = "draft" | "published";

/**
 * Custom role registry (#19). Declare the roles from `auth.roles` here to type `user.role` strictly:
 *
 * ```ts
 * declare module "xenon-cms" {
 *   interface XenonRoles { author: true; reviewer: true }
 * }
 * ```
 *
 * Without it, `user.role` is `"admin" | "editor" | (string & {})`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmentation point
export interface XenonRoles {}

/** `admin` (superuser: team, API keys, settings), `editor` (the default), or a custom role from `auth.roles`. */
export type XenonRole =
  | "admin"
  | "editor"
  | ([keyof XenonRoles] extends [never] ? string & {} : Extract<keyof XenonRoles, string>);

/** An operation an API key can be scoped to. */
export type ApiKeyOperation = "read" | "create" | "update" | "delete";

/**
 * What an API key may do, on top of its role's access rules. A collection or global missing from the
 * map is off limits. `null` scopes (the default) leave the role's access unchanged.
 */
export interface ApiKeyScopes {
  collections?: { readonly [slug: string]: readonly ApiKeyOperation[] };
  globals?: { readonly [slug: string]: readonly ("read" | "update")[] };
}

export interface XenonUser {
  id: string;
  email: string;
  name?: string | null;
  role: XenonRole;
  /** Set when the request authenticated with an API key (static or from the database). */
  apiKey?: { id: string; name: string; scopes: ApiKeyScopes | null };
  /** Session users: two-factor authentication is on (#22). */
  twoFactorEnabled?: boolean;
}

/** Arguments every access function receives. */
export interface AccessArgs {
  user: XenonUser | null;
  /** The document id, for operations on one existing document (`findById`, `update`, `delete`, …). */
  id?: string;
  /** The current document (working copy), when the operation targets one existing document. */
  doc?: Record<string, unknown>;
  /** The submitted data on `create` (after validation and `beforeChange` hooks). */
  data?: Record<string, unknown>;
}

/**
 * `true` allows, `false` denies. A `Where` allows the operation only on matching documents: `find`
 * returns just those (the filter runs in the database), and single-document operations on other
 * documents fail with `NOT_FOUND`. On `create`, the `Where` is checked against the submitted data.
 */
export type AccessResult = boolean | Where;

export type AccessFn = (args: AccessArgs) => AccessResult | Promise<AccessResult>;

/** Arguments of a field access function (evaluated once per document). */
export interface FieldAccessArgs {
  user: XenonUser | null;
  id?: string;
  /** The stored document (working copy) on reads and updates. */
  doc?: Record<string, unknown>;
  /** The submitted data on create and update. */
  data?: Record<string, unknown>;
}

export type FieldAccessFn = (args: FieldAccessArgs) => boolean | Promise<boolean>;

/**
 * Field-level access (#19), enforced when `overrideAccess` is `false` (REST, admin, MCP). Denied
 * `read` removes the field from responses; denied `create` / `update` silently ignores submitted
 * values (the default / stored value is kept). Fields inside groups, arrays and blocks are supported.
 * Fields whose `read` is denied for the user can't be used in `where` or `sort`.
 */
export interface FieldAccess {
  read?: FieldAccessFn;
  create?: FieldAccessFn;
  update?: FieldAccessFn;
}

export interface CollectionAccess {
  read?: AccessFn;
  create?: AccessFn;
  update?: AccessFn;
  delete?: AccessFn;
}

export interface UploadOptions {
  /** Allowed MIME types, supports wildcards like `image/*`. */
  mimeTypes?: readonly string[];
  /** Max file size in bytes. */
  maxFileSize?: number;
}

export const SYSTEM_KEYS = ["id", "slug", "status", "createdAt", "updatedAt"] as const;
export type SystemKey = (typeof SYSTEM_KEYS)[number];

export const UPLOAD_KEYS = [
  "filename",
  "mimeType",
  "filesize",
  "url",
  "width",
  "height",
  "focalX",
  "focalY",
  "blurDataURL",
] as const;
export type UploadKey = (typeof UPLOAD_KEYS)[number];

/** Reserved internal `xenon_documents.collection` namespace for singleton globals. */
export const GLOBALS_COLLECTION = "_xenon_globals";

/** Keys of `Fs` whose field is a `text` field. */
export type TextFieldKeys<Fs extends FieldsMap> = {
  [K in keyof Fs]: Fs[K] extends { type: "text" } ? K : never;
}[keyof Fs] &
  string;

/**
 * Admin draft autosave (#15): while an editor types, the working copy is saved as a draft after
 * `interval` ms without changes (default 2000). Needs drafts. Autosaves never create versions.
 */
export type AutosaveOption = boolean | { interval?: number };

export interface CollectionAdminOptions<
  Fs extends FieldsMap = FieldsMap,
  Doc = Record<string, unknown>,
> {
  useAsTitle?: keyof Fs & string;
  defaultColumns?: readonly ((keyof Fs & string) | SystemKey)[];
  group?: string;
  description?: string;
  autosave?: AutosaveOption;
  /** Returns the preview URL for a document (relative path or trusted-origin URL), or nullish if not previewable. Server-only. */
  previewUrl?: (doc: Doc) => string | null | undefined;
}

/**
 * Version history (#15). `true` keeps the newest 50 versions per document; `max` changes that.
 * A version is saved on every publish, manual draft save and restore. Not for upload collections.
 */
export type VersionsOption = boolean | { max?: number };

export interface CollectionConfig<
  Slug extends string = string,
  Fs extends FieldsMap = FieldsMap,
  Up extends boolean | UploadOptions = boolean | UploadOptions,
> {
  slug: Slug;
  labels?: { singular?: string; plural?: string };
  fields: Fs;
  /** Text field used to derive `document.slug`. */
  slugFrom?: TextFieldKeys<Fs>;
  /** Draft / publish workflow. Default `true`. */
  drafts?: boolean;
  /** Version history (see `VersionsOption`). Default `false`. */
  versions?: VersionsOption;
  /**
   * Soft delete (#18): `delete` moves documents to a trash they can be restored from; `purge`
   * deletes for good. Default `false` (deletes are permanent).
   */
  trash?: boolean;
  /** Turns this into an upload (media) collection. */
  upload?: Up;
  /**
   * The public URL of a document, e.g. `(doc) => \`/blog/${doc.slug}\`` (#24). Rich text links to a
   * document store its id; the API fills in this URL on every read, so links survive slug changes.
   * Return nullish when a document has no page. Server-only.
   */
  url?: (doc: CollectionHookDoc<Fs, Up>) => string | null | undefined;
  admin?: CollectionAdminOptions<Fs, CollectionHookDoc<Fs, Up>>;
  access?: CollectionAccess;
  /** Lifecycle hooks (see `CollectionHooks`). Server-only. */
  hooks?: SchemaCollectionHooks<Fs, Up>;
}

/** Write hooks receive translation maps, while read and delete hooks receive the requested view. */
export type SchemaCollectionHooks<Fs extends FieldsMap, Up> = CollectionHooks<
  LocaleResult<unknown, { fields: Fs }, CollectionHookData<Fs, Up>, "all">,
  LocaleResult<unknown, { fields: Fs }, CollectionHookDoc<Fs, Up>, "all">,
  LocaleResult<unknown, { fields: Fs }, CollectionHookDoc<Fs, Up>, string>
>;

/** Field data that collection hooks see for fields `Fs` (plus upload metadata on upload collections). */
export type CollectionHookData<Fs extends FieldsMap, Up> = InferCollectionData<{ slug: string; fields: Fs; upload: Up & (boolean | UploadOptions) }>;
/** A full document as collection hooks see it. */
export type CollectionHookDoc<Fs extends FieldsMap, Up> = Prettify<SystemFields & CollectionHookData<Fs, Up>>;

/**
 * Any collection, regardless of its generics. Declared structurally (with widened key types)
 * because `CollectionConfig<string, FieldsMap>` collapses key-derived props like `slugFrom` to `never`.
 */
export interface AnyCollection {
  slug: string;
  labels?: { singular?: string; plural?: string };
  fields: FieldsMap;
  slugFrom?: string;
  drafts?: boolean;
  versions?: VersionsOption;
  trash?: boolean;
  upload?: boolean | UploadOptions;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  url?: (doc: any) => string | null | undefined;
  admin?: {
    useAsTitle?: string;
    defaultColumns?: readonly string[];
    group?: string;
    description?: string;
    autosave?: AutosaveOption;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    previewUrl?: (doc: any) => string | null | undefined;
  };
  access?: CollectionAccess;
  hooks?: AnyCollectionHooks;
}

/* -------------------------------------------------------------------------- */
/*                                   Config                                   */
/* -------------------------------------------------------------------------- */

export interface XenonAuthConfig {
  /** Secret used by BetterAuth to sign sessions. */
  secret?: string;
  /** Public base URL of the app, e.g. `https://example.com`. */
  baseURL?: string;
  /** Extra origins allowed to call auth endpoints (CSRF protection). */
  trustedOrigins?: readonly string[];
  /**
   * Static API keys accepted by the REST API (`Authorization: Bearer <key>`). Prefer keys created
   * in Settings → API keys: they are hashed, scoped, can expire and are revoked instantly.
   */
  apiKeys?: readonly { key: string; role: XenonRole; name?: string; scopes?: ApiKeyScopes }[];
  /**
   * Custom roles (#19), beside the built-in `admin` and `editor`. Keys are role names (lowercase
   * letters, digits, `-` and `_`); your access functions check them (`user.role === "author"`).
   * `admin` stays the only role that manages the team, API keys and settings.
   */
  roles?: { readonly [role: string]: XenonRoleOptions };
  /**
   * Sends the emails Xenon needs (#22): password resets and team invites. Without one, those
   * features are hidden in production; in development the emails are printed to the server log.
   * See `resendMailer` / `smtpMailer` in `xenon-cms/server`, or pass any `{ send }`.
   */
  mailer?: XenonMailer;
  /** Sign in with GitHub, Google or any OpenID Connect provider (#22). */
  providers?: XenonAuthProviders;
  /**
   * Who may join by signing in with a provider. By default only existing team members can (their
   * account is linked by verified email). With `domains`, anyone whose provider-verified email is on
   * one of those domains gets an account with `role` (default `editor`).
   */
  autoProvision?: { domains: readonly string[]; role?: XenonRole };
  /**
   * Two-factor authentication (TOTP + backup codes), optional for every user (#22). Users without it
   * are reminded after signing in, at most every `remindEveryDays` (default 7; `false` = never).
   * `false` turns 2FA off entirely.
   */
  twoFactor?: false | { issuer?: string; remindEveryDays?: number | false };
}

/** An email Xenon asks the mailer to deliver. `html` and `text` are ready to send. */
export interface XenonEmail {
  kind: "password-reset" | "invite";
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The link the email points to (reset or invite acceptance page). */
  url: string;
}

export interface XenonMailer {
  send(email: XenonEmail): Promise<void>;
}

export interface XenonOAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface XenonOidcProvider extends XenonOAuthClient {
  /** Short id used in URLs (`{api}/auth/oauth2/callback/<id>`), e.g. `"okta"`. */
  id: string;
  /** Button label, e.g. `"Okta"`. */
  name: string;
  /** The provider's discovery document (`…/.well-known/openid-configuration`). */
  discoveryUrl: string;
  /** Default `["openid", "email", "profile"]`. */
  scopes?: readonly string[];
}

export interface XenonAuthProviders {
  github?: XenonOAuthClient;
  google?: XenonOAuthClient;
  /** Generic OpenID Connect providers (Okta, Auth0, Microsoft Entra ID, Keycloak, …). */
  oidc?: readonly XenonOidcProvider[];
}

export interface XenonRoleOptions {
  /** Shown in the admin (default: the role name, capitalized). */
  label?: string;
  description?: string;
}

/** `config.admin`: where the admin is mounted, and white-label branding (#27). */
export interface XenonAdminOptions {
  /** URL path of the admin. Default `"/admin"`. */
  path?: string;
  /** Your product name: replaces "Xenon" in the sidebar, the sign-in screen and the browser tab. */
  title?: string;
  /**
   * Your logo, replacing the Xenon mark: an image URL (or path under your public folder), or
   * `{ light, dark }` for a version that reads on the dark theme. Square-ish images work best.
   */
  logo?: string | { light: string; dark?: string };
  /** Favicon URL for the admin's browser tab. */
  icon?: string;
  /**
   * Admin UI strings (#26): override English (`{ en: { "common.save": "Store" } }`) or add languages
   * (`{ fr: { … } }`). Keys are `AdminMessageKey`s; missing keys fall back to English.
   */
  translations?: Record<string, Record<string, string>>;
}

export interface OpenApiServer {
  url: string;
  description?: string;
}

export interface XenonOpenApiConfig {
  /**
   * Expose `{api}/_openapi.json` without authentication.
   * Defaults to `false` (requires an authenticated user or API key) because the spec lists every collection and field.
   */
  public?: boolean;
  /** OpenAPI `info.title`. Defaults to `"XenonCMS API"`. */
  title?: string;
  /** OpenAPI `info.version`. Defaults to the installed `xenon-cms` version. */
  version?: string;
  /** Optional OpenAPI `info.description`. */
  description?: string;
  /** Optional OpenAPI `servers` list. Defaults to `[{ url: config.api.path }]`. */
  servers?: readonly OpenApiServer[];
}

export interface AiFieldInfo {
  /** Field name (last segment of `path`, e.g. `"summary"`, `"alt"`). */
  name: string;
  /** Dotted schema path (e.g. `"seo.description"`, `"alt"`). */
  path: string;
  /** Xenon field type (e.g. `"text"`, `"textarea"`, `"richText"`). */
  type: FieldType;
  /** Human-readable label of the field. */
  label: string;
  description?: string;
  maxLength?: number;
}

export interface AiImageContext {
  /** Storage URL of the upload asset. */
  url: string;
  mimeType: string;
  filename: string;
  width?: number | null;
  height?: number | null;
}

export interface AiGenerateContext {
  /** Requested AI action task. */
  task: AiTask;
  /** Plain-text input (current field value, or `sourceField` value when configured). */
  input: string;
  /** Metadata about the target field being filled. */
  field: AiFieldInfo;
  /** Collection or global slug. */
  collection: string;
  kind: "collection" | "global";
  /** Document ID when editing an existing document (`undefined` on unsaved new documents). */
  documentId?: string;
  /** Working document data (unreadable fields stripped for the calling user). */
  document: Record<string, unknown>;
  /** Target language or locale (for `"translate"`, ready for #26 configured locales). */
  locale?: string;
  /** Upload image metadata when `task === "alt-text"` on an upload image document. */
  image?: AiImageContext;
  /** Authenticated admin user who triggered the action. */
  user: XenonUser;
}

export interface AiAccessContext {
  user: XenonUser;
  collection: string;
  kind: "collection" | "global";
  task: AiTask;
  field: string;
}

export interface XenonAiConfig {
  /** Bring-your-own text generation function (OpenAI, Anthropic, Gemini, Ollama, etc.). Zero AI SDK dependency in Xenon. */
  generate: (ctx: AiGenerateContext) => Promise<string> | string;
  /** Globally permitted AI tasks. Defaults to `["summarize", "translate", "alt-text"]`. */
  tasks?: readonly AiTask[];
  /** Optional access check controlling who may invoke AI field actions (runs after document & field write access checks). */
  access?: (ctx: AiAccessContext) => boolean | Promise<boolean>;
}

export interface XenonConfigInput<
  Cs extends readonly AnyCollection[] = readonly AnyCollection[],
  Gs extends readonly AnyGlobal[] = readonly AnyGlobal[],
> {
  collections: Cs;
  globals?: Gs;
  db?: DatabaseAdapter;
  storage?: StorageAdapter;
  auth?: XenonAuthConfig;
  localization?: import("./localization").LocalizationConfig;
  admin?: XenonAdminOptions;
  api?: { path?: string };
  /**
   * Live presence and soft locks in the admin. Default: kept in server memory (no database
   * traffic). `false` turns it off; a custom store shares presence across server instances.
   */
  presence?: PresenceStore | false;
  /**
   * Scheduled publishing (#16): `POST|GET {api}/_cron/publish` runs due publishes and unpublishes.
   * Callers authenticate with `Authorization: Bearer <secret>` (or an admin session / admin API
   * key). Default secret: `process.env.XENON_CRON_SECRET`, then `process.env.CRON_SECRET` (the
   * variable Vercel Cron sends).
   */
  cron?: { secret?: string };
  /** Signed HMAC-SHA256 webhooks with serverless-safe retries and a delivery log (#21). */
  webhooks?: XenonWebhooksConfig;
  /** Editorial audit trail (#21). Enabled by default when a database adapter is configured; pass `false` to disable. */
  auditLog?: boolean | XenonAuditLogConfig;
  /** Optional Streamable HTTP MCP server mounted at `{api}/{mcp.path}` (via `mcpServer()` from `xenon-cms/mcp`). */
  mcp?: McpPlugin;
  /**
   * Config-transform plugins (#27), e.g. `plugins: [seo({ collections: ["posts"] }), redirects()]`.
   * Applied in order by `defineConfig`, before validation.
   */
  plugins?: readonly XenonPlugin[];
  /** OpenAPI 3.1 spec mounted at `GET {api}/_openapi.json` (#28). Authenticated by default; pass `{ public: true }` to expose publicly or `false` to disable. */
  openapi?: false | XenonOpenApiConfig;
  /** Optional bring-your-own AI field action provider (#28). Nothing runs in the admin without this. */
  ai?: XenonAiConfig;
}

export interface XenonConfig<
  Cs extends readonly AnyCollection[] = readonly AnyCollection[],
  Gs extends readonly AnyGlobal[] = readonly AnyGlobal[],
> extends XenonConfigInput<Cs, Gs> {
  globals: Gs;
  admin: XenonAdminOptions & { path: string };
  api: { path: string };
}

/* -------------------------------------------------------------------------- */
/*                              Inference engine                              */
/* -------------------------------------------------------------------------- */

type SelectOptionValue<O> = O extends string ? O : O extends { value: infer V extends string } ? V : never;

type Many<F, V> = F extends { hasMany: true } ? V[] : V;

/** Which shape of a value to infer: as read, as accepted on create, or as accepted in a draft. */
type InferMode = "read" | "create" | "draft";

type FieldsValue<Fs, M extends InferMode> = M extends "read"
  ? InferFieldsData<Fs>
  : M extends "create"
    ? InferFieldsCreateInput<Fs>
    : InferFieldsDraftInput<Fs>;

/** Rows carry a stable `id` (generated on write when omitted). */
type RowId<M extends InferMode> = M extends "read" ? { id: string } : { id?: string };

type BlockValue<B, M extends InferMode> = B extends { slug: infer S extends string; fields: infer Fs }
  ? Prettify<{ blockType: S } & RowId<M> & FieldsValue<Fs, M>>
  : never;

type SchemaOutput<S> = S extends { readonly "~standard": { readonly types?: infer T } }
  ? NonNullable<T> extends { readonly output: infer O }
    ? O
    : JsonValue
  : JsonValue;

/** The value type stored for a single field (`M`: read shape, create input or draft input). */
export type InferFieldValue<F, M extends InferMode = "read"> = F extends { type: "text" | "textarea" | "email" | "url" | "date" }
  ? string
  : F extends { type: "number" }
    ? number
    : F extends { type: "boolean" }
      ? boolean
      : F extends { type: "select"; options: readonly (infer O)[] }
        ? Many<F, SelectOptionValue<O>>
        : F extends { type: "richText" }
          ? RichTextDocument
          : F extends { type: "media" | "relation" }
            ? Many<F, string>
            : F extends { type: "json" }
              ? F extends { schema: infer S } ? SchemaOutput<S> : JsonValue
              : F extends { type: "group"; fields: infer Fs }
                ? FieldsValue<Fs, M>
                : F extends { type: "array"; fields: infer Fs }
                  ? Prettify<RowId<M> & FieldsValue<Fs, M>>[]
                  : F extends { type: "blocks"; blocks: readonly (infer B)[] }
                    ? BlockValue<B, M>[]
                    : never;

type IsRequired<F> = F extends { required: true } ? true : false;
type HasDefault<F> = F extends { defaultValue: infer D } ? (undefined extends D ? false : true) : false;
/** `group`, `array` and `blocks` always read as a value (`{}` / `[]` when nothing is stored). */
type IsContainer<F> = F extends { type: "group" | "array" | "blocks" } ? true : false;
/** A group must be supplied on create when any of its own fields must be. */
type GroupRequired<F> = F extends { type: "group"; fields: infer Fs }
  ? [CreateRequiredKeys<Fs>] extends [never] ? false : true
  : false;

/** Keys always present (non-null) when reading a document. */
type ReadPresentKeys<Fs> = {
  [K in keyof Fs]: IsRequired<Fs[K]> extends true
    ? K
    : HasDefault<Fs[K]> extends true
      ? K
      : IsContainer<Fs[K]> extends true
        ? K
        : never;
}[keyof Fs];

/** Keys that must be supplied on create. */
type CreateRequiredKeys<Fs> = {
  [K in keyof Fs]: GroupRequired<Fs[K]> extends true
    ? K
    : IsRequired<Fs[K]> extends true
      ? HasDefault<Fs[K]> extends true
        ? never
        : K
      : never;
}[keyof Fs];

export type InferFieldsData<Fs> = Prettify<
  { -readonly [K in ReadPresentKeys<Fs>]: InferFieldValue<Fs[K]> } & {
    -readonly [K in Exclude<keyof Fs, ReadPresentKeys<Fs>>]?: InferFieldValue<Fs[K]> | null;
  }
>;

export type InferFieldsCreateInput<Fs> = Prettify<
  { -readonly [K in CreateRequiredKeys<Fs>]: InferFieldValue<Fs[K], "create"> } & {
    -readonly [K in Exclude<keyof Fs, CreateRequiredKeys<Fs>>]?: IsRequired<Fs[K]> extends true
      ? InferFieldValue<Fs[K], "create">
      : IsContainer<Fs[K]> extends true
        ? InferFieldValue<Fs[K], "create">
        : InferFieldValue<Fs[K], "create"> | null;
  }
>;

/** Draft input: every field optional and nullable (drafts may be incomplete), recursively. */
export type InferFieldsDraftInput<Fs> = Prettify<{
  -readonly [K in keyof Fs]?: InferFieldValue<Fs[K], "draft"> | null;
}>;

/** Optional upload metadata that callers may supply or update on upload collections (#25). */
export interface UploadMetaInput {
  /** Horizontal focal point (`0` = left, `0.5` = center, `1` = right). */
  focalX?: number | null;
  /** Vertical focal point (`0` = top, `0.5` = center, `1` = bottom). */
  focalY?: number | null;
  /** Small base64 `data:image/*` placeholder (LQIP). */
  blurDataURL?: string | null;
}

/** Metadata managed by the storage layer on upload collections. */
export interface UploadData extends UploadMetaInput {
  filename: string;
  mimeType: string;
  filesize: number;
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface SystemFields {
  id: string;
  slug: string | null;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
}

type IsUpload<C> = C extends { upload?: infer U }
  ? [Exclude<U, undefined>] extends [never | false]
    ? false
    : true
  : false;

type FieldsOf<C> = C extends { fields: infer Fs } ? Fs : never;

/** Field values of a collection (plus upload metadata for upload collections). */
export type InferCollectionData<C extends AnyCollection> = Prettify<
  InferFieldsData<FieldsOf<C>> & (IsUpload<C> extends true ? UploadData : {})
>;

/** A full document as returned by the Local / REST API. */
export type InferCollectionType<C extends AnyCollection> = Prettify<
  SystemFields & InferCollectionData<C>
>;

/** Input accepted when creating a document. */
export type InferCreateInput<C extends AnyCollection> = IsUpload<C> extends true
  ? Prettify<InferFieldsCreateInput<FieldsOf<C>> & UploadMetaInput>
  : InferFieldsCreateInput<FieldsOf<C>>;

/** Output of draft-mode validation: every field optional and nullable (drafts may be incomplete). */
export type InferDraftInput<C extends AnyCollection> = InferFieldsDraftInput<FieldsOf<C>>;

/** Input accepted when updating a document. */
export type InferUpdateInput<C extends AnyCollection> = Prettify<Partial<InferCreateInput<C>>>;

type CollectionsOf<Cfg> = Cfg extends { collections: infer Cs extends readonly AnyCollection[] }
  ? Cs[number]
  : never;

/** A block value as read (`{ id, blockType, ...fields }`). */
export type InferBlockType<B extends AnyBlock> = BlockValue<B, "read">;

/** The `data` of a block embedded in rich text (#24): the block's field values, as read. */
export type InferRichTextBlockData<B extends AnyBlock> = B extends { fields: infer Fs } ? FieldsValue<Fs, "read"> : never;

/** Union of collection slugs in a config. */
export type CollectionSlug<Cfg> = CollectionsOf<Cfg>["slug"];

/**
 * The collection definition with slug `S` in a config. With an erased config (`XenonConfig`, slugs
 * typed `string`, e.g. the `xenon` handed to hooks) any slug maps to the loose collection type.
 */
export type CollectionBySlug<Cfg, S extends CollectionSlug<Cfg>> = string extends CollectionSlug<Cfg>
  ? CollectionsOf<Cfg>
  : Extract<CollectionsOf<Cfg>, { slug: S }>;

/** Map of slug → document type for every collection in a config. */
export type InferConfigDocuments<Cfg> = {
  [S in CollectionSlug<Cfg>]: InferCollectionType<CollectionBySlug<Cfg, S>>;
};

/* -------------------------------------------------------------------------- */
/*                       Query inference (select/populate)                    */
/* -------------------------------------------------------------------------- */

/** Inclusion projection over a map of fields (`group` fields accept `true` or a nested projection). */
export type SelectFieldsInput<Fs> = {
  readonly [K in keyof Fs]?: Fs[K] extends { type: "group"; fields: infer GFs }
    ? true | SelectFieldsInput<GFs>
    : true;
};

/** Inclusion projection for a collection (`id` is always preserved in the returned document). */
export type SelectInput<C extends AnyCollection> = Prettify<
  { readonly [K in SystemKey]?: true } &
    (IsUpload<C> extends true ? { readonly [K in UploadKey]?: true } : {}) &
    SelectFieldsInput<FieldsOf<C>>
>;

/** Loose runtime shape for `select` (when schema generics are erased). */
export type RuntimeSelect = { readonly [key: string]: true | RuntimeSelect | undefined };

type TargetCollection<Cfg, Target extends string> = Target extends CollectionSlug<Cfg>
  ? CollectionBySlug<Cfg, Target> extends infer C extends AnyCollection
    ? C
    : never
  : never;

type PrevDepth = [never, 0, 1, 2, 3, 4];

type PopulateableKeys<Fs> = {
  [K in keyof Fs]: IsPopulateableField<Fs[K]> extends true ? K : never;
}[keyof Fs];

type IsPopulateableField<F> =
  F extends { type: "relation" | "media" }
    ? true
    : F extends { type: "group" | "array"; fields: infer SubFs }
      ? [PopulateableKeys<SubFs>] extends [never]
        ? false
        : true
      : F extends { type: "blocks"; blocks: readonly (infer B)[] }
        ? [
            B extends { fields: infer BFs }
              ? [PopulateableKeys<BFs>] extends [never]
                ? never
                : true
              : never,
          ] extends [never]
          ? false
          : true
        : false;

type PopulateBranch<Cfg, Target extends string, Depth extends number> =
  TargetCollection<Cfg, Target> extends infer C extends AnyCollection
    ? Depth extends 0
      ? true | { readonly select?: SelectInput<C> }
      :
          | true
          | {
              readonly select?: SelectInput<C>;
              readonly populate?: PopulateFieldsInput<Cfg, FieldsOf<C>, PrevDepth[Depth]>;
            }
    : never;

type PopulateFieldEntry<Cfg, F, Depth extends number> =
  F extends { type: "relation" | "media"; relationTo: infer Target extends string }
    ? PopulateBranch<Cfg, Target, Depth>
    : F extends { type: "group" | "array"; fields: infer SubFs }
      ? PopulateFieldsInput<Cfg, SubFs, Depth>
      : F extends { type: "blocks"; blocks: readonly (infer B)[] }
        ? {
            readonly [Item in B as Item extends { slug: infer BS extends string; fields: infer BFs }
              ? [PopulateableKeys<BFs>] extends [never]
                ? never
                : BS
              : never]?: Item extends { fields: infer BFs } ? PopulateFieldsInput<Cfg, BFs, Depth> : never;
          }
        : never;

/** Explicit typed populate tree over a map of fields (relations, media, and containers holding them). */
export type PopulateFieldsInput<Cfg, Fs, Depth extends number = 4> = {
  readonly [K in PopulateableKeys<Fs>]?: PopulateFieldEntry<Cfg, Fs[K], Depth>;
};

/** Explicit typed populate tree for collection `S` in config `Cfg`. */
export type PopulateInput<Cfg, S extends CollectionSlug<Cfg>, Depth extends number = 4> =
  CollectionBySlug<Cfg, S> extends infer C extends AnyCollection ? PopulateFieldsInput<Cfg, FieldsOf<C>, Depth> : never;

/** Loose runtime shape for `populate` (when schema generics are erased). */
export type RuntimePopulate = { readonly [key: string]: true | RuntimePopulate | { readonly select?: RuntimeSelect; readonly populate?: RuntimePopulate } | undefined };

type ResolvePopulateBranch<Cfg, Target extends string, Entry> =
  TargetCollection<Cfg, Target> extends infer C extends AnyCollection
    ? Entry extends true
      ? InferCollectionType<C>
      : Entry extends { readonly select?: infer SubSel; readonly populate?: infer SubPop }
        ? InferQueryCollectionType<Cfg, C, SubSel, SubPop>
        : InferCollectionType<C>
    : never;

type PopulatedFieldValue<Cfg, F, Entry> =
  F extends { type: "relation" | "media"; relationTo: infer Target extends string }
    ? F extends { hasMany: true }
      ? ResolvePopulateBranch<Cfg, Target, Entry>[]
      : ResolvePopulateBranch<Cfg, Target, Entry> | null
    : F extends { type: "group"; fields: infer SubFs }
      ? PopulatedFieldsData<Cfg, SubFs, Entry>
      : F extends { type: "array"; fields: infer SubFs }
        ? Prettify<{ id: string } & PopulatedFieldsData<Cfg, SubFs, Entry>>[]
        : F extends { type: "blocks"; blocks: readonly (infer B)[] }
          ? (B extends { slug: infer BS extends string; fields: infer BFs }
              ? BS extends keyof Entry
                ? [Exclude<Entry[BS], undefined>] extends [never]
                  ? BlockValue<B, "read">
                  : Prettify<{ blockType: BS; id: string } & PopulatedFieldsData<Cfg, BFs, Exclude<Entry[BS], undefined>>>
                : BlockValue<B, "read">
              : never)[]
          : InferFieldValue<F>;

type FieldValueWithPopulate<Cfg, Fs, K extends keyof Fs, Pop> = K extends keyof Pop
  ? [Exclude<Pop[K], undefined>] extends [never]
    ? InferFieldValue<Fs[K]>
    : PopulatedFieldValue<Cfg, Fs[K], Exclude<Pop[K], undefined>>
  : InferFieldValue<Fs[K]>;

export type PopulatedFieldsData<Cfg, Fs, Pop> = [Pop] extends [undefined]
  ? InferFieldsData<Fs>
  : Prettify<
      { -readonly [K in ReadPresentKeys<Fs>]: FieldValueWithPopulate<Cfg, Fs, K, Pop> } & {
        -readonly [K in Exclude<keyof Fs, ReadPresentKeys<Fs>>]?: FieldValueWithPopulate<Cfg, Fs, K, Pop> | null;
      }
    >;

type HasOwnSpec<Obj, K> = K extends keyof Obj
  ? [Exclude<Obj[K], undefined>] extends [never]
    ? false
    : true
  : false;

type KeptKeys<Doc, Sel, Pop, IsRoot extends boolean> = Extract<
  keyof Doc,
  | (IsRoot extends true ? "id" : never)
  | { [K in keyof Doc]: HasOwnSpec<Sel, K> extends true ? K : HasOwnSpec<Pop, K> extends true ? K : never }[keyof Doc]
>;

type RequiredKeptKeys<Doc, Sel, Pop, IsRoot extends boolean> = {
  [K in KeptKeys<Doc, Sel, Pop, IsRoot>]: {} extends Pick<Doc, K> ? never : K;
}[KeptKeys<Doc, Sel, Pop, IsRoot>];

type OptionalKeptKeys<Doc, Sel, Pop, IsRoot extends boolean> = Exclude<
  KeptKeys<Doc, Sel, Pop, IsRoot>,
  RequiredKeptKeys<Doc, Sel, Pop, IsRoot>
>;

type ProjectedPropValue<Doc, K extends keyof Doc, Sel, Pop> = K extends keyof Sel
  ? Exclude<Sel[K], undefined> extends infer S
    ? [S] extends [true]
      ? Doc[K]
      : S extends Record<string, unknown>
        ? NonNullable<Doc[K]> extends Record<string, unknown>
          ? ProjectObject<
              NonNullable<Doc[K]>,
              S,
              K extends keyof Pop ? Exclude<Pop[K], undefined> : undefined,
              false
            >
          : Doc[K]
        : Doc[K]
    : Doc[K]
  : Doc[K];

export type ProjectObject<Doc, Sel, Pop, IsRoot extends boolean> = Prettify<
  { -readonly [K in RequiredKeptKeys<Doc, Sel, Pop, IsRoot>]: ProjectedPropValue<Doc, K, Sel, Pop> } & {
    -readonly [K in OptionalKeptKeys<Doc, Sel, Pop, IsRoot>]?: ProjectedPropValue<Doc, K, Sel, Pop>;
  }
>;

/** Exact inferred document type for a read with optional `select` and `populate`. */
export type InferQueryCollectionType<Cfg, C extends AnyCollection, Sel = undefined, Pop = undefined> = [
  Sel,
] extends [undefined]
  ? [Pop] extends [undefined]
    ? InferCollectionType<C>
    : Prettify<SystemFields & PopulatedFieldsData<Cfg, FieldsOf<C>, Pop> & (IsUpload<C> extends true ? UploadData : {})>
  : ProjectObject<
      Prettify<
        SystemFields & PopulatedFieldsData<Cfg, FieldsOf<C>, Pop> & (IsUpload<C> extends true ? UploadData : {})
      >,
      Exclude<Sel, undefined>,
      Pop,
      true
    >;

export type * from "./hooks";

/* -------------------------------------------------------------------------- */
/*                       Webhooks & audit log (#21)                           */
/* -------------------------------------------------------------------------- */

export type WebhookEvent =
  | "document.created"
  | "document.updated"
  | "document.published"
  | "document.unpublished"
  | "document.deleted"
  | "document.restored"
  | "document.purged"
  | "global.updated"
  | "global.published"
  | "global.unpublished"
  | "webhook.test"
  | "*";

export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface WebhookEndpointConfig {
  /** Stable endpoint identifier (shown in delivery logs). Derived from `url` when omitted. */
  id?: string;
  /** Optional display label in the Admin UI. */
  name?: string;
  /** Destination URL. Must be public `https://` unless `allowPrivateUrls: true`. */
  url: string;
  /** Per-endpoint HMAC-SHA256 signing secret (falls back to `webhooks.secret`). */
  secret?: string;
  /** Subscribed event names. Default `["*"]`. */
  events?: readonly WebhookEvent[];
  /** Restrict to specific collection or global slugs. Omit or `["*"]` for all. */
  collections?: readonly string[];
  /** Additional static HTTP headers included on every delivery. */
  headers?: Record<string, string>;
  /** Pause deliveries without removing the endpoint. Default `true`. */
  enabled?: boolean;
}

export interface XenonWebhooksConfig {
  /** Code-defined webhook endpoints (shown read-only in Settings -> Webhooks). */
  endpoints?: readonly WebhookEndpointConfig[];
  /** Fallback HMAC-SHA256 signing secret for code-defined endpoints that omit `secret`. */
  secret?: string;
  /** Maximum total delivery attempts (1 initial + retries). Default `5`. */
  maxAttempts?: number;
  /** Per-attempt HTTP timeout in ms. Default `5_000`. */
  timeoutMs?: number;
  /**
   * Delivery strategy on CMS writes:
   * - `"inline"` (default): attempt 1 runs immediately inside the request (bounded by `timeoutMs`, never fails writes); retries run on `{api}/_cron/webhooks`.
   * - `"queue"`: writes only persist a `pending` row; `{api}/_cron/webhooks` executes all attempts.
   */
  deliveryMode?: "inline" | "queue";
  /** Days to keep finished/failed delivery log entries before cron pruning (`0` or `null` = keep forever). Default `30`. */
  retentionDays?: number | null;
  /** Allow loopback/private/HTTP URLs (local development and tests only). Default `false`. */
  allowPrivateUrls?: boolean;
  /** Custom `fetch` implementation (for tests or instrumentation). */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export type AuditAction = "create" | "update" | "publish" | "unpublish" | "delete" | "restore" | "purge";

export type AuditSource = "admin" | "api" | "local" | "cron";

/** Actor recorded on audit logs and webhook payloads (`role` is `string` for custom-role compatibility). */
export interface AuditActor {
  id: string;
  email: string;
  name: string | null;
  role: string;
}

export interface WebhookPayload {
  /** Stable delivery id (matches `X-Xenon-Delivery`). */
  id: string;
  event: WebhookEvent;
  /** ISO-8601 timestamp when the event was emitted. */
  timestamp: string;
  collection: string;
  /** Global slug when `event` is `global.*`. */
  global?: string;
  documentId: string;
  slug: string | null;
  status?: DocumentStatus;
  draft?: boolean;
  actor: AuditActor | null;
  data: Record<string, unknown> | null;
}

export interface XenonAuditLogConfig {
  /** Toggle audit logging. Default `true`. */
  enabled?: boolean;
  /** Days to keep audit entries before cron pruning (`0` or `null` = keep forever). Default `90`. */
  retentionDays?: number | null;
  /** Collection slugs excluded from audit logging. */
  excludeCollections?: readonly string[];
  /** Store top-level changed field names in `meta.changedFields`. Default `true`. */
  trackChanges?: boolean;
}

/* -------------------------------------------------------------------------- */
/*                             MCP server (#20)                               */
/* -------------------------------------------------------------------------- */

/** Context passed by `xenon-cms/http` to a mounted MCP plugin handler. */
export interface McpPluginContext {
  /** Active Xenon Local API instance (typed loosely here to avoid core → server circular imports). */
  xenon: unknown;
  /** Authenticated API-key user (`user.apiKey` is guaranteed to be set). */
  user: XenonUser;
}

/**
 * Pluggable Streamable HTTP MCP server mounted at `{api}/{path}` (created via `mcpServer()` from `xenon-cms/mcp`).
 * Kept type-only in core so `xenon-cms/http` never imports `@modelcontextprotocol/server`.
 */
export interface McpPlugin {
  /** Single route segment under `config.api.path`, e.g. `"mcp"` → `{api}/mcp`. */
  readonly path: string;
  /** Handle one authenticated MCP HTTP request. */
  handle(request: Request, context: McpPluginContext): Promise<Response>;
}
