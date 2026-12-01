/**
 * Shared Xenon config for the host conformance suite. Every host fixture (in-process, Bun.serve, Astro,
 * TanStack Start, …) mounts this config so the suite can drive them all the same way.
 */
import { memoryAdapter } from "../../src/adapters/memory";
import { defineCollection, defineConfig, richText, text } from "../../src/index";
import { LocalStorageAdapter } from "../../src/storage/local";

export const CONFORMANCE_SECRET = "host-conformance-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

export function createConformanceConfig(options: { origin: string; uploadDir: string }) {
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
    storage: new LocalStorageAdapter({ directory: options.uploadDir }),
    auth: { secret: CONFORMANCE_SECRET, baseURL: options.origin },
  });
}
