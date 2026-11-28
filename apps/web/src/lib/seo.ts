import type { Metadata } from "next";
import { KEYWORD_GROUPS } from "./seo-keywords";

export const SITE_NAME = "AutoClipr";
export const SITE_TAGLINE = "AI Video Clipping Platform";

export const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://autoclipr.com";

/** Official profiles, used for Organization `sameAs` structured data. */
export const SOCIAL_PROFILES = [
  "https://x.com/AutocliprX",
  "https://www.instagram.com/autoclipr_official/",
  "https://www.youtube.com/@AutoCliprOfficial",
  "https://www.facebook.com/profile.php?id=61596766149481",
  "https://www.linkedin.com/in/autoclipr-ai/",
  "https://www.reddit.com/user/AutocliprOfficial/",
];

export const OG_IMAGE_PATH = "/opengraph-image";
export const OG_IMAGE_ALT = `${SITE_NAME} — Turn long videos into viral shorts with AI`;

export const DEFAULT_DESCRIPTION =
  "Turn long YouTube videos and podcasts into viral TikTok, Reels, and Shorts with AI. Auto captions, smart hooks, 9:16 reframing, and scheduled publishing for creators.";

const BASE_KEYWORDS = [
  // Core product
  "AutoClipr",
  "clips",
  "AI clips",
  "AI clip maker",
  "AI clip generator",
  "AI video clipping",
  "clipping tool",
  "AI clipping tool",
  "video clipping tool",
  "AI shorts",
  "AI shorts generator",
  "AI shorts maker",
  "AI editing clips",
  "AI editing tool",
  "AI video editor",
  "AI video editing tool",
  "automatic video editing",
  "long video to short clips",
  "video repurposing",
  // Platforms
  "YouTube to shorts",
  "YouTube Shorts",
  "YouTube Shorts maker",
  "TikTok clips",
  "TikTok clip maker",
  "Instagram Reels",
  "Reels maker",
  "podcast clips",
  "viral video clips",
  "viral clips generator",
  // Features
  "AI captions",
  "auto captions",
  "auto subtitles for shorts",
  "9:16 video converter",
  "vertical video maker",
  "schedule YouTube Shorts",
  "content creator tools",
  "auto clip generator",
  // Brand spellings and alternatives people search for
  "AutoClippr",
  "Autoclipr.ai",
  "Autoclips",
  "AutoClip.ai",
  "Autoclipper",
  "Autoclipper.ai",
  "AIBase",
  "OpusClip",
  "Vizard",
  "vizard.ai",
  "Choppity",
  "Wayin",
  "Vmaker AI",
  "Kling AI",
  "OpenArt",
  "OpenArt AI",
  "ImagineArt",
  "ElevenLabs",
  "vidIQ",
  "Picsart",
  "Free AI",
];

/** Base list plus the grouped extras, without case-insensitive duplicates. */
export const DEFAULT_KEYWORDS: string[] = [...BASE_KEYWORDS, ...Object.values(KEYWORD_GROUPS).flat()].filter(
  (k, i, all) => all.findIndex((x) => x.toLowerCase() === k.toLowerCase()) === i,
);

type PageSeoOptions = {
  title: string;
  description?: string;
  path?: string;
  keywords?: string[];
  noIndex?: boolean;
};

export function pageMetadata({
  title,
  description = DEFAULT_DESCRIPTION,
  path = "",
  keywords = DEFAULT_KEYWORDS,
  noIndex = false,
}: PageSeoOptions): Metadata {
  const url = `${SITE_URL}${path}`;

  return {
    title,
    description,
    keywords,
    alternates: { canonical: url },
    robots: noIndex
      ? { index: false, follow: false }
      : { index: true, follow: true, googleBot: { index: true, follow: true } },
    openGraph: {
      type: "website",
      locale: "en_US",
      url,
      siteName: SITE_NAME,
      title: `${title} | ${SITE_NAME}`,
      description,
      images: [
        {
          url: OG_IMAGE_PATH,
          width: 1200,
          height: 630,
          alt: OG_IMAGE_ALT,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} | ${SITE_NAME}`,
      description,
      images: [OG_IMAGE_PATH],
    },
  };
}

export const rootMetadata: Metadata = {
  title: {
    default: `${SITE_NAME} — ${SITE_TAGLINE}`,
    template: `%s | ${SITE_NAME}`,
  },
  description: DEFAULT_DESCRIPTION,
  keywords: DEFAULT_KEYWORDS,
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  authors: [{ name: SITE_NAME, url: SITE_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  formatDetection: { email: false, address: false, telephone: false },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: SITE_URL,
    siteName: SITE_NAME,
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: DEFAULT_DESCRIPTION,
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 630,
        alt: OG_IMAGE_ALT,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: DEFAULT_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large" },
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icons/favicon-32.png", type: "image/png", sizes: "32x32" },
      { url: "/icons/favicon-48.png", type: "image/png", sizes: "48x48" },
      { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" },
    ],
    // iOS home-screen / saved-site tile. Full-bleed square; iOS rounds the corners.
    apple: [{ url: "/icons/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
    shortcut: ["/favicon.ico"],
  },
  verification: {
    other: {
      "facebook-domain-verification": "6xbn0hqee5ziqkmrqsyg99xwq2ksrm",
    },
  },
};

export const PRIVATE_ROBOTS: Metadata["robots"] = {
  index: false,
  follow: false,
  googleBot: { index: false, follow: false },
};

import { BLOG_POSTS } from "./blog-posts";
import { LANDING_PAGES } from "./landing-pages";
import { TOP_CREATOR_SLUGS } from "./top-creators";

/** Public marketing routes included in sitemap.xml */
export const SITEMAP_ROUTES = [
  { path: "/",                              changeFrequency: "weekly"  as const, priority: 1    },
  { path: "/pricing",                       changeFrequency: "monthly" as const, priority: 0.85 },
  { path: "/credits",                       changeFrequency: "monthly" as const, priority: 0.7  },
  { path: "/tools",                         changeFrequency: "weekly"  as const, priority: 0.9  },
  { path: "/tools/format-converter",        changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/video-slicer",            changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/aspect-ratio-converter",  changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/audio-extractor",         changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/audio-to-text",           changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/caption-generator",       changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/caption-templates",       changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/video-compressor",        changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/thumbnail-extractor",     changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/tools/video-metadata",          changeFrequency: "monthly" as const, priority: 0.75 },
  { path: "/tools/gif-generator",           changeFrequency: "monthly" as const, priority: 0.8  },
  { path: "/blog",                          changeFrequency: "weekly"  as const, priority: 0.85 },
  { path: "/affiliate",                     changeFrequency: "monthly" as const, priority: 0.75 },
  { path: "/changelog",                     changeFrequency: "weekly"  as const, priority: 0.65 },
  { path: "/success-stories",               changeFrequency: "monthly" as const, priority: 0.7  },
  { path: "/top-creators",                  changeFrequency: "weekly"  as const, priority: 0.7  },
  { path: "/faq",                           changeFrequency: "monthly" as const, priority: 0.65 },
  { path: "/coaching",                      changeFrequency: "monthly" as const, priority: 0.7  },
  { path: "/contact",                       changeFrequency: "monthly" as const, priority: 0.5  },
  { path: "/feedback",                      changeFrequency: "monthly" as const, priority: 0.5  },
  { path: "/privacy",                       changeFrequency: "yearly"  as const, priority: 0.4  },
  { path: "/terms",                         changeFrequency: "yearly"  as const, priority: 0.4  },
  { path: "/refund-policy",                 changeFrequency: "yearly"  as const, priority: 0.4  },
  ...LANDING_PAGES.map((p) => ({
    path: `/${p.slug}`,
    changeFrequency: "monthly" as const,
    priority: 0.75,
  })),
  ...BLOG_POSTS.map((p) => ({
    path: `/blog/${p.slug}`,
    changeFrequency: "monthly" as const,
    priority: 0.7,
    lastModified: p.updatedAt ?? p.publishedAt,
  })),
  ...TOP_CREATOR_SLUGS.map((slug) => ({
    path: `/top-creators/${slug}`,
    changeFrequency: "daily" as const,
    priority: 0.6,
  })),
];
