---
"xenon-cms": minor
---

Cloudflare Workers support: the new `xenon-cms/cloudflare` export provides `createXenonWorker(config, { database: (env) => drizzle(...) })`. It creates a database client per request (Workers forbid sharing sockets across requests) while keeping schema setup and auth cached per isolate. Several fixes come with it:

- Auth no longer generates random bytes when the module loads, which crashed Workers on startup.
- Mounted admin assets are no longer gzipped twice on Workers.
- The memory adapter now works when bundled by wrangler.
- Admin forms now use `method="post"`, so a submit before hydration no longer puts passwords in the URL.
- Rich-text `attrs` are now typed as JSON (`RichTextAttrs`), so documents pass serializability checks such as TanStack Start's `createServerFn`.
