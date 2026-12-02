import { describe, expect, it } from "bun:test";
import { defineCollection, defineConfig, text, XenonError } from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { createHandler } from "../../src/http";
import { createXenon, MAX_BLUR_DATA_URL_LENGTH, validateBlurDataURL, validateFocalCoord } from "../../src/server";
import type { StorageAdapter } from "../../src/adapters/types";

// Valid 1x1 transparent PNG
const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
const TINY_BLUR_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_BLUR_WEBP = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
const TINY_PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

function memoryStorage(withPresign = false): StorageAdapter {
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  const base: StorageAdapter = {
    name: "memory",
    async upload({ key, body, contentType }) {
      const bytes = body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer());
      files.set(key, { body: bytes, contentType });
      return { key, url: `/files/${key}` };
    },
    async delete(key) {
      files.delete(key);
    },
    getUrl(key) {
      return `/files/${key}`;
    },
    async read(key) {
      const f = files.get(key);
      return f ? { body: f.body, contentType: f.contentType, size: f.body.byteLength } : null;
    },
  };
  if (!withPresign) return base;
  return {
    ...base,
    async createPresignedUpload(args) {
      return {
        key: args.key,
        url: `https://upload.example/${args.key}`,
        method: "PUT",
        headers: { "content-type": args.contentType },
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    async head(key) {
      const f = files.get(key);
      return f ? { size: f.body.byteLength, contentType: f.contentType } : null;
    },
    async readRange(key, start, end) {
      const f = files.get(key);
      return f ? f.body.subarray(start, end + 1) : null;
    },
  };
}

function setup(withPresign = false) {
  const media = defineCollection({
    slug: "media",
    upload: true,
    fields: {
      alt: text({ required: true }),
    },
  });
  const storage = memoryStorage(withPresign);
  const config = defineConfig({
    collections: [media],
    db: memoryAdapter(),
    storage,
    auth: {
      secret: "test-media-meta-secret-at-least-32-chars",
      apiKeys: [{ key: "xe_admin", role: "admin" }],
    },
  });
  const xenon = createXenon(config);
  const handler = createHandler(config, { xenon });
  return { config, xenon, handler, storage };
}

describe("upload metadata: blurDataURL & focal point (#25)", () => {
  it("validates blurDataURL strictly (raster base64 data:image/* only, size-capped)", () => {
    expect(validateBlurDataURL(null)).toBeNull();
    expect(validateBlurDataURL(TINY_BLUR_PNG)).toBe(TINY_BLUR_PNG);
    expect(validateBlurDataURL(TINY_BLUR_WEBP)).toBe(TINY_BLUR_WEBP);
    expect(validateBlurDataURL("data:image/jpeg;base64,/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");

    // Rejects SVG (XSS / active content)
    expect(() => validateBlurDataURL("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=")).toThrow(XenonError);
    // Rejects non-image, non-base64, http URLs, empty, non-string
    expect(() => validateBlurDataURL("data:text/html;base64,PGh0bWw+")).toThrow(XenonError);
    expect(() => validateBlurDataURL("https://example.com/blur.png")).toThrow(XenonError);
    expect(() => validateBlurDataURL("data:image/png,rawdata")).toThrow(XenonError);
    expect(() => validateBlurDataURL("")).toThrow(XenonError);
    expect(() => validateBlurDataURL(123)).toThrow(XenonError);

    // Rejects oversized blurDataURL (> 16 KiB)
    const oversized = `data:image/png;base64,${"A".repeat(MAX_BLUR_DATA_URL_LENGTH)}`;
    expect(() => validateBlurDataURL(oversized)).toThrow(XenonError);
  });

  it("validates focalX and focalY bounds (0–1 finite numbers)", () => {
    expect(validateFocalCoord(null, "focalX")).toBeNull();
    expect(validateFocalCoord(0, "focalX")).toBe(0);
    expect(validateFocalCoord(1, "focalY")).toBe(1);
    expect(validateFocalCoord(0.3333333, "focalX")).toBe(0.3333);

    expect(() => validateFocalCoord(-0.01, "focalX")).toThrow(XenonError);
    expect(() => validateFocalCoord(1.01, "focalY")).toThrow(XenonError);
    expect(() => validateFocalCoord(Number.NaN, "focalX")).toThrow(XenonError);
    expect(() => validateFocalCoord("0.5", "focalX")).toThrow(XenonError);
  });

  it("defaults focal point to center on images, null on PDFs, and persists updates & replacements", async () => {
    const { xenon } = setup();

    // Image upload defaults focal point to 0.5 / 0.5 and stores supplied blurDataURL
    const img = await xenon.create({
      collection: "media",
      file: { name: "hero.png", type: "image/png", data: TINY_PNG },
      data: { alt: "Hero", blurDataURL: TINY_BLUR_PNG },
    });
    expect(img.focalX).toBe(0.5);
    expect(img.focalY).toBe(0.5);
    expect(img.blurDataURL).toBe(TINY_BLUR_PNG);

    // Updating fields without focal/blur preserves existing focal & blur
    const renamed = await xenon.update({
      collection: "media",
      id: img.id,
      data: { alt: "Renamed Hero" },
    });
    expect(renamed.alt).toBe("Renamed Hero");
    expect(renamed.focalX).toBe(0.5);
    expect(renamed.focalY).toBe(0.5);
    expect(renamed.blurDataURL).toBe(TINY_BLUR_PNG);

    // Updating focal point persists new coordinates while keeping blurDataURL
    const focused = await xenon.update({
      collection: "media",
      id: img.id,
      data: { focalX: 0.2, focalY: 0.85 },
    });
    expect(focused.focalX).toBe(0.2);
    expect(focused.focalY).toBe(0.85);
    expect(focused.blurDataURL).toBe(TINY_BLUR_PNG);

    // Replacing the file without a new blurDataURL resets stale blur & defaults focal to center
    const replaced = await xenon.update({
      collection: "media",
      id: img.id,
      file: { name: "new-hero.png", type: "image/png", data: TINY_PNG },
      data: { alt: "New Hero" },
    });
    expect(replaced.focalX).toBe(0.5);
    expect(replaced.focalY).toBe(0.5);
    expect(replaced.blurDataURL).toBeNull();

    // PDF upload stores null for focalX/focalY/blurDataURL
    const pdf = await xenon.create({
      collection: "media",
      file: { name: "brochure.pdf", type: "application/pdf", data: TINY_PDF },
      data: { alt: "Brochure" },
    });
    expect(pdf.focalX).toBeNull();
    expect(pdf.focalY).toBeNull();
    expect(pdf.blurDataURL).toBeNull();
  });

  it("supports blurDataURL and focalX/focalY on REST multipart and presigned _complete uploads", async () => {
    const { handler, xenon, storage } = setup(true);

    // 1. Multipart REST POST with blurDataURL + focal point
    const form = new FormData();
    form.set("file", new File([TINY_PNG], "banner.png", { type: "image/png" }));
    form.set("data", JSON.stringify({ alt: "Banner", focalX: 0.3, focalY: 0.7, blurDataURL: TINY_BLUR_WEBP }));
    const postRes = await handler(
      new Request("http://localhost:3000/api/xenon/media", {
        method: "POST",
        headers: { authorization: "Bearer xe_admin" },
        body: form,
      }),
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { id: string; focalX: number; focalY: number; blurDataURL: string };
    expect(created.focalX).toBe(0.3);
    expect(created.focalY).toBe(0.7);
    expect(created.blurDataURL).toBe(TINY_BLUR_WEBP);

    // Rejects invalid blurDataURL on REST POST with 400
    const badForm = new FormData();
    badForm.set("file", new File([TINY_PNG], "bad.png", { type: "image/png" }));
    badForm.set("data", JSON.stringify({ alt: "Bad", blurDataURL: "data:image/svg+xml;base64,PHN2Zz4=" }));
    const badRes = await handler(
      new Request("http://localhost:3000/api/xenon/media", {
        method: "POST",
        headers: { authorization: "Bearer xe_admin" },
        body: badForm,
      }),
    );
    expect(badRes.status).toBe(400);

    // 2. Presigned upload completion preserves blurDataURL + focal point
    const presign = await xenon.presignUpload({
      collection: "media",
      filename: "presigned.png",
      mimeType: "image/png",
      size: TINY_PNG.byteLength,
    });
    await storage.upload({ key: presign.key, body: TINY_PNG, contentType: "image/png", size: TINY_PNG.byteLength });
    const completed = await xenon.completeUpload({
      collection: "media",
      token: presign.token,
      key: presign.key,
      data: { alt: "Presigned", focalX: 0.9, focalY: 0.1, blurDataURL: TINY_BLUR_PNG },
    });
    expect(completed.focalX).toBe(0.9);
    expect(completed.focalY).toBe(0.1);
    expect(completed.blurDataURL).toBe(TINY_BLUR_PNG);
  });
});
