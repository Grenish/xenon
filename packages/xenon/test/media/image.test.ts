import { describe, expect, it } from "bun:test";
import {
  buildImageUrl,
  buildSrcSet,
  cloudflareImageLoader,
  DEFAULT_IMAGE_WIDTHS,
  formatObjectPosition,
  getImageProps,
  imgixImageLoader,
  vercelImageLoader,
  type ImageLoader,
  type XenonImageSource,
} from "../../src";
import { createNextImageLoader, getNextImageProps } from "../../src/next/image";

const SAMPLE_IMAGE: XenonImageSource = {
  url: "/api/xenon/_files/media/2026/12/hero.jpg",
  width: 1600,
  height: 900,
  alt: "Mountain sunrise",
  focalX: 0.25,
  focalY: 0.75,
  blurDataURL: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
  mimeType: "image/jpeg",
};

describe("responsive image helpers (#25)", () => {
  it("returns original URL and no fake srcset when no CDN loader is configured", () => {
    expect(buildImageUrl(SAMPLE_IMAGE)).toBe(SAMPLE_IMAGE.url);
    expect(buildImageUrl(SAMPLE_IMAGE, { width: 400 })).toBe(SAMPLE_IMAGE.url);
    expect(buildSrcSet(SAMPLE_IMAGE)).toBeUndefined();

    const props = getImageProps(SAMPLE_IMAGE, { sizes: "50vw", placeholder: "blur" });
    expect(props.src).toBe(SAMPLE_IMAGE.url);
    expect(props.srcSet).toBeUndefined();
    expect(props.sizes).toBeUndefined();
    expect(props.width).toBe(1600);
    expect(props.height).toBe(900);
    expect(props.alt).toBe("Mountain sunrise");
    expect(props.style.objectPosition).toBe("25% 75%");
    expect(props.style.backgroundImage).toBe(`url("${SAMPLE_IMAGE.blurDataURL}")`);
    expect(props.blurDataURL).toBe(SAMPLE_IMAGE.blurDataURL!);
  });

  it("formats object-position cleanly with clamping and center defaults", () => {
    expect(formatObjectPosition()).toBe("50% 50%");
    expect(formatObjectPosition(null, null)).toBe("50% 50%");
    expect(formatObjectPosition(0.333, 0.667)).toBe("33.3% 66.7%");
    expect(formatObjectPosition(-0.5, 2)).toBe("0% 100%");
  });

  it("maps Cloudflare Images URLs including focal point gravity", () => {
    const loader = cloudflareImageLoader({ baseURL: "https://site.example/", quality: 80 });
    const url = buildImageUrl(SAMPLE_IMAGE, { loader, width: 800, height: 600 });
    expect(url).toBe(
      "https://site.example/cdn-cgi/image/width=800,height=600,quality=80,format=auto,fit=cover,gravity=0.25x0.75/api/xenon/_files/media/2026/12/hero.jpg",
    );

    const noFocal = buildImageUrl(
      { url: "https://cdn.example.com/photo.png", width: 1000 },
      { loader: cloudflareImageLoader({ format: "webp" }), width: 500 },
    );
    expect(noFocal).toBe("/cdn-cgi/image/width=500,format=webp/https://cdn.example.com/photo.png");
  });

  it("maps imgix URLs including domain rewrite and focal point crop params", () => {
    const loader = imgixImageLoader({ domain: "my-blog.imgix.net", quality: 85 });
    const url = buildImageUrl(SAMPLE_IMAGE, { loader, width: 800, height: 800 });
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://my-blog.imgix.net");
    expect(parsed.pathname).toBe("/api/xenon/_files/media/2026/12/hero.jpg");
    expect(parsed.searchParams.get("w")).toBe("800");
    expect(parsed.searchParams.get("h")).toBe("800");
    expect(parsed.searchParams.get("q")).toBe("85");
    expect(parsed.searchParams.get("auto")).toBe("format,compress");
    expect(parsed.searchParams.get("fit")).toBe("crop");
    expect(parsed.searchParams.get("crop")).toBe("focalpoint");
    expect(parsed.searchParams.get("fp-x")).toBe("0.25");
    expect(parsed.searchParams.get("fp-y")).toBe("0.75");

    // Without domain rewrite, preserves relative path and explicit format
    const rel = buildImageUrl(
      { url: "/images/a.png" },
      { loader: imgixImageLoader(), width: 400, format: "avif", fit: "contain" },
    );
    expect(rel).toBe("/images/a.png?w=400&fm=avif&fit=clip");
  });

  it("maps Vercel /_next/image URLs and keeps focal point on CSS objectPosition", () => {
    const loader = vercelImageLoader({ baseURL: "https://app.example.com", quality: 70 });
    const props = getImageProps(SAMPLE_IMAGE, { loader, widths: [640, 1280], sizes: "100vw" });
    expect(props.src).toBe(
      `https://app.example.com/_next/image?url=${encodeURIComponent(SAMPLE_IMAGE.url)}&w=1280&q=70`,
    );
    expect(props.srcSet).toBe(
      [
        `https://app.example.com/_next/image?url=${encodeURIComponent(SAMPLE_IMAGE.url)}&w=640&q=70 640w`,
        `https://app.example.com/_next/image?url=${encodeURIComponent(SAMPLE_IMAGE.url)}&w=1280&q=70 1280w`,
      ].join(", "),
    );
    expect(props.sizes).toBe("100vw");
    expect(props.style.objectPosition).toBe("25% 75%");
  });

  it("supports custom loaders, clamps srcset to intrinsic width, and computes aspectRatio heights", () => {
    const custom: ImageLoader = ({ src, width, height, focalX, focalY }) =>
      `https://img.custom.dev?s=${encodeURIComponent(src)}&w=${width}${height ? `&h=${height}` : ""}&fx=${focalX ?? ""}&fy=${focalY ?? ""}`;

    // Intrinsic width 1000 caps DEFAULT_IMAGE_WIDTHS to [320, 640, 768, 1000] (no upscaling to 1024/1280/1536/1920)
    const srcSet = buildSrcSet(
      { ...SAMPLE_IMAGE, width: 1000 },
      { loader: custom, aspectRatio: 2 },
    );
    expect(srcSet).toBeDefined();
    const entries = srcSet!.split(", ");
    expect(entries.map((e) => e.split(" ")[1])).toEqual(["320w", "640w", "768w", "1000w"]);
    expect(entries[0]).toContain("&w=320&h=160&fx=0.25&fy=0.75");
    expect(entries[3]).toContain("&w=1000&h=500&fx=0.25&fy=0.75");
    expect(DEFAULT_IMAGE_WIDTHS.length).toBeGreaterThan(4);
  });

  it("creates thin next/image loaders and spreadable NextImageProps", () => {
    // Passthrough when no CDN loader supplied
    const passthrough = createNextImageLoader();
    expect(passthrough({ src: "/photo.jpg", width: 800, quality: 80 })).toBe("/photo.jpg");

    // With Cloudflare loader + focal point
    const cfNext = createNextImageLoader({ loader: cloudflareImageLoader(), focalX: 0.8, focalY: 0.2 });
    expect(cfNext({ src: "/photo.jpg", width: 640, quality: 75 })).toBe(
      "/cdn-cgi/image/width=640,quality=75,format=auto,fit=cover,gravity=0.8x0.2/photo.jpg",
    );

    // getNextImageProps wires blurDataURL, focal objectPosition, and CDN loader
    const nextProps = getNextImageProps(SAMPLE_IMAGE, {
      loader: imgixImageLoader({ domain: "demo.imgix.net" }),
      sizes: "(max-width: 768px) 100vw, 800px",
    });
    expect(nextProps.src).toBe(SAMPLE_IMAGE.url);
    expect(nextProps.width).toBe(1600);
    expect(nextProps.height).toBe(900);
    expect(nextProps.alt).toBe("Mountain sunrise");
    expect(nextProps.placeholder).toBe("blur");
    expect(nextProps.blurDataURL).toBe(SAMPLE_IMAGE.blurDataURL!);
    expect(nextProps.style.objectPosition).toBe("25% 75%");
    expect(nextProps.loader?.({ src: nextProps.src, width: 640, quality: 80 })).toContain("fp-x=0.25&fp-y=0.75");

    // Without CDN loader, loader prop is omitted; fill omits width/height
    const fillProps = getNextImageProps(SAMPLE_IMAGE, { fill: true, placeholder: "empty" });
    expect(fillProps.loader).toBeUndefined();
    expect(fillProps.fill).toBe(true);
    expect(fillProps.width).toBeUndefined();
    expect(fillProps.height).toBeUndefined();
    expect(fillProps.placeholder).toBe("empty");
    expect(fillProps.blurDataURL).toBeUndefined();
  });
});
