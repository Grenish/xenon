import { error } from "@sveltejs/kit";
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "#lib/server/xenon.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params }) => {
  const post = await xenon.findBySlug({ collection: "posts", slug: params.slug });
  if (!post) error(404, "Post not found");

  return {
    title: post.title,
    bodyHtml: renderRichTextToHtml(post.body),
  };
};
