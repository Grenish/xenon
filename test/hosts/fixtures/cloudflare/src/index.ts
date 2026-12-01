import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { defineCollection, defineConfig, richText, text } from "xenon-cms";
import { createXenonWorker, type XenonWorker } from "xenon-cms/cloudflare";
import { renderRichTextToHtml } from "xenon-cms/html";
import { memoryAdapter } from "xenon-cms/memory";

interface Env {
  XENON_ORIGIN: string;
  DATABASE_URL?: string;
}

// Workers have no filesystem: keep uploads in memory (per isolate).
const files = new Map<string, { body: Uint8Array; contentType: string }>();
const storage = {
  name: "fixture-memory",
  async upload(file: { key: string; body: Uint8Array; contentType: string }) {
    files.set(file.key, { body: file.body, contentType: file.contentType });
    return { key: file.key, url: `/api/xenon/_files/${file.key}` };
  },
  async delete(key: string) {
    files.delete(key);
  },
  getUrl: (key: string) => `/api/xenon/_files/${key}`,
  async read(key: string) {
    const f = files.get(key);
    return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
  },
};

function makeConfig(env: Env) {
  return defineConfig({
    collections: [
      defineCollection({
        slug: "posts",
        slugFrom: "title",
        admin: { previewUrl: (doc) => (doc.slug ? `/posts/${doc.slug}` : null) },
        fields: { title: text({ required: true }), body: richText() },
      }),
      defineCollection({
        slug: "media",
        upload: { mimeTypes: ["image/png"], maxFileSize: 1024 * 1024 },
        fields: { alt: text({ required: true }) },
      }),
    ],
    db: memoryAdapter(),
    storage,
    auth: { secret: "host-conformance-secret-0123456789-abcdefghijklmnopqrstuvwxyz", baseURL: env.XENON_ORIGIN },
  });
}

// Vars are only available per request, so the worker is created on the first one and reused by the isolate.
let worker: XenonWorker<ReturnType<typeof makeConfig>, Env> | undefined;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    worker ??= createXenonWorker(makeConfig(env), env.DATABASE_URL
      ? { database: (e: Env) => drizzle(postgres(e.DATABASE_URL!, { max: 1 })) }
      : {});
    const hit = await worker.handle(request, env, ctx);
    if (hit) return hit;
    const match = /^\/posts\/([^/]+)$/.exec(new URL(request.url).pathname);
    if (match) {
      return worker.run(env, ctx, async (xenon) => {
        const post = await xenon.findBySlug({ collection: "posts", slug: decodeURIComponent(match[1]!) });
        if (!post) return new Response("Not found", { status: 404 });
        return new Response(`<article><h1>${post.title}</h1>${renderRichTextToHtml(post.body as never)}</article>`, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      });
    }
    return new Response("Not found", { status: 404 });
  },
};
