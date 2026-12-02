import { describe, expect, it } from "bun:test";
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
import { createHandler, dispatchAdminAction } from "../../src/http";
import { createXenon } from "../../src/server";
import type { StorageAdapter } from "../../src/adapters/types";

const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

function testStorage(): StorageAdapter {
  const files = new Map<string, Uint8Array>();
  return {
    name: "memory",
    async upload({ key, body }) {
      files.set(key, body instanceof Uint8Array ? body : new Uint8Array());
      return { key, url: `/files/${key}` };
    },
    async delete(key) {
      files.delete(key);
    },
    getUrl(key) {
      return `/files/${key}`;
    },
  };
}

function buildApp() {
  const mediaCol = defineCollection({
    slug: "media",
    labels: { singular: "Media", plural: "Media" },
    upload: true,
    fields: { alt: text({ required: true }) },
  });

  const otherMedia = defineCollection({
    slug: "avatars",
    upload: true,
    fields: { alt: text({ required: true }) },
  });

  const heroBlock = defineBlock({
    slug: "hero",
    fields: {
      image: media({ relationTo: "media" }),
      copy: richText(),
    },
  });

  const posts = defineCollection({
    slug: "posts",
    labels: { singular: "Post", plural: "Posts" },
    trash: true,
    admin: { useAsTitle: "title" },
    fields: {
      title: text({ required: true }),
      cover: media({ relationTo: "media" }),
      gallery: media({ relationTo: "media", hasMany: true }),
      linkedAsset: relation({ relationTo: "media" }),
      body: richText(),
      seo: group({
        fields: {
          ogImage: media({ relationTo: "media" }),
        },
      }),
      slides: array({
        fields: {
          photo: media({ relationTo: "media" }),
        },
      }),
      layout: blocks({ blocks: [heroBlock] }),
    },
  });

  const privateDocs = defineCollection({
    slug: "private-docs",
    labels: { singular: "Private Doc", plural: "Private Docs" },
    access: {
      read: ({ user }) => user?.role === "admin",
    },
    fields: {
      title: text({ required: true }),
      attachment: media({ relationTo: "media" }),
    },
  });

  const site = defineGlobal({
    slug: "site",
    label: "Site Settings",
    fields: {
      logo: media({ relationTo: "media" }),
      footerText: richText(),
    },
  });

  const config = defineConfig({
    collections: [mediaCol, otherMedia, posts, privateDocs],
    globals: [site],
    db: memoryAdapter(),
    storage: testStorage(),
    auth: {
      secret: "test-media-refs-secret-at-least-32-chars",
      apiKeys: [
        { key: "xe_admin", role: "admin", name: "Admin Key" },
        { key: "xe_editor", role: "editor", name: "Editor Key" },
      ],
    },
  });

  const xenon = createXenon(config);
  const handler = createHandler(config, { xenon });
  return { config, xenon, handler };
}

describe("media reference tracking (#25)", () => {
  it("finds references across media, relation, richText (with/without mediaCollection), nested containers, drafts, and globals", async () => {
    const { xenon } = buildApp();

    const asset = await xenon.create({
      collection: "media",
      file: { name: "cover.png", type: "image/png", data: TINY_PNG },
      data: { alt: "Cover" },
    });
    const unused = await xenon.create({
      collection: "media",
      file: { name: "unused.png", type: "image/png", data: TINY_PNG },
      data: { alt: "Unused" },
    });

    // 1. Published post referencing via single media, hasMany, relation, group, array, blocks, and richText
    const p1 = await xenon.create({
      collection: "posts",
      draft: false,
      data: {
        title: "Launch Post",
        cover: asset.id,
        gallery: [unused.id, asset.id],
        linkedAsset: asset.id,
        seo: { ogImage: asset.id },
        slides: [{ photo: asset.id }],
        layout: [
          {
            blockType: "hero",
            image: asset.id,
            copy: {
              type: "doc",
              content: [
                {
                  type: "image",
                  attrs: { src: asset.url, mediaId: asset.id, mediaCollection: "media", alt: "Cover" },
                },
              ],
            },
          },
        ],
      },
    });

    // 2. Draft-only post referencing via richText with absent mediaCollection
    const p2 = await xenon.create({
      collection: "posts",
      draft: true,
      data: {
        title: "Draft Story",
        body: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Intro" }],
            },
            {
              type: "image",
              attrs: { src: asset.url, mediaId: asset.id },
            },
          ],
        },
      },
    });

    // 3. Post with richText referencing a DIFFERENT mediaCollection (same id string) — must NOT match!
    await xenon.create({
      collection: "posts",
      draft: false,
      data: {
        title: "Other Collection Image",
        body: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: { src: "/other.png", mediaId: asset.id, mediaCollection: "avatars" },
            },
          ],
        },
      },
    });

    // 4. Trashed post referencing asset — must be excluded
    const trashed = await xenon.create({
      collection: "posts",
      draft: false,
      data: { title: "Trashed Post", cover: asset.id },
    });
    await xenon.delete({ collection: "posts", id: trashed.id });

    // 5. Private admin-only doc referencing asset
    const priv = await xenon.create({
      collection: "private-docs",
      draft: false,
      data: { title: "Secret Memo", attachment: asset.id },
    });

    // 6. Global referencing asset via both media field and richText
    await xenon.updateGlobal({
      slug: "site",
      draft: true,
      data: {
        logo: asset.id,
        footerText: {
          type: "doc",
          content: [{ type: "image", attrs: { src: asset.url, mediaId: asset.id, mediaCollection: "media" } }],
        },
      },
    });

    // Full Local API scan (overrideAccess: true)
    const refs = await xenon.mediaReferences("media", asset.id);
    expect(refs.collection).toBe("media");
    expect(refs.id).toBe(asset.id);
    expect(refs.total).toBe(4);
    expect(refs.references.map((r) => r.title).sort()).toEqual([
      "Draft Story",
      "Launch Post",
      "Secret Memo",
      "Site Settings",
    ]);

    const launchRef = refs.references.find((r) => r.id === p1.id)!;
    expect(launchRef.fields).toEqual([
      "cover",
      "gallery",
      "linkedAsset",
      "seo.ogImage",
      "slides.photo",
      "layout.hero.image",
      "layout.hero.copy",
    ]);

    const draftRef = refs.references.find((r) => r.id === p2.id)!;
    expect(draftRef.status).toBe("draft");
    expect(draftRef.fields).toEqual(["body"]);

    const globalRef = refs.references.find((r) => r.kind === "global")!;
    expect(globalRef.collection).toBe("site");
    expect(globalRef.fields).toEqual(["logo", "footerText"]);

    // Non-admin caller with overrideAccess: false must NOT see private-docs reference
    const editorRefs = await xenon.mediaReferences("media", asset.id, {
      user: { id: "u1", email: "e@example.com", name: "Ed", role: "editor" },
      overrideAccess: false,
    });
    expect(editorRefs.total).toBe(3);
    expect(editorRefs.references.some((r) => r.id === priv.id)).toBe(false);

    // Deleting an in-use asset is ALLOWED (warn-only policy)
    const deleted = await xenon.delete({ collection: "media", id: asset.id });
    expect(deleted.id).toBe(asset.id);
  });

  it("exposes GET /{collection}/{id}/references on REST and doc.references admin action", async () => {
    const { config, xenon, handler } = buildApp();
    const asset = await xenon.create({
      collection: "media",
      file: { name: "doc.png", type: "image/png", data: TINY_PNG },
      data: { alt: "Doc" },
    });
    await xenon.create({
      collection: "posts",
      draft: false,
      data: { title: "Referencing Post", cover: asset.id },
    });

    // Unauthenticated REST request returns 401
    const unauth = await handler(new Request(`http://localhost:3000/api/xenon/media/${asset.id}/references`));
    expect(unauth.status).toBe(401);

    // Authenticated REST request returns references with private, no-store
    const restRes = await handler(
      new Request(`http://localhost:3000/api/xenon/media/${asset.id}/references`, {
        headers: { authorization: "Bearer xe_admin" },
      }),
    );
    expect(restRes.status).toBe(200);
    expect(restRes.headers.get("cache-control")).toBe("private, no-store");
    const restBody = (await restRes.json()) as { total: number; references: { title: string }[] };
    expect(restBody.total).toBe(1);
    expect(restBody.references[0]?.title).toBe("Referencing Post");

    // Non-upload collection returns 400
    const badCol = await handler(
      new Request("http://localhost:3000/api/xenon/posts/123/references", {
        headers: { authorization: "Bearer xe_admin" },
      }),
    );
    expect(badCol.status).toBe(400);

    // Admin action doc.references works
    const actionRes = await dispatchAdminAction(
      config,
      { type: "doc.references", collection: "media", id: asset.id },
      new Headers({ authorization: "Bearer xe_admin" }),
      { xenon },
    );
    expect(actionRes.ok).toBe(true);
    if (actionRes.ok) {
      const payload = actionRes.data as { total: number; references: { title: string }[] };
      expect(payload.total).toBe(1);
      expect(payload.references[0]?.title).toBe("Referencing Post");
    }
  });

  it("persists focal point, blurDataURL, and resolves references on PGlite (Postgres JSONB)", async () => {
    const mediaCol = defineCollection({ slug: "media", upload: true, fields: { alt: text({ required: true }) } });
    const posts = defineCollection({
      slug: "posts",
      admin: { useAsTitle: "title" },
      fields: {
        title: text({ required: true }),
        cover: media({ relationTo: "media" }),
        body: richText(),
      },
    });
    const db = pgliteAdapter();
    try {
      const config = defineConfig({
        collections: [mediaCol, posts],
        db,
        storage: testStorage(),
      });
      const xenon = createXenon(config);
      const blur = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const asset = await xenon.create({
        collection: "media",
        file: { name: "pg.png", type: "image/png", data: TINY_PNG },
        data: { alt: "PG Asset", focalX: 0.35, focalY: 0.65, blurDataURL: blur },
      });
      expect(asset.focalX).toBe(0.35);
      expect(asset.focalY).toBe(0.65);
      expect(asset.blurDataURL).toBe(blur);

      await xenon.create({
        collection: "posts",
        draft: false,
        data: {
          title: "PG Post",
          cover: asset.id,
          body: { type: "doc", content: [{ type: "image", attrs: { src: asset.url, mediaId: asset.id, mediaCollection: "media" } }] },
        },
      });

      const refs = await xenon.mediaReferences("media", asset.id);
      expect(refs.total).toBe(1);
      expect(refs.references[0]?.title).toBe("PG Post");
      expect(refs.references[0]?.fields).toEqual(["cover", "body"]);
    } finally {
      await db.close?.();
    }
  });
});
