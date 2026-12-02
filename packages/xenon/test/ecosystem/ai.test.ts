import { describe, expect, test } from "bun:test";
import {
  defineCollection,
  defineConfig,
  defineGlobal,
  isXenonError,
  media,
  richText,
  text,
  textarea,
  type AiGenerateContext,
  type XenonUser,
} from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { loadAdminData } from "../../src/http/admin-loader";
import { createXenon } from "../../src/server";
import { runAiFieldAction } from "../../src/server/ai";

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
    async delete(key: string) { files.delete(key); },
    getUrl(key: string) { return `/api/xenon/_files/${key}`; },
    async read(key: string) {
      const f = files.get(key);
      return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
    },
  };
}

const adminUser: XenonUser = { id: "u1", email: "admin@example.com", name: "Admin", role: "admin" };
const editorUser: XenonUser = { id: "u2", email: "editor@example.com", name: "Editor", role: "editor" };
const viewerUser: XenonUser = { id: "u3", email: "viewer@example.com", name: "Viewer", role: "viewer" };

describe("AI field actions: opt-in, BYO generate, and server access enforcement (#28)", () => {
  test("validates config.ai and field.admin.ai at defineConfig time", () => {
    expect(() =>
      defineConfig({
        collections: [
          defineCollection({
            slug: "bad",
            fields: {
              // @ts-expect-error invalid task name
              title: text({ admin: { ai: ["rewrite"] } }),
            },
          }),
        ],
      }),
    ).toThrow(/unknown AI task/i);

    expect(() =>
      defineConfig({
        collections: [defineCollection({ slug: "posts", fields: { title: text() } })],
        // @ts-expect-error generate must be a function
        ai: { generate: "nope" },
      }),
    ).toThrow(/ai\.generate/);
  });

  test("refuses execution and hides UI capability when config.ai is not configured", async () => {
    const posts = defineCollection({
      slug: "posts",
      fields: {
        title: text({ required: true, admin: { ai: true } }),
      },
    });
    const config = defineConfig({ collections: [posts], db: memoryAdapter() });
    const xenon = createXenon(config);

    let err: unknown;
    try {
      await runAiFieldAction(
        config,
        xenon,
        {
          kind: "collection",
          collection: "posts",
          field: "title",
          task: "summarize",
          document: { title: "Long text" },
        },
        adminUser,
      );
    } catch (e) {
      err = e;
    }
    expect(isXenonError(err)).toBe(true);
    expect((err as { code: string }).code).toBe("NOT_IMPLEMENTED");

    const loaded = await loadAdminData({
      config,
      xenon,
      segments: ["setup"],
      query: new URLSearchParams(),
      headers: new Headers(),
    });
    expect(loaded.kind).toBe("auth");
    if (loaded.kind === "auth") {
      expect(loaded.shell.ai).toBeUndefined();
    }
  });

  test("enforces field opt-in, document/field write access, read stripping, sourceField, translate locale, and upload alt-text", async () => {
    const received: AiGenerateContext[] = [];

    const mediaCol = defineCollection({
      slug: "media",
      upload: true,
      fields: {
        alt: text({ required: true, admin: { ai: ["alt-text", "translate"] } }),
        plainNote: text(), // not opted in
      },
    });

    const postsCol = defineCollection({
      slug: "posts",
      access: {
        read: () => true,
        create: ({ user }) => user?.role !== "viewer",
        update: ({ user }) => user?.role !== "viewer",
      },
      fields: {
        title: text({ required: true }), // NOT opted in
        excerpt: textarea({
          maxLength: 160,
          admin: { ai: { tasks: ["summarize", "translate"], sourceField: "body" } },
        }),
        body: richText({ admin: { ai: ["summarize"] } }),
        lockedNote: text({
          admin: { ai: ["summarize"] },
          access: {
            update: ({ user }) => user?.role === "admin",
          },
        }),
        secretDraft: text({
          access: {
            read: ({ user }) => user?.role === "admin",
          },
        }),
        leakedSummary: text({
          admin: { ai: { tasks: ["summarize"], sourceField: "secretDraft" } },
        }),
        cover: media({ relationTo: "media" }),
      },
    });

    const settings = defineGlobal({
      slug: "site-settings",
      fields: {
        tagline: text({ admin: { ai: ["translate"] } }),
      },
    });

    const config = defineConfig({
      collections: [mediaCol, postsCol],
      globals: [settings],
      db: memoryAdapter(),
      storage: createMemoryStorage(),
      auth: {
        secret: "ai-test-secret-0123456789-abcdef",
        roles: { viewer: { label: "Viewer" } },
      },
      ai: {
        access: ({ user, task }) => !(user.role === "editor" && task === "alt-text" && user.email === "blocked@example.com"),
        async generate(ctx) {
          received.push(ctx);
          if (ctx.task === "summarize") return `SUMMARY: ${ctx.input.slice(0, 40)}`;
          if (ctx.task === "translate") return `[${ctx.locale}] ${ctx.input}`;
          return `Alt for ${ctx.image?.filename}`;
        },
      },
    });

    const xenon = createXenon(config);
    const post = await xenon.create({
      collection: "posts",
      data: {
        title: "AI Test Post",
        secretDraft: "TOP SECRET",
        body: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Xenon is a fast headless CMS." }] }],
        },
      },
    });

    // 1. Summarize with sourceField: "body" extracts richText plain text and strips unreadable secretDraft for editor
    const sum = await runAiFieldAction(
      config,
      xenon,
      {
        kind: "collection",
        collection: "posts",
        documentId: post.id,
        field: "excerpt",
        task: "summarize",
        document: {
          title: "AI Test Post",
          secretDraft: "TOP SECRET",
          body: post.body,
        },
      },
      editorUser,
    );
    expect(sum.text).toBe("SUMMARY: Xenon is a fast headless CMS.");
    expect(received.at(-1)?.document.secretDraft).toBeUndefined();
    expect(received.at(-1)?.field.maxLength).toBe(160);

    // 2. Non-opted-in field rejected
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "posts", documentId: post.id, field: "title", task: "summarize", document: { title: "Hi" } },
        adminUser,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 3. Disallowed task on opted-in field rejected (`body` only enables `summarize`, not `translate`)
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "posts", documentId: post.id, field: "body", task: "translate", locale: "Spanish", document: { body: post.body } },
        adminUser,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 4. Collection update access denied (viewer) -> FORBIDDEN
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "posts", documentId: post.id, field: "excerpt", task: "summarize", document: { body: post.body } },
        viewerUser,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 5. Field-level update access denied (editor cannot edit lockedNote) -> FORBIDDEN
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "posts", documentId: post.id, field: "lockedNote", task: "summarize", document: { lockedNote: "Hello" } },
        editorUser,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 6. Reading an unreadable sourceField is blocked -> FORBIDDEN
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "posts", documentId: post.id, field: "leakedSummary", task: "summarize", document: { secretDraft: "TOP SECRET" } },
        editorUser,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 7. Translate requires locale and works on globals too
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "global", collection: "site-settings", field: "tagline", task: "translate", document: { tagline: "Hello" } },
        adminUser,
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const translated = await runAiFieldAction(
      config,
      xenon,
      { kind: "global", collection: "site-settings", field: "tagline", task: "translate", locale: "French", document: { tagline: "Hello" } },
      adminUser,
    );
    expect(translated.text).toBe("[French] Hello");

    // 8. Upload image alt-text receives image context; non-image upload rejects alt-text
    const imgDoc = await xenon.create({
      collection: "media",
      data: { alt: "initial" },
      file: { data: PNG_1X1, name: "sunset.png", type: "image/png" },
    });
    const altRes = await runAiFieldAction(
      config,
      xenon,
      { kind: "collection", collection: "media", documentId: imgDoc.id, field: "alt", task: "alt-text", document: { alt: "initial" } },
      adminUser,
    );
    expect(altRes.text).toBe("Alt for sunset.png");
    expect(received.at(-1)?.image?.mimeType).toBe("image/png");
    expect(received.at(-1)?.image?.width).toBe(1);

    const pdfDoc = await xenon.create({
      collection: "media",
      data: { alt: "doc" },
      file: { data: new TextEncoder().encode("%PDF-1.4\n"), name: "guide.pdf", type: "application/pdf" },
    });
    await expect(
      runAiFieldAction(
        config,
        xenon,
        { kind: "collection", collection: "media", documentId: pdfDoc.id, field: "alt", task: "alt-text", document: { alt: "doc" } },
        adminUser,
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
