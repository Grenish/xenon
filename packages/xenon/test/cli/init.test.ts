import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseCliArgs, runCli } from "../../src/cli/index";
import { runInit } from "../../src/cli/init";
import { detectTemplate, getTemplate } from "../../src/cli/templates";
import { detectProjectContext } from "../../src/cli/templates/shared";
import type { FrameworkTemplate } from "../../src/cli/templates/types";

const dirs: string[] = [];
function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "xenon-init-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("xenon-cms CLI argument parsing", () => {
  test("parses init command and options cleanly", () => {
    const parsed = parseCliArgs([
      "init",
      "--framework", "next",
      "--db=postgres",
      "--dir", "/tmp/demo",
      "--admin-path", "/cms",
      "--api-path=/api/cms",
      "--yes",
      "--force",
      "--dry-run",
      "--no-install",
    ]);
    expect(parsed).toEqual({
      command: "init",
      help: false,
      version: false,
      framework: "next",
      db: "postgres",
      dir: "/tmp/demo",
      adminPath: "/cms",
      apiPath: "/api/cms",
      yes: true,
      force: true,
      dryRun: true,
      install: false,
    });
  });

  test("rejects unknown options and invalid --db values", () => {
    expect(() => parseCliArgs(["init", "--db", "sqlite"])).toThrow(/Invalid --db/);
    expect(() => parseCliArgs(["init", "--bogus"])).toThrow(/Unknown option/);
    expect(() => parseCliArgs(["init", "--framework"])).toThrow(/Missing value/);
  });
});

describe("xenon-cms init framework detection and scaffolding", () => {
  test("auto-detects Next.js with src/app and @/* alias and generates wired files", async () => {
    const dir = makeTempProject();
    mkdirSync(join(dir, "src", "app"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "my-next-app", dependencies: { next: "16.4.6", react: "19.3.1" } }));
    writeFileSync(join(dir, "tsconfig.json"), `{\n  // comment\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] } }\n}`);
    writeFileSync(join(dir, "bun.lock"), "");
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");

    const ctx = detectProjectContext(dir);
    expect(ctx.pm).toBe("bun");
    expect(ctx.hasSrcDir).toBe(true);
    expect(ctx.atAliasDir).toBe("src");
    expect(detectTemplate(ctx).id).toBe("next");

    const logs: string[] = [];
    const res = await runInit({ cwd: dir, yes: true, install: false, log: (l) => logs.push(l) });
    expect(res.framework).toBe("next");
    expect(res.db).toBe("pglite");
    expect(res.missingDependencies).toEqual(["xenon-cms", "@electric-sql/pglite"]);

    const configSrc = readFileSync(join(dir, "src/xenon.config.ts"), "utf8");
    expect(configSrc).toContain('import { pgliteAdapter } from "xenon-cms/pglite"');
    expect(configSrc).toContain('dataDir: ".xenon/pgdata"');
    expect(configSrc).toContain('category: relation({ relationTo: "categories"');
    expect(configSrc).toContain('tags: relation({ relationTo: "tags", hasMany: true');

    const apiSrc = readFileSync(join(dir, "src/app/api/xenon/[...slug]/route.ts"), "utf8");
    expect(apiSrc).toContain('import config from "@/xenon.config"');
    expect(apiSrc).toContain("createApiHandler(config)");

    const adminSrc = readFileSync(join(dir, "src/app/admin/[[...segments]]/page.tsx"), "utf8");
    expect(adminSrc).toContain('import "xenon-cms/styles.css"');
    expect(adminSrc).toContain('import config from "@/xenon.config"');
    expect(adminSrc).toContain("runAdminAction(config, input)");

    const nextConfigSrc = readFileSync(join(dir, "next.config.ts"), "utf8");
    expect(nextConfigSrc).toContain('serverExternalPackages: ["@electric-sql/pglite"]');

    const gitignore = readFileSync(join(dir, ".gitignore"), "utf8");
    expect(gitignore).toContain("node_modules/");
    expect(gitignore).toContain(".xenon/");

    // Running again without --force skips existing files and does not duplicate .gitignore lines
    const second = await runInit({ cwd: dir, yes: true, install: false, log: () => {} });
    expect(second.files.every((f) => f.action === "skipped")).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8").match(/\.xenon\//g)?.length).toBe(1);
  });

  test("computes relative imports when tsconfig has no @/* alias and notes next.config.ts patch when existing", async () => {
    const dir = makeTempProject();
    mkdirSync(join(dir, "app"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "plain-next", dependencies: { next: "16.4.6" } }));
    writeFileSync(join(dir, "next.config.ts"), "export default {};\n");
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");

    const res = await runInit({
      cwd: dir,
      db: "pglite",
      adminPath: "/cms",
      apiPath: "/api/cms",
      yes: true,
      install: false,
      log: () => {},
    });
    expect(res.pm).toBe("pnpm");
    expect(res.notes.some((n) => n.includes("next.config.ts") && n.includes("@electric-sql/pglite"))).toBe(true);

    const apiSrc = readFileSync(join(dir, "app/api/cms/[...slug]/route.ts"), "utf8");
    expect(apiSrc).toContain('import config from "../../../../xenon.config"');

    const configSrc = readFileSync(join(dir, "xenon.config.ts"), "utf8");
    expect(configSrc).toContain('admin: { path: "/cms" }');
    expect(configSrc).toContain('api: { path: "/api/cms" }');
  });

  test("supports pluggable custom framework templates, postgres mode, and --dry-run", async () => {
    const dir = makeTempProject();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "astro-demo", dependencies: { astro: "5.0.0" } }));

    const customAstro: FrameworkTemplate = {
      id: "astro",
      label: "Astro",
      description: "Astro test template",
      detect: (ctx) => (ctx.pkg && "dependencies" in ctx.pkg ? 95 : 0),
      generate: (_ctx, opts) => ({
        files: [{ path: "src/xenon.config.ts", content: `export const db = ${JSON.stringify(opts.db)};\n` }],
        dependencies: ["xenon-cms", opts.db === "postgres" ? "postgres" : "@electric-sql/pglite"],
        notes: ["Start Astro dev server."],
      }),
    };

    const dry = await runInit({
      cwd: dir,
      db: "postgres",
      yes: true,
      dryRun: true,
      install: false,
      templates: [customAstro],
      log: () => {},
    });
    expect(dry.framework).toBe("astro");
    expect(dry.db).toBe("postgres");
    expect(dry.missingDependencies).toEqual(["xenon-cms", "postgres"]);
    expect(existsSync(join(dir, "src/xenon.config.ts"))).toBe(false);

    const applied = await runInit({
      cwd: dir,
      db: "postgres",
      yes: true,
      install: false,
      templates: [customAstro],
      log: () => {},
    });
    expect(applied.files).toEqual([{ path: "src/xenon.config.ts", action: "created" }]);
    expect(readFileSync(join(dir, "src/xenon.config.ts"), "utf8")).toContain('"postgres"');
    expect(getTemplate("nextjs")?.id).toBe("next");
  });

  test("runCli help advertises npx xenon-cms init (not unrelated xenon) and handles version/errors", async () => {
    const originalLog = console.log;
    const originalErr = console.error;
    const out: string[] = [];
    const err: string[] = [];
    console.log = (...a: unknown[]) => out.push(a.join(" "));
    console.error = (...a: unknown[]) => err.push(a.join(" "));
    try {
      expect(await runCli(["--help"])).toBe(0);
      const help = out.join("\n");
      expect(help).toContain("npx xenon-cms init");
      expect(help).not.toContain("npx xenon init");
      expect(await runCli(["--version"])).toBe(0);
      expect(await runCli(["nope"])).toBe(1);
      expect(err.join("\n")).toContain('Unknown command "nope"');
    } finally {
      console.log = originalLog;
      console.error = originalErr;
    }
  });

  test("generated Next.js files typecheck cleanly against built xenon-cms (both src/app and root app layouts)", async () => {
    const pkgRoot = resolve(import.meta.dir, "../..");
    const distIndex = join(pkgRoot, "dist/index.d.ts");
    const tscBin = resolve(pkgRoot, "../../node_modules/.bin/tsc");
    if (!existsSync(distIndex) || !existsSync(tscBin)) return;

    for (const layout of ["src", "root"] as const) {
      const dir = makeTempProject();
      mkdirSync(layout === "src" ? join(dir, "src", "app") : join(dir, "app"), { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `tc-${layout}`, dependencies: { next: "16.4.6" } }));
      if (layout === "src") {
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
      }

      await runInit({ cwd: dir, framework: "next", db: "pglite", yes: true, install: false, log: () => {} });

      // Write a check tsconfig resolving xenon-cms subpaths to dist/*.d.ts and monorepo node_modules
      writeFileSync(
        join(dir, "tsconfig.check.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "esnext",
              moduleResolution: "bundler",
              jsx: "react-jsx",
              strict: true,
              skipLibCheck: true,
              noEmit: true,
              baseUrl: ".",
              typeRoots: [join(pkgRoot, "node_modules/@types"), resolve(pkgRoot, "../../node_modules/@types")],
              paths: {
                ...(layout === "src" ? { "@/*": ["./src/*"] } : {}),
                "xenon-cms": [join(pkgRoot, "dist/index.d.ts")],
                "xenon-cms/next": [join(pkgRoot, "dist/next.d.ts")],
                "xenon-cms/pglite": [join(pkgRoot, "dist/pglite.d.ts")],
                "xenon-cms/postgres": [join(pkgRoot, "dist/postgres.d.ts")],
                "xenon-cms/storage/local": [join(pkgRoot, "dist/storage/local.d.ts")],
                "xenon-cms/styles.css": [join(dir, "styles-stub.d.ts")],
                next: [join(pkgRoot, "node_modules/next")],
                "next/*": [join(pkgRoot, "node_modules/next/*")],
                react: [join(pkgRoot, "node_modules/@types/react")],
                "react/*": [join(pkgRoot, "node_modules/@types/react/*")],
              },
            },
            include: ["**/*.ts", "**/*.tsx"],
          },
          null,
          2,
        ),
      );
      writeFileSync(join(dir, "styles-stub.d.ts"), 'declare module "xenon-cms/styles.css";\n');

      const tc = spawnSync(tscBin, ["--noEmit", "-p", join(dir, "tsconfig.check.json")], {
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (tc.status !== 0) {
        throw new Error(`tsc failed for ${layout} layout:\n${tc.stdout}\n${tc.stderr}`);
      }
      expect(tc.status).toBe(0);
    }
  });

  test("built dist/cli.js executes end-to-end under plain Node", () => {
    const cliDist = resolve(import.meta.dir, "../../dist/cli.js");
    if (!existsSync(cliDist)) return;
    const dir = makeTempProject();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "node-smoke", dependencies: { next: "16.4.6" } }));
    const res = spawnSync(process.execPath.includes("node") ? process.execPath : "node", [
      cliDist, "init", "--dir", dir, "--framework", "next", "--db", "pglite", "--yes", "--no-install",
    ], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined } });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Xenon is set up in Next.js (App Router)");
    expect(res.stdout).not.toContain("\u001B[");
    expect(existsSync(join(dir, "xenon.config.ts"))).toBe(true);
    expect(existsSync(join(dir, "app/admin/[[...segments]]/page.tsx"))).toBe(true);
  });

  test("auto-detects astro, tanstack-start, sveltekit, nuxt, hono, and express and scaffolds host routes", async () => {
    const cases: Array<{
      id: string;
      alias: string;
      dep: string;
      depVersion?: string;
      extraFiles?: string[];
      expectedFiles: string[];
      mustContain: Array<[string, string]>;
    }> = [
      {
        id: "astro",
        alias: "astro",
        dep: "astro",
        expectedFiles: [
          "src/xenon.config.ts",
          "src/lib/xenon.ts",
          "src/pages/api/xenon/[...path].ts",
          "src/pages/admin/[...path].ts",
        ],
        mustContain: [
          ["src/lib/xenon.ts", 'from "xenon-cms/astro"'],
          ["src/pages/api/xenon/[...path].ts", "export const ALL = xenon.api;"],
          ["src/pages/admin/[...path].ts", "export const prerender = false;"],
          ["src/pages/admin/[...path].ts", "export const ALL = xenon.admin;"],
        ],
      },
      {
        id: "tanstack-start",
        alias: "tanstack",
        dep: "@tanstack/react-start",
        expectedFiles: [
          "src/xenon.config.ts",
          "src/lib/xenon.ts",
          "src/routes/api/xenon/$.ts",
          "src/routes/admin/$.ts",
        ],
        mustContain: [
          ["src/lib/xenon.ts", 'from "xenon-cms/tanstack-start"'],
          ["src/routes/api/xenon/$.ts", 'createFileRoute("/api/xenon/$")'],
          ["src/routes/admin/$.ts", "handlers: xenon.admin"],
        ],
      },
      {
        id: "sveltekit",
        alias: "svelte",
        dep: "@sveltejs/kit",
        depVersion: "^3.2.0",
        expectedFiles: [
          "src/lib/server/xenon.config.ts",
          "src/lib/server/xenon.ts",
          "src/routes/api/xenon/[...path]/+server.ts",
          "src/routes/admin/[...path]/+server.ts",
        ],
        mustContain: [
          ["src/lib/server/xenon.ts", "createAdminHandler, createHandler, getHttpXenon"],
          ["src/routes/api/xenon/[...path]/+server.ts", 'from "#lib/server/xenon.ts"'],
          ["src/routes/admin/[...path]/+server.ts", 'from "#lib/server/xenon.ts"'],
          ["src/routes/admin/[...path]/+server.ts", "adminHandler(request)"],
        ],
      },
      {
        id: "nuxt",
        alias: "nuxt3",
        dep: "nuxt",
        depVersion: "^4.7.1",
        expectedFiles: [
          "server/xenon.config.ts",
          "server/utils/xenon.ts",
          "server/routes/api/xenon/index.ts",
          "server/routes/api/xenon/[...].ts",
          "server/routes/admin/index.ts",
          "server/routes/admin/[...].ts",
        ],
        mustContain: [
          ["server/utils/xenon.ts", "createAdminHandler"],
          ["server/routes/api/xenon/index.ts", 'from "../../../utils/xenon"'],
          ["server/routes/api/xenon/[...].ts", 'from "../../../utils/xenon"'],
          ["server/routes/admin/index.ts", 'from "../../utils/xenon"'],
          ["server/routes/admin/[...].ts", "toWebRequest(event)"],
        ],
      },
      {
        id: "hono",
        alias: "fetch",
        dep: "hono",
        expectedFiles: ["xenon.config.ts", "xenon.ts"],
        mustContain: [
          ["xenon.ts", 'import config from "./xenon.config.ts"'],
          ["xenon.ts", "registerXenon(app: Hono)"],
        ],
      },
      {
        id: "express",
        alias: "node",
        dep: "express",
        expectedFiles: ["xenon.config.ts", "xenon.ts"],
        mustContain: [
          ["xenon.ts", 'import config from "./xenon.config.ts"'],
          ["xenon.ts", "mountXenon(app: Express)"],
          ["xenon.ts", "getSetCookie()"],
        ],
      },
    ];

    for (const c of cases) {
      expect(getTemplate(c.alias)?.id).toBe(c.id);
      const dir = makeTempProject();
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: `demo-${c.id}`, dependencies: { [c.dep]: c.depVersion ?? "1.0.0" } }),
      );
      if (c.id === "hono") {
        // Explicit npm lockfile so Node ESM extension behavior is exercised deterministically even when run under bun test.
        writeFileSync(join(dir, "package-lock.json"), "{}");
      }
      const ctx = detectProjectContext(dir);
      expect(detectTemplate(ctx).id).toBe(c.id);

      const res = await runInit({ cwd: dir, yes: true, install: false, log: () => {} });
      expect(res.framework).toBe(c.id);
      for (const file of c.expectedFiles) {
        expect(existsSync(join(dir, file))).toBe(true);
      }
      for (const [file, snippet] of c.mustContain) {
        expect(readFileSync(join(dir, file), "utf8")).toContain(snippet);
      }
    }
  });

  test("handles SvelteKit 2 ($lib) vs SvelteKit 3 (#lib), Nuxt 3 vs 4 notes, and Hono Bun vs Node import extensions", async () => {
    // SvelteKit 2 uses $lib/server/xenon
    const sk2 = makeTempProject();
    writeFileSync(
      join(sk2, "package.json"),
      JSON.stringify({ name: "sk2", devDependencies: { "@sveltejs/kit": "^2.20.0" } }),
    );
    await runInit({ cwd: sk2, yes: true, install: false, log: () => {} });
    expect(readFileSync(join(sk2, "src/routes/admin/[...path]/+server.ts"), "utf8")).toContain('from "$lib/server/xenon"');
    expect(readFileSync(join(sk2, "src/routes/api/xenon/[...path]/+server.ts"), "utf8")).toContain('from "$lib/server/xenon"');

    // SvelteKit 3 with #lib/* package.json imports uses #lib/server/xenon.ts
    const sk3 = makeTempProject();
    writeFileSync(
      join(sk3, "package.json"),
      JSON.stringify({
        name: "sk3",
        imports: { "#lib/*": "./src/lib/*" },
        devDependencies: { "@sveltejs/kit": "^3.2.0" },
      }),
    );
    await runInit({ cwd: sk3, yes: true, install: false, log: () => {} });
    expect(readFileSync(join(sk3, "src/routes/admin/[...path]/+server.ts"), "utf8")).toContain('from "#lib/server/xenon.ts"');

    // Nuxt 3 keeps pages/ note, Nuxt 4 mentions app/pages/
    const nuxt3 = makeTempProject();
    writeFileSync(join(nuxt3, "package.json"), JSON.stringify({ name: "n3", dependencies: { nuxt: "^3.16.0" } }));
    const n3Res = await runInit({ cwd: nuxt3, yes: true, install: false, log: () => {} });
    expect(n3Res.notes.some((n) => n.includes("`pages/`"))).toBe(true);

    const nuxt4 = makeTempProject();
    writeFileSync(join(nuxt4, "package.json"), JSON.stringify({ name: "n4", dependencies: { nuxt: "^4.7.1" } }));
    const n4Res = await runInit({ cwd: nuxt4, yes: true, install: false, log: () => {} });
    expect(n4Res.notes.some((n) => n.includes("`app/pages/`"))).toBe(true);

    // Hono under Bun keeps extensionless import; under npm keeps .ts
    const honoBun = makeTempProject();
    writeFileSync(join(honoBun, "package.json"), JSON.stringify({ name: "hono-bun", dependencies: { hono: "^4.13.0" } }));
    writeFileSync(join(honoBun, "bun.lock"), "");
    await runInit({ cwd: honoBun, yes: true, install: false, log: () => {} });
    expect(readFileSync(join(honoBun, "xenon.ts"), "utf8")).toContain('import config from "./xenon.config";');

    const honoNode = makeTempProject();
    writeFileSync(join(honoNode, "package.json"), JSON.stringify({ name: "hono-node", dependencies: { hono: "^4.13.0" } }));
    writeFileSync(join(honoNode, "package-lock.json"), "{}");
    await runInit({ cwd: honoNode, yes: true, install: false, log: () => {} });
    expect(readFileSync(join(honoNode, "xenon.ts"), "utf8")).toContain('import config from "./xenon.config.ts";');
  });

  test("generated Astro and TanStack Start files typecheck against built xenon-cms", async () => {
    const pkgRoot = resolve(import.meta.dir, "../..");
    const distAstro = join(pkgRoot, "dist/astro.d.ts");
    const distTanStack = join(pkgRoot, "dist/tanstack-start.d.ts");
    const tscBin = resolve(pkgRoot, "../../node_modules/.bin/tsc");
    if (!existsSync(distAstro) || !existsSync(distTanStack) || !existsSync(tscBin)) return;

    // Astro typecheck
    const astroDir = makeTempProject();
    writeFileSync(join(astroDir, "package.json"), JSON.stringify({ name: "tc-astro", dependencies: { astro: "7.4.13" } }));
    await runInit({ cwd: astroDir, framework: "astro", db: "pglite", yes: true, install: false, log: () => {} });
    writeFileSync(
      join(astroDir, "tsconfig.check.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            baseUrl: ".",
            typeRoots: [join(pkgRoot, "node_modules/@types"), resolve(pkgRoot, "../../node_modules/@types")],
            paths: {
              "xenon-cms": [join(pkgRoot, "dist/index.d.ts")],
              "xenon-cms/astro": [join(pkgRoot, "dist/astro.d.ts")],
              "xenon-cms/pglite": [join(pkgRoot, "dist/pglite.d.ts")],
              "xenon-cms/storage/local": [join(pkgRoot, "dist/storage/local.d.ts")],
              astro: [join(pkgRoot, "node_modules/astro/dist/index.d.ts")],
            },
          },
          include: ["src/**/*.ts"],
        },
        null,
        2,
      ),
    );
    const astroTc = spawnSync(tscBin, ["--noEmit", "-p", join(astroDir, "tsconfig.check.json")], {
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (astroTc.status !== 0) {
      throw new Error(`Astro template tsc failed:\n${astroTc.stdout}\n${astroTc.stderr}`);
    }
    expect(astroTc.status).toBe(0);

    // TanStack Start typecheck (using a minimal createFileRoute stub since routeTree.gen.ts isn't generated in unit tests)
    const tsDir = makeTempProject();
    writeFileSync(
      join(tsDir, "package.json"),
      JSON.stringify({ name: "tc-tanstack", dependencies: { "@tanstack/react-start": "1.170.0" } }),
    );
    await runInit({ cwd: tsDir, framework: "tanstack-start", db: "pglite", yes: true, install: false, log: () => {} });
    writeFileSync(
      join(tsDir, "router-stub.d.ts"),
      `declare module "@tanstack/react-router" {
  import type { RouteServerOptions } from "@tanstack/react-start";
  export function createFileRoute<P extends string>(path: P): <H>(opts: { server?: RouteServerOptions<any, any, P, any, any, any, any, any, any, any, H> }) => unknown;
}
`,
    );
    writeFileSync(
      join(tsDir, "tsconfig.check.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            baseUrl: ".",
            typeRoots: [join(pkgRoot, "node_modules/@types"), resolve(pkgRoot, "../../node_modules/@types")],
            paths: {
              "xenon-cms": [join(pkgRoot, "dist/index.d.ts")],
              "xenon-cms/tanstack-start": [join(pkgRoot, "dist/tanstack-start.d.ts")],
              "xenon-cms/pglite": [join(pkgRoot, "dist/pglite.d.ts")],
              "xenon-cms/storage/local": [join(pkgRoot, "dist/storage/local.d.ts")],
              "@tanstack/react-start": [join(pkgRoot, "node_modules/@tanstack/react-start/dist/esm/index.d.ts")],
            },
          },
          include: ["src/**/*.ts", "router-stub.d.ts"],
        },
        null,
        2,
      ),
    );
    const tsTc = spawnSync(tscBin, ["--noEmit", "-p", join(tsDir, "tsconfig.check.json")], {
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (tsTc.status !== 0) {
      throw new Error(`TanStack Start template tsc failed:\n${tsTc.stdout}\n${tsTc.stderr}`);
    }
    expect(tsTc.status).toBe(0);
  });
});
