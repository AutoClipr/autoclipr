"use client";

import { memo, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  Flame,
  Info,
  Loader2,
  MoreHorizontal,
  Play,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { Clip } from "@/lib/api";
import { downloadFile, sanitizeFilename } from "@/lib/download";
import { LogoIcon } from "@/components/ui/logo-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type ClipCardProps = {
  clip: Clip;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (clipId: string, selected: boolean) => void;
  onDelete?: (clipId: string) => void | Promise<void>;
  /** Highest-scoring clip in the list. */
  topPick?: boolean;
  /** Open the shared player for this clip. */
  onOpen?: (clipId: string) => void;
  /** Open the shared publish dialog for this clip. */
  onPost?: (clip: Clip) => void;
  /** Open the details drawer for this clip. */
  onDetails?: (clip: Clip) => void;
  layout?: "grid" | "list";
};

export const PLATFORM_LABEL: Record<string, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
};

export function clipDuration(clip: Clip): number {
  return clip.duration_seconds ?? Math.max(0, Math.round((clip.end_time_ms - clip.start_time_ms) / 1000));
}

export function clipScore(clip: Clip): number | null {
  return clip.viral_score ?? (clip.ai_score != null ? Math.round(clip.ai_score * 100) : null);
}

export function formatSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const s = Math.round(total % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "1080p" / "720_p" → "1080p"; "hd" → "HD". Empty when unknown. */
export function clipResolution(clip: Clip): string {
  const q = clip.export_quality?.replace(/_/g, "").trim();
  if (!q) return "";
  return /^\d+p$/i.test(q) ? q.toLowerCase() : q.toUpperCase();
}

/** Only features this clip actually has. */
export function clipFeatures(clip: Clip): string[] {
  const out: string[] = [];
  if (clip.subtitle_url || clip.caption_style) out.push("Captions");
  if (clip.aspect_ratio) out.push(clip.aspect_ratio);
  return out;
}

/** Viral score bands (the score itself comes from the pipeline, unchanged). */
export function scoreLabel(score: number): string {
  if (score >= 90) return "Excellent";
  if (score >= 75) return "Good";
  if (score >= 50) return "Average";
  return "Low";
}

/** High = green, medium = neutral, low = muted. */
export function scoreTone(score: number) {
  if (score >= 75) return "border-[#54D045]/45 bg-[#54D045]/15 text-[#a6ec9c]";
  if (score >= 50) return "border-white/20 bg-black/55 text-[#F4F7FB]";
  return "border-white/10 bg-black/55 text-[#94A3B8]";
}

const HOVER_DELAY_MS = 350;

/** Hover previews only where there's a real pointer and motion is welcome. */
function canHoverPreview(): boolean {
  if (typeof window === "undefined") return false;
  return !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function ClipCardInner({
  clip,
  selectable = false,
  selected = false,
  onSelectChange,
  onDelete,
  topPick = false,
  onOpen,
  onPost,
  onDetails,
  layout = "grid",
}: ClipCardProps) {
  const [thumbError, setThumbError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [inView, setInView] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const list = layout === "list";

  const durationSec = clipDuration(clip);
  const viralScore = clipScore(clip);
  const ready = clip.status === "completed";
  const failed = clip.status === "failed";
  const canPlay = ready && !!clip.download_url;
  const resolution = clipResolution(clip);
  const features = clipFeatures(clip);
  const hasThumb = !!clip.thumbnail_url && !thumbError;

  const postedPubs = clip.publications?.filter((p) => p.status === "posted") ?? [];
  const failedPubs = clip.publications?.filter((p) => p.status === "failed") ?? [];
  const pendingPubs = clip.publications?.filter((p) => p.status === "pending" || p.status === "processing") ?? [];

  // Track visibility: the poster-frame fallback only loads near the viewport,
  // and a hover preview stops when the card scrolls away.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: "200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView) setPreviewing(false);
  }, [inView]);

  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);

  function startPreview() {
    if (!canPlay || !canHoverPreview()) return;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setPreviewing(true), HOVER_DELAY_MS);
  }

  function stopPreview() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setPreviewing(false);
  }

  async function handleDownload() {
    if (!clip.download_url) return;
    setDownloading(true);
    try {
      await downloadFile(clip.download_url, `${sanitizeFilename(clip.title)}.mp4`);
    } catch {
      toast.error("Download failed. Please try again.");
    } finally {
      setDownloading(false);
    }
  }

  async function handleDelete() {
    if (!onDelete) return;
    setDeleting(true);
    try {
      await onDelete(clip.id);
    } finally {
      setDeleting(false);
    }
  }

  // Clicking the card opens the preview; controls inside it handle their own clicks.
  function onCardClick(e: MouseEvent<HTMLElement>) {
    if ((e.target as HTMLElement).closest("button, a, input, label, [role='menuitem']")) return;
    if (canPlay) onOpen?.(clip.id);
    else onDetails?.(clip);
  }

  function onCardKey(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (canPlay) onOpen?.(clip.id);
      else onDetails?.(clip);
    } else if (e.key === " " && selectable) {
      e.preventDefault();
      onSelectChange?.(clip.id, !selected);
    }
  }

  return (
    <article
      ref={rootRef}
      tabIndex={0}
      aria-label={clip.title}
      onClick={onCardClick}
      onKeyDown={onCardKey}
      onMouseEnter={startPreview}
      onMouseLeave={stopPreview}
      className={cn(
        "group/card relative flex cursor-pointer overflow-hidden rounded-xl border bg-[#101A29] outline-none transition-[transform,border-color,box-shadow] duration-200",
        list ? "flex-row" : "flex-col",
        selected
          ? "border-[#54D045] shadow-[0_0_0_1px_rgba(84,208,69,0.4)]"
          : "border-[#253247] hover:border-[#54D045]/40",
        "hover:-translate-y-0.5 hover:shadow-[0_18px_40px_-24px_rgba(0,0,0,0.9)] focus-visible:ring-2 focus-visible:ring-[#54D045]/60",
      )}
    >
      {/* Preview */}
      <div className={cn("relative aspect-[9/16] shrink-0 overflow-hidden bg-[#0B1220]", list ? "w-24 sm:w-32" : "w-full max-[479px]:aspect-[4/5]")}>
        {hasThumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={clip.thumbnail_url!}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setThumbError(true)}
          />
        ) : canPlay && inView ? (
          // No thumbnail: a single poster frame from the clip itself (metadata only, not the whole file).
          <video
            src={`${clip.download_url}#t=1`}
            preload="metadata"
            muted
            playsInline
            aria-hidden
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-[#151F2F] to-[#0B1220]">
            <LogoIcon size={32} className="opacity-40" />
            {!ready && !failed && <span className="text-[11px] text-[#64748B]">Processing…</span>}
          </div>
        )}

        {previewing && clip.download_url && (
          <video
            src={clip.download_url}
            muted
            playsInline
            autoPlay
            loop
            preload="auto"
            aria-hidden
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}

        {/* Legibility gradients */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/55 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/70 to-transparent" />

        {canPlay && !previewing && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex h-11 w-11 scale-90 items-center justify-center rounded-full bg-black/55 opacity-0 backdrop-blur-sm transition-all duration-200 group-hover/card:scale-100 group-hover/card:opacity-100">
              <Play className="h-5 w-5 translate-x-0.5 fill-white text-white" />
            </span>
          </span>
        )}

        {!ready && !failed && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30">
            <Loader2 className="h-5 w-5 animate-spin text-white/70" />
          </div>
        )}

        {/* Top-left: status */}
        <span className="absolute left-2 top-2 z-10 flex flex-col items-start gap-1">
          {topPick && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[#FBBF24] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#050914]">
              <Flame className="h-3 w-3" /> Top pick
            </span>
          )}
          {failed && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[#F87171] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#050914]">
              <AlertCircle className="h-3 w-3" /> Failed
            </span>
          )}
          {!ready && !failed && (
            <span className="rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/80 backdrop-blur-sm">
              {clip.status}
            </span>
          )}
        </span>

        {/* Top-right: select */}
        {selectable && (
          <label className="absolute right-2 top-2 z-10 cursor-pointer" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              className="peer sr-only"
              checked={selected}
              onChange={(e) => onSelectChange?.(clip.id, e.target.checked)}
              aria-label={`Select ${clip.title}`}
            />
            <span
              className={cn(
                "flex h-6 w-6 items-center justify-center rounded-md border transition-all duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[#54D045]/60",
                selected
                  ? "border-[#54D045] bg-[#54D045] text-[#050914]"
                  : "border-white/50 bg-black/40 text-transparent opacity-0 backdrop-blur-sm hover:border-white group-hover/card:opacity-100 group-focus-visible/card:opacity-100 [@media(hover:none)]:opacity-100",
              )}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            </span>
          </label>
        )}

        {/* Bottom: duration · resolution, score */}
        <div className="pointer-events-none absolute inset-x-2 bottom-2 z-10 flex items-center justify-between gap-2">
          {/* List thumbnails are too narrow for both badges; the duration is in the text beside it. */}
          <span className={cn("rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-sm", list && "max-sm:hidden")}>
            {formatSeconds(durationSec)}
            {resolution && !list ? <span className="text-white/60"> · {resolution}</span> : null}
          </span>
          {viralScore != null && (
            <span
              className={cn("inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold backdrop-blur-sm", list && "max-sm:mx-auto", scoreTone(viralScore))}
              title={`Viral score ${viralScore}/100 · ${scoreLabel(viralScore)}`}
            >
              <Flame className="h-3 w-3" />
              {viralScore}
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
        <div className="min-w-0">
          <h3 className="line-clamp-2 text-sm font-medium leading-snug text-[#F4F7FB]" title={clip.title}>
            {clip.title}
          </h3>
          {clip.video_title && (
            <p className="mt-0.5 truncate text-xs text-[#94A3B8]" title={clip.video_title}>
              From {clip.video_title}
            </p>
          )}
          <p className="mt-0.5 text-xs text-[#64748B]">
            {shortDate(clip.created_at)} · {formatSeconds(durationSec)}
            {resolution ? ` · ${resolution}` : ""}
          </p>
        </div>

        {features.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {features.map((f) => (
              <span key={f} className="rounded border border-[#253247] bg-[#151F2F] px-1.5 py-0.5 text-[10px] font-medium text-[#94A3B8]">
                {f}
              </span>
            ))}
          </div>
        )}

        {(postedPubs.length > 0 || pendingPubs.length > 0 || failedPubs.length > 0) && (
          <div className="flex flex-wrap gap-1">
            {postedPubs.map((pub) => (
              <a
                key={`p-${pub.platform}`}
                href={pub.platform_post_url ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-[#54D045]/30 bg-[#54D045]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#a6ec9c] hover:bg-[#54D045]/20"
              >
                {PLATFORM_LABEL[pub.platform] ?? pub.platform}
                {pub.platform_post_url && <ExternalLink className="h-2.5 w-2.5" />}
              </a>
            ))}
            {pendingPubs.map((pub) => (
              <span key={`q-${pub.platform}`} className="inline-flex items-center gap-1 rounded border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#FBBF24]">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                {PLATFORM_LABEL[pub.platform] ?? pub.platform}
              </span>
            ))}
            {failedPubs.map((pub) => (
              <span
                key={`f-${pub.platform}`}
                title={pub.error_message ?? "Failed"}
                className="inline-flex items-center gap-1 rounded border border-[#F87171]/30 bg-[#F87171]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#F87171]"
              >
                <AlertCircle className="h-2.5 w-2.5" />
                {PLATFORM_LABEL[pub.platform] ?? pub.platform} failed
              </span>
            ))}
          </div>
        )}

        <div className="mt-auto flex items-center gap-1.5 pt-0.5">
          {ready && onPost && (
            <button
              type="button"
              onClick={() => onPost(clip)}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#54D045] text-xs font-semibold text-[#050914] transition-colors hover:bg-[#62dc53] group-hover/card:shadow-[0_0_20px_-6px_rgba(84,208,69,0.7)]"
            >
              <Send className="h-3.5 w-3.5" /> Publish
            </button>
          )}
          {canPlay && (
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download"
              title="Download"
              className={cn(
                "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#253247] text-[#94A3B8] transition-colors hover:bg-white/[0.05] hover:text-[#F4F7FB] disabled:opacity-50",
                !onPost && "ml-auto",
              )}
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            </button>
          )}
          {(onDetails || onDelete) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="More actions"
                  title="More actions"
                  disabled={deleting}
                  className={cn(
                    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#253247] text-[#94A3B8] transition-colors hover:bg-white/[0.05] hover:text-[#F4F7FB] disabled:opacity-50",
                    !ready && "ml-auto",
                  )}
                >
                  {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {canPlay && onOpen && (
                  <DropdownMenuItem onSelect={() => onOpen(clip.id)}>
                    <Play className="mr-2 h-4 w-4" /> Preview
                  </DropdownMenuItem>
                )}
                {onDetails && (
                  <DropdownMenuItem onSelect={() => onDetails(clip)}>
                    <Info className="mr-2 h-4 w-4" /> View details
                  </DropdownMenuItem>
                )}
                {canPlay && (
                  <DropdownMenuItem onSelect={() => void handleDownload()}>
                    <Download className="mr-2 h-4 w-4" /> Download
                  </DropdownMenuItem>
                )}
                {onDelete && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void handleDelete()} className="text-[#F87171] focus:bg-[#F87171]/10 focus:text-[#F87171]">
                      <Trash2 className="mr-2 h-4 w-4" /> Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </article>
  );
}

export const ClipCard = memo(ClipCardInner);

/** Placeholder with the card's exact proportions. */
export function ClipCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-xl border border-[#253247] bg-[#101A29]" aria-hidden>
      <div className="aspect-[9/16] animate-pulse max-[479px]:aspect-[4/5] bg-[#151F2F]" />
      <div className="space-y-2 p-3">
        <div className="h-3.5 w-4/5 animate-pulse rounded bg-[#151F2F]" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-[#151F2F]" />
        <div className="h-8 animate-pulse rounded-lg bg-[#151F2F]" />
      </div>
    </div>
  );
}
