import { createFileRoute } from "@tanstack/react-router";
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "../../lib/xenon";

export const Route = createFileRoute("/posts/$slug")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const post = await xenon.xenon.findBySlug({ collection: "posts", slug: params.slug });
        if (!post) return new Response("Not found", { status: 404 });
        const bodyHtml = renderRichTextToHtml(post.body);
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${post.title}</title></head><body><article><h1>${post.title}</h1>${bodyHtml}</article></body></html>`;
        return new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  },
});
