import { describe, expect, test } from "bun:test";
import {
  createXenonClient,
  defineCollection,
  defineConfig,
  defineGlobal,
  isXenonError,
  media,
  relation,
  text,
} from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { createHandler } from "../../src/http";

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

function createMemoryStorage() {
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    name: "memory",
    async upload({ key, body, contentType }: { key: string; body: Uint8Array | ReadableStream; contentType: string }) {
      const bytes = body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer());
      files.set(key, { body: bytes, contentType });
      return { key, url: `/api/xenon/_files/${key}` };
    },
    async delete(key: string) {
      files.delete(key);
    },
    getUrl(key: string) {
      return `/api/xenon/_files/${key}`;
    },
    async read(key: string) {
      const f = files.get(key);
      return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
    },
  };
}

describe("createXenonClient<typeof config>() runtime against createHandler (#28)", () => {
  const mediaCol = defineCollection({
    slug: "media",
    upload: true,
    fields: { alt: text({ required: true }) },
  });

  const authorsCol = defineCollection({
    slug: "authors",
    drafts: false,
    fields: { name: text({ required: true }) },
  });

  const postsCol = defineCollection({
    slug: "posts",
    slugFrom: "title",
    drafts: true,
    trash: true,
    fields: {
      title: text({ required: true, minLength: 2 }),
      excerpt: text(),
      author: relation({ relationTo: "authors" }),
      cover: media({ relationTo: "media" }),
    },
  });

  const settings = defineGlobal({
    slug: "site-settings",
    fields: {
      siteName: text({ required: true }),
      logo: media({ relationTo: "media" }),
    },
  });

  const config = defineConfig({
    collections: [mediaCol, authorsCol, postsCol],
    globals: [settings],
    db: memoryAdapter(),
    storage: createMemoryStorage(),
    auth: {
      secret: "client-test-secret-0123456789-abcdef",
      apiKeys: [{ key: "xe_client_admin", role: "admin", name: "sdk" }],
    },
  });

  const handler = createHandler(config);
  const inProcessFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new Request(input instanceof Request ? input : String(input), init));

  const client = createXenonClient<typeof config>({
    baseURL: "http://localhost/api/xenon",
    apiKey: "xe_client_admin",
    fetch: inProcessFetch as typeof fetch,
  });

  test("full CRUD, multipart uploads, populate, select, concurrency, references, globals & OpenAPI", async () => {
    const asset = await client.create({
      collection: "media",
      data: { alt: "Cover photo", focalX: 0.3, focalY: 0.7 },
      file: { data: PNG_1X1, name: "cover.png", type: "image/png" },
    });
    expect(asset.alt).toBe("Cover photo");
    expect(asset.focalX).toBe(0.3);
    expect(asset.focalY).toBe(0.7);

    const author = await client.create({
      collection: "authors",
      data: { name: "Ada Lovelace" },
    });

    const post = await client.create({
      collection: "posts",
      data: { title: "Hello Client", excerpt: "First", author: author.id, cover: asset.id },
    });
    expect(post.slug).toBe("hello-client");

    const bySlug = await client.findBySlug({
      collection: "posts",
      slug: "hello-client",
      populate: { author: true, cover: true },
    });
    expect(bySlug?.author?.name).toBe("Ada Lovelace");
    expect(bySlug?.cover?.alt).toBe("Cover photo");

    const projected = await client.find({
      collection: "posts",
      where: { title: { contains: "Hello" } },
      select: { title: true, slug: true },
    });
    expect(projected.totalDocs).toBe(1);
    expect(projected.docs[0]!.title).toBe("Hello Client");

    // Optimistic concurrency mismatch surfaces XenonError("CONFLICT")
    const updated = await client.update({
      collection: "posts",
      id: post.id,
      data: { title: "Hello Client v2" },
      expectedUpdatedAt: post.updatedAt,
    });
    expect(updated.title).toBe("Hello Client v2");

    let conflictErr: unknown;
    try {
      await client.update({
        collection: "posts",
        id: post.id,
        data: { title: "Stale write" },
        expectedUpdatedAt: post.updatedAt,
      });
    } catch (err) {
      conflictErr = err;
    }
    expect(isXenonError(conflictErr)).toBe(true);
    expect((conflictErr as { code: string }).code).toBe("CONFLICT");

    // References lookup
    const refs = await client.mediaReferences({ collection: "media", id: asset.id });
    expect(refs.total).toBe(1);
    expect(refs.references[0]!.id).toBe(post.id);

    // Unpublish, duplicate, soft-delete, restore, purge
    const unpublished = await client.unpublish({ collection: "posts", id: post.id });
    expect(unpublished.status).toBe("draft");

    const copy = await client.duplicate({ collection: "posts", id: post.id });
    expect(copy.id).not.toBe(post.id);

    await client.delete({ collection: "posts", id: copy.id });
    const trashed = await client.find({ collection: "posts", trash: true });
    expect(trashed.docs.some((d) => d.id === copy.id)).toBe(true);

    const restored = await client.restore({ collection: "posts", id: copy.id });
    expect(restored.id).toBe(copy.id);

    await client.delete({ collection: "posts", id: copy.id, permanent: true });
    const missing = await client.findById({ collection: "posts", id: copy.id });
    expect(missing).toBeNull();

    // Globals
    expect(await client.getGlobal({ slug: "site-settings" })).toBeNull();
    const savedGlobal = await client.updateGlobal({
      slug: "site-settings",
      data: { siteName: "Xenon Docs", logo: asset.id },
    });
    expect(savedGlobal.siteName).toBe("Xenon Docs");

    const fetchedGlobal = await client.getGlobal({
      slug: "site-settings",
      populate: { logo: true },
    });
    expect(fetchedGlobal?.logo?.alt).toBe("Cover photo");

    // Validation errors expose XenonError with field issues
    let validationErr: unknown;
    try {
      await client.create({ collection: "posts", data: { title: "x" } });
    } catch (err) {
      validationErr = err;
    }
    expect(isXenonError(validationErr)).toBe(true);
    expect((validationErr as { code: string; issues?: unknown[] }).code).toBe("VALIDATION");
    expect((validationErr as { issues?: unknown[] }).issues?.length).toBeGreaterThan(0);

    // OpenAPI fetch through authenticated client
    const spec = await client.openApi();
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/posts"]).toBeDefined();
  });
});
