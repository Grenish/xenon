import { existsSync, readFileSync } from "node:fs";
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

const VITE_CONFIG_CANDIDATES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.mjs",
  "vite.config.js",
];

function resolveRootDir(ctx: ProjectContext): string {
  if (existsSync(join(ctx.cwd, "src", "routes"))) return "src";
  if (existsSync(join(ctx.cwd, "app", "routes"))) return "app";
  return "src";
}

export const tanstackStartTemplate: FrameworkTemplate = {
  id: "tanstack-start",
  label: "TanStack Start",
  description: "Server route handlers (`xenon-cms/tanstack-start`) & mounted Admin SPA",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "@tanstack/react-start")) return 100;
    if (hasDependency(ctx.pkg, "@tanstack/start")) return 95;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const rootDir = resolveRootDir(ctx);
    const configPath = `${rootDir}/xenon.config.ts`;
    const libPath = `${rootDir}/lib/xenon.ts`;
    const apiSegs = routeSegments(options.apiPath);
    const adminSegs = routeSegments(options.adminPath);

    const apiRoutePath = `${rootDir}/routes/${apiSegs.join("/")}/$.ts`;
    const adminRoutePath = `${rootDir}/routes/${adminSegs.join("/")}/$.ts`;

    const libConfigImport = configImportSpecifier(libPath, configPath, ctx.atAliasDir);
    const apiLibImport = configImportSpecifier(apiRoutePath, libPath, ctx.atAliasDir);
    const adminLibImport = configImportSpecifier(adminRoutePath, libPath, ctx.atAliasDir);

    const apiRouteId = `/${apiSegs.join("/")}/$`;
    const adminRouteId = `/${adminSegs.join("/")}/$`;

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: libPath,
        content: `import config from ${JSON.stringify(libConfigImport)};
import { createXenonTanStack } from "xenon-cms/tanstack-start";

export const xenon = createXenonTanStack(config);
`,
      },
      {
        path: apiRoutePath,
        content: `import { createFileRoute } from "@tanstack/react-router";
import { xenon } from ${JSON.stringify(apiLibImport)};

export const Route = createFileRoute(${JSON.stringify(apiRouteId)})({
  server: {
    handlers: xenon.api,
  },
});
`,
      },
      {
        path: adminRoutePath,
        content: `import { createFileRoute } from "@tanstack/react-router";
import { xenon } from ${JSON.stringify(adminLibImport)};

export const Route = createFileRoute(${JSON.stringify(adminRouteId)})({
  server: {
    handlers: xenon.admin,
  },
});
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:3000"), mode: "append-lines" },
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
    notes.push("Query content in server functions with `xenon.xenon.find(...)` and render rich text with `xenon-cms/react` or `xenon-cms/html`");
    notes.push(`Start your dev server and open http://localhost:3000${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
