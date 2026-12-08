import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BlogArticle } from "@/components/blog/blog-article";
import { BlogPostJsonLd } from "@/components/seo/json-ld";
import { BLOG_POSTS, getBlogPost } from "@/lib/blog-posts";
import { pageMetadata, SITE_NAME, SITE_URL } from "@/lib/seo";

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return BLOG_POSTS.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) return {};

  const meta = pageMetadata({
    title: post.seoTitle ?? post.title,
    description: post.description,
    path: `/blog/${post.slug}`,
    keywords: post.keywords,
  });

  return {
    ...meta,
    openGraph: {
      ...meta.openGraph,
      type: "article",
      publishedTime: post.publishedAt,
      ...(post.updatedAt ? { modifiedTime: post.updatedAt } : {}),
      authors: [post.author ?? SITE_NAME],
      ...(post.image ? { images: [{ url: post.image.src, width: 1200, height: 630, alt: post.image.alt }] } : {}),
      tags: post.keywords,
      ...(post.category ? { section: post.category } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: `${post.seoTitle ?? post.title} | ${SITE_NAME}`,
      description: post.description,
      ...(post.image ? { images: [post.image.src] } : {}),
    },
  };
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) notFound();

  return (
    <>
      <BlogPostJsonLd post={post} url={`${SITE_URL}/blog/${post.slug}`} />
      <BlogArticle post={post} />
    </>
  );
}
