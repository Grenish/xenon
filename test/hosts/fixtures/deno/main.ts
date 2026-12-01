import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import { renderRichTextToHtml } from "xenon-cms/html";
import { createDenoFixtureConfig } from "./xenon.config.ts";

const port = Number(Deno.env.get("PORT") ?? "4506");
const origin = Deno.env.get("XENON_ORIGIN") ?? `http://127.0.0.1:${port}`;
const uploadDir = Deno.env.get("XENON_UPLOAD_DIR") ?? ".xenon/uploads";

const config = createDenoFixtureConfig(origin, uploadDir);
const xenon = getHttpXenon(config);
const apiHandler = createHandler(config, { xenon });
const adminHandler = createAdminHandler(config, { xenon });

Deno.serve({ hostname: "127.0.0.1", port }, async (request) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/xenon" || pathname.startsWith("/api/xenon/")) {
    return apiHandler(request);
  }
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    return adminHandler(request);
  }
  if (pathname.startsWith("/posts/")) {
    const slug = decodeURIComponent(pathname.slice("/posts/".length));
    const post = await xenon.findBySlug({ collection: "posts", slug });
    if (!post) return new Response("Not found", { status: 404 });
    const bodyHtml = renderRichTextToHtml(post.body);
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${post.title}</title></head><body><article><h1>${post.title}</h1>${bodyHtml}</article></body></html>`,
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
  return new Response("Not found", { status: 404 });
});
