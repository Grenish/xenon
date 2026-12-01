import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  findFirstExisting,
  hasDependency,
  renderEnvExample,
  renderXenonConfig,
  routeSegments,
} from "./shared";
import type { FrameworkTemplate, GeneratedFile, ProjectContext, TemplateGenerateOptions, TemplateResult } from "./types";

const SVELTE_CONFIG_CANDIDATES = [
  "svelte.config.js",
  "svelte.config.ts",
  "svelte.config.mjs",
  "svelte.config.cjs",
];

const VITE_CONFIG_CANDIDATES = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
];

export const sveltekitTemplate: FrameworkTemplate = {
  id: "sveltekit",
  label: "SvelteKit",
  description: "Server `+server.ts` routes (`xenon-cms/http`), mounted Admin SPA & `xenon-cms/html`",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "@sveltejs/kit")) return 100;
    if (findFirstExisting(ctx.cwd, SVELTE_CONFIG_CANDIDATES) !== null) return 90;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const configPath = "src/lib/server/xenon.config.ts";
    const serverLibPath = "src/lib/server/xenon.ts";
    const apiSegs = routeSegments(options.apiPath);
    const adminSegs = routeSegments(options.adminPath);

    const apiRoutePath = `src/routes/${apiSegs.join("/")}/[...path]/+server.ts`;
    const adminRoutePath = `src/routes/${adminSegs.join("/")}/[...path]/+server.ts`;

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: serverLibPath,
        content: `import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from "./xenon.config";

export const xenon = getHttpXenon(config);
export const apiHandler = createHandler(config, { xenon });
export const adminHandler = createAdminHandler(config, { xenon });
`,
      },
      {
        path: apiRoutePath,
        content: `import type { RequestHandler } from "./$types";
import { apiHandler } from "$lib/server/xenon";

const handle: RequestHandler = ({ request }) => apiHandler(request);

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
export const fallback = handle;
`,
      },
      {
        path: adminRoutePath,
        content: `import type { RequestHandler } from "./$types";
import { adminHandler } from "$lib/server/xenon";

const handle: RequestHandler = ({ request }) => adminHandler(request);

export const GET = handle;
export const fallback = handle;
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:5173"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [];
    const existingViteConfig = findFirstExisting(ctx.cwd, VITE_CONFIG_CANDIDATES);
    if (options.db === "pglite" && existingViteConfig) {
      const content = readFileSync(join(ctx.cwd, existingViteConfig), "utf8");
      if (!content.includes("@electric-sql/pglite")) {
        notes.push(
          `Add \`ssr: { external: ["@electric-sql/pglite"] }\` to \`${existingViteConfig}\` so Vite preserves PGlite's WASM assets`,
        );
      }
    }
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push("Render rich-text fields in `+page.server.ts` using `renderRichTextToHtml` from `xenon-cms/html`");
    notes.push(`Start your dev server and open http://localhost:5173${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
