/**
 * Thin `next/image` loader and prop helper built on `xenon-cms`'s core image helpers (#25).
 * Pure ESM (no server-only imports): safe in both Server Components, `"use client"` components,
 * and `next.config.ts` `images.loaderFile` via `xenon-cms/next/image` (also re-exported from `xenon-cms/next`).
 */
import {
  formatObjectPosition,
  type ImageFit,
  type ImageFormat,
  type ImageLoader,
  type XenonImageSource,
} from "../core/image";

/** Matches `next/image`'s `ImageLoaderProps` without requiring a runtime import of `next/image`. */
export interface NextImageLoaderProps {
  src: string;
  width: number;
  quality?: number;
}

export type NextImageLoader = (props: NextImageLoaderProps) => string;

export interface NextImageLoaderOptions {
  /**
   * CDN transform loader (e.g. `cloudflareImageLoader()`, `imgixImageLoader({ domain })`, `vercelImageLoader()`,
   * or a custom `ImageLoader`). When omitted, the loader returns `src` unchanged.
   */
  loader?: ImageLoader;
  /** Optional normalized horizontal focal point (`0`–`1`) forwarded to the CDN loader. */
  focalX?: number | null;
  /** Optional normalized vertical focal point (`0`–`1`) forwarded to the CDN loader. */
  focalY?: number | null;
  /** Optional output format hint forwarded to the CDN loader. */
  format?: ImageFormat;
  /** Optional fit mode forwarded to the CDN loader. */
  fit?: ImageFit;
}

/**
 * Wraps a Xenon `ImageLoader` (preset or custom) into a `next/image`-compatible `loader` function.
 * Without a CDN `loader`, returns `src` untouched.
 */
export function createNextImageLoader(options: NextImageLoaderOptions = {}): NextImageLoader {
  const { loader, focalX, focalY, format, fit } = options;
  return ({ src, width, quality }) => {
    if (!loader) return src;
    return loader({
      src,
      width,
      ...(quality !== undefined ? { quality } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(fit !== undefined ? { fit } : {}),
      ...(focalX != null ? { focalX } : {}),
      ...(focalY != null ? { focalY } : {}),
    });
  };
}

export interface GetNextImagePropsOptions extends Omit<NextImageLoaderOptions, "focalX" | "focalY"> {
  /** Override `alt` text (defaults to `image.alt ?? ""`). */
  alt?: string;
  /** Forwarded to `<Image sizes={...} />`. */
  sizes?: string;
  /** When `true`, omits `width`/`height` so callers can pass `fill` on `<Image />`. */
  fill?: boolean;
  /** Placeholder mode. Defaults to `"blur"` when `image.blurDataURL` is present, otherwise omitted. */
  placeholder?: "blur" | "empty";
  /** Override focal point X (`0`–`1`). Defaults to `image.focalX`. */
  focalX?: number | null;
  /** Override focal point Y (`0`–`1`). Defaults to `image.focalY`. */
  focalY?: number | null;
}

export interface NextImageProps {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  fill?: true;
  sizes?: string;
  loader?: NextImageLoader;
  placeholder?: "blur" | "empty";
  blurDataURL?: string;
  style: { objectPosition: string };
}

/**
 * Builds props ready to spread directly onto `next/image`'s `<Image {...getNextImageProps(media, ...)} />`.
 * Automatically wires `blurDataURL` + `placeholder="blur"`, CSS `objectPosition` from `focalX`/`focalY`,
 * and an optional CDN `loader` (omitted when no `loader` is given).
 */
export function getNextImageProps(
  image: XenonImageSource,
  options: GetNextImagePropsOptions = {},
): NextImageProps {
  const focalX = options.focalX !== undefined ? options.focalX : image.focalX;
  const focalY = options.focalY !== undefined ? options.focalY : image.focalY;
  const blurDataURL = typeof image.blurDataURL === "string" && image.blurDataURL ? image.blurDataURL : undefined;
  const useBlur = options.placeholder === "empty" ? false : Boolean(blurDataURL);

  return {
    src: image.url,
    alt: options.alt ?? image.alt ?? "",
    ...(options.fill
      ? { fill: true as const }
      : {
          ...(typeof image.width === "number" && image.width > 0 ? { width: image.width } : {}),
          ...(typeof image.height === "number" && image.height > 0 ? { height: image.height } : {}),
        }),
    ...(options.sizes ? { sizes: options.sizes } : {}),
    ...(options.loader
      ? {
          loader: createNextImageLoader({
            loader: options.loader,
            focalX,
            focalY,
            format: options.format,
            fit: options.fit,
          }),
        }
      : {}),
    ...(useBlur ? { placeholder: "blur" as const, blurDataURL } : options.placeholder ? { placeholder: options.placeholder } : {}),
    style: { objectPosition: formatObjectPosition(focalX, focalY) },
  };
}
