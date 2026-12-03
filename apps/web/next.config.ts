import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [
      {
        // Required for ffmpeg.wasm SharedArrayBuffer on all routes
        // (chunks served from /_next/static/ also need these headers)
        source: "/(.*)",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          // credentialless allows cross-origin assets (images/fonts) without
          // requiring them to set CORP headers — safer than require-corp globally
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
          // Load any http:// image or media over https instead. Some stored
          // thumbnail/avatar URLs are http, which made pages "Not Secure".
          { key: "Content-Security-Policy", value: "upgrade-insecure-requests" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // Billing page was renamed; keep old links (emails, bookmarks) working.
      { source: "/billing", destination: "/subscription", permanent: true },
      // Blog post slug was refreshed for 2026; keep old links and rankings.
      { source: "/blog/youtube-to-tiktok-guide-2025", destination: "/blog/youtube-to-tiktok-guide-2026", permanent: true },
    ];
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.supabase.co" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "yt3.ggpht.com" },
      { protocol: "https", hostname: "yt3.googleusercontent.com" },
      { protocol: "https", hostname: "i.ytimg.com" },
    ],
  },
};

export default nextConfig;
