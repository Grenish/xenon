import { afterAll, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createXenonWorker } from "../../src/cloudflare";
import { defineCollection, defineConfig, richText, text } from "../../src/index";
import { runHostConformance } from "./conformance";

// In-memory storage: Workers have no filesystem.
const files = new Map<string, { body: Uint8Array; contentType: string }>();
const storage = {
  name: "test-memory",
  async upload(file: { key: string; body: Uint8Array; contentType: string }) {
    files.set(file.key, { body: file.body, contentType: file.contentType });
    return { key: file.key, url: `/api/xenon/_files/${file.key}` };
  },
  async delete(key: string) { files.delete(key); },
  getUrl: (key: string) => `/api/xenon/_files/${key}`,
  async read(key: string) {
    const f = files.get(key);
    return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
  },
};

const origin = "http://localhost:8787";
const config = defineConfig({
  collections: [
    defineCollection({
      slug: "posts",
      slugFrom: "title",
      admin: { previewUrl: (doc) => (doc.slug ? `/posts/${doc.slug}` : null) },
      fields: { title: text({ required: true }), body: richText() },
    }),
    defineCollection({ slug: "media", upload: { mimeTypes: ["image/png"], maxFileSize: 1024 * 1024 }, fields: { alt: text({ required: true }) } }),
  ],
  storage,
  auth: { secret: "cloudflare-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz", baseURL: origin },
});

const pglite = new PGlite();
let opened = 0;
let closed = 0;
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
const worker = createXenonWorker(config, {
  database: () => {
    opened++;
    return { db: drizzle(pglite), close: async () => void closed++ };
  },
});

runHostConformance({ name: "createXenonWorker (per-request Drizzle/PGlite)", origin, fetch: (request) => worker.fetch(request, {}, ctx) });

test("one client per request that touches the database, closed via waitUntil", async () => {
  await Promise.all(waits);
  expect(opened).toBeGreaterThan(5);
  expect(closed).toBe(opened);
});

test("non-Xenon URLs: handle → null, fetch → 404, no client opened", async () => {
  const before = opened;
  expect(await worker.handle(new Request(`${origin}/blog`), {}, ctx)).toBeNull();
  expect((await worker.fetch(new Request(`${origin}/blog`), {}, ctx)).status).toBe(404);
  expect(opened).toBe(before);
});

test("run() scopes Local API calls; using the database outside a request throws", async () => {
  const posts = await worker.run({}, ctx, (xenon) => xenon.find({ collection: "posts" }));
  expect(posts.docs.length).toBeGreaterThan(0);
  const leaked = await worker.run({}, ctx, async (xenon) => xenon);
  await expect(leaked.find({ collection: "posts" })).rejects.toThrow(/outside a request/);
});

afterAll(async () => {
  await pglite.close();
});
