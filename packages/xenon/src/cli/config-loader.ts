/**
 * Config & `.env` discovery/loader for CLI data and migration commands (`export`, `import`, `seed`, `migrate`).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { XenonConfig } from "../core/types";

const CONFIG_CANDIDATES = [
  "xenon.config.ts",
  "src/xenon.config.ts",
  "app/xenon.config.ts",
  "xenon.config.mts",
  "src/xenon.config.mts",
  "xenon.config.js",
  "src/xenon.config.js",
  "xenon.config.mjs",
  "src/xenon.config.mjs",
];

/** Loads `.env` and `.env.local` in `cwd` without overwriting already-set environment variables. */
export function loadDotEnv(cwd: string): void {
  for (const name of [".env", ".env.local"]) {
    const file = resolve(cwd, name);
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, "");
      if (!key || Object.hasOwn(process.env, key)) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

export function resolveConfigPath(cwd: string, explicit?: string): string {
  if (explicit) {
    const p = resolve(cwd, explicit);
    if (!existsSync(p)) throw new Error(`Config file not found: ${p}`);
    return p;
  }
  for (const candidate of CONFIG_CANDIDATES) {
    const p = resolve(cwd, candidate);
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Could not find xenon.config.ts in ${cwd}. Pass --config <path> to specify your Xenon config file.`,
  );
}

function isXenonConfig(value: unknown): value is XenonConfig {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { collections?: unknown }).collections) &&
    typeof (value as { api?: { path?: unknown } }).api?.path === "string"
  );
}

export async function loadXenonConfig(cwd: string, explicitPath?: string): Promise<{ path: string; config: XenonConfig }> {
  loadDotEnv(cwd);
  const fullPath = resolveConfigPath(cwd, explicitPath);
  const url = pathToFileURL(fullPath).href;

  let mod: Record<string, unknown>;
  try {
    mod = (await import(url)) as Record<string, unknown>;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ERR_UNKNOWN_FILE_EXTENSION" || String(err).includes("Unknown file extension")) {
      throw new Error(
        `Cannot load TypeScript config "${fullPath}" with this Node.js version. Run with Bun (\`bunx xenon-cms ...\`), Node 22.6+, or \`tsx\`.`,
      );
    }
    throw err;
  }

  const candidate = mod.default ?? mod.config ?? mod.xenonConfig;
  const resolved = typeof candidate === "function" ? await (candidate as () => Promise<unknown> | unknown)() : candidate;
  if (!isXenonConfig(resolved)) {
    throw new Error(`"${fullPath}" did not export a XenonConfig (expected default export from defineConfig(...)).`);
  }
  return { path: fullPath, config: resolved };
}
