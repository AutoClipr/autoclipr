"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ClipboardPaste, Clock, Link2, Radio, RefreshCw, X } from "lucide-react";
import { apiFetch, type DetectedVideo } from "@/lib/api";
import { formatDuration, timeAgo } from "@/components/channels/channel-hub";
import { getAccessToken } from "@/lib/auth-token";
import { PROVIDER_BY_LABEL, PROVIDER_LABEL, type UrlProvider } from "@/lib/feature-config";
import { cn } from "@/lib/utils";
import {
  ClipSettingsPanel,
  SourceLayoutBar,
  PANEL,
  ProcessingCard,
  PublishTargets,
  StepHeader,
  SummaryPanel,
  VideoThumb,
  useClipOptions,
  PlanLimitHint,
  useCredits,
} from "./create-shared";

/** YouTube video id from watch, youtu.be, shorts, embed and live links. */
function youtubeId(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.replace(/^www\.|^m\./, "");
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (host === "youtube.com" || host === "music.youtube.com") {
      if (u.searchParams.get("v")) return u.searchParams.get("v");
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([\w-]{6,})/);
      return m?.[2] ?? null;
    }
  } catch {
    // not a URL yet
  }
  return null;
}

function sourceLabel(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.replace(/^www\./, "");
    if (/youtube\.com|youtu\.be/.test(host)) return "YouTube";
    if (host.includes("vimeo.com")) return "Vimeo";
    if (host.includes("loom.com")) return "Loom";
    if (host.includes("drive.google.com")) return "Google Drive";
    if (/\.mp4($|\?)/i.test(raw)) return "Direct MP4";
    return host;
  } catch {
    return null;
  }
}

/** `providers`: admin switches per URL source (Admin → Feature Management); the API enforces the same. */
export function CreateFromUrl({ providers }: { providers?: Record<UrlProvider, boolean> }) {
  const opts = useClipOptions();
  const { credits, costPerClip, tier, maxVideoSeconds } = useCredits();
  const inputRef = useRef<HTMLInputElement>(null);

  const [url, setUrl] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<{ videoId: string; title: string } | null>(null);

  // A video picked on the Channels page (?detected=<id>): attached automatically, no URL to paste.
  const [detected, setDetected] = useState<DetectedVideo | null>(null);
  const [detectedLoading, setDetectedLoading] = useState(false);

  // Prefill from ?url= (the landing page's "Get free clips" box sends people here).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("url");
    if (fromQuery) setUrl(fromQuery);
    const detectedId = params.get("detected");
    if (!detectedId) return;
    let cancelled = false;
    setDetectedLoading(true);
    (async () => {
      const token = await getAccessToken();
      if (!token) return setDetectedLoading(false);
      const res = await apiFetch<DetectedVideo>(`/api/v1/channels/videos/${encodeURIComponent(detectedId)}`, { token });
      if (cancelled) return;
      setDetectedLoading(false);
      if (res.success && res.data) {
        setDetected(res.data);
        setUrl(res.data.video_url);
      } else {
        setError("We couldn't load that detected video. Paste its link instead.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Same limit the worker enforces (it refunds after downloading); catch it before charging.
  const tooLong = !!(detected?.duration_seconds && tier && detected.duration_seconds > maxVideoSeconds);

  function changeSource() {
    setDetected(null);
    setUrl("");
    setError(null);
    const u = new URL(window.location.href);
    u.searchParams.delete("detected");
    window.history.replaceState(null, "", u.toString());
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  const trimmed = url.trim();
  const ytId = youtubeId(url);
  const thumbnail = detected?.thumbnail_url ?? (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : null);
  const source = trimmed ? sourceLabel(url) : null;
  const providerKey = source ? PROVIDER_BY_LABEL[source] : undefined;
  const providerOff = !!(providerKey && providers && !providers[providerKey]);
  const validUrl = !!source && !providerOff;
  const invalid = trimmed.length > 0 && !source;
  const enabledLabels = (Object.keys(PROVIDER_LABEL) as UrlProvider[])
    .filter((p) => !providers || providers[p])
    .map((p) => PROVIDER_LABEL[p]);

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setUrl(text.trim());
    } catch {
      inputRef.current?.focus();
    }
  }

  async function handleCreate() {
    if (!validUrl || creating || tooLong) return;
    setCreating(true);
    setError(null);
    const token = await getAccessToken();
    if (!token) {
      setCreating(false);
      return setError("Please sign in again.");
    }
    const res = await apiFetch<{ video_id: string; title: string }>("/api/v1/videos/import-url", {
      method: "POST",
      token,
      body: JSON.stringify({
        url: trimmed,
        ...(detected ? { detected_video_id: detected.id, ...(detected.title ? { title: detected.title } : {}) } : {}),
        ...opts.payload(),
        auto_publish: true,
      }),
    });
    setCreating(false);
    if (!res.success || !res.data) return setError(res.error?.message ?? "Could not start the import.");
    setStarted({ videoId: res.data.video_id, title: res.data.title });
  }

  if (started) {
    return (
      <ProcessingCard
        videoId={started.videoId}
        title={started.title}
        thumbnail={thumbnail}
        // Length isn't known until the download finishes; the live ETA takes over then.
        estimateSeconds={null}
        onReset={() => {
          setStarted(null);
          if (detected) changeSource();
          setUrl("");
          setError(null);
        }}
      />
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px] lg:items-start">
      <div className="min-w-0 space-y-5">
        {/* Step 1: link + preview */}
        <section className={cn(PANEL, "p-5 sm:p-6")}>
          <StepHeader
            step="01"
            title="Video source"
            description={detected ? "Detected on your connected YouTube channel." : "Paste a link to a public video."}
          />
          <div className="-mt-2 mb-4"><PlanLimitHint tier={tier} /></div>
          <div className="grid gap-5 sm:grid-cols-[240px_1fr]">
            <VideoThumb src={thumbnail} loading={detectedLoading} className="aspect-video">
              {!thumbnail && (
                <span className="absolute inset-x-0 bottom-3 text-center text-xs text-[#64748B]">
                  {source ? `${source} link` : "Preview appears here"}
                </span>
              )}
              {thumbnail && source && (
                <span className="absolute bottom-2 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                  {source}
                </span>
              )}
              {detected?.max_quality && (
                <span className="absolute left-2 top-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
                  {detected.max_quality}
                </span>
              )}
              {detected?.duration_seconds ? (
                <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white backdrop-blur-sm">
                  {formatDuration(detected.duration_seconds)}
                </span>
              ) : null}
            </VideoThumb>

            {detectedLoading ? (
              <div className="space-y-2.5">
                <div className="h-5 w-3/4 animate-pulse rounded bg-[#131D2B]" />
                <div className="h-4 w-1/2 animate-pulse rounded bg-[#131D2B]" />
              </div>
            ) : detected ? (
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 rounded-md border border-[#54D045]/30 bg-[#54D045]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#8fe383]">
                  <Radio className="h-3 w-3" /> From your channels
                </span>
                <p className="mt-2 line-clamp-2 text-base font-semibold text-[#F8FAFC]">{detected.title ?? "Untitled video"}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#94A3B8]">
                  {detected.channel_thumbnail_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={detected.channel_thumbnail_url} alt="" referrerPolicy="no-referrer" className="h-5 w-5 rounded-full object-cover" />
                  )}
                  <span className="font-medium text-[#cbd5e1]">{detected.channel_name ?? "YouTube"}</span>
                  <span className="text-[#3b4a60]">•</span>
                  <span>Uploaded {timeAgo(detected.published_at)}</span>
                  {formatDuration(detected.duration_seconds) && (
                    <>
                      <span className="text-[#3b4a60]">•</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" /> {formatDuration(detected.duration_seconds)}
                      </span>
                    </>
                  )}
                </div>
                {tooLong && (
                  <div role="alert" className="mt-3 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2.5 text-xs text-[#fca5a5]">
                    This video is {formatDuration(detected.duration_seconds)} long. Your plan supports source videos up to{" "}
                    {Math.round(maxVideoSeconds / 60)} min.{" "}
                    <Link href="/pricing" className="font-semibold text-[#54D045] hover:underline">
                      Upgrade your plan
                    </Link>{" "}
                    or pick a shorter video.
                  </div>
                )}
                {detected.status === "processing" && (
                  <p className="mt-2 text-xs text-[#93c5fd]">Clips are already being generated for this video.</p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={changeSource}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-xs font-medium text-[#cbd5e1] hover:border-[#35445a] hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Change source
                  </button>
                </div>
                <div className="mt-4"><SourceLayoutBar opts={opts} tier={tier} thumbnail={thumbnail} /></div>
              </div>
            ) : (
            <div className="min-w-0">
              <label htmlFor="video-url" className="text-sm font-medium text-[#F8FAFC]">
                Video URL
              </label>
              <div
                className={cn(
                  "mt-2 flex items-center gap-2.5 rounded-xl border bg-[#0A111B] pl-4 pr-2 transition-colors focus-within:border-[#54D045]/60",
                  invalid ? "border-[#EF4444]/50" : "border-[#253244]",
                )}
              >
                <Link2 className="h-5 w-5 shrink-0 text-[#64748B]" />
                <input
                  ref={inputRef}
                  id="video-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://youtube.com/watch?v=…"
                  aria-invalid={invalid}
                  aria-describedby="video-url-help"
                  className="h-14 min-w-0 flex-1 border-0 bg-transparent text-[15px] text-[#F8FAFC] shadow-none outline-none ring-0 placeholder:text-[#64748B] focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
                />
                {url ? (
                  <button
                    type="button"
                    onClick={() => setUrl("")}
                    aria-label="Clear link"
                    className="rounded-md p-1.5 text-[#64748B] hover:bg-white/[0.06] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={pasteFromClipboard}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-sm font-medium text-[#cbd5e1] hover:bg-white/[0.04] hover:text-white"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" /> Paste
                  </button>
                )}
              </div>
              <p id="video-url-help" className={cn("mt-2 text-xs", invalid || providerOff ? "text-[#fca5a5]" : "text-[#64748B]")}>
                {invalid
                  ? "That doesn't look like a valid link. It should start with https://"
                  : providerOff
                    ? `${source} links are currently disabled. Supported now: ${enabledLabels.join(" · ") || "none"}.`
                  : validUrl
                    ? `${source} link detected. Title and length are read when the import starts.`
                    : `Supported: ${enabledLabels.join(" · ")}`}
              </p>
              <div className="mt-4"><SourceLayoutBar opts={opts} tier={tier} thumbnail={thumbnail} /></div>
            </div>
            )}
          </div>
        </section>

        <ClipSettingsPanel opts={opts} media={{ image: thumbnail }}>
          <PublishTargets opts={opts} />
        </ClipSettingsPanel>
      </div>

      <SummaryPanel
        opts={opts}
        videoSeconds={detected?.duration_seconds ?? null}
        videoLengthLabel={detected?.duration_seconds ? formatDuration(detected.duration_seconds) ?? "–" : source ? "Detected on import" : "–"}
        credits={credits}
        costPerClip={costPerClip}
        error={error}
        buttonLabel={creating ? "Starting…" : tooLong ? "Video too long for your plan" : validUrl ? "Generate Viral Clips" : "Paste a link to start"}
        busy={creating}
        disabled={!validUrl || detected?.status === "processing" || tooLong}
        onCreate={handleCreate}
      />
    </div>
  );
}
