import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  configImportSpecifier,
  findFirstExisting,
  hasDependency,
  renderEnvExample,
  renderXenonConfig,
  routeSegments,
} from "./shared";
import type { FrameworkTemplate, GeneratedFile, ProjectContext, TemplateGenerateOptions, TemplateResult } from "./types";

const NUXT_CONFIG_CANDIDATES = [
  "nuxt.config.ts",
  "nuxt.config.mts",
  "nuxt.config.mjs",
  "nuxt.config.js",
];

export const nuxtTemplate: FrameworkTemplate = {
  id: "nuxt",
  label: "Nuxt",
  description: "Nitro server routes (`xenon-cms/http`), mounted Admin SPA & `xenon-cms/html`",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "nuxt")) return 100;
    if (findFirstExisting(ctx.cwd, NUXT_CONFIG_CANDIDATES) !== null) return 90;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const configPath = "server/xenon.config.ts";
    const utilPath = "server/utils/xenon.ts";
    const apiSegs = routeSegments(options.apiPath);
    const adminSegs = routeSegments(options.adminPath);

    // Nitro mounts `server/routes/<path>/[...].ts` at `/<path>` and `/<path>/**` without adding an `/api` prefix.
    const apiRoutePath = `server/routes/${apiSegs.join("/")}/[...].ts`;
    const adminRoutePath = `server/routes/${adminSegs.join("/")}/[...].ts`;

    const utilConfigImport = configImportSpecifier(utilPath, configPath, null);
    const apiUtilImport = configImportSpecifier(apiRoutePath, utilPath, null);
    const adminUtilImport = configImportSpecifier(adminRoutePath, utilPath, null);

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: utilPath,
        content: `import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from ${JSON.stringify(utilConfigImport)};

export const xenon = getHttpXenon(config);
export const xenonApiHandler = createHandler(config, { xenon });
export const xenonAdminHandler = createAdminHandler(config, { xenon });
`,
      },
      {
        path: apiRoutePath,
        content: `import { defineEventHandler, toWebRequest } from "h3";
import { xenonApiHandler } from ${JSON.stringify(apiUtilImport)};

export default defineEventHandler((event) => xenonApiHandler(toWebRequest(event)));
`,
      },
      {
        path: adminRoutePath,
        content: `import { defineEventHandler, toWebRequest } from "h3";
import { xenonAdminHandler } from ${JSON.stringify(adminUtilImport)};

export default defineEventHandler((event) => xenonAdminHandler(toWebRequest(event)));
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:3000"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [];
    const existingNuxtConfig = findFirstExisting(ctx.cwd, NUXT_CONFIG_CANDIDATES);
    if (options.db === "pglite" && existingNuxtConfig) {
      const content = readFileSync(join(ctx.cwd, existingNuxtConfig), "utf8");
      if (!content.includes("@electric-sql/pglite")) {
        notes.push(
          `Add \`nitro: { externals: { external: ["@electric-sql/pglite"] } }\` to \`${existingNuxtConfig}\` so Nitro keeps PGlite's WASM assets intact`,
        );
      }
    }
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push("Render rich-text fields with `renderRichTextToHtml` from `xenon-cms/html`");
    notes.push(`Start your dev server and open http://localhost:3000${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
