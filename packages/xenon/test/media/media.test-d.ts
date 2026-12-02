import {
  buildImageUrl,
  buildSrcSet,
  cloudflareImageLoader,
  defineCollection,
  defineConfig,
  getImageProps,
  imgixImageLoader,
  type InferCollectionType,
  type InferCreateInput,
  type InferUpdateInput,
  text,
  UPLOAD_KEYS,
  vercelImageLoader,
} from "../../src";
import { createNextImageLoader, getNextImageProps } from "../../src/next";
import { createNextImageLoader as createClientNextImageLoader } from "../../src/next/image";
import { createXenon, type MediaReferencesResult } from "../../src/server";

const media = defineCollection({
  slug: "media",
  upload: true,
  fields: { alt: text({ required: true }) },
});

const posts = defineCollection({
  slug: "posts",
  fields: { title: text({ required: true }) },
});

type MediaDoc = InferCollectionType<typeof media>;
type MediaCreate = InferCreateInput<typeof media>;
type MediaUpdate = InferUpdateInput<typeof media>;
type PostCreate = InferCreateInput<typeof posts>;

// UploadData exposes focalX, focalY, blurDataURL
const doc: MediaDoc = {
  id: "1",
  slug: null,
  status: "published",
  createdAt: "",
  updatedAt: "",
  alt: "Hero",
  filename: "hero.jpg",
  mimeType: "image/jpeg",
  filesize: 1234,
  url: "/files/hero.jpg",
  width: 1200,
  height: 800,
  focalX: 0.3,
  focalY: 0.7,
  blurDataURL: "data:image/webp;base64,AAA=",
};

// Create & update accept focalX, focalY, blurDataURL on upload collections
const createInput: MediaCreate = { alt: "Hero", focalX: 0.5, focalY: 0.5, blurDataURL: null };
const updateInput: MediaUpdate = { focalX: 0.25, focalY: 0.75 };

// Non-upload collection create input must NOT accept blurDataURL
const _postCreate: PostCreate = {
  title: "Hello",
  // @ts-expect-error non-upload collections do not have blurDataURL
  blurDataURL: "data:image/png;base64,AAA=",
};

// Image helpers accept MediaDoc directly
const _url: string = buildImageUrl(doc, { loader: cloudflareImageLoader() });
const _srcSet: string | undefined = buildSrcSet(doc, { loader: imgixImageLoader({ domain: "x.imgix.net" }) });
const _props = getImageProps(doc, { loader: vercelImageLoader(), placeholder: "blur" });
const _nextLoader = createNextImageLoader({ loader: cloudflareImageLoader(), focalX: doc.focalX, focalY: doc.focalY });
const _clientLoader = createClientNextImageLoader({ loader: imgixImageLoader() });
const _nextProps = getNextImageProps(doc, { loader: cloudflareImageLoader() });

// Local API exposes mediaReferences
const config = defineConfig({ collections: [media, posts] });
const xenon = createXenon(config);
const _refs: Promise<MediaReferencesResult> = xenon.mediaReferences("media", "1");

const _keys: readonly string[] = UPLOAD_KEYS;
void [createInput, updateInput, _postCreate, _url, _srcSet, _props, _nextLoader, _clientLoader, _nextProps, _refs, _keys];
