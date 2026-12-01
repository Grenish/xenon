import {
  configImportSpecifier,
  hasDependency,
  renderEnvExample,
  renderXenonConfig,
} from "./shared";
import type { FrameworkTemplate, GeneratedFile, ProjectContext, TemplateGenerateOptions, TemplateResult } from "./types";

export const expressTemplate: FrameworkTemplate = {
  id: "express",
  label: "Express",
  description: "Node HTTP bridge to `xenon-cms/http` + mounted Admin SPA",

  detect(ctx) {
    if (hasDependency(ctx.pkg, "express")) return 100;
    return 0;
  },

  generate(ctx: ProjectContext, options: TemplateGenerateOptions): TemplateResult {
    const baseDir = ctx.hasSrcDir ? "src/" : "";
    const configPath = `${baseDir}xenon.config.ts`;
    const mountPath = `${baseDir}xenon.ts`;
    // Express typically runs unbundled on Node ESM (Node >=22.18 type stripping or tsx), which requires the `.ts` extension.
    const configImport = configImportSpecifier(mountPath, configPath, null, { keepExtension: true });

    const files: GeneratedFile[] = [
      { path: configPath, content: renderXenonConfig(options) },
      {
        path: mountPath,
        content: `import { Readable } from "node:stream";
import type { Express, RequestHandler } from "express";
import { createAdminHandler, createHandler, getHttpXenon, type XenonHttpHandler } from "xenon-cms/http";
import config from ${JSON.stringify(configImport)};

export const xenon = getHttpXenon(config);
export const apiHandler = createHandler(config, { xenon });
export const adminHandler = createAdminHandler(config, { xenon });

function toExpressMiddleware(handler: XenonHttpHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      const protocol = req.protocol || "http";
      const host = req.get("host") || "localhost";
      const url = new URL(req.originalUrl, \`\${protocol}://\${host}\`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const entry of value) headers.append(key, entry);
        } else {
          headers.set(key, value);
        }
      }

      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const init: RequestInit & { duplex?: "half" } = {
        method: req.method,
        headers,
      };
      if (hasBody) {
        init.body = Readable.toWeb(req) as unknown as BodyInit;
        init.duplex = "half";
      }

      const response = await handler(new Request(url, init));
      res.status(response.status);
      for (const cookie of response.headers.getSetCookie()) {
        res.append("set-cookie", cookie);
      }
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") return;
        res.setHeader(key, value);
      });

      if (!response.body) {
        res.end();
        return;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(buffer);
    } catch (error) {
      next(error);
    }
  };
}

export const xenonApiMiddleware = toExpressMiddleware(apiHandler);
export const xenonAdminMiddleware = toExpressMiddleware(adminHandler);

/**
 * Mounts Xenon's REST/Auth API and Admin SPA onto an Express app.
 * Call this BEFORE \`express.json()\` or other body parsers so multipart uploads and JSON bodies stream intact.
 */
export function mountXenon(app: Express): void {
  app.use(config.api.path, xenonApiMiddleware);
  app.use(config.admin.path, xenonAdminMiddleware);
}
`,
      },
      { path: ".env.example", content: renderEnvExample(options.db, "http://localhost:3000"), mode: "append-lines" },
      { path: ".gitignore", content: ".xenon/\n", mode: "append-lines" },
    ];

    const notes: string[] = [
      `Call \`mountXenon(app)\` from \`${mountPath}\` BEFORE \`express.json()\` so request bodies stream cleanly to Xenon`,
      "Run with Node >=22.18 (`node --env-file=.env server.ts`), `tsx`, or enable `rewriteRelativeImportExtensions` in `tsconfig.json` for `tsc` builds",
    ];
    if (options.db === "postgres") {
      notes.push("Set `DATABASE_URL` in `.env`");
    }
    notes.push("Render rich-text fields with `renderRichTextToHtml` from `xenon-cms/html`");
    notes.push(`Start your Express server and open http://localhost:3000${options.adminPath} to create the first admin`);

    return {
      files,
      dependencies: ["xenon-cms", options.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
      notes,
    };
  },
};
