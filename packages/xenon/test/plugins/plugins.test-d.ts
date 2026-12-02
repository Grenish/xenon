/** Plugin additions show up in types (#27). */
import { defineCollection, defineConfig, text } from "../../src/index";
import type { InferCollectionType } from "../../src/index";
import { redirects, search, seo } from "../../src/plugins";
import type { XenonInstance } from "../../src/server/types";

const posts = defineCollection({ slug: "posts", url: (doc) => `/blog/${doc.slug}`, fields: { title: text({ required: true }) } });
const pages = defineCollection({ slug: "pages", fields: { title: text({ required: true }) } });
const media = defineCollection({ slug: "media", upload: true, fields: { alt: text() } });

const config = defineConfig({
  collections: [posts, pages, media],
  plugins: [seo({ collections: ["posts"], uploads: "media" }), redirects({ collections: ["posts"] }), search({ collections: ["posts"] })],
});

type Cs = (typeof config)["collections"];
type Post = InferCollectionType<Cs[0]>;
type Page = InferCollectionType<Cs[1]>;
declare const post: Post;
declare const page: Page;

// seo on posts (with the image field, since uploads is set), not on pages.
export const seoTitle: string | null | undefined = post.seo.title;
export const seoImage: string | null | undefined = post.seo.image;
export const noIndex: boolean = post.seo.noIndex;
export const title: string = post.title;
// @ts-expect-error pages have no seo group
export const pageSeo = page.seo;

// The plugin collections are part of the config, so the typed Local API knows them.
declare const xenon: XenonInstance<typeof config>;
export async function lookups() {
  const { docs } = await xenon.find({ collection: "redirects" });
  const from: string = docs[0]!.from;
  const statusCode: "301" | "302" | "307" | "308" = docs[0]!.statusCode;
  const hits = await xenon.find({ collection: "search" });
  const docId: string = hits.docs[0]!.docId;
  // @ts-expect-error not a collection
  await xenon.find({ collection: "nope" });
  return { from, statusCode, docId };
}

// Without plugins nothing changes.
const plain = defineConfig({ collections: [posts] });
declare const plainPost: InferCollectionType<(typeof plain)["collections"][0]>;
// @ts-expect-error no plugins, no seo
export const none = plainPost.seo;
