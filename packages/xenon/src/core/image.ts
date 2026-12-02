/**
 * Framework-agnostic responsive image URL, `srcset`, focal point, and blur placeholder helpers (#25).
 * Isomorphic: zero Node/Next/React dependencies.
 */

export type ImageFormat = "auto" | "webp" | "avif" | "jpeg" | "png";
export type ImageFit = "cover" | "contain" | "scale-down" | "pad";

/** Minimal media shape accepted by image helpers (compatible with Xenon upload documents and `DocSummary`). */
export interface XenonImageSource {
  url: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  focalX?: number | null;
  focalY?: number | null;
  blurDataURL?: string | null;
  mimeType?: string | null;
}

export interface ImageTransformParams {
  /** Source image URL (relative path or absolute URL). */
  src: string;
  /** Target width in pixels. */
  width: number;
  /** Optional target height in pixels (for cropped aspect ratios). */
  height?: number;
  /** Output quality (1–100). */
  quality?: number;
  /** Desired output format. */
  format?: ImageFormat;
  /** Resize fit behavior. */
  fit?: ImageFit;
  /** Normalized horizontal focal point (`0`–`1`, left to right). */
  focalX?: number;
  /** Normalized vertical focal point (`0`–`1`, top to bottom). */
  focalY?: number;
}

/** Transforms a source image URL + transform params into a CDN/optimizer URL. */
export type ImageLoader = (params: ImageTransformParams) => string;

/** Standard responsive breakpoint widths used by `buildSrcSet` / `getImageProps` when `widths` is omitted. */
export const DEFAULT_IMAGE_WIDTHS = [320, 640, 768, 1024, 1280, 1536, 1920] as const;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function roundCoord(value: number): number {
  return Math.round(clampUnit(value) * 10_000) / 10_000;
}

function normalizeFocal(
  focalX?: number | null,
  focalY?: number | null,
): { focalX: number; focalY: number } | null {
  if (focalX == null && focalY == null) return null;
  return {
    focalX: focalX == null ? 0.5 : roundCoord(focalX),
    focalY: focalY == null ? 0.5 : roundCoord(focalY),
  };
}

/** Formats normalized focal coordinates (`0`–`1`) into a CSS `object-position` string (e.g. `"35% 72%"`). */
export function formatObjectPosition(focalX?: number | null, focalY?: number | null): string {
  const x = focalX == null ? 50 : Math.round(clampUnit(focalX) * 1000) / 10;
  const y = focalY == null ? 50 : Math.round(clampUnit(focalY) * 1000) / 10;
  return `${x}% ${y}%`;
}

/* -------------------------------------------------------------------------- */
/*                                 CDN presets                                */
/* -------------------------------------------------------------------------- */

export interface CloudflareImageLoaderOptions {
  /** Optional zone origin prepended to `/cdn-cgi/image/...`, e.g. `"https://example.com"`. */
  baseURL?: string;
  /** Default output format. Default `"auto"`. */
  format?: ImageFormat;
  /** Default output quality (1–100). */
  quality?: number;
  /** Default resize fit mode. */
  fit?: ImageFit;
}

/**
 * Cloudflare Image Transformations preset (`/cdn-cgi/image/<options>/<src>`).
 * Maps focal points to `gravity=<focalX>x<focalY>` (with `fit=cover` when cropping).
 */
export function cloudflareImageLoader(options: CloudflareImageLoaderOptions = {}): ImageLoader {
  const base = options.baseURL ? options.baseURL.replace(/\/+$/, "") : "";
  return (params) => {
    const directives: string[] = [`width=${Math.max(1, Math.round(params.width))}`];
    if (params.height !== undefined) directives.push(`height=${Math.max(1, Math.round(params.height))}`);
    const quality = params.quality ?? options.quality;
    if (quality !== undefined) directives.push(`quality=${Math.min(100, Math.max(1, Math.round(quality)))}`);
    const format = params.format ?? options.format ?? "auto";
    if (format) directives.push(`format=${format}`);

    const focal = normalizeFocal(params.focalX, params.focalY);
    const fit = params.fit ?? options.fit ?? (params.height !== undefined ? "cover" : focal ? "cover" : undefined);
    if (fit) directives.push(`fit=${fit}`);
    if (focal) directives.push(`gravity=${focal.focalX}x${focal.focalY}`);

    const source = params.src.startsWith("/") ? params.src.slice(1) : params.src;
    return `${base}/cdn-cgi/image/${directives.join(",")}/${source}`;
  };
}

export interface ImgixImageLoaderOptions {
  /** Optional imgix source domain (e.g. `"my-site.imgix.net"`). When set, replaces the source host while preserving its path. */
  domain?: string;
  /** Value for `auto=` query parameter when no explicit `format` is requested. Default `"format,compress"`. */
  auto?: string;
  /** Default imgix `fit` value when neither `params.fit` nor focal point overrides it. */
  fit?: "crop" | "clip" | "fill" | "max" | "min" | "scale";
  /** Default output quality (1–100). */
  quality?: number;
}

const IMGIX_FIT_MAP: Record<ImageFit, string> = {
  cover: "crop",
  contain: "clip",
  "scale-down": "max",
  pad: "fill",
};

/**
 * imgix URL API preset (`?w=...&auto=format,compress`).
 * Maps focal points to `fit=crop&crop=focalpoint&fp-x=<focalX>&fp-y=<focalY>`.
 */
export function imgixImageLoader(options: ImgixImageLoaderOptions = {}): ImageLoader {
  const domain = options.domain?.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return (params) => {
    const isAbsolute = /^https?:\/\//i.test(params.src);
    const parsed = new URL(params.src, "https://xenon.invalid");
    const target = domain
      ? new URL(parsed.pathname + parsed.search, `https://${domain}`)
      : parsed;

    target.searchParams.set("w", String(Math.max(1, Math.round(params.width))));
    if (params.height !== undefined) target.searchParams.set("h", String(Math.max(1, Math.round(params.height))));
    const quality = params.quality ?? options.quality;
    if (quality !== undefined) target.searchParams.set("q", String(Math.min(100, Math.max(1, Math.round(quality)))));

    if (params.format && params.format !== "auto") {
      target.searchParams.set("fm", params.format === "jpeg" ? "jpg" : params.format);
    } else if (options.auto !== "") {
      target.searchParams.set("auto", options.auto ?? "format,compress");
    }

    const focal = normalizeFocal(params.focalX, params.focalY);
    if (focal) {
      target.searchParams.set("fit", params.fit ? IMGIX_FIT_MAP[params.fit] : "crop");
      target.searchParams.set("crop", "focalpoint");
      target.searchParams.set("fp-x", String(focal.focalX));
      target.searchParams.set("fp-y", String(focal.focalY));
    } else if (params.fit) {
      target.searchParams.set("fit", IMGIX_FIT_MAP[params.fit]);
    } else if (options.fit) {
      target.searchParams.set("fit", options.fit);
    }

    if (domain || isAbsolute) return target.toString();
    return `${target.pathname}${target.search}${target.hash}`;
  };
}

export interface VercelImageLoaderOptions {
  /** Optional origin prepended to `/_next/image`, e.g. `"https://example.com"`. */
  baseURL?: string;
  /** Optimizer path. Default `"/_next/image"`. */
  path?: string;
  /** Default output quality (1–100). Default `75`. */
  quality?: number;
}

/**
 * Vercel / Next.js Image Optimization preset (`/_next/image?url=...&w=...&q=...`).
 * Note: Vercel's optimizer resizes by width and quality only; focal-point framing is applied via CSS
 * `object-position` (included automatically by `getImageProps` and `getNextImageProps`).
 */
export function vercelImageLoader(options: VercelImageLoaderOptions = {}): ImageLoader {
  const base = options.baseURL ? options.baseURL.replace(/\/+$/, "") : "";
  const rawPath = options.path ?? "/_next/image";
  const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return (params) => {
    const w = Math.max(1, Math.round(params.width));
    const q = Math.min(100, Math.max(1, Math.round(params.quality ?? options.quality ?? 75)));
    return `${base}${path}?url=${encodeURIComponent(params.src)}&w=${w}&q=${q}`;
  };
}

/* -------------------------------------------------------------------------- */
/*                         URL, srcset & <img> props                          */
/* -------------------------------------------------------------------------- */

export interface BuildImageUrlOptions {
  /** CDN/transform loader. Without one, the original URL is returned unchanged. */
  loader?: ImageLoader;
  /** Target width in pixels (defaults to `image.width`, or `1280` when unknown). */
  width?: number;
  /** Target height in pixels. */
  height?: number;
  quality?: number;
  format?: ImageFormat;
  fit?: ImageFit;
  /** Override focal point X (`0`–`1`). Defaults to `image.focalX`. */
  focalX?: number | null;
  /** Override focal point Y (`0`–`1`). Defaults to `image.focalY`. */
  focalY?: number | null;
}

/**
 * Builds a single image URL. Without a CDN `loader`, returns the original URL untouched.
 */
export function buildImageUrl(image: XenonImageSource | string, options: BuildImageUrlOptions = {}): string {
  const source: XenonImageSource = typeof image === "string" ? { url: image } : image;
  if (!options.loader) return source.url;

  const width = options.width ?? (typeof source.width === "number" && source.width > 0 ? source.width : 1280);
  const focalX = options.focalX !== undefined ? options.focalX : source.focalX;
  const focalY = options.focalY !== undefined ? options.focalY : source.focalY;
  const focal = normalizeFocal(focalX, focalY);

  return options.loader({
    src: source.url,
    width,
    ...(options.height !== undefined ? { height: options.height } : {}),
    ...(options.quality !== undefined ? { quality: options.quality } : {}),
    ...(options.format !== undefined ? { format: options.format } : {}),
    ...(options.fit !== undefined ? { fit: options.fit } : {}),
    ...(focal ? focal : {}),
  });
}

export interface BuildSrcSetOptions {
  /** CDN/transform loader. Without one, `buildSrcSet` returns `undefined` (no fake `srcset`). */
  loader?: ImageLoader;
  /** Candidate widths in pixels. Defaults to `DEFAULT_IMAGE_WIDTHS`. */
  widths?: readonly number[];
  /** Optional width/height ratio (e.g. `16 / 9`, `1`) to request cropped heights per candidate. */
  aspectRatio?: number;
  quality?: number;
  format?: ImageFormat;
  fit?: ImageFit;
  focalX?: number | null;
  focalY?: number | null;
}

function resolveCandidateWidths(
  requested: readonly number[],
  intrinsicWidth?: number | null,
): number[] {
  const unique = [...new Set(requested.filter((w) => Number.isFinite(w) && w > 0).map((w) => Math.round(w)))].sort(
    (a, b) => a - b,
  );
  if (!unique.length) return [];
  if (typeof intrinsicWidth !== "number" || !Number.isFinite(intrinsicWidth) || intrinsicWidth <= 0) {
    return unique;
  }
  const max = Math.round(intrinsicWidth);
  const capped = unique.filter((w) => w <= max);
  // Avoid upscaling past the source image, while still including the natural width when larger than the last breakpoint.
  if (capped.length === 0) return [max];
  const largest = capped[capped.length - 1]!;
  if (largest < max && max < unique[unique.length - 1]!) {
    capped.push(max);
  }
  return capped;
}

/**
 * Generates an HTML `srcset` string from responsive widths using a CDN `loader`.
 * Without a `loader`, returns `undefined` so callers never emit a fake `srcset` of duplicate URLs.
 */
export function buildSrcSet(image: XenonImageSource, options: BuildSrcSetOptions = {}): string | undefined {
  if (!options.loader) return undefined;
  const widths = resolveCandidateWidths(options.widths ?? DEFAULT_IMAGE_WIDTHS, image.width);
  if (!widths.length) return undefined;

  const ratio = options.aspectRatio && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
    ? options.aspectRatio
    : undefined;

  return widths
    .map((width) => {
      const height = ratio ? Math.max(1, Math.round(width / ratio)) : undefined;
      const url = buildImageUrl(image, {
        loader: options.loader,
        width,
        height,
        quality: options.quality,
        format: options.format,
        fit: options.fit,
        focalX: options.focalX,
        focalY: options.focalY,
      });
      return `${url} ${width}w`;
    })
    .join(", ");
}

export interface GetImagePropsOptions extends BuildSrcSetOptions {
  /** Fallback `src` width when a `loader` is set (default: largest candidate width, or `1280`). */
  width?: number;
  /** Explicit target height in pixels (overrides `aspectRatio` for fallback `src`). */
  height?: number;
  /** HTML `sizes` attribute emitted alongside `srcSet` when a `loader` is set. Default `"100vw"`. */
  sizes?: string;
  /** Override `alt` text (defaults to `image.alt ?? ""`). */
  alt?: string;
  /** Set `"blur"` to include CSS blur-up background styles when `image.blurDataURL` is available. */
  placeholder?: "blur" | "empty";
}

export interface XenonImageStyle {
  objectPosition: string;
  backgroundImage?: string;
  backgroundSize?: "cover";
  backgroundPosition?: string;
}

export interface XenonImageProps {
  src: string;
  srcSet?: string;
  sizes?: string;
  width?: number;
  height?: number;
  alt: string;
  style: XenonImageStyle;
  /** Exposed for convenience (e.g. wiring custom blur layers or `next/image`). */
  blurDataURL?: string;
}

/**
 * Produces framework-agnostic `<img>` attributes (`src`, optional `srcSet`/`sizes`, `width`/`height`,
 * `alt`, focal-point `style.objectPosition`, and optional blur placeholder styles).
 * Without a CDN `loader`, returns the original `image.url` with `srcSet: undefined`.
 */
export function getImageProps(image: XenonImageSource, options: GetImagePropsOptions = {}): XenonImageProps {
  const focalX = options.focalX !== undefined ? options.focalX : image.focalX;
  const focalY = options.focalY !== undefined ? options.focalY : image.focalY;
  const objectPosition = formatObjectPosition(focalX, focalY);

  const srcSet = buildSrcSet(image, options);
  const candidateWidths = options.loader
    ? resolveCandidateWidths(options.widths ?? DEFAULT_IMAGE_WIDTHS, image.width)
    : [];
  const fallbackWidth = options.width ?? candidateWidths[candidateWidths.length - 1] ?? (image.width ?? undefined);
  const ratio = options.aspectRatio && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
    ? options.aspectRatio
    : undefined;
  const fallbackHeight = options.height ?? (ratio && fallbackWidth ? Math.max(1, Math.round(fallbackWidth / ratio)) : (image.height ?? undefined));

  const src = options.loader
    ? buildImageUrl(image, {
        loader: options.loader,
        width: fallbackWidth,
        height: options.height ?? (ratio && fallbackWidth ? Math.max(1, Math.round(fallbackWidth / ratio)) : undefined),
        quality: options.quality,
        format: options.format,
        fit: options.fit,
        focalX,
        focalY,
      })
    : image.url;

  const style: XenonImageStyle = { objectPosition };
  const blurDataURL = typeof image.blurDataURL === "string" && image.blurDataURL ? image.blurDataURL : undefined;
  if (options.placeholder === "blur" && blurDataURL) {
    style.backgroundImage = `url("${blurDataURL}")`;
    style.backgroundSize = "cover";
    style.backgroundPosition = objectPosition;
  }

  return {
    src,
    ...(srcSet ? { srcSet, sizes: options.sizes ?? "100vw" } : {}),
    ...(typeof fallbackWidth === "number" && fallbackWidth > 0 ? { width: fallbackWidth } : {}),
    ...(typeof fallbackHeight === "number" && fallbackHeight > 0 ? { height: fallbackHeight } : {}),
    alt: options.alt ?? image.alt ?? "",
    style,
    ...(blurDataURL ? { blurDataURL } : {}),
  };
}
