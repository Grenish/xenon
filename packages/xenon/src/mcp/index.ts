/**
 * `xenon-cms/mcp` — Native Streamable HTTP MCP server for access-controlled AI content authoring (#20).
 *
 * ```ts
 * // xenon.config.ts
 * import { defineConfig } from "xenon-cms";
 * import { mcpServer } from "xenon-cms/mcp";
 *
 * export default defineConfig({
 *   collections: [posts],
 *   mcp: mcpServer(), // mounts at {api}/mcp — drafts only by default
 * });
 * ```
 */
export { mcpServer, type McpServerOptions } from "./server";
export type { McpPlugin, McpPluginContext } from "../core/types";
