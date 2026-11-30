"use client";

import { LazyVideo, posterFor } from "@/components/ui/lazy-video";

type MockupVideoProps = {
  /** Path to a muted 9:16 loop under /public, e.g. "/assets/mockups/youtube.mp4". */
  src: string;
  /** Tailwind classes for the placeholder shown behind the poster/video. */
  placeholderClassName?: string;
  className?: string;
};

/**
 * Looping muted clip used as the "screen" of a phone mockup.
 *
 * Self-hosted rather than a YouTube embed: the embedded player re-frames
 * vertical videos inside its own 16:9 box, which cropped the clips
 * unpredictably and showed YouTube's chrome at small sizes. A plain <video>
 * with object-fit: cover gives exact control over the framing.
 *
 * Loading, playback and unloading are handled by LazyVideo (poster first,
 * video only near the viewport, plays only while visible). If the file fails,
 * the poster and gradient placeholder stay, so the section degrades cleanly.
 */
export function MockupVideo({
  src,
  placeholderClassName = "bg-gradient-to-b from-zinc-800 to-zinc-950",
  className = "",
}: MockupVideoProps) {
  return (
    <div className={`absolute inset-0 overflow-hidden ${className}`}>
      <div className={`absolute inset-0 ${placeholderClassName}`} />
      <LazyVideo
        src={src}
        poster={posterFor(src)}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      />
    </div>
  );
}
