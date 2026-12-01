"use client";

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertCircle, Download, ExternalLink, Flame, Loader2, Play, Send, X } from "lucide-react";
import { toast } from "sonner";
import type { Clip } from "@/lib/api";
import { downloadFile, sanitizeFilename } from "@/lib/download";
import {
  PLATFORM_LABEL,
  clipDuration,
  clipFeatures,
  clipResolution,
  clipScore,
  formatSeconds,
  scoreLabel,
} from "@/components/dashboard/clip-card";

/** SRT/VTT → plain text. */
function subtitlesToText(srt: string): string {
  return srt
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes("-->") && !/^WEBVTT/.test(l))
    .map((l) => l.replace(/<[^>]+>/g, "").trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

type Props = {
  clip: Clip | null;
  onClose: () => void;
  onPublish: (clip: Clip) => void;
  onPreview: (clipId: string) => void;
};

export function ClipDetailsDrawer({ clip, onClose, onPublish, onPreview }: Props) {
  const [transcript, setTranscript] = useState<{ status: "idle" | "loading" | "ok" | "none"; text: string }>({ status: "idle", text: "" });
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!clip?.subtitle_url) {
      setTranscript({ status: "none", text: "" });
      return;
    }
    const ctrl = new AbortController();
    setTranscript({ status: "loading", text: "" });
    fetch(clip.subtitle_url, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => {
        const text = subtitlesToText(t);
        setTranscript(text ? { status: "ok", text } : { status: "none", text: "" });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setTranscript({ status: "none", text: "" });
      });
    return () => ctrl.abort();
  }, [clip?.subtitle_url]);

  async function download() {
    if (!clip?.download_url) return;
    setDownloading(true);
    try {
      await downloadFile(clip.download_url, `${sanitizeFilename(clip.title)}.mp4`);
    } catch {
      toast.error("Download failed. Please try again.");
    } finally {
      setDownloading(false);
    }
  }

  const ready = clip?.status === "completed";
  const canPlay = ready && !!clip?.download_url;
  const score = clip ? clipScore(clip) : null;
  const resolution = clip ? clipResolution(clip) : "";
  const features = clip ? clipFeatures(clip) : [];

  return (
    <Dialog.Root open={!!clip} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[440px] flex-col border-l border-[#253247] bg-[#0B1220] shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-right"
          aria-describedby={undefined}
        >
          {clip && (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-[#253247] p-4">
                <div className="min-w-0">
                  <Dialog.Title className="line-clamp-2 text-base font-semibold text-[#F4F7FB]">{clip.title}</Dialog.Title>
                  {clip.video_title && <p className="mt-0.5 truncate text-xs text-[#94A3B8]">From {clip.video_title}</p>}
                </div>
                <Dialog.Close className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F4F7FB]" aria-label="Close">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto p-4">
                <div className="mx-auto aspect-[9/16] w-full max-w-[240px] overflow-hidden rounded-xl border border-[#253247] bg-black">
                  {canPlay ? (
                    <video
                      key={clip.id}
                      src={clip.download_url!}
                      poster={clip.thumbnail_url ?? undefined}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-full w-full object-contain"
                    />
                  ) : clip.thumbnail_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={clip.thumbnail_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-[#64748B]">
                      {clip.status === "failed" ? "This clip failed to render" : "Still processing"}
                    </div>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <Fact label="Duration" value={formatSeconds(clipDuration(clip))} />
                  <Fact
                    label="Viral score"
                    value={score != null ? (
                      <span className="inline-flex items-center gap-1"><Flame className="h-3 w-3 text-[#54D045]" />{score} · {scoreLabel(score)}</span>
                    ) : "Not scored"}
                  />
                  <Fact label="Created" value={new Date(clip.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} />
                  <Fact label="Resolution" value={resolution || "—"} />
                  <Fact label="Captions" value={clip.subtitle_url || clip.caption_style ? `On${clip.caption_language ? ` · ${clip.caption_language.toUpperCase()}` : ""}` : "None"} />
                  <Fact label="Status" value={<span className="capitalize">{clip.status === "completed" ? "Ready" : clip.status}</span>} />
                </dl>

                {features.length > 0 && (
                  <Section title="Applied features">
                    <div className="flex flex-wrap gap-1.5">
                      {features.map((f) => (
                        <span key={f} className="rounded border border-[#253247] bg-[#151F2F] px-2 py-0.5 text-[11px] text-[#94A3B8]">{f}</span>
                      ))}
                    </div>
                  </Section>
                )}

                <Section title="Transcript">
                  {transcript.status === "loading" ? (
                    <div className="space-y-1.5">
                      <div className="h-3 w-full animate-pulse rounded bg-[#151F2F]" />
                      <div className="h-3 w-4/5 animate-pulse rounded bg-[#151F2F]" />
                    </div>
                  ) : transcript.status === "ok" ? (
                    <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[#94A3B8]">{transcript.text}</p>
                  ) : (
                    <p className="text-xs text-[#64748B]">No transcript for this clip.</p>
                  )}
                </Section>

                <Section title="Publishing history">
                  {clip.publications?.length ? (
                    <ul className="space-y-1.5">
                      {clip.publications.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#253247] bg-[#101A29] px-3 py-2 text-xs">
                          <span className="font-medium text-[#F4F7FB]">{PLATFORM_LABEL[p.platform] ?? p.platform}</span>
                          {p.status === "posted" ? (
                            <span className="inline-flex items-center gap-1 text-[#a6ec9c]">
                              Published{p.posted_at ? ` · ${new Date(p.posted_at).toLocaleDateString()}` : ""}
                              {p.platform_post_url && (
                                <a href={p.platform_post_url} target="_blank" rel="noopener noreferrer" aria-label="Open post" className="hover:text-white">
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </span>
                          ) : p.status === "failed" ? (
                            <span className="inline-flex items-center gap-1 text-[#F87171]" title={p.error_message ?? undefined}>
                              <AlertCircle className="h-3 w-3" /> Failed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#FBBF24]"><Loader2 className="h-3 w-3 animate-spin" /> Publishing</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-[#64748B]">Not published yet.</p>
                  )}
                </Section>
              </div>

              <div className="flex items-center gap-2 border-t border-[#253247] p-4">
                {ready && (
                  <button
                    type="button"
                    onClick={() => onPublish(clip)}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#54D045] text-sm font-semibold text-[#050914] hover:bg-[#62dc53]"
                  >
                    <Send className="h-4 w-4" /> Publish
                  </button>
                )}
                {canPlay && (
                  <>
                    <button
                      type="button"
                      onClick={() => onPreview(clip.id)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253247] px-3 text-sm text-[#F4F7FB] hover:bg-white/[0.05]"
                    >
                      <Play className="h-4 w-4" /> Preview
                    </button>
                    <button
                      type="button"
                      onClick={download}
                      disabled={downloading}
                      aria-label="Download"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#253247] text-[#F4F7FB] hover:bg-white/[0.05] disabled:opacity-50"
                    >
                      {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-[#253247] bg-[#101A29] px-3 py-2">
      <dt className="text-[10px] uppercase tracking-wide text-[#64748B]">{label}</dt>
      <dd className="mt-0.5 font-medium text-[#F4F7FB]">{value}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">{title}</h3>
      {children}
    </section>
  );
}
