---
"xenon-cms": minor
---

Plugins, custom admin inputs and white-label branding (#27).

- `defineConfig({ plugins })`: config-transform plugins, applied in order before validation. What a plugin adds (collections, globals, fields) shows up in your types. Write your own with `definePlugin(name, transform)`.
- `xenon-cms/plugins`:
  - `seo()` adds an SEO group (title, description, canonical URL, no-index, social image), with `seoMetadata()` and `seoTags()` to render page metadata.
  - `redirects()` adds a redirects collection whose targets can be a path, a URL or a document that follows its `url(doc)`. Look requests up with `findRedirect()`.
  - `search()` adds a site-wide index, kept in sync from published content and ranked by the built-in full-text search. Query it with `searchSite()`; rebuild it with `reindexSearch()`.
- Custom field inputs: name a component with `admin: { component: "color-picker" }` and register it where the admin is mounted.
  - Next.js: `<AdminPage components={{ ... }} />`.
  - Other frameworks: `mountAdmin({ components })` from the new `xenon-cms/admin-app` entry, served with `createAdminHandler(config, { clientScript })`.
  - An unregistered key falls back to the built-in input.
- Branding: `admin: { title, logo, icon }` replaces Xenon's name and mark in the sidebar, the sign-in screen and the browser tab. `adminMetadata(config)` gives the Next.js admin route its title and icon.
- The collection list hides "New" when the user can't create documents.
