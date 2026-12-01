import { defineCollection, defineConfig, richText, text } from "xenon-cms";
import { memoryAdapter } from "xenon-cms/memory";
import { LocalStorageAdapter } from "xenon-cms/storage/local";

const CONFORMANCE_SECRET = "host-conformance-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

// Share one in-memory DB across Next.js route bundles (/api/xenon, /admin, /posts/[slug]).
const g = globalThis as { __xenonNextFixtureDb?: ReturnType<typeof memoryAdapter> };

const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  admin: { previewUrl: (doc) => (doc.slug ? `/posts/${doc.slug}` : null) },
  fields: {
    title: text({ required: true }),
    body: richText(),
  },
});

const media = defineCollection({
  slug: "media",
  upload: { mimeTypes: ["image/png"], maxFileSize: 1024 * 1024 },
  fields: { alt: text({ required: true }) },
});

export default defineConfig({
  collections: [posts, media],
  db: (g.__xenonNextFixtureDb ??= memoryAdapter()),
  storage: new LocalStorageAdapter({ directory: process.env.XENON_UPLOAD_DIR ?? ".xenon/uploads" }),
  auth: {
    secret: CONFORMANCE_SECRET,
    baseURL: process.env.XENON_ORIGIN ?? "http://127.0.0.1:3000",
  },
});
