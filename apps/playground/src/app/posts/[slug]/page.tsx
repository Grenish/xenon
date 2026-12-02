import Link from "next/link";
import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { seoMetadata } from "xenon-cms/plugins";
import { RichText } from "xenon-cms/react";
import { getMediaUrl, getPost, getPublishedPosts, getRedirect } from "@/lib-content";

/** SEO title, description and social image from the post's `seo` group (seo() plugin). */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const post = await getPost(decodeSlug((await params).slug));
  if (!post) return {};
  const image = await getMediaUrl(post.seo.image);
  return seoMetadata(post, { siteName: "Xenon Playground", titleTemplate: "%s · Xenon Playground", fallbackTitle: post.title, fallbackDescription: post.excerpt, image: image?.url });
}

/**
 * Prerender every published post so the whole page is served from the cache. Posts published later
 * render on first request and are cached from then on; Xenon expires the tags when they change.
 */
export async function generateStaticParams() {
  const slugs = (await getPublishedPosts()).flatMap((post) => (post.slug ? [{ slug: post.slug }] : []));
  // With cacheComponents, at least one param is required; an unknown slug just renders the 404.
  return slugs.length ? slugs : [{ slug: "__none__" }];
}

export default function PostPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-2xl px-6 py-20 text-[var(--muted)]">Loading…</main>}>
      <Post params={params} />
    </Suspense>
  );
}

function decodeSlug(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function Post({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = await getPost(decodeSlug(slug));
  if (!post) {
    // An old address? The redirects plugin's table may know where it went.
    const hit = await getRedirect(`/posts/${slug}`);
    if (hit) (hit.permanent ? permanentRedirect : redirect)(hit.destination);
    notFound();
  }
  const cover = await getMediaUrl(post.cover);

  return (
    <main className="mx-auto max-w-2xl px-6 py-20">
      <Link href="/" className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] hover:underline">← All posts</Link>
      <p className="mt-10 font-mono text-xs uppercase tracking-wider text-[var(--muted)]">
        {[post.category?.title, post.readingTime ? `${post.readingTime} min read` : null].filter(Boolean).join(" · ")}
      </p>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight" style={post.accent ? { color: post.accent } : undefined}>{post.title}</h1>
      {post.excerpt && <p className="mt-4 text-lg text-[var(--muted)]">{post.excerpt}</p>}
      {post.tags?.length ? <ul aria-label="Tags" className="mt-4 flex flex-wrap gap-x-3 text-sm text-[var(--muted)]">
        {post.tags.map((tag) => <li key={tag.id}>{tag.title}</li>)}
      </ul> : null}
      {cover && (
        // biome-ignore lint/performance/noImgElement: playground demo
        <img src={cover.url} alt={cover.alt} width={cover.width ?? undefined} height={cover.height ?? undefined} className="mt-10 w-full rounded-lg" />
      )}
      <RichText
        value={post.body}
        blocks={{
          callout: ({ data }) => (
            <aside className={`rounded-lg border p-4 ${data.tone === "warning" ? "border-amber-400/50 bg-amber-400/10" : data.tone === "success" ? "border-emerald-400/50 bg-emerald-400/10" : "border-sky-400/50 bg-sky-400/10"}`}>
              <p className="font-semibold">{String(data.title ?? "")}</p>
              {typeof data.body === "string" && data.body ? <p className="mt-1 text-[var(--muted)]">{data.body}</p> : null}
            </aside>
          ),
          cta: ({ data }) => (
            <p>
              <a href={String(data.href)} className="inline-block rounded-md bg-[var(--fg,#111)] px-4 py-2 text-sm font-medium text-[var(--bg,#fff)] no-underline">{String(data.label)}</a>
            </p>
          ),
        }}
        className="prose-playground mt-10 space-y-4 leading-7 [&_a]:underline [&_h2]:mt-8 [&_h2]:text-2xl [&_h2]:font-semibold [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:px-3 [&_td]:py-1.5 [&_th]:border [&_th]:bg-black/5 [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_td_p]:m-0 [&_th_p]:m-0"
      />
    </main>
  );
}
