import { notFound } from "next/navigation";
import { renderRichTextToHtml } from "xenon-cms/html";
import { getXenon } from "xenon-cms/next";
import config from "@/xenon.config";

export const dynamic = "force-dynamic";

export default async function PostPage(props: { params: Promise<{ slug: string }> }) {
  const { slug } = await props.params;
  const post = await getXenon(config).findBySlug({ collection: "posts", slug });
  if (!post) notFound();
  const bodyHtml = renderRichTextToHtml(post.body);
  return (
    <article>
      <h1>{post.title}</h1>
      <div dangerouslySetInnerHTML={{ __html: bodyHtml }} />
    </article>
  );
}
