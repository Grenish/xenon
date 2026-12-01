import { defineCollection, defineConfig, richText, text } from "xenon-cms";
import { memoryAdapter } from "xenon-cms/memory";
import { LocalStorageAdapter } from "xenon-cms/storage/local";

const CONFORMANCE_SECRET = "host-conformance-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

export function createDenoFixtureConfig(origin: string, uploadDir: string) {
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

  return defineConfig({
    collections: [posts, media],
    db: memoryAdapter(),
    storage: new LocalStorageAdapter({ directory: uploadDir }),
    auth: {
      secret: CONFORMANCE_SECRET,
      baseURL: origin,
    },
  });
}
