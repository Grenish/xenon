import { createError, defineEventHandler, getRouterParam } from "h3";
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "../../utils/xenon";

export default defineEventHandler(async (event) => {
  const slug = getRouterParam(event, "slug")!;
  const post = await xenon.findBySlug({ collection: "posts", slug });
  if (!post) throw createError({ statusCode: 404, statusMessage: "Post not found" });

  return {
    title: post.title,
    bodyHtml: renderRichTextToHtml(post.body),
  };
});
