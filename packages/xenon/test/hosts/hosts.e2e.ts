/**
 * Real-framework host conformance suite (#23).
 *
 * Builds and boots the Astro (`xenon-cms/astro`) and TanStack Start (`xenon-cms/tanstack-start`)
 * fixtures on ephemeral local ports, then drives each live server through `runHostConformance()`.
 *
 * Intentionally named `*.e2e.ts` so `bun test` stays fast; run via `bun run test:hosts` (and in CI).
 */
import { afterAll, beforeAll, describe } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type HostUnderTest, runHostConformance } from "./conformance";

const FIXTURES_DIR = resolve(import.meta.dir, "../../../../test/hosts/fixtures");
const PACKAGE_DIST = resolve(import.meta.dir, "../../dist/admin-assets.js");

interface FixtureSpec {
  name: string;
  dir: string;
  startCmd: [string, ...string[]];
}

const FIXTURES: readonly FixtureSpec[] = [
  {
    name: "Astro (@astrojs/node)",
    dir: join(FIXTURES_DIR, "astro"),
    startCmd: ["node", "./dist/server/entry.mjs"],
  },
  {
    name: "TanStack Start (Vite SSR)",
    dir: join(FIXTURES_DIR, "tanstack-start"),
    startCmd: ["bun", "./serve.ts"],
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

async function waitForReady(origin: string, child: ChildProcess, logs: () => string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Host fixture exited prematurely (code ${child.exitCode}):\n${logs()}`);
    }
    try {
      const res = await fetch(`${origin}/admin`, { redirect: "manual" });
      if (res.status >= 200 && res.status < 500) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for host fixture at ${origin}:\n${logs()}`);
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

if (!existsSync(PACKAGE_DIST)) {
  throw new Error(
    `Built xenon-cms artifacts not found at ${PACKAGE_DIST}. Run \`bun run build\` before \`bun run test:hosts\`.`,
  );
}

for (const fixture of FIXTURES) {
  let proc: ChildProcess | null = null;
  let uploadDir = "";

  const host: HostUnderTest = {
    name: fixture.name,
    origin: "http://127.0.0.1:0",
    fetch: (request) => globalThis.fetch(request),
    postPagePath: (slug) => `/posts/${slug}`,
  };

  describe(`fixture lifecycle: ${fixture.name}`, () => {
    beforeAll(async () => {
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
      };

      // Refresh local xenon-cms dependency and build the fixture app cleanly.
      rmSync(join(fixture.dir, "node_modules", "xenon-cms"), { recursive: true, force: true });
      await runCommand("bun", ["install", "--ignore-scripts"], fixture.dir, env);
      await runCommand("bun", ["run", "build"], fixture.dir, env);

      const [bin, ...args] = fixture.startCmd;
      let output = "";
      proc = spawn(bin, args, { cwd: fixture.dir, env, stdio: ["ignore", "pipe", "pipe"] });
      proc.stdout?.on("data", (chunk) => { output += String(chunk); });
      proc.stderr?.on("data", (chunk) => { output += String(chunk); });

      await waitForReady(host.origin, proc, () => output);
    }, 120_000);

    afterAll(async () => {
      await stopProcess(proc);
      proc = null;
      if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
    });

    runHostConformance(host);
  });
}
