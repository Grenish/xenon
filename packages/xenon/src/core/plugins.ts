/**
 * Config-transform plugins (#27). A plugin is a pure function from config to config, applied by
 * `defineConfig({ plugins })` in order and before validation, so whatever it adds is validated like
 * your own collections and fields.
 *
 * Plugins also declare what they add (collections, globals, fields on existing collections) as a
 * phantom type, so the added parts show up in inferred types and the typed Local API.
 */
import type { AnyGlobal } from "./global";
import type { AnyCollection, FieldsMap, XenonConfigInput } from "./types";

/** What a plugin adds, for the type system only. */
export interface PluginAdditions {
  /** New collections (checked as collections once the plugin's generics are known). */
  collections?: readonly object[];
  /** New globals. */
  globals?: readonly object[];
  /** Fields added to existing collections, keyed by collection slug. */
  fields?: { readonly [slug: string]: FieldsMap };
  /** Fields added to existing globals, keyed by global slug. */
  globalFields?: { readonly [slug: string]: FieldsMap };
}

/**
 * A config-transform plugin: `(config) => config`. Return a new config object; don't mutate the
 * one you receive (collections may be shared with other configs, e.g. in tests).
 */
export interface XenonPlugin<Adds extends PluginAdditions = PluginAdditions> {
  (config: XenonConfigInput): XenonConfigInput;
  /** Shown in errors. */
  readonly pluginName?: string;
  /** @internal Phantom: what the plugin adds. Never set at runtime. */
  readonly __adds?: Adds;
}

/**
 * Builds a plugin. `Adds` describes what it adds so types follow; pass it explicitly when the
 * plugin's additions depend on options (see the `seo()` source for an example).
 */
export function definePlugin<Adds extends PluginAdditions = {}>(
  name: string,
  transform: (config: XenonConfigInput) => XenonConfigInput,
): XenonPlugin<Adds> {
  const plugin = ((config: XenonConfigInput) => transform(config)) as XenonPlugin<Adds>;
  Object.defineProperty(plugin, "pluginName", { value: name });
  return plugin;
}

type AddsOf<P> = P extends XenonPlugin<infer A> ? A : {};

type WithFields<Cs extends readonly unknown[], F> = [F] extends [never] ? Cs : {
  [K in keyof Cs]: Cs[K] extends { slug: infer S extends string; fields: infer Fs }
    ? [F] extends [{ readonly [slug: string]: FieldsMap }]
      ? S extends keyof F
        ? Omit<Cs[K], "fields"> & { fields: Fs & F[S] }
        : Cs[K]
      : Cs[K]
    : Cs[K];
};

// `[U]`: don't distribute over `never` (a plugin that adds nothing would erase the list).
type Append<T extends readonly unknown[], U> = [U] extends [never] ? T : [U] extends [readonly unknown[]] ? readonly [...T, ...U] : T;

/** Collections after one plugin: its new collections appended, its fields merged in. */
type OneCollections<Cs extends readonly AnyCollection[], A> = Append<
  WithFields<Cs, A extends { fields: infer F } ? F : never>,
  A extends { collections: infer N } ? N : never
> extends infer R extends readonly AnyCollection[]
  ? R
  : Cs;

type OneGlobals<Gs extends readonly AnyGlobal[], A> = Append<
  WithFields<Gs, A extends { globalFields: infer F } ? F : never>,
  A extends { globals: infer N } ? N : never
> extends infer R extends readonly AnyGlobal[]
  ? R
  : Gs;

/** The collections of a config after all its plugins. */
export type PluginCollections<Cs extends readonly AnyCollection[], Ps> = Ps extends readonly [infer P, ...infer Rest]
  ? PluginCollections<OneCollections<Cs, AddsOf<P>>, Rest>
  : Cs;

/** The globals of a config after all its plugins. */
export type PluginGlobals<Gs extends readonly AnyGlobal[], Ps> = Ps extends readonly [infer P, ...infer Rest]
  ? PluginGlobals<OneGlobals<Gs, AddsOf<P>>, Rest>
  : Gs;

/**
 * Runs `config.plugins` in order. Each must return a config with a `collections` array. The result
 * keeps no `plugins` key (they ran once; running them again would add things twice).
 */
export function applyPlugins(config: XenonConfigInput, fail: (message: string) => Error): XenonConfigInput {
  const plugins = config.plugins;
  if (plugins === undefined) return config;
  if (!Array.isArray(plugins)) throw fail("[xenon] `plugins` must be an array of plugins, e.g. plugins: [seo()].");
  const { plugins: _ran, ...rest } = config;
  let current: XenonConfigInput = rest;
  plugins.forEach((plugin, index) => {
    const name = typeof plugin === "function" && plugin.pluginName ? `"${plugin.pluginName}"` : `#${index + 1}`;
    if (typeof plugin !== "function") throw fail(`[xenon] Plugin ${name} is not a function. Call the plugin factory: plugins: [seo()], not [seo].`);
    const next = plugin(current);
    if (typeof next === "function") throw fail(`[xenon] Plugin ${name} returned a function: pass the plugin itself, e.g. plugins: [seo()], not [seo].`);
    if (typeof next !== "object" || next === null || !Array.isArray(next.collections)) {
      throw fail(`[xenon] Plugin ${name} must return the config (with a \`collections\` array).`);
    }
    if (next.plugins !== undefined) throw fail(`[xenon] Plugin ${name} returned a config with \`plugins\`; plugins can't add plugins.`);
    current = next;
  });
  return current;
}
