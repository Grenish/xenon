/**
 * `xenon-cms/plugins` — first-party config-transform plugins (#27).
 *
 * ```ts
 * import { redirects, search, seo } from "xenon-cms/plugins";
 * defineConfig({ collections, plugins: [seo({ collections: ["posts"] }), redirects(), search({ collections: ["posts"] })] });
 * ```
 */
export { seo, seoMetadata, seoTags } from "./seo";
export type { SeoGroupField, SeoMetadata, SeoMetadataOptions, SeoOptions } from "./seo";
export { findRedirect, normalizeRedirectPath, redirects, REDIRECT_STATUSES } from "./redirects";
export type { RedirectsOptions, RedirectStatus, ResolvedRedirect } from "./redirects";
export { reindexSearch, search, searchEntryFor, searchSite } from "./search";
export type { SearchCollectionOptions, SearchOptions, SearchResult, SearchSiteOptions } from "./search";
export { definePlugin } from "../core/plugins";
export type { PluginAdditions, XenonPlugin } from "../core/plugins";
