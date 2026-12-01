import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdminHandler } from "../../src/http/admin-handler";
import { createHandler } from "../../src/http/handler";
import { createXenon } from "../../src/server/xenon";
import { runHostConformance } from "./conformance";
import { createConformanceConfig } from "./fixture";

/** Plain Web-standard host: one fetch function routing `/api/xenon/*` and `/admin/*` (Hono/Deno/Workers shape). */
function mount(origin: string) {
  const uploadDir = mkdtempSync(join(tmpdir(), "xenon-host-"));
  const config = createConformanceConfig({ origin, uploadDir });
  const xenon = createXenon(config);
  const api = createHandler(config, { xenon });
  const admin = createAdminHandler(config, { xenon });
  const fetch = (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/xenon" || pathname.startsWith("/api/xenon/")) return api(request);
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return admin(request);
    return Promise.resolve(new Response("Not found", { status: 404 }));
  };
  return { fetch, uploadDir };
}

const inProcess = mount("http://localhost:3000");
runHostConformance({ name: "in-process fetch", origin: "http://localhost:3000", fetch: inProcess.fetch });

// Real socket: Bun.serve on a free port (same shape as Deno.serve / Workers `fetch`).
const served = mount("http://localhost:0");
const server = Bun.serve({ port: 0, fetch: served.fetch });
const origin = `http://localhost:${server.port}`;
runHostConformance({ name: "Bun.serve", origin, fetch: (request) => fetch(request) });

afterAll(() => {
  server.stop(true);
  rmSync(inProcess.uploadDir, { recursive: true, force: true });
  rmSync(served.uploadDir, { recursive: true, force: true });
});
