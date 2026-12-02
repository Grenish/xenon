import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ImportMode } from "../server/data-ops";
import { runExport, runImport, runMigrate, runSeed } from "./data";
import { runInit } from "./init";
import { listTemplateIds } from "./templates";
import type { DatabaseChoice } from "./templates/types";
import * as ui from "./ui";

declare const __XENON_VERSION__: string | undefined;

const VERSION = typeof __XENON_VERSION__ === "string" ? __XENON_VERSION__ : "0.0.1";

function help(): string {
  return ui.formatHelp({
    title: "CLI",
    version: VERSION,
    description: "Manage XenonCMS projects, data exports/imports, seeds, and JSONB field migrations.",
    usage: [
      "npx xenon-cms init [options]",
      "bunx xenon-cms <command> [options]",
    ],
    commands: [
      ["init", "Add Xenon's config, API route and admin page to this project"],
      ["export", "Export collections and globals to a portable JSON bundle"],
      ["import <file>", "Import a JSON export bundle (preserves IDs by default)"],
      ["seed [file]", "Run a seed script (.ts/.js) or declarative JSON seed fixture"],
      ["migrate rename <col> <from> <to>", "Rename a JSONB field across live & draft documents"],
      ["migrate move <col> <from> <to>", "Move a JSONB field to a new path (e.g. metaTitle -> seo.title)"],
    ],
    options: [
      ["-f, --framework <id>", `Host framework for init (${listTemplateIds().join(", ")})`],
      ["-d, --db <adapter>", "Database adapter for init: pglite or postgres"],
      ["-c, --config <path>", "Path to xenon.config.ts (default: auto-detected)"],
      ["-o, --out <file>", "Output file for export (default: stdout)"],
      ["    --mode <mode>", "Import mode: upsert (default), skip, or replace"],
      ["    --collections <a,b>", "Limit export/import to comma-separated collection slugs"],
      ["    --globals <a,b>", "Limit export/import to comma-separated global slugs"],
      ["    --no-globals", "Skip globals during export/import"],
      ["    --include-trash", "Include trashed documents during export"],
      ["    --compact", "Emit compact (non-pretty) JSON on export"],
      ["    --reset", "Clear collections before running seed"],
      ["    --global", "Target a global singleton in migrate rename/move"],
      ["    --overwrite", "Overwrite non-empty destination keys in migrate rename/move"],
      ["    --versions", "Also rewrite version snapshots in migrate rename/move"],
      ["    --dir <path>", "Project directory (default: current directory)"],
      ["    --admin-path <path>", "Admin UI route for init (default: /admin)"],
      ["    --api-path <path>", "REST API base path for init (default: /api/xenon)"],
      ["-y, --yes", "Skip prompts and accept the defaults"],
      ["    --force", "Overwrite files that already exist"],
      ["    --dry-run", "Show what would change without writing anything"],
      ["    --no-install", "Don't install dependencies (init)"],
      ["-h, --help", "Show this help"],
      ["-v, --version", "Show the version"],
    ],
    examples: [
      "npx xenon-cms init",
      "bunx xenon-cms export --out backup.json",
      "bunx xenon-cms import backup.json --mode upsert",
      "bunx xenon-cms seed ./xenon.seed.ts",
      "bunx xenon-cms migrate move posts metaTitle seo.title --dry-run",
    ],
  });
}

export interface ParsedArgs {
  command: string | null;
  positionals?: string[];
  help: boolean;
  version: boolean;
  framework?: string;
  db?: DatabaseChoice;
  dir?: string;
  adminPath?: string;
  apiPath?: string;
  config?: string;
  out?: string;
  mode?: ImportMode;
  collections?: string;
  globals?: string;
  includeGlobals?: boolean;
  includeTrash?: boolean;
  pretty?: boolean;
  reset?: boolean;
  global?: boolean;
  overwrite?: boolean;
  versions?: boolean;
  yes: boolean;
  force: boolean;
  dryRun: boolean;
  install: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: null,
    help: false,
    version: false,
    yes: false,
    force: false,
    dryRun: false,
    install: true,
  };

  const nextValue = (i: number, flag: string): string => {
    const val = argv[i + 1];
    if (!val || val.startsWith("-")) throw new Error(`Missing value for ${flag}.`);
    return val;
  };

  const parseMode = (val: string): ImportMode => {
    if (val !== "upsert" && val !== "skip" && val !== "replace") {
      throw new Error(`Invalid --mode "${val}". Use "upsert", "skip", or "replace".`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") parsed.help = true;
    else if (arg === "-v" || arg === "--version") parsed.version = true;
    else if (arg === "-y" || arg === "--yes") parsed.yes = true;
    else if (arg === "--force") parsed.force = true;
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--no-install") parsed.install = false;
    else if (arg === "--no-globals") parsed.includeGlobals = false;
    else if (arg === "--include-trash") parsed.includeTrash = true;
    else if (arg === "--compact") parsed.pretty = false;
    else if (arg === "--reset") parsed.reset = true;
    else if (arg === "--global") parsed.global = true;
    else if (arg === "--overwrite") parsed.overwrite = true;
    else if (arg === "--versions") parsed.versions = true;
    else if (arg === "-f" || arg === "--framework") { parsed.framework = nextValue(i, arg); i++; }
    else if (arg.startsWith("--framework=")) parsed.framework = arg.slice("--framework=".length);
    else if (arg === "-c" || arg === "--config") { parsed.config = nextValue(i, arg); i++; }
    else if (arg.startsWith("--config=")) parsed.config = arg.slice("--config=".length);
    else if (arg === "-o" || arg === "--out") { parsed.out = nextValue(i, arg); i++; }
    else if (arg.startsWith("--out=")) parsed.out = arg.slice("--out=".length);
    else if (arg === "--mode") { parsed.mode = parseMode(nextValue(i, arg)); i++; }
    else if (arg.startsWith("--mode=")) parsed.mode = parseMode(arg.slice("--mode=".length));
    else if (arg === "--collections") { parsed.collections = nextValue(i, arg); i++; }
    else if (arg.startsWith("--collections=")) parsed.collections = arg.slice("--collections=".length);
    else if (arg === "--globals") { parsed.globals = nextValue(i, arg); i++; }
    else if (arg.startsWith("--globals=")) parsed.globals = arg.slice("--globals=".length);
    else if (arg === "-d" || arg === "--db") {
      const val = nextValue(i, arg);
      if (val !== "pglite" && val !== "postgres") throw new Error(`Invalid --db "${val}". Use "pglite" or "postgres".`);
      parsed.db = val;
      i++;
    } else if (arg.startsWith("--db=")) {
      const val = arg.slice("--db=".length);
      if (val !== "pglite" && val !== "postgres") throw new Error(`Invalid --db "${val}". Use "pglite" or "postgres".`);
      parsed.db = val;
    } else if (arg === "--dir") { parsed.dir = nextValue(i, arg); i++; }
    else if (arg.startsWith("--dir=")) parsed.dir = arg.slice("--dir=".length);
    else if (arg === "--admin-path") { parsed.adminPath = nextValue(i, arg); i++; }
    else if (arg.startsWith("--admin-path=")) parsed.adminPath = arg.slice("--admin-path=".length);
    else if (arg === "--api-path") { parsed.apiPath = nextValue(i, arg); i++; }
    else if (arg.startsWith("--api-path=")) parsed.apiPath = arg.slice("--api-path=".length);
    else if (arg.startsWith("-")) throw new Error(`Unknown option "${arg}". Run "npx xenon-cms --help" for usage.`);
    else if (!parsed.command) parsed.command = arg;
    else {
      parsed.positionals ??= [];
      parsed.positionals.push(arg);
    }
  }

  if (parsed.command === "init" && parsed.positionals?.length) {
    throw new Error(`Unexpected argument "${parsed.positionals[0]}". Run "npx xenon-cms --help" for usage.`);
  }

  return parsed;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  try {
    const args = parseCliArgs(argv);
    if (args.version) {
      console.log(VERSION);
      return 0;
    }
    if (args.help || !args.command) {
      console.log(help());
      return 0;
    }
    if (args.command === "init") {
      await runInit({
        cwd: args.dir,
        framework: args.framework,
        db: args.db,
        adminPath: args.adminPath,
        apiPath: args.apiPath,
        yes: args.yes,
        force: args.force,
        dryRun: args.dryRun,
        install: args.install,
      });
      return 0;
    }
    if (args.command === "export") {
      await runExport({
        cwd: args.dir,
        config: args.config,
        out: args.out ?? args.positionals?.[0],
        collections: args.collections,
        globals: args.globals,
        includeGlobals: args.includeGlobals,
        includeTrash: args.includeTrash,
        pretty: args.pretty,
      });
      return 0;
    }
    if (args.command === "import") {
      const file = args.positionals?.[0];
      if (!file) throw new Error('Missing import file path. Usage: `xenon import <file.json>`.');
      await runImport({
        cwd: args.dir,
        config: args.config,
        file,
        mode: args.mode,
        collections: args.collections,
        globals: args.globals,
        includeGlobals: args.includeGlobals,
        dryRun: args.dryRun,
      });
      return 0;
    }
    if (args.command === "seed") {
      await runSeed({
        cwd: args.dir,
        config: args.config,
        file: args.positionals?.[0],
        reset: args.reset,
      });
      return 0;
    }
    if (args.command === "migrate") {
      const [action, collection, from, to] = args.positionals ?? [];
      if ((action !== "rename" && action !== "move") || !collection || !from || !to) {
        throw new Error(
          "Usage: `xenon migrate rename <collection> <from> <to>` or `xenon migrate move <collection> <from> <to>`.",
        );
      }
      await runMigrate({
        cwd: args.dir,
        config: args.config,
        action,
        collection,
        from,
        to,
        global: args.global,
        dryRun: args.dryRun,
        overwrite: args.overwrite,
        versions: args.versions,
      });
      return 0;
    }
    console.error(ui.failure(`Unknown command "${args.command}".`, "Run `npx xenon-cms --help` to see the available commands."));
    return 1;
  } catch (err) {
    if (err instanceof ui.CancelledError) {
      console.error(`\n  ${ui.c.dim("Cancelled. Nothing was written.")}\n`);
      return 130;
    }
    console.error(ui.failure(err instanceof Error ? err.message : String(err)));
    return 1;
  }
}

function isDirectRun(): boolean {
  if (typeof process === "undefined" || !process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exit(code);
  });
}
