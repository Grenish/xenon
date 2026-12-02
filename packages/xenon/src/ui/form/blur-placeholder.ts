"use client";

const MAX_EDGE = 16;
const MAX_BLUR_CHARS = 16 * 1024;

function loadImageElement(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not decode image"));
    };
    img.src = objectUrl;
  });
}

async function decodeImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement for formats createImageBitmap refuses on older browsers.
    }
  }
  return loadImageElement(file);
}

/**
 * Generates a tiny base64 `data:image/*` blur placeholder (LQIP) entirely in the browser using Canvas.
 * Zero server dependencies — works on every host including Cloudflare Workers.
 * Returns `null` for non-images or if the browser cannot decode the image (never blocks uploads).
 */
export async function generateBlurDataURL(file: File): Promise<string | null> {
  if (typeof document === "undefined" || !file.type.startsWith("image/") || file.type === "image/svg+xml") {
    return null;
  }
  let decoded: { source: CanvasImageSource; width: number; height: number; cleanup: () => void } | null = null;
  try {
    decoded = await decodeImage(file);
    if (decoded.width <= 0 || decoded.height <= 0) return null;

    const scale = Math.min(1, MAX_EDGE / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(decoded.source, 0, 0, width, height);

    // Prefer WebP (smallest + preserves alpha); fall back to JPEG or PNG when unsupported.
    let dataUrl = canvas.toDataURL("image/webp", 0.5);
    if (!dataUrl.startsWith("data:image/webp;base64,")) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.5);
    }
    if (!dataUrl.startsWith("data:image/")) {
      dataUrl = canvas.toDataURL("image/png");
    }
    if (!dataUrl.startsWith("data:image/") || dataUrl.length > MAX_BLUR_CHARS) {
      return null;
    }
    return dataUrl;
  } catch {
    return null;
  } finally {
    decoded?.cleanup();
  }
}
