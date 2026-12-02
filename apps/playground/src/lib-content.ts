import { cacheLife, cacheTag } from "next/cache";
import { getXenon, xenonTags } from "xenon-cms/next";
import { findRedirect } from "xenon-cms/plugins";
import config from "@/xenon.config";

const termTitle = { select: { title: true } } as const;

/** Published posts via the Local API — cached, and invalidated automatically when editors publish. */
export async function getPublishedPosts() {
  "use cache";
  cacheTag(xenonTags.collection("posts"), xenonTags.collection("categories"));
  cacheLife("max");
  const { docs } = await getXenon(config).find({ collection: "posts", sort: "-createdAt", limit: 20, populate: { category: termTitle } });
  return docs;
}

export async function getPost(slug: string) {
  "use cache";
  cacheTag(xenonTags.collection("posts"), xenonTags.collection("categories"), xenonTags.collection("tags"));
  cacheLife("max");
  return getXenon(config).findBySlug({ collection: "posts", slug, populate: { category: termTitle, tags: termTitle } });
}

export async function getMediaUrl(id: string | null | undefined) {
  "use cache";
  cacheTag(xenonTags.collection("media"));
  cacheLife("max");
  if (!id) return null;
  const media = await getXenon(config).findById({ collection: "media", id });
  return media ? { url: media.url, alt: media.alt, width: media.width, height: media.height } : null;
}

/** A redirect for `path` from the redirects plugin's table (cached until a redirect changes). */
export async function getRedirect(path: string) {
  "use cache";
  cacheTag(xenonTags.collection("redirects"), xenonTags.collection("posts"));
  cacheLife("max");
  return findRedirect(getXenon(config), path);
}
