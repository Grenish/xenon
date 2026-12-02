import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "../lib/xenon";

export async function loader({ params }: LoaderFunctionArgs) {
  const slug = params.slug;
  if (!slug) throw new Response("Not found", { status: 404 });
  const post = await xenon.xenon.findBySlug({ collection: "posts", slug });
  if (!post) throw new Response("Not found", { status: 404 });
  return {
    title: post.title,
    bodyHtml: renderRichTextToHtml(post.body),
  };
}

export default function PostPage() {
  const { title, bodyHtml } = useLoaderData<typeof loader>();
  return (
    <article>
      <h1>{title}</h1>
      <div dangerouslySetInnerHTML={{ __html: bodyHtml }} />
    </article>
  );
}
