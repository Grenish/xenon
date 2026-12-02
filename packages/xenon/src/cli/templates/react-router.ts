import {
  configImportSpecifier,
  findFirstExisting,
  hasDependency,
  renderEnvExample,
  renderXenonConfig,
  routeSegments,
} from "./shared";
import type { FrameworkTemplate, GeneratedFile, ProjectContext, TemplateGenerateOptions, TemplateResult } from "./types";

const RR_CONFIG_CANDIDATES = [
  "react-router.config.ts",
  "react-router.config.mts",
  "react-router.config.js",
  "react-router.config.mjs",
];

export const reactRouterTemplate: FrameworkTemplate = {
  id: "react-router",
  label: "React Router v7",
  description: "Framework-mode resource route handlers (`xenon-cms/react-router`) & mounted Admin SPA",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "@react-router/dev")) return 100;
    if (hasDependency(ctx.pkg, "react-router") && findFirstExisting(ctx.cwd, RR_CONFIG_CANDIDATES) !== null) return 95;
    if (findFirstExisting(ctx.cwd, RR_CONFIG_CANDIDATES) !== null) return 85;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const configPath = "app/xenon.config.ts";
    const libPath = "app/lib/xenon.ts";
    const apiRoutePath = "app/routes/api.xenon.ts";
    const adminRoutePath = "app/routes/admin.ts";

    const libConfigImport = configImportSpecifier(libPath, configPath, ctx.atAliasDir);
    const apiLibImport = configImportSpecifier(apiRoutePath, libPath, ctx.atAliasDir);
    const adminLibImport = configImportSpecifier(adminRoutePath, libPath, ctx.atAliasDir);

    const apiPrefix = routeSegments(options.apiPath).join("/");
    const adminPrefix = routeSegments(options.adminPath).join("/");

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: libPath,
        content: `import config from ${JSON.stringify(libConfigImport)};
import { createXenonReactRouter } from "xenon-cms/react-router";

export const xenon = createXenonReactRouter(config);
`,
      },
      {
        path: apiRoutePath,
        content: `import { xenon } from ${JSON.stringify(apiLibImport)};

export const loader = xenon.api.loader;
export const action = xenon.api.action;
`,
      },
      {
        path: adminRoutePath,
        content: `import { xenon } from ${JSON.stringify(adminLibImport)};

export const loader = xenon.admin.loader;
export const action = xenon.admin.action;
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:5173"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [
      `Register the resource routes in \`app/routes.ts\`:`,
      `  route("${apiPrefix}/*", "routes/api.xenon.ts"),`,
      `  route("${adminPrefix}", "routes/admin.ts", { id: "xenon-admin-root" }),`,
      `  route("${adminPrefix}/*", "routes/admin.ts", { id: "xenon-admin-splat" }),`,
    ];
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push(`Start your dev server and open http://localhost:5173${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
