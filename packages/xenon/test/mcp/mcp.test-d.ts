import { defineCollection, defineConfig, type McpPlugin, text } from "../../src";
import { mcpServer, type McpServerOptions } from "../../src/mcp";

const posts = defineCollection({
  slug: "posts",
  fields: { title: text({ required: true }) },
});

const plugin: McpPlugin = mcpServer({
  allowPublish: false,
  allowDelete: false,
  collections: ["posts"],
  globals: [],
  instructions: "Drafts only.",
} satisfies McpServerOptions);

const config = defineConfig({
  collections: [posts],
  mcp: plugin,
});

const _mounted: McpPlugin | undefined = config.mcp;
void _mounted;
