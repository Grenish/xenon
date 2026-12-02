/**
 * CLI handlers for `xenon export`, `xenon import`, `xenon seed`, and `xenon migrate rename|move` (#28).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  exportXenonData,
  importXenonData,
  type ImportMode,
  migrateFieldPath,
  seedXenonFixture,
  type XenonSeedFixture,
} from "../server/data-ops";
import { createXenon } from "../server/xenon";
import { loadXenonConfig } from "./config-loader";
import * as ui from "./ui";

const SEED_CANDIDATES = [
  "xenon.seed.ts",
  "src/xenon.seed.ts",
  "xenon.seed.mjs",
  "xenon.seed.js",
  "xenon.seed.json",
  "seed.ts",
  "seed.json",
];

function splitList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const parts = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : undefined;
}

export interface ExportCommandOptions {
  cwd?: string;
  config?: string;
  out?: string;
  collections?: string;
  globals?: string;
  includeGlobals?: boolean;
  includeTrash?: boolean;
  pretty?: boolean;
}

export async function runExport(options: ExportCommandOptions): Promise<void> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const { config } = await loadXenonConfig(cwd, options.config);
  try {
    const bundle = await exportXenonData(config, {
      collections: splitList(options.collections),
      globals: splitList(options.globals),
      includeGlobals: options.includeGlobals !== false,
      includeTrash: options.includeTrash === true,
    });
    const json = JSON.stringify(bundle, null, options.pretty === false ? undefined : 2) + "\n";

    if (options.out) {
      const target = resolve(cwd, options.out);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, json, "utf8");
      const docCount = Object.values(bundle.collections).reduce((n, list) => n + list.length, 0);
      const globalCount = Object.values(bundle.globals).filter(Boolean).length;
      console.log(
        ui.success(
          `Exported ${docCount} document${docCount === 1 ? "" : "s"} and ${globalCount} global${globalCount === 1 ? "" : "s"} to ${options.out}`,
        ),
      );
    } else {
      process.stdout.write(json);
    }
  } finally {
    await config.db?.close?.();
  }
}

export interface ImportCommandOptions {
  cwd?: string;
  config?: string;
  file: string;
  mode?: ImportMode;
  collections?: string;
  globals?: string;
  includeGlobals?: boolean;
  dryRun?: boolean;
}

export async function runImport(options: ImportCommandOptions): Promise<void> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const filePath = resolve(cwd, options.file);
  if (!existsSync(filePath)) {
    throw new Error(`Import file not found: ${filePath}`);
  }
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  const { config } = await loadXenonConfig(cwd, options.config);
  try {
    const result = await importXenonData(config, raw, {
      mode: options.mode ?? "upsert",
      collections: splitList(options.collections),
      globals: splitList(options.globals),
      includeGlobals: options.includeGlobals !== false,
      dryRun: options.dryRun === true,
    });
    const prefix = result.dryRun ? "Dry run" : "Imported";
    const extra = result.remapped > 0 ? `, ${result.remapped} reference doc(s) remapped` : "";
    console.log(
      ui.success(`${prefix}: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped${extra}`),
    );
  } finally {
    await config.db?.close?.();
  }
}

export interface SeedCommandOptions {
  cwd?: string;
  config?: string;
  file?: string;
  reset?: boolean;
}

function resolveSeedPath(cwd: string, explicit?: string): string {
  if (explicit) {
    const p = resolve(cwd, explicit);
    if (!existsSync(p)) throw new Error(`Seed file not found: ${p}`);
    return p;
  }
  for (const candidate of SEED_CANDIDATES) {
    const p = resolve(cwd, candidate);
    if (existsSync(p)) return p;
  }
  throw new Error(
    `No seed file found in ${cwd} (tried ${SEED_CANDIDATES.slice(0, 4).join(", ")}). Pass a file path: \`xenon seed ./seed.ts\`.`,
  );
}

export async function runSeed(options: SeedCommandOptions): Promise<void> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const seedPath = resolveSeedPath(cwd, options.file);
  const { config } = await loadXenonConfig(cwd, options.config);
  try {
    if (extname(seedPath).toLowerCase() === ".json") {
      const fixture = JSON.parse(readFileSync(seedPath, "utf8")) as XenonSeedFixture;
      const result = await seedXenonFixture(config, fixture, { reset: options.reset === true });
      console.log(
        ui.success(`Seeded: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped`),
      );
      return;
    }

    const mod = (await import(pathToFileURL(seedPath).href)) as Record<string, unknown>;
    const fn = mod.default ?? mod.seed;
    if (typeof fn !== "function") {
      throw new Error(`Seed script "${seedPath}" must export a default function or named \`seed\` function.`);
    }
    const xenon = createXenon(config);
    await (fn as (ctx: { xenon: typeof xenon; config: typeof config; db: typeof config.db; reset: boolean; log: (msg: string) => void }) => Promise<void> | void)({
      xenon,
      config,
      db: config.db,
      reset: options.reset === true,
      log: (msg: string) => console.log(msg),
    });
    console.log(ui.success(`Seed script completed (${seedPath})`));
  } finally {
    await config.db?.close?.();
  }
}

export interface MigrateCommandOptions {
  cwd?: string;
  config?: string;
  action: "rename" | "move";
  collection: string;
  from: string;
  to: string;
  global?: boolean;
  dryRun?: boolean;
  overwrite?: boolean;
  versions?: boolean;
}

export async function runMigrate(options: MigrateCommandOptions): Promise<void> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const { config } = await loadXenonConfig(cwd, options.config);
  try {
    const result = await migrateFieldPath(config, {
      collection: options.collection,
      global: options.global === true,
      from: options.from,
      to: options.to,
      dryRun: options.dryRun === true,
      overwrite: options.overwrite === true,
      includeVersions: options.versions === true,
    });
    const label = result.global ? `global "${result.collection}"` : `collection "${result.collection}"`;
    const prefix = result.dryRun ? "Dry run" : "Migrated";
    const verInfo = result.updatedVersions > 0 ? `, ${result.updatedVersions} version snapshot(s)` : "";
    const skipInfo = result.skippedExisting > 0 ? `, ${result.skippedExisting} skipped (destination exists; pass --overwrite)` : "";
    console.log(
      ui.success(
        `${prefix} ${label} (${result.from} -> ${result.to}): scanned ${result.scanned}, updated ${result.updatedDocs} doc(s) (${result.updatedLive} live, ${result.updatedDrafts} draft)${verInfo}${skipInfo}`,
      ),
    );
  } finally {
    await config.db?.close?.();
  }
}
