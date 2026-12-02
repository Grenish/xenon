import { describe, expect, it } from "bun:test";
import { defineCollection, defineConfig, select, text, textarea } from "../../src";
import { memoryAdapter } from "../../src/adapters/memory";
import { dispatchAdminAction } from "../../src/http";
import { createXenon } from "../../src/server";
import type { StorageAdapter } from "../../src/adapters/types";
import { toClientCollection } from "../../src/ui/shared/client-config";
import type { SearchResult } from "../../src/ui/shared/services";
import {
  missingRequiredFields,
  prefillUploadData,
  summaryFromAdminDoc,
  titleFromFilename,
  validateQueuedFile,
} from "../../src/ui/form/multi-upload-model";

const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
const TINY_BLUR_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("multi-upload queue model & DocSummary enrichment (#25)", () => {
  const mediaCol = defineCollection({
    slug: "media",
    upload: {
      mimeTypes: ["image/png", "image/jpeg", "image/webp"],
      maxFileSize: 1024 * 1024, // 1 MB
    },
    fields: {
      alt: text({ required: true, maxLength: 50 }),
      category: select({ options: ["hero", "inline", "avatar"], required: true }),
      caption: textarea(),
    },
  });
  const clientCol = toClientCollection(mediaCol);

  it("derives readable labels from filenames", () => {
    expect(titleFromFilename("hero-banner_v2.png")).toBe("Hero banner v2");
    expect(titleFromFilename("path/to/my.vacation.photo.jpeg")).toBe("My vacation photo");
    expect(titleFromFilename(".png")).toBe("Untitled");
  });

  it("prefills alt/title from filename and flags remaining missing required fields inline", () => {
    const prefilled = prefillUploadData(clientCol, "summer-launch_banner.png");
    expect(prefilled.alt).toBe("Summer launch banner");
    expect(prefilled.category).toBeUndefined();

    // Missing required `category` is caught before upload
    const missing = missingRequiredFields(clientCol, prefilled);
    expect(missing.alt).toBeUndefined();
    expect(missing.category).toBeDefined();

    // Filling `category` makes the row ready to upload
    const complete = { ...prefilled, category: "hero" };
    expect(missingRequiredFields(clientCol, complete)).toEqual({});
  });

  it("respects maxLength when prefilling long filenames", () => {
    const longName = `${"a".repeat(80)}.png`;
    const prefilled = prefillUploadData(clientCol, longName);
    expect(typeof prefilled.alt).toBe("string");
    expect((prefilled.alt as string).length).toBeLessThanOrEqual(50);
  });

  it("validates queued files for active content, imagesOnly, mimeTypes, and maxFileSize", () => {
    expect(validateQueuedFile({ name: "ok.png", type: "image/png", size: 1000 }, clientCol)).toBeNull();
    // Infers type from extension if browser leaves type empty
    expect(validateQueuedFile({ name: "ok.webp", type: "", size: 1000 }, clientCol)).toBeNull();

    // Rejects SVG & HTML
    expect(validateQueuedFile({ name: "icon.svg", type: "image/svg+xml", size: 200 }, clientCol)).toContain("not allowed");
    expect(validateQueuedFile({ name: "evil.html", type: "text/html", size: 200 }, clientCol)).toContain("not allowed");

    // Rejects disallowed MIME
    expect(validateQueuedFile({ name: "doc.pdf", type: "application/pdf", size: 500 }, clientCol)).toContain("not allowed");

    // Rejects oversized file
    expect(validateQueuedFile({ name: "huge.png", type: "image/png", size: 2 * 1024 * 1024 }, clientCol)).toContain("limit");

    // imagesOnly rejects PDF even on unrestricted upload collection
    const unrestricted = toClientCollection(
      defineCollection({ slug: "files", upload: true, fields: { title: text() } }),
    );
    expect(validateQueuedFile({ name: "a.pdf", type: "application/pdf", size: 100 }, unrestricted, { imagesOnly: true })).toContain(
      "Only image files",
    );
  });

  it("enriches DocSummary with width, height, alt, blurDataURL, focalX, focalY on search and upload", async () => {
    const storage: StorageAdapter = {
      name: "memory",
      async upload({ key }) {
        return { key, url: `/files/${key}` };
      },
      async delete() {},
      getUrl(key) {
        return `/files/${key}`;
      },
    };
    const config = defineConfig({
      collections: [mediaCol],
      db: memoryAdapter(),
      storage,
      auth: {
        secret: "test-summary-secret-at-least-32-chars",
        apiKeys: [{ key: "xe_admin", role: "admin" }],
      },
    });
    const xenon = createXenon(config);
    const created = await xenon.create({
      collection: "media",
      file: { name: "pic.png", type: "image/png", data: TINY_PNG },
      data: { alt: "Sample Pic", category: "hero", focalX: 0.4, focalY: 0.6, blurDataURL: TINY_BLUR_PNG },
    });

    const searchRes = await dispatchAdminAction(
      config,
      { type: "doc.search", collection: "media" },
      new Headers({ authorization: "Bearer xe_admin" }),
      { xenon },
    );
    expect(searchRes.ok).toBe(true);
    if (searchRes.ok) {
      const doc = (searchRes.data as SearchResult).docs[0]!;
      expect(doc.id).toBe(created.id);
      expect(doc.width).toBe(1);
      expect(doc.height).toBe(1);
      expect(doc.alt).toBe("Sample Pic");
      expect(doc.blurDataURL).toBe(TINY_BLUR_PNG);
      expect(doc.focalX).toBe(0.4);
      expect(doc.focalY).toBe(0.6);
    }

    const fromUpload = summaryFromAdminDoc(clientCol, {
      id: created.id,
      slug: created.slug,
      status: created.status,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      hasUnpublishedChanges: false,
      data: { ...created },
    });
    expect(fromUpload.width).toBe(1);
    expect(fromUpload.height).toBe(1);
    expect(fromUpload.alt).toBe("Sample Pic");
    expect(fromUpload.blurDataURL).toBe(TINY_BLUR_PNG);
    expect(fromUpload.focalX).toBe(0.4);
    expect(fromUpload.focalY).toBe(0.6);
  });
});
