---
"xenon-cms": minor
---

Add Ecosystem & DX features (#28): OpenAPI 3.1.0 generator (`generateOpenApiSpec`, authenticated-by-default `GET {api}/_openapi.json` with `openapi: { public: true }` or `openapi: false`, sharing JSON Schema builders with MCP), typed isomorphic HTTP client (`createXenonClient<typeof config>()`), `xenon-cms/react-router` framework-mode adapter (`createXenonReactRouter`), optional `id` preservation on `DatabaseAdapter.create`, data & schema-evolution CLI commands (`xenon export`, `import`, `seed`, `migrate rename` / `migrate move`), and opt-in bring-your-own AI field actions (`config.ai.generate`, `field.admin.ai`, server-side `ai.generate` admin action, and `<FieldAiActions>`).
