// Starts `wrangler dev` (local workerd) on $PORT. Vars: XENON_ORIGIN, optional DATABASE_URL (per-request Postgres).
import { spawn } from "node:child_process";

const port = process.env.PORT ?? "8787";
const args = ["./node_modules/wrangler/bin/wrangler.js", "dev", "--port", port, "--ip", process.env.HOST ?? "127.0.0.1", "--var", `XENON_ORIGIN:${process.env.XENON_ORIGIN ?? `http://127.0.0.1:${port}`}`];
if (process.env.DATABASE_URL) args.push("--var", `DATABASE_URL:${process.env.DATABASE_URL}`);
const child = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
