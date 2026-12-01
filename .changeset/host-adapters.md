---
"xenon-cms": minor
---

Multi-framework host adapters & CLI templates:
- Added `xenon-cms/astro` (`createXenonAstro`) returning `{ api, admin, xenon }` Astro `APIRoute` handlers backed by `xenon-cms/http`.
- Added `xenon-cms/tanstack-start` (`createXenonTanStack`) returning `{ api, admin, xenon }` TanStack Start `server.handlers` maps.
- Added `xenon-cms init` auto-detection and scaffolding templates for `astro`, `tanstack-start`, `sveltekit`, `nuxt`, `hono`, and `express` alongside Next.js.
