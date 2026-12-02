import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  array,
  blocks,
  defineBlock,
  defineCollection,
  defineConfig,
  defineGlobal,
  group,
  media,
  relation,
  richText,
  text,
} from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import type { DatabaseAdapter } from "../../src/adapters/types";
import { runCli } from "../../src/cli";
import {
  createXenon,
  exportXenonData,
  importXenonData,
  migrateFieldPath,
  seedXenonFixture,
} from "../../src/server";

function makeSchemaConfig(db: DatabaseAdapter) {
  const heroBlock = defineBlock({
    slug: "hero",
    fields: { headline: text(), title: text() },
  });
  const quoteBlock = defineBlock({
    slug: "quote",
    fields: { headline: text() },
  });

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
    versions: { max: 10 },
    trash: true,
    fields: {
      title: text({ required: true }),
      excerpt: text(),
      summary: text(),
      metaTitle: text(),
      seo: group({ fields: { title: text(), description: text() } }),
      links: array({ fields: { label: text(), title: text() } }),
      sections: blocks({ blocks: [heroBlock, quoteBlock] }),
      author: relation({ relationTo: "authors" }),
      cover: media({ relationTo: "media" }),
      body: richText(),
    },
  });

  const settings = defineGlobal({
    slug: "site-settings",
    fields: {
      siteName: text(),
      footerText: text(),
      copyright: text(),
      featured: relation({ relationTo: "posts" }),
    },
  });

  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  const storage = {
    name: "memory",
    async upload({ key, body, contentType }: { key: string; body: Uint8Array | ReadableStream; contentType: string }) {
      const bytes = body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer());
      files.set(key, { body: bytes, contentType });
      return { key, url: `/api/xenon/_files/${key}` };
    },
    async delete(key: string) { files.delete(key); },
    getUrl(key: string) { return `/api/xenon/_files/${key}`; },
    async read(key: string) {
      const f = files.get(key);
      return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
    },
  };

  return defineConfig({
    collections: [mediaCol, authorsCol, postsCol],
    globals: [settings],
    db,
    storage,
  });
}

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

describe("Data export/import, seed, and JSONB field rename/move backfill (#28)", () => {
  test("round-trips export -> import preserving document IDs, drafts, relations, and globals (Memory & PGlite)", async () => {
    const sourceCfg = makeSchemaConfig(memoryAdapter());
    const sourceXenon = createXenon(sourceCfg);

    const asset = await sourceXenon.create({
      collection: "media",
      data: { alt: "Banner" },
      file: { data: PNG_1X1, name: "banner.png", type: "image/png" },
    });
    const author = await sourceXenon.create({
      collection: "authors",
      data: { name: "Grace Hopper" },
    });
    const post = await sourceXenon.create({
      collection: "posts",
      data: {
        title: "Published Post",
        excerpt: "Live summary",
        author: author.id,
        cover: asset.id,
        body: {
          type: "doc",
          content: [{ type: "image", attrs: { src: asset.url, mediaId: asset.id, mediaCollection: "media" } }],
        },
      },
    });
    // Create an unpublished working draft on top of the published post
    await sourceXenon.update({
      collection: "posts",
      id: post.id,
      draft: true,
      data: { title: "Draft Post Title", excerpt: "Draft summary" },
    });
    await sourceXenon.updateGlobal({
      slug: "site-settings",
      data: { siteName: "Acme", featured: post.id },
    });

    const bundle = await exportXenonData(sourceCfg);
    expect(bundle.version).toBe(1);
    expect(bundle.collections.posts).toHaveLength(1);
    expect(bundle.collections.posts![0]!.draftData?.title).toBe("Draft Post Title");
    expect(bundle.globals["site-settings"]?.data.siteName).toBe("Acme");

    // Import into a brand-new PGlite Postgres database and verify IDs, drafts, and populated relations survive intact
    const targetDb = pgliteAdapter();
    const targetCfg = makeSchemaConfig(targetDb);
    try {
      const dry = await importXenonData(targetCfg, bundle, { dryRun: true });
      expect(dry.dryRun).toBe(true);
      expect(dry.created).toBe(4);

      const imported = await importXenonData(targetCfg, bundle);
      expect(imported.created).toBe(4);
      expect(imported.remapped).toBe(0);

      const targetXenon = createXenon(targetCfg);
      const livePost = await targetXenon.findById({
        collection: "posts",
        id: post.id,
        populate: { author: true, cover: true },
      });
      expect(livePost?.id).toBe(post.id);
      expect(livePost?.title).toBe("Published Post");
      expect(livePost?.author?.id).toBe(author.id);
      expect(livePost?.cover?.id).toBe(asset.id);

      const draftPost = await targetXenon.findById({
        collection: "posts",
        id: post.id,
        draft: true,
      });
      expect(draftPost?.title).toBe("Draft Post Title");

      const globalDoc = await targetXenon.getGlobal({ slug: "site-settings", populate: { featured: true } });
      expect(globalDoc?.featured?.id).toBe(post.id);

      // Re-importing with mode: "skip" skips all existing rows
      const skipped = await importXenonData(targetCfg, bundle, { mode: "skip" });
      expect(skipped.skipped).toBe(4);
      expect(skipped.created).toBe(0);
    } finally {
      await targetDb.close?.();
    }
  });

  test("falls back to remapping relation/media/richText IDs if a custom adapter ignores input.id", async () => {
    const srcCfg = makeSchemaConfig(memoryAdapter());
    const srcXenon = createXenon(srcCfg);
    const author = await srcXenon.create({ collection: "authors", data: { name: "Alan" } });
    const post = await srcXenon.create({ collection: "posts", data: { title: "Turing", author: author.id } });
    const bundle = await exportXenonData(srcCfg);

    const inner = memoryAdapter();
    const ignoringAdapter: DatabaseAdapter = {
      ...inner,
      create: (input) => inner.create({ ...input, id: undefined }),
    };
    const dstCfg = makeSchemaConfig(ignoringAdapter);
    const res = await importXenonData(dstCfg, bundle);
    expect(res.remapped).toBe(1);

    const dstXenon = createXenon(dstCfg);
    const found = await dstXenon.find({ collection: "posts", populate: { author: true } });
    expect(found.docs[0]!.author?.name).toBe("Alan");
    expect(found.docs[0]!.id).not.toBe(post.id);
  });

  test("migrateFieldPath renames/moves flat, group, array[], blocks[slug], drafts, globals & versions with search refresh", async () => {
    const db = pgliteAdapter();
    const cfg = makeSchemaConfig(db);
    const xenon = createXenon(cfg);

    try {
      const p1 = await xenon.create({
        collection: "posts",
        data: {
          title: "Migration Post",
          excerpt: "Findable excerpt keyword",
          metaTitle: "Old SEO Title",
          links: [{ label: "Docs" }, { label: "Blog" }],
          sections: [
            { blockType: "hero", headline: "Hero Headline" },
            { blockType: "quote", headline: "Quote Headline" },
          ],
        },
      });
      await xenon.update({
        collection: "posts",
        id: p1.id,
        draft: true,
        data: { excerpt: "Draft excerpt value" },
      });
      // Doc with destination already populated to verify overwrite: false skips it
      const p2 = await xenon.create({
        collection: "posts",
        data: { title: "Already Migrated", excerpt: "Old", summary: "Keep me" },
      });

      await xenon.updateGlobal({
        slug: "site-settings",
        data: { siteName: "Acme", footerText: "Copyright 2026" },
      });

      // Dry run does not mutate
      const dry = await migrateFieldPath(cfg, {
        collection: "posts",
        from: "excerpt",
        to: "summary",
        dryRun: true,
      });
      expect(dry.updatedDocs).toBe(1);
      expect(dry.skippedExisting).toBe(1);
      expect((await xenon.findById({ collection: "posts", id: p1.id }))?.summary).toBeUndefined();

      // Flat rename across live + draft + versions
      const r1 = await migrateFieldPath(cfg, {
        collection: "posts",
        from: "excerpt",
        to: "summary",
        includeVersions: true,
      });
      expect(r1.updatedDocs).toBe(1);
      expect(r1.updatedLive).toBe(1);
      expect(r1.updatedDrafts).toBe(1);
      expect(r1.skippedExisting).toBe(1);
      expect(r1.updatedVersions).toBeGreaterThanOrEqual(1);

      const liveAfter = await xenon.findById({ collection: "posts", id: p1.id });
      expect(liveAfter?.summary).toBe("Findable excerpt keyword");
      expect(liveAfter?.excerpt).toBeUndefined();
      const draftAfter = await xenon.findById({ collection: "posts", id: p1.id, draft: true });
      expect(draftAfter?.summary).toBe("Draft excerpt value");
      expect((await xenon.findById({ collection: "posts", id: p2.id }))?.summary).toBe("Keep me");

      // Search vector was recomputed so full-text search still matches
      const searchHit = await xenon.find({ collection: "posts", search: "Findable" });
      expect(searchHit.docs.map((d) => d.id)).toContain(p1.id);

      // Move into nested group: metaTitle -> seo.title
      await migrateFieldPath(cfg, { collection: "posts", from: "metaTitle", to: "seo.title" });
      const movedIn = await xenon.findById({ collection: "posts", id: p1.id });
      expect(movedIn?.seo?.title).toBe("Old SEO Title");
      expect(movedIn?.metaTitle).toBeUndefined();

      // Rename inside array[]: links[].label -> links[].title
      await migrateFieldPath(cfg, { collection: "posts", from: "links[].label", to: "links[].title" });
      const arrAfter = await xenon.findById({ collection: "posts", id: p1.id });
      expect(arrAfter?.links.map((l) => l.title)).toEqual(["Docs", "Blog"]);

      // Rename inside specific block slug only: sections[hero].headline -> sections[hero].title
      await migrateFieldPath(cfg, { collection: "posts", from: "sections[hero].headline", to: "sections[hero].title" });
      const blkAfter = await xenon.findById({ collection: "posts", id: p1.id });
      expect(blkAfter?.sections[0]).toMatchObject({ blockType: "hero", title: "Hero Headline" });
      expect((blkAfter?.sections[0] as Record<string, unknown>).headline).toBeUndefined();
      expect(blkAfter?.sections[1]).toMatchObject({ blockType: "quote", headline: "Quote Headline" });

      // Global field rename
      const globRes = await migrateFieldPath(cfg, {
        collection: "site-settings",
        global: true,
        from: "footerText",
        to: "copyright",
      });
      expect(globRes.updatedDocs).toBe(1);
      const globAfter = await xenon.getGlobal({ slug: "site-settings" });
      expect(globAfter?.copyright).toBe("Copyright 2026");
      expect(globAfter?.footerText).toBeUndefined();
    } finally {
      await db.close?.();
    }
  });

  test("seedXenonFixture is idempotent by slug and supports reset", async () => {
    const cfg = makeSchemaConfig(memoryAdapter());
    const fixture = {
      collections: {
        posts: [{ slug: "welcome", data: { title: "Welcome" } }],
      },
      globals: {
        "site-settings": { data: { siteName: "Seeded Site" } },
      },
    };
    const first = await seedXenonFixture(cfg, fixture);
    expect(first.created).toBe(1);
    expect(first.updated).toBe(1);

    const second = await seedXenonFixture(cfg, fixture);
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);

    const reset = await seedXenonFixture(cfg, fixture, { reset: true });
    expect(reset.created).toBe(1);
  });

  test("CLI runCli executes seed -> export -> migrate -> import against a real PGlite config file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xenon-cli-data-"));
    const pkgRoot = join(import.meta.dir, "../..");
    try {
      writeFileSync(
        join(dir, "xenon.config.ts"),
        `import { defineCollection, defineConfig, group, text } from ${JSON.stringify(join(pkgRoot, "src/index.ts"))};
import { pgliteAdapter } from ${JSON.stringify(join(pkgRoot, "src/adapters/postgres/pglite.ts"))};

const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  fields: {
    title: text({ required: true }),
    excerpt: text(),
    seo: group({ fields: { summary: text() } }),
  },
});

export default defineConfig({
  collections: [posts],
  db: pgliteAdapter({ dataDir: ${JSON.stringify(join(dir, "pgdata"))} }),
});
`,
      );
      writeFileSync(
        join(dir, "seed.json"),
        JSON.stringify({
          collections: {
            posts: [{ slug: "cli-post", data: { title: "CLI Post", excerpt: "CLI excerpt" } }],
          },
        }),
      );

      expect(await runCli(["seed", "seed.json", "--dir", dir])).toBe(0);
      expect(await runCli(["migrate", "move", "posts", "excerpt", "seo.summary", "--dir", dir])).toBe(0);
      expect(await runCli(["export", "--out", "dump.json", "--dir", dir])).toBe(0);

      const dump = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8")) as {
        version: number;
        collections: { posts: { slug: string; data: { seo?: { summary?: string }; excerpt?: string } }[] };
      };
      expect(dump.version).toBe(1);
      expect(dump.collections.posts).toHaveLength(1);
      expect(dump.collections.posts[0]!.data.seo?.summary).toBe("CLI excerpt");
      expect(dump.collections.posts[0]!.data.excerpt).toBeUndefined();

      expect(await runCli(["import", "dump.json", "--mode", "upsert", "--dir", dir])).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
