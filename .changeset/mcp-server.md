---
"xenon-cms": minor
---

Add a native Streamable HTTP MCP server (`xenon-cms/mcp` / `mcpServer()`) mounted at `{api}/mcp` across all Xenon host adapters. Auto-generates typed collection and global tools plus `xenon://schema/*` JSON Schema resources from `xenon.config.ts`, authenticates via scoped API keys only (refusing cookie sessions), enforces collection/row/field access control, and defaults writes to drafts with opt-in `allowPublish` and `allowDelete`.
