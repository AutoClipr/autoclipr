"use client";

/**
 * Decorative looping video (feature previews, mockups) that costs nothing
 * until it matters:
 *
 * - Shows its poster immediately; the video file is only requested once the
 *   element comes within `rootMargin` of the viewport.
 * - Plays only while actually on screen and the tab is visible; pauses
 *   otherwise. Far off screen it unloads again to free memory and decoders.
 * - Respects prefers-reduced-motion and Data Saver (poster only).
 * - On a load error it quietly stays on the poster.
 *
 * Pass `active={false}` to keep it on its poster (e.g. a dimmed carousel slide).
 */

import { useEffect, useRef, useState, type CSSProperties } from "react";

type LazyVideoProps = {
  src: string;
  poster?: string;
  className?: string;
  style?: CSSProperties;
  /** Start at this many seconds once loaded (for crops of one source). */
  offset?: number;
  /** false = never load or play; just show the poster. */
  active?: boolean;
  /** How early to start downloading before it scrolls into view. */
  rootMargin?: string;
};

const PLAY_THRESHOLD = 0.15;
/** Beyond this distance a loaded video is unloaded again. */
const UNLOAD_MARGIN = "1500px 0px";

function prefersStill(): boolean {
  if (typeof window === "undefined") return true;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!conn && (conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType ?? ""));
}

export function LazyVideo({ src, poster, className, style, offset, active = true, rootMargin = "300px 0px" }: LazyVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [still, setStill] = useState(true);

  useEffect(() => {
    setStill(prefersStill());
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const onChange = () => setStill(prefersStill());
    mq?.addEventListener?.("change", onChange);
    return () => mq?.removeEventListener?.("change", onChange);
  }, []);

  // Near the viewport → load; far away → unload. On screen → may play.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      setVisible(true);
      return;
    }
    const nearObs = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin });
    const farObs = new IntersectionObserver(([e]) => !e.isIntersecting && setNear(false), { rootMargin: UNLOAD_MARGIN });
    const visObs = new IntersectionObserver(([e]) => setVisible(e.isIntersecting && e.intersectionRatio >= PLAY_THRESHOLD), {
      threshold: [0, PLAY_THRESHOLD, 0.5],
    });
    nearObs.observe(el);
    farObs.observe(el);
    visObs.observe(el);
    return () => {
      nearObs.disconnect();
      farObs.disconnect();
      visObs.disconnect();
    };
  }, [rootMargin]);

  const load = active && near && !failed && !still;

  // Attach / detach the source without re-mounting the element (keeps layout stable).
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (load) {
      if (v.getAttribute("src") !== src) {
        v.src = src;
        v.load();
      }
    } else if (v.getAttribute("src")) {
      v.pause();
      v.removeAttribute("src");
      v.load(); // releases the buffered media; the poster shows again
    }
  }, [load, src]);

  // Play only while on screen and the tab is visible.
  useEffect(() => {
    const v = ref.current;
    if (!v || !load) return;
    const sync = () => {
      if (visible && document.visibilityState === "visible") {
        v.play().catch(() => {
          /* autoplay blocked: the poster stays */
        });
      } else {
        v.pause();
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [load, visible]);

  // Optional start offset for crops of the same source.
  useEffect(() => {
    const v = ref.current;
    if (!v || !load || !offset) return;
    const seek = () => {
      v.currentTime = offset;
    };
    if (v.readyState >= 1) seek();
    else v.addEventListener("loadedmetadata", seek, { once: true });
    return () => v.removeEventListener("loadedmetadata", seek);
  }, [load, offset]);

  return (
    <video
      ref={ref}
      poster={poster}
      muted
      loop
      playsInline
      preload="none"
      aria-hidden
      tabIndex={-1}
      disablePictureInPicture
      onError={() => {
        if (ref.current?.getAttribute("src")) setFailed(true);
      }}
      className={className}
      style={style}
    />
  );
}

/** Poster path for a clip: same name, .webp. */
export const posterFor = (src: string) => src.replace(/\.mp4$/, ".webp");
