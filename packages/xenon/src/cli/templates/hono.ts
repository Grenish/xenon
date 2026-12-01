import {
  configImportSpecifier,
  hasDependency,
  renderEnvExample,
  renderXenonConfig,
} from "./shared";
import type { FrameworkTemplate, GeneratedFile, ProjectContext, TemplateGenerateOptions, TemplateResult } from "./types";

export const honoTemplate: FrameworkTemplate = {
  id: "hono",
  label: "Hono",
  description: "Web Standard `createHandler` + `createAdminHandler` for Bun, Node, Deno & Workers",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "hono")) return 100;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const baseDir = ctx.hasSrcDir ? "src/" : "";
    const configPath = `${baseDir}xenon.config.ts`;
    const mountPath = `${baseDir}xenon.ts`;
    const keepExtension = ctx.pm !== "bun";
    const configImport = configImportSpecifier(
      mountPath,
      configPath,
      keepExtension ? null : ctx.atAliasDir,
      { keepExtension },
    );

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: mountPath,
        content: `import type { Hono } from "hono";
import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from ${JSON.stringify(configImport)};

export const xenon = getHttpXenon(config);
export const apiHandler = createHandler(config, { xenon });
export const adminHandler = createAdminHandler(config, { xenon });

/** Mounts Xenon's REST/Auth API and Admin SPA onto a Hono application. */
export function registerXenon(app: Hono): void {
  const apiPath = config.api.path;
  const adminPath = config.admin.path;

  app.all(apiPath, (c) => apiHandler(c.req.raw));
  app.all(\`\${apiPath}/*\`, (c) => apiHandler(c.req.raw));

  app.all(adminPath, (c) => adminHandler(c.req.raw));
  app.all(\`\${adminPath}/*\`, (c) => adminHandler(c.req.raw));
}
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:3000"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [
      `Call \`registerXenon(app)\` from \`${mountPath}\` in your Hono server entrypoint`,
    ];
    if (keepExtension) {
      notes.push("Run with Node >=22.18 (native TypeScript), `tsx`, or enable `rewriteRelativeImportExtensions` in `tsconfig.json` for `tsc` builds");
    }
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push("Render rich-text fields with `renderRichTextToHtml` from `xenon-cms/html`");
    notes.push(`Start your server and open http://localhost:3000${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
