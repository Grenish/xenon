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

const ASTRO_CONFIG_CANDIDATES = [
  "astro.config.mjs",
  "astro.config.ts",
  "astro.config.mts",
  "astro.config.js",
  "astro.config.cjs",
];

const ASTRO_SERVER_ADAPTERS = [
  "@astrojs/node",
  "@astrojs/vercel",
  "@astrojs/cloudflare",
  "@astrojs/netlify",
  "@astrojs/deno",
];

export const astroTemplate: FrameworkTemplate = {
  id: "astro",
  label: "Astro",
  description: "APIRoute handlers (`xenon-cms/astro`), mounted Admin SPA & zero host React",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "astro")) return 100;
    if (findFirstExisting(ctx.cwd, ASTRO_CONFIG_CANDIDATES) !== null) return 90;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const configPath = "src/xenon.config.ts";
    const libPath = "src/lib/xenon.ts";
    const apiSegs = routeSegments(options.apiPath);
    const adminSegs = routeSegments(options.adminPath);

    const apiRoutePath = `src/pages/${apiSegs.join("/")}/[...path].ts`;
    const adminRoutePath = `src/pages/${adminSegs.join("/")}/[...path].ts`;

    const libConfigImport = configImportSpecifier(libPath, configPath, ctx.atAliasDir);
    const apiLibImport = configImportSpecifier(apiRoutePath, libPath, ctx.atAliasDir);
    const adminLibImport = configImportSpecifier(adminRoutePath, libPath, ctx.atAliasDir);

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: libPath,
        content: `import config from ${JSON.stringify(libConfigImport)};
import { createXenonAstro } from "xenon-cms/astro";

export const xenon = createXenonAstro(config);
`,
      },
      {
        path: apiRoutePath,
        content: `import { xenon } from ${JSON.stringify(apiLibImport)};

export const prerender = false;
export const ALL = xenon.api;
`,
      },
      {
        path: adminRoutePath,
        content: `import { xenon } from ${JSON.stringify(adminLibImport)};

export const prerender = false;
export const ALL = xenon.admin;
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:4321"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [];
    const hasServerAdapter = ASTRO_SERVER_ADAPTERS.some((adapter) => hasDependency(ctx.pkg, adapter));
    const existingAstroConfig = findFirstExisting(ctx.cwd, ASTRO_CONFIG_CANDIDATES);
    if (!hasServerAdapter) {
      notes.push("Add an Astro server adapter (e.g. `npx astro add node`) so Xenon's API and Admin endpoints run on demand");
    }
    if (options.db === "pglite" && existingAstroConfig) {
      const content = readFileSync(join(ctx.cwd, existingAstroConfig), "utf8");
      if (!content.includes("@electric-sql/pglite")) {
        notes.push(
          `Add \`vite: { ssr: { external: ["@electric-sql/pglite"] } }\` to \`${existingAstroConfig}\` if your build bundles server dependencies`,
        );
      }
    }
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push("Render rich-text fields in `.astro` pages with `renderRichTextToHtml` from `xenon-cms/html`");
    notes.push(`Start your dev server and open http://localhost:4321${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
