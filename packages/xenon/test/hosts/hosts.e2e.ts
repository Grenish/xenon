/**
 * Real-framework host conformance suite (#23).
 *
 * Builds and boots the Astro, TanStack Start, Next.js, SvelteKit, Nuxt, and Deno fixtures on
 * ephemeral local ports, then drives each live server through `runHostConformance()`.
 *
 * Intentionally named `*.e2e.ts` so `bun test` stays fast; run via `bun run test:hosts` (and in CI).
 */
import { afterAll, beforeAll, describe } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type HostUnderTest, runHostConformance } from "./conformance";

const FIXTURES_DIR = resolve(import.meta.dir, "../../../../test/hosts/fixtures");
const PACKAGE_DIR = resolve(import.meta.dir, "../..");
const PACKAGE_DIST = resolve(PACKAGE_DIR, "dist/admin-assets.js");

interface FixtureSpec {
  name: string;
  dir: string;
  adminShell?: "spa" | "next";
  buildCmd?: [string, ...string[]];
  startCmd: (port: number) => [string, ...string[]];
  readyPath?: string;
  requiresBin?: string;
  extraEnv?: (origin: string, port: number) => Record<string, string>;
  /** Skip the fixture unless this env var is set. */
  requiresEnv?: string;
  /** Runs before the build; returns extra env (e.g. a fresh database). */
  prepare?: () => Promise<Record<string, string>>;
  /** Extra time for slow starters (wrangler). */
  readyTimeoutMs?: number;
}

/** A fresh Postgres schema per run, reached via `?search_path=` (postgres.js passes it as a connection parameter). */
async function freshPostgresSchema(): Promise<Record<string, string>> {
  const base = process.env.XENON_TEST_DATABASE_URL!;
  const { default: postgres } = await import("postgres");
  const schema = `xenon_hosts_${Date.now().toString(36)}`;
  const sql = postgres(base, { max: 1 });
  try {
    await sql.unsafe(`create schema "${schema}"`);
  } finally {
    await sql.end();
  }
  const url = new URL(base);
  url.searchParams.set("search_path", schema);
  return { DATABASE_URL: url.toString() };
}

const FIXTURES: readonly FixtureSpec[] = [
  {
    name: "Astro (@astrojs/node)",
    dir: join(FIXTURES_DIR, "astro"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./dist/server/entry.mjs"],
  },
  {
    name: "TanStack Start (Vite SSR)",
    dir: join(FIXTURES_DIR, "tanstack-start"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["bun", "./serve.ts"],
  },
  {
    name: "React Router v7 (framework mode)",
    dir: join(FIXTURES_DIR, "react-router"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./node_modules/@react-router/serve/dist/cli.js", "./build/server/index.js"],
  },
  {
    name: "Next.js 16 (AdminPage)",
    dir: join(FIXTURES_DIR, "next"),
    adminShell: "next",
    buildCmd: ["bun", "run", "build"],
    startCmd: (port) => ["node", "./node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
    readyPath: "/admin/setup",
  },
  {
    name: "SvelteKit 3 (@sveltejs/adapter-node)",
    dir: join(FIXTURES_DIR, "sveltekit"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./build/index.js"],
    extraEnv: (origin) => ({ ORIGIN: origin }),
  },
  {
    name: "Nuxt 4 (Nitro)",
    dir: join(FIXTURES_DIR, "nuxt"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./.output/server/index.mjs"],
    extraEnv: (_origin, port) => ({ NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port) }),
  },
  {
    name: "Deno (Deno.serve)",
    dir: join(FIXTURES_DIR, "deno"),
    requiresBin: "deno",
    buildCmd: ["deno", "check", "main.ts"],
    startCmd: () => ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "main.ts"],
  },
  {
    name: "Cloudflare Workers (wrangler dev, memory)",
    dir: join(FIXTURES_DIR, "cloudflare"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./serve.mjs"],
    prepare: async () => ({ DATABASE_URL: "" }),
    readyTimeoutMs: 90_000,
  },
  {
    // Catches socket reuse across requests (BUG-workers-2). Runs when XENON_TEST_DATABASE_URL is set (CI has Postgres).
    name: "Cloudflare Workers (wrangler dev, per-request Postgres)",
    dir: join(FIXTURES_DIR, "cloudflare"),
    buildCmd: ["bun", "run", "build"],
    startCmd: () => ["node", "./serve.mjs"],
    requiresEnv: "XENON_TEST_DATABASE_URL",
    prepare: freshPostgresSchema,
    readyTimeoutMs: 90_000,
  },
];

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate an ephemeral port.")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function runCommand(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolveCmd, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolveCmd();
      else reject(new Error(`${cmd} ${args.join(" ")} failed (exit ${code}) in ${cwd}:\n${stdout}\n${stderr}`));
    });
  });
}

async function waitForReady(
  origin: string,
  readyPath: string,
  child: ChildProcess,
  logs: () => string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Host fixture exited prematurely (code ${child.exitCode}):\n${logs()}`);
    }
    try {
      const res = await fetch(`${origin}${readyPath}`, { redirect: "manual" });
      if (res.status >= 200 && res.status < 500) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for host fixture at ${origin}${readyPath}:\n${logs()}`);
}

async function stopProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolveStop();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

/**
 * `bun install` resolves `file:../../../../packages/xenon` as per-file symlinks pointing outside
 * the fixture directory. That breaks bundlers that treat out-of-root symlinks differently from
 * npm packages (Next.js Turbopack rejects symlinked `package.json`; Nitro inlines out-of-`node_modules`
 * realpaths). Replacing the linked package with real copies of `package.json` + `dist/` matches an
 * actual npm install and ensures fixtures only consume the published build output.
 */
function materializeInstalledXenon(fixtureDir: string): void {
  const dest = join(fixtureDir, "node_modules", "xenon-cms");
  const nestedNodeModules = join(dest, "node_modules");
  const savedNodeModules = join(fixtureDir, "node_modules", ".xenon-cms-nested-nm");
  rmSync(savedNodeModules, { recursive: true, force: true });
  const hasNested = existsSync(nestedNodeModules);
  if (hasNested) renameSync(nestedNodeModules, savedNodeModules);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(PACKAGE_DIR, "package.json"), join(dest, "package.json"));
  cpSync(join(PACKAGE_DIR, "dist"), join(dest, "dist"), { recursive: true });
  if (hasNested) renameSync(savedNodeModules, nestedNodeModules);
}

if (!existsSync(PACKAGE_DIST)) {
  throw new Error(
    `Built xenon-cms artifacts not found at ${PACKAGE_DIST}. Run \`bun run build\` before \`bun run test:hosts\`.`,
  );
}

for (const fixture of FIXTURES) {
  if (fixture.requiresBin && Bun.which(fixture.requiresBin) === null) {
    console.warn(`[test:hosts] Skipping ${fixture.name}: "${fixture.requiresBin}" not found on PATH.`);
    continue;
  }
  if (fixture.requiresEnv && !process.env[fixture.requiresEnv]) {
    console.warn(`[test:hosts] Skipping ${fixture.name}: set ${fixture.requiresEnv} to run it.`);
    continue;
  }

  let proc: ChildProcess | null = null;
  let uploadDir = "";

  const host: HostUnderTest = {
    name: fixture.name,
    origin: "http://127.0.0.1:0",
    fetch: (request) => globalThis.fetch(request),
    postPagePath: (slug) => `/posts/${slug}`,
    ...(fixture.adminShell ? { adminShell: fixture.adminShell } : {}),
  };

  describe(`fixture lifecycle: ${fixture.name}`, () => {
    beforeAll(async () => {
      const prepared = fixture.prepare ? await fixture.prepare() : {};
      const port = await getFreePort();
      host.origin = `http://127.0.0.1:${port}`;
      uploadDir = mkdtempSync(join(tmpdir(), "xenon-host-uploads-"));

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        XENON_ORIGIN: host.origin,
        XENON_UPLOAD_DIR: uploadDir,
        ASTRO_TELEMETRY_DISABLED: "1",
        NEXT_TELEMETRY_DISABLED: "1",
        NUXT_TELEMETRY_DISABLED: "1",
        ...fixture.extraEnv?.(host.origin, port),
        ...prepared,
      };

      // Refresh local xenon-cms dependency and build the fixture app cleanly.
      rmSync(join(fixture.dir, "node_modules", "xenon-cms"), { recursive: true, force: true });
      await runCommand("bun", ["install", "--ignore-scripts"], fixture.dir, env);
      materializeInstalledXenon(fixture.dir);
      if (fixture.buildCmd) {
        const [buildBin, ...buildArgs] = fixture.buildCmd;
        await runCommand(buildBin, buildArgs, fixture.dir, env);
      }

      const [bin, ...args] = fixture.startCmd(port);
      let output = "";
      proc = spawn(bin, args, { cwd: fixture.dir, env, stdio: ["ignore", "pipe", "pipe"] });
      proc.stdout?.on("data", (chunk) => { output += String(chunk); });
      proc.stderr?.on("data", (chunk) => { output += String(chunk); });

      await waitForReady(host.origin, fixture.readyPath ?? "/admin", proc, () => output, fixture.readyTimeoutMs);
    }, 180_000);

    afterAll(async () => {
      await stopProcess(proc);
      proc = null;
      if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
    });

    runHostConformance(host);
  });
}
