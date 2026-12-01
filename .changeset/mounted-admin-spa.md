---
"xenon-cms": minor
---

Mounted Admin SPA: `createAdminHandler(config)` in `xenon-cms/http` serves the full admin UI as a prebuilt single-page app (React bundled in) from any Web-standard host: Hono, Bun, Deno, Cloudflare Workers, SvelteKit, Nuxt, Express. Assets are content-hashed and load lazily, and the first route payload is inlined so the first paint needs no extra request. `xenon-cms/client` adds `AdminApp` and `AdminRouteView`, which the Next.js `AdminPage` now uses as well. `loadAdminData` accepts `apiPath`, and `createHistoryRouter` accepts `basePath` and `onNavigate`.
