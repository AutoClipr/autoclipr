"use client";

/**
 * Schedule a post: Media → Accounts → Content → Schedule → Review.
 *
 * Content uses the same composer as the Publish popup (per-platform fields,
 * AI assistant, hashtags, live preview). Each platform's fields are saved on
 * its scheduled target, so YouTube and Instagram keep their own text.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  AlertCircle, ArrowLeft, ArrowRight, CalendarCheck, CalendarClock, Check, ChevronDown, Film, Loader2, Pencil, RotateCcw, Search, Send, Upload, X, Zap,
} from "lucide-react";
import { getAccessToken } from "@/lib/auth-token";
import { apiFetch, type Clip, type PlatformConnection } from "@/lib/api";
import { ConnectedAccountLogo, PLATFORM_GLYPHS, PlatformLogo } from "@/components/platform-logo";
import {
  CATALOG, Checklist, ContentStep, LIMITS, Row, emptyContent, problems, tagStr, type Content, type Pid,
} from "@/components/publishing/composer";
import { cn } from "@/lib/utils";
import { PLATFORM_FEATURE, useFeatures } from "@/lib/feature-config";
import {
  formatDateTime,
  timeZoneOptions,
  utcToZoned,
  viewerTimeZone,
  zonedToUtcIso,
  type ScheduledPost,
  type SchedulerPlatform,
} from "@/lib/scheduler";

const STEPS = ["Media", "Accounts", "Content", "Schedule", "Review"] as const;
const STEP_HEADINGS: [string, string][] = [
  ["Choose your video", "Pick a clip from your library or upload your own."],
  ["Where do you want to publish?", "Choose one or more connected accounts."],
  ["Customize your content", "Each platform keeps its own text. Copy between them when you want the same post."],
  ["When should it go out?", "Publish right away or pick a date and time."],
  ["Review your post", "Check each platform's final post before scheduling."],
];
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const ACCEPT = "video/mp4,video/quicktime,video/webm,video/x-m4v";
const PUBLISHABLE: Pid[] = ["youtube", "instagram", "facebook"];

type Media =
  | { kind: "clip"; clipId: string; title: string; thumbnail: string | null; duration: number | null; previewUrl?: string | null }
  | { kind: "upload"; path: string; name: string; duration: number | null; previewUrl: string };

type When = "now" | "later";

/** Small inline brand glyph in the platform's colour. */
export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  if (!PLATFORM_GLYPHS[platform]) return <Film className={className} />;
  const color = platform === "youtube" ? "fill-[#FF0033]" : platform === "instagram" ? "fill-[#E1306C]" : platform === "facebook" ? "fill-[#1877F2]" : "fill-white";
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("shrink-0", color, className)}>
      {PLATFORM_GLYPHS[platform]}
    </svg>
  );
}


const splitTags = (s: string | null | undefined) => (s ?? "").split(/[\s,]+/).map((t) => t.replace(/^#+/, "")).filter(Boolean);

/** Content of an existing post: per-target content when saved by this composer, else the shared fields. */
function contentFromPost(post: ScheduledPost): Content {
  const base = emptyContent(post.title ?? "");
  const tags = splitTags(post.hashtags);
  const out: Content = {
    youtube: { ...base.youtube, title: (post.title ?? "").slice(0, LIMITS.ytTitle), description: [post.caption, post.description].filter(Boolean).join("\n\n"), hashtags: tags },
    instagram: { ...base.instagram, caption: post.caption ?? "", hashtags: tags },
    facebook: { description: post.caption ?? "", hashtags: tags },
  };
  for (const t of post.scheduled_post_targets) {
    const own = (t.content as Partial<Content> | null | undefined)?.[t.platform as Pid];
    if (own) Object.assign(out[t.platform as Pid], own);
    else if (t.caption_override && t.platform === "instagram") out.instagram.caption = t.caption_override;
  }
  return out;
}

/** Reads duration and size of a local video before uploading it. */
function probeVideo(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
      URL.revokeObjectURL(url);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This file could not be read as a video."));
    };
    v.src = url;
  });
}


export function ScheduleComposer({
  open,
  onClose,
  onSaved,
  initialDate,
  startWithUpload,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** "YYYY-MM-DD" when opened from a calendar day. */
  initialDate?: string | null;
  startWithUpload?: boolean;
  editing?: ScheduledPost | null;
}) {
  // Feature Management: hide built platforms an admin switched off.
  const { on: featureOn } = useFeatures();
  const tz0 = viewerTimeZone();
  const [step, setStep] = useState(0);
  const [mediaTab, setMediaTab] = useState<"library" | "upload">("library");
  const [media, setMedia] = useState<Media | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [connections, setConnections] = useState<PlatformConnection[] | null>(null);
  const [selected, setSelected] = useState<SchedulerPlatform[]>([]);
  const [content, setContent] = useState<Content>(() => emptyContent(""));
  const [initialContent, setInitialContent] = useState<Content>(() => emptyContent(""));
  const [tab, setTab] = useState<Pid>("youtube");
  const [when, setWhen] = useState<When>("later");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("18:00");
  const [timeZone, setTimeZone] = useState(tz0);
  const [upload, setUpload] = useState<{ progress: number; error: string | null } | null>(null);
  const [saving, setSaving] = useState<"draft" | "scheduled" | null>(null);
  const [done, setDone] = useState<null | { status: "draft" | "scheduled" | "now"; at: string | null }>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [dragging, setDragging] = useState(false);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const closeRef = useRef<() => void>(() => {});
  const savingRef = useRef(false);

  // Reset whenever the composer opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setUpload(null);
    setSaving(null);
    setDone(null);
    setQuery("");
    setConfirmClose(false);
    setStep(0);
    if (editing) {
      const tz = editing.timezone || tz0;
      const at = editing.scheduled_at ? utcToZoned(editing.scheduled_at, tz) : null;
      setMediaTab(editing.clip_id ? "library" : "upload");
      setMedia(
        editing.clip_id
          ? { kind: "clip", clipId: editing.clip_id, title: editing.title ?? "Clip", thumbnail: editing.media_thumbnail_url, duration: editing.media_duration_seconds, previewUrl: editing.media_preview_url ?? null }
          : { kind: "upload", path: editing.media_storage_path, name: "Uploaded video", duration: editing.media_duration_seconds, previewUrl: editing.media_preview_url ?? "" },
      );
      const targets = editing.scheduled_post_targets.map((t) => t.platform);
      setSelected(targets);
      setTab((targets[0] as Pid) ?? "youtube");
      const c = contentFromPost(editing);
      setContent(c);
      setInitialContent(c);
      setTimeZone(tz);
      setWhen("later");
      setDate(at?.date ?? "");
      setTime(at?.time ?? "18:00");
    } else {
      setMediaTab(startWithUpload ? "upload" : "library");
      setMedia(null);
      setSelected([]);
      setContent(emptyContent(""));
      setInitialContent(emptyContent(""));
      setTimeZone(tz0);
      setWhen("later");
      setDate(initialDate ?? "");
      setTime("18:00");
    }
  }, [open, editing, initialDate, startWithUpload, tz0]);

  // Load clips and connected accounts once per open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      const token = await getAccessToken();
      if (!token) return;
      const [c, p] = await Promise.all([
        apiFetch<Clip[]>("/api/v1/clips?limit=60&status=ready", { token }),
        apiFetch<PlatformConnection[]>("/api/v1/platforms", { token }),
      ]);
      if (cancelled) return;
      setClips((c.data ?? []).filter((x) => x.status === "completed"));
      setConnections(p.data ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  // A new clip seeds the text (only while the user hasn't written anything).
  const mediaTitle = media ? (media.kind === "clip" ? media.title : media.name.replace(/\.[^.]+$/, "")) : "";
  const pristine = JSON.stringify(content) === JSON.stringify(initialContent);
  useEffect(() => {
    if (!media || editing || !pristine) return;
    const c = emptyContent(media.kind === "clip" ? media.title : "");
    setContent(c);
    setInitialContent(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media?.kind === "clip" ? media.clipId : media?.kind === "upload" ? media.path : null]);

  const conn = (p: string) => connections?.find((c) => c.platform === p);
  const isReady = (p: string) => {
    const c = conn(p);
    return !!c && c.auth_status === "authorized" && c.has_tokens !== false;
  };
  const compatible = PUBLISHABLE.filter(isReady);

  /** The selected media as a Clip, for the shared composer and preview. */
  const pseudoClip = useMemo<Clip>(() => {
    const full = media?.kind === "clip" ? clips?.find((c) => c.id === media.clipId) : undefined;
    return {
      id: media?.kind === "clip" ? media.clipId : "",
      video_id: full?.video_id ?? "",
      title: mediaTitle,
      status: "completed",
      start_time_ms: 0,
      end_time_ms: (media?.duration ?? 0) * 1000,
      duration_seconds: media?.duration ?? undefined,
      thumbnail_url: media?.kind === "clip" ? media.thumbnail ?? full?.thumbnail_url ?? null : null,
      download_url: full?.download_url ?? media?.previewUrl ?? null,
      aspect_ratio: full?.aspect_ratio ?? "9:16",
      created_at: full?.created_at ?? "",
    };
  }, [media, clips, mediaTitle]);

  async function handleFile(file: File) {
    setError(null);
    setLastFile(file);
    if (!file.type.startsWith("video/")) return setUpload({ progress: 0, error: "Choose a video file (MP4, MOV, WebM)." });
    if (file.size > MAX_UPLOAD_BYTES) return setUpload({ progress: 0, error: "That file is over 500 MB." });
    let meta: { duration: number; width: number; height: number };
    try {
      meta = await probeVideo(file);
    } catch (e) {
      return setUpload({ progress: 0, error: (e as Error).message });
    }
    if (meta.duration > 180) {
      return setUpload({ progress: 0, error: "Shorts and Reels must be 3 minutes or shorter." });
    }
    setUpload({ progress: 0, error: null });
    const token = await getAccessToken();
    if (!token) return;
    const init = await apiFetch<{ upload_url: string; media_storage_path: string }>("/api/v1/scheduled-posts/uploads", {
      method: "POST",
      token,
      body: JSON.stringify({ filename: file.name, mime_type: file.type, size: file.size }),
    });
    if (!init.success || !init.data) {
      return setUpload({ progress: 0, error: init.error?.message ?? "Could not start the upload." });
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.upload.onprogress = (ev) => ev.lengthComputable && setUpload({ progress: Math.round((ev.loaded / ev.total) * 100), error: null });
        xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error()));
        xhr.onerror = () => reject(new Error());
        xhr.open("PUT", init.data!.upload_url);
        xhr.setRequestHeader("Content-Type", file.type);
        xhr.send(file);
      });
    } catch {
      return setUpload({ progress: 0, error: "Upload failed. Check your connection and try again." });
    }
    setUpload(null);
    setMedia({
      kind: "upload",
      path: init.data.media_storage_path,
      name: file.name,
      duration: Math.round(meta.duration),
      previewUrl: URL.createObjectURL(file),
    });
    if (meta.width > meta.height) {
      setError("Heads up: this video is landscape. Shorts and Reels look best vertical (9:16).");
    }
  }


  const scheduledIso = when === "later" && date && time ? zonedToUtcIso(date, time, timeZone) : null;
  const filteredClips = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (clips ?? []).filter((c) => !q || c.title.toLowerCase().includes(q));
  }, [clips, query]);
  const minDate = utcToZoned(new Date().toISOString(), timeZone).date;
  const invalid = (selected as Pid[]).filter((p) => problems(p, content).length);

  function stepError(s: number): string | null {
    if (s === 0 && !media) return "Choose a clip or upload a video.";
    if (s === 1 && !selected.length) return "Pick at least one account.";
    if (s === 2 && invalid.length) return `Fix ${invalid.map((p) => CATALOG.find((c) => c.id === p)?.label).join(" and ")} before continuing.`;
    if (s === 3 && when === "later") {
      if (!scheduledIso) return "Pick a date and time.";
      if (new Date(scheduledIso).getTime() < Date.now() + 60_000) return "Pick a time at least a minute from now.";
    }
    return null;
  }

  function next() {
    const e = stepError(step);
    if (e) return setError(e);
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  function goTo(i: number) {
    if (saving) return;
    for (let s = 0; s < i; s++) if (stepError(s)) return;
    setError(null);
    setStep(i);
  }

  async function save(status: "draft" | "scheduled") {
    if (savingRef.current) return; // no double submits
    if (status === "scheduled") {
      for (let s = 0; s < 4; s++) {
        const e = stepError(s);
        if (e) {
          setStep(s);
          return setError(e);
        }
      }
    } else if (!media) {
      setStep(0);
      return setError("Choose a clip or upload a video.");
    }
    savingRef.current = true;
    setSaving(status);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Your session expired. Please sign in again.");
      const y = content.youtube;
      const i = content.instagram;
      const has = (p: Pid) => selected.includes(p);
      const now = status === "scheduled" && when === "now";
      const body = {
        ...(media!.kind === "clip" ? { clip_id: media!.clipId } : { media_storage_path: media!.path, media_duration_seconds: media!.duration ?? undefined }),
        // Shared fields stay filled for the calendar and older readers.
        title: (has("youtube") ? y.title.trim() : mediaTitle).slice(0, 100) || undefined,
        caption: (has("instagram") ? i.caption.trim() : has("facebook") ? content.facebook.description.trim() : y.description.trim()).slice(0, 2200),
        hashtags: (has("instagram") ? i.hashtags : has("facebook") ? content.facebook.hashtags : y.hashtags).join(" ").slice(0, 500) || undefined,
        targets: selected.map((platform) => ({
          platform,
          content: platform === "youtube"
            ? { youtube: { ...y, title: y.title.trim(), description: y.description.trim() } }
            : platform === "facebook"
              ? { facebook: { ...content.facebook, description: content.facebook.description.trim() } }
              : { instagram: { ...i, caption: i.caption.trim() } },
        })),
        ...(scheduledIso && !now ? { scheduled_at: scheduledIso } : {}),
        timezone: timeZone,
        status: now ? "draft" : status,
      };
      const res = await apiFetch<{ id: string }>(editing ? `/api/v1/scheduled-posts/${editing.id}` : "/api/v1/scheduled-posts", {
        method: editing ? "PATCH" : "POST",
        token,
        body: JSON.stringify(body),
      });
      if (!res.success || !res.data) throw new Error(res.error?.message ?? "Could not save the post.");
      if (now) {
        const pub = await apiFetch(`/api/v1/scheduled-posts/${res.data.id}/publish-now`, { method: "POST", token });
        if (!pub.success) throw new Error(pub.error?.message ?? "Saved as a draft, but publishing couldn't start. Open it from the calendar to retry.");
      }
      onSaved();
      setDone({ status: now ? "now" : status, at: now ? null : scheduledIso });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the post.");
    } finally {
      savingRef.current = false;
      setSaving(null);
    }
  }

  function resetForAnother() {
    setDone(null);
    setStep(0);
    setMedia(null);
    setSelected([]);
    setContent(emptyContent(""));
    setInitialContent(emptyContent(""));
    setWhen("later");
    setDate("");
  }

  const dirty = !done && (!!media || selected.length > 0 || !pristine);
  function requestClose() {
    if (saving) return;
    if (dirty && !confirmClose) return setConfirmClose(true);
    onClose();
  }
  closeRef.current = requestClose;

  if (!open) return null;

  const stepOk = !stepError(step);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[#080F1C]/85 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="composer-title"
    >
      <div className="relative flex w-full max-w-[1100px] flex-col border-[#253449] bg-[#0D1726] text-[#F8FAFC] shadow-[0_30px_90px_-20px_rgba(0,0,0,0.95)] max-sm:min-h-full sm:max-h-[94vh] sm:rounded-2xl sm:border">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-[#253449] px-4 py-3 sm:px-6 sm:py-4">
          {media && (
            <span className="relative h-14 w-9 shrink-0 overflow-hidden rounded-lg bg-black">
              {pseudoClip.thumbnail_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={pseudoClip.thumbnail_url} alt="" className="h-full w-full object-cover" />
              ) : (
                <Film className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-white/30" />
              )}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 id="composer-title" className="text-base font-semibold sm:text-lg">{editing ? "Edit scheduled post" : "Schedule a post"}</h2>
            <p className="truncate text-xs text-[#94A3B8]">
              {media ? (
                <>
                  <span className="text-[#CBD5E1]">{mediaTitle}</span>
                  {media.duration ? ` · ${Math.round(media.duration)}s` : ""}
                </>
              ) : (
                "Customize your content, choose your platforms, and publish at the perfect time."
              )}
            </p>
          </div>
          <button type="button" aria-label="Close" disabled={!!saving} onClick={requestClose}
            className="rounded-lg p-2 text-[#94A3B8] hover:bg-white/[0.06] hover:text-white disabled:opacity-40">
            <X className="h-4 w-4" />
          </button>
        </div>

        {!done && (
          <nav aria-label="Progress" className="border-b border-[#253449] px-4 py-3 sm:px-6">
            <ol className="flex items-center gap-1 sm:gap-2">
              {STEPS.map((label, i) => {
                const isDone = i < step;
                const active = i === step;
                return (
                  <li key={label} className="flex flex-1 items-center gap-1 sm:gap-2">
                    <button type="button" onClick={() => goTo(i)} disabled={!!saving}
                      className={cn("flex items-center gap-2 rounded-full py-1 pl-1 pr-2 text-xs font-medium transition-colors sm:pr-3",
                        active ? "bg-[#54D045]/10 text-[#8fe383]" : isDone ? "text-[#CBD5E1] hover:bg-white/[0.04]" : "text-[#64748B]")}
                      aria-current={active ? "step" : undefined}>
                      <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-[11px]",
                        active ? "bg-[#54D045] text-[#0B1120]" : isDone ? "bg-[#54D045]/20 text-[#8fe383]" : "bg-[#111C2B] text-[#64748B] ring-1 ring-[#253449]")}>
                        {isDone ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
                      </span>
                      <span className={cn(!active && "hidden md:inline")}>{label}</span>
                    </button>
                    {i < STEPS.length - 1 && <span className={cn("h-px flex-1", i < step ? "bg-[#54D045]/40" : "bg-[#253449]")} />}
                  </li>
                );
              })}
            </ol>
          </nav>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {done ? (
            <SuccessView done={done} timeZone={timeZone} media={pseudoClip} platforms={selected as Pid[]} conn={conn}
              onAnother={resetForAnother} onClose={onClose} />
          ) : step === 2 ? (
            <ContentStep clip={pseudoClip} selected={selected as Pid[]} tab={tab} setTab={setTab} content={content} setContent={setContent} initial={initialContent} conn={conn} />
          ) : (
          <div className="px-4 py-5 sm:px-6">
          <div className="mb-4">
            <h3 className="text-base font-semibold">{STEP_HEADINGS[step][0]}</h3>
            <p className="mt-0.5 text-sm text-[#94A3B8]">{STEP_HEADINGS[step][1]}</p>
          </div>
          {/* Step 1 — media */}
          {step === 0 && (
            <div>
              <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-[#253244] bg-[#0A111B] p-1">
                {(["library", "upload"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setMediaTab(t)}
                    className={cn("rounded-md px-4 py-1.5 text-sm", mediaTab === t ? "bg-[#19251F] font-semibold text-[#F8FAFC] shadow-[inset_0_0_0_1px_rgba(84,208,69,0.4)]" : "text-[#94A3B8]")}
                  >
                    {t === "library" ? "AutoClipr library" : "Upload video"}
                  </button>
                ))}
              </div>
              {mediaTab === "library" && clips && clips.length > 0 && (
                <label className="relative min-w-[160px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search clips"
                    aria-label="Search clips"
                    className={cn(inputCls, "h-9 py-0 pl-8")}
                  />
                </label>
              )}
              </div>

              {mediaTab === "library" ? (
                clips === null ? (
                  <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></div>
                ) : clips.length === 0 ? (
                  <p className="py-10 text-center text-sm text-white/50">
                    No finished clips yet. <Link href="/create" className="text-emerald-300 hover:underline">Create some</Link> or upload a video.
                  </p>
                ) : (
                  <div className="grid max-h-80 grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4">
                    {filteredClips.length === 0 && (
                      <p className="col-span-full py-8 text-center text-sm text-[#94A3B8]">No clips match &ldquo;{query}&rdquo;.</p>
                    )}
                    {filteredClips.map((c) => {
                      const active = media?.kind === "clip" && media.clipId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setMedia({ kind: "clip", clipId: c.id, title: c.title, thumbnail: c.thumbnail_url ?? null, duration: c.duration_seconds ?? null, previewUrl: c.download_url ?? null })}
                          className={cn(
                            "group relative aspect-[9/16] overflow-hidden rounded-xl border bg-black text-left",
                            active ? "border-[#54D045] ring-2 ring-[#54D045]/40" : "border-[#253244] hover:border-[#35445a]",
                          )}
                        >
                          {c.thumbnail_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={c.thumbnail_url} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
                          ) : (
                            <Film className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 text-white/30" />
                          )}
                          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-1.5 text-[10px] leading-tight text-white">
                            <span className="line-clamp-2">{c.title}</span>
                            {c.duration_seconds ? <span className="text-white/60">{Math.round(c.duration_seconds)}s</span> : null}
                          </span>
                          {active && (
                            <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#54D045] text-[#070B12]">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                <div>
                  {media?.kind === "upload" ? (
                    <div className="flex items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                      {media.previewUrl ? (
                        <video src={media.previewUrl} className="h-28 w-16 rounded-lg bg-black object-cover" muted playsInline controls={false} />
                      ) : (
                        <span className="flex h-28 w-16 items-center justify-center rounded-lg bg-black"><Film className="h-5 w-5 text-white/30" /></span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-white">{media.name}</p>
                        {media.duration ? <p className="text-xs text-white/50">{media.duration}s</p> : null}
                        <button type="button" onClick={() => setMedia(null)} className="mt-2 text-xs text-white/60 underline-offset-4 hover:underline">
                          Replace video
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragging(false);
                        const f = e.dataTransfer.files[0];
                        if (f && !(upload && !upload.error)) handleFile(f);
                      }}
                      className={cn(
                        "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors",
                        dragging ? "border-[#54D045]/70 bg-[#54D045]/[0.06]" : "border-[#253244] bg-[#0A111B] hover:border-[#54D045]/40",
                      )}
                    >
                      <input
                        type="file"
                        accept={ACCEPT}
                        className="sr-only"
                        disabled={!!upload && !upload.error}
                        onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
                      />
                      {upload && !upload.error ? (
                        <>
                          <Loader2 className="mb-3 h-6 w-6 animate-spin text-[#54D045]" />
                          <p className="text-sm text-white">Uploading… {upload.progress}%</p>
                          <div className="mt-3 h-1.5 w-48 overflow-hidden rounded-full bg-white/10">
                            <div className="h-full bg-[#54D045] transition-all" style={{ width: `${upload.progress}%` }} />
                          </div>
                        </>
                      ) : (
                        <>
                          <Upload className="mb-3 h-6 w-6 text-white/50" />
                          <p className="font-medium text-[#F8FAFC]">{dragging ? "Drop to upload" : "Drag & drop a video, or click to browse"}</p>
                          <p className="mt-1 text-xs text-white/45">MP4, MOV or WebM · up to 500 MB · 3 min max · vertical works best</p>
                        </>
                      )}
                      {upload?.error && (
                        <span className="mt-3 flex flex-col items-center gap-2">
                          <span className="text-sm text-[#fca5a5]">{upload.error}</span>
                          {lastFile && upload.error.startsWith("Upload failed") && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault();
                                handleFile(lastFile);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#253244] px-3 py-1.5 text-xs text-[#F8FAFC] hover:bg-white/[0.04]"
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> Retry upload
                            </button>
                          )}
                        </span>
                      )}
                    </label>
                  )}
                </div>
              )}
            </div>
          )}


          {/* Step 2 — accounts */}
          {step === 1 && (
            <div>
              {connections === null ? (
                <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></div>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    {compatible.length > 1 && (
                      <button type="button" onClick={() => setSelected(compatible as SchedulerPlatform[])}
                        className="rounded-lg border border-[#253449] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:bg-white/[0.04]">
                        Select all compatible ({compatible.length})
                      </button>
                    )}
                    <Link href="/setup/platforms?from=dashboard" className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#8fe383] hover:underline">
                      Connect another account <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {CATALOG.filter((p) => !(PUBLISHABLE.includes(p.id as Pid) && PLATFORM_FEATURE[p.id] && !featureOn(PLATFORM_FEATURE[p.id]))).map((p) => {
                      const c = conn(p.id);
                      const publishable = PUBLISHABLE.includes(p.id as Pid);
                      const ready = publishable && isReady(p.id);
                      const on = selected.includes(p.id as SchedulerPlatform);
                      const status = !publishable ? "Scheduling coming soon" : !c ? "Not connected" : !ready ? "Reconnect required" : "Connected";
                      return (
                        <button key={p.id} type="button" disabled={!ready} aria-pressed={on}
                          onClick={() => setSelected((s) => (on ? s.filter((x) => x !== p.id) : [...s, p.id as SchedulerPlatform]))}
                          className={cn("flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition-colors",
                            on ? "border-[#54D045]/60 bg-[#54D045]/[0.07]" : "border-[#253449] bg-[#111C2B]",
                            ready && !on && "hover:border-[#35465e]",
                            !ready && "cursor-not-allowed",
                            !publishable && "opacity-55")}>
                          <ConnectedAccountLogo platform={p.id} avatarUrl={ready ? c?.avatar_url : null} />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold">{p.label}</p>
                            <p className="truncate text-xs text-[#94A3B8]">{c?.account_name ?? (publishable ? "No account linked" : "—")}</p>
                            <p className={cn("mt-1 inline-flex items-center gap-1 text-[11px] font-medium", status === "Connected" ? "text-[#8fe383]" : status === "Reconnect required" ? "text-[#F59E0B]" : "text-[#94A3B8]")}>
                              {status === "Connected" && <span className="h-1.5 w-1.5 rounded-full bg-[#54D045]" />}
                              {status}
                            </p>
                          </div>
                          {ready ? (
                            <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full", on ? "bg-[#54D045]" : "ring-1 ring-inset ring-[#3a4a61]")}>
                              {on && <Check className="h-3.5 w-3.5 text-[#0B1120]" strokeWidth={3} />}
                            </span>
                          ) : !publishable ? (
                            <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-[#94A3B8]">Soon</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  {!compatible.length && (
                    <p className="mt-4 text-sm text-[#94A3B8]">
                      Connect YouTube or Instagram to schedule posts.{" "}
                      <Link href="/setup/platforms?from=dashboard" className="font-medium text-[#8fe383] hover:underline">Connect an account</Link>
                    </p>
                  )}
                  {media && (media.duration ?? 0) > 60 && selected.includes("youtube") && (
                    <p className="mt-3 flex items-start gap-2 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-2 text-xs text-amber-100">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      This video is over 60 seconds; YouTube treats Shorts up to 3 minutes as Shorts only in some regions.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {/* Step 4 — schedule */}
          {step === 3 && (
            <div className="max-w-2xl space-y-4">
              <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="When to publish">
                {([
                  ["now", Zap, "Publish now", "Publish the post immediately."],
                  ["later", CalendarClock, "Schedule for later", "Choose a specific date and time."],
                ] as const).map(([v, Icon, label, sub]) => (
                  <button key={v} type="button" role="radio" aria-checked={when === v} onClick={() => setWhen(v)}
                    className={cn("flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors",
                      when === v ? "border-[#54D045]/60 bg-[#54D045]/[0.07]" : "border-[#253449] bg-[#111C2B] hover:border-[#35465e]")}>
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl", when === v ? "bg-[#54D045] text-[#0B1120]" : "bg-[#0A121F] text-[#94A3B8]")}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <span>
                      <span className="block text-sm font-semibold">{label}</span>
                      <span className="block text-xs text-[#94A3B8]">{sub}</span>
                    </span>
                  </button>
                ))}
              </div>
              {when === "later" && (
                <>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Date">
                      <input type="date" value={date} min={minDate} onChange={(e) => setDate(e.target.value)} className={cn(inputCls, "[color-scheme:dark]")} />
                    </Field>
                    <Field label="Time">
                      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={cn(inputCls, "[color-scheme:dark]")} />
                    </Field>
                    <Field label="Timezone">
                      <select value={timeZone} onChange={(e) => setTimeZone(e.target.value)} className={cn(inputCls, "[color-scheme:dark]")}>
                        {timeZoneOptions(tz0).map((z) => (
                          <option key={z} value={z} className="bg-zinc-900">{z}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  {scheduledIso && (
                    new Date(scheduledIso).getTime() < Date.now() + 60_000 ? (
                      <p className="rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/[0.07] px-4 py-3 text-sm text-[#fca5a5]">That time has already passed. Pick a later time.</p>
                    ) : (
                      <div className="flex items-center gap-3 rounded-xl border border-[#54D045]/25 bg-[#54D045]/[0.06] px-4 py-3">
                        <CalendarCheck className="h-5 w-5 shrink-0 text-[#54D045]" />
                        <div>
                          <p className="text-sm font-semibold">{readableDate(scheduledIso, timeZone)}</p>
                          <p className="text-xs text-[#94A3B8]">{readableTime(scheduledIso, timeZone)}</p>
                        </div>
                      </div>
                    )
                  )}
                </>
              )}
              {when === "now" && (
                <p className="rounded-xl border border-[#253449] bg-[#111C2B] px-4 py-3 text-sm text-[#94A3B8]">
                  It goes out to {selected.length} platform{selected.length === 1 ? "" : "s"} as soon as you confirm on the next step. You can follow progress on the calendar.
                </p>
              )}
            </div>
          )}

          {/* Step 5 — review */}
          {step === 4 && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="space-y-3">
                <dl className="grid gap-2 sm:grid-cols-2">
                  <Summary label="Video" onEdit={() => setStep(0)}>
                    <span className="line-clamp-1">{mediaTitle || "—"}</span>
                    {media?.duration ? <span className="text-xs text-[#94A3B8]">{Math.round(media.duration)}s</span> : null}
                  </Summary>
                  <Summary label="Publishes" onEdit={() => setStep(3)}>
                    {when === "now" ? "Right away" : scheduledIso ? <>{readableDate(scheduledIso, timeZone)}<span className="block text-xs text-[#94A3B8]">{readableTime(scheduledIso, timeZone)}</span></> : "Not set"}
                  </Summary>
                </dl>
                {(selected as Pid[]).map((p) => (
                  <PlatformReview key={p} platform={p} content={content} account={conn(p)?.account_name} avatar={conn(p)?.avatar_url}
                    issues={problems(p, content)} onEdit={() => {
                      setTab(p);
                      setStep(2);
                    }} />
                ))}
              </div>
              <Checklist selected={selected as Pid[]} content={content} />
            </div>
          )}
          </div>
          )}

          {confirmClose && !done && (
            <div className="mx-4 mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-2 text-sm text-amber-100 sm:mx-6" role="alert">
              <span>Discard this post? Your changes will be lost.</span>
              <span className="flex gap-2">
                <button type="button" onClick={() => setConfirmClose(false)} className="rounded-md px-2 py-1 text-xs text-[#F8FAFC] hover:bg-white/[0.06]">Keep editing</button>
                <button type="button" onClick={onClose} className="rounded-md bg-amber-300 px-2 py-1 text-xs font-semibold text-[#070B12]">Discard</button>
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        {!done && (
          <div className="sticky bottom-0 flex flex-col gap-2 border-t border-[#253449] bg-[#0D1726] px-4 py-3 sm:flex-row sm:items-center sm:rounded-b-2xl sm:px-6">
            {error ? (
              <p role="alert" className="flex flex-1 items-start gap-2 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
              </p>
            ) : (
              <button type="button" disabled={!!saving} onClick={() => save("draft")}
                className="hidden h-10 items-center rounded-xl border border-[#253449] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50 sm:inline-flex">
                {saving === "draft" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : "Save as draft"}
              </button>
            )}
            <div className="flex gap-2 sm:ml-auto">
              {step > 0 && (
                <button type="button" disabled={!!saving} onClick={() => { setError(null); setStep(step - 1); }}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#253449] bg-[#111C2B] px-4 text-sm text-[#CBD5E1] hover:bg-[#162133] disabled:opacity-50 sm:flex-none">
                  <ArrowLeft className="h-4 w-4" /> Back
                </button>
              )}
              {step < STEPS.length - 1 ? (
                <button type="button" onClick={next} disabled={!stepOk}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#0B1120] hover:bg-[#62dd52] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none">
                  Continue <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button type="button" disabled={!!saving || invalid.length > 0} onClick={() => save("scheduled")}
                  className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#0B1120] hover:bg-[#62dd52] disabled:opacity-50 sm:flex-none">
                  {saving === "scheduled" ? <Loader2 className="h-4 w-4 animate-spin" /> : when === "now" ? <Send className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
                  {editing ? "Save changes" : when === "now" ? "Publish now" : "Schedule post"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

const inputCls =
  "w-full rounded-xl border border-[#253449] bg-[#0A121F] px-3 py-2.5 text-sm text-[#F8FAFC] placeholder:text-[#64748B] outline-none focus:border-[#54D045]/60";

function readableDate(iso: string, tz: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(new Date(iso));
}
function readableTime(iso: string, tz: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-[#94A3B8]">{label}</span>
      {children}
    </label>
  );
}

function EditLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex h-7 shrink-0 items-center gap-1 self-start rounded-md px-2 text-xs text-[#8fe383] hover:bg-[#54D045]/10">
      <Pencil className="h-3 w-3" /> Edit
    </button>
  );
}

function Summary({ label, onEdit, children }: { label: string; onEdit?: () => void; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-[#253449] bg-[#111C2B] px-3 py-2.5">
      <div className="min-w-0">
        <dt className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">{label}</dt>
        <dd className="mt-0.5 text-sm">{children}</dd>
      </div>
      {onEdit && <EditLink onClick={onEdit} />}
    </div>
  );
}

function PlatformReview({ platform, content, account, avatar, issues, onEdit }: {
  platform: Pid; content: Content; account?: string | null; avatar?: string | null; issues: string[]; onEdit: () => void;
}) {
  const [open, setOpen] = useState(issues.length > 0);
  const y = content.youtube;
  const i = content.instagram;
  const label = CATALOG.find((c) => c.id === platform)?.label ?? platform;
  return (
    <div className={cn("rounded-2xl border bg-[#111C2B]", issues.length ? "border-[#F87171]/40" : "border-[#253449]")}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-3 p-3 text-left">
        <ConnectedAccountLogo platform={platform} avatarUrl={avatar} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{label}</span>
          <span className="block truncate text-xs text-[#94A3B8]">{account ?? "Connected account"}</span>
        </span>
        {issues.length ? (
          <span className="inline-flex items-center gap-1 text-xs text-[#F87171]"><AlertCircle className="h-3.5 w-3.5" />{issues.length} issue{issues.length === 1 ? "" : "s"}</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-[#8fe383]"><Check className="h-3.5 w-3.5" />Ready</span>
        )}
        <ChevronDown className={cn("h-4 w-4 text-[#94A3B8] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="border-t border-[#253449] p-3">
          {issues.length > 0 && (
            <ul className="mb-3 space-y-1 text-xs text-[#F87171]">{issues.map((x) => <li key={x}>• {x}</li>)}</ul>
          )}
          <dl className="space-y-3 text-sm">
            {platform === "youtube" ? (
              <>
                <Row k="Title" v={y.title || "—"} />
                <Row k="Description" v={[y.description, tagStr(y.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
                <Row k="Visibility" v={y.privacy.charAt(0).toUpperCase() + y.privacy.slice(1)} />
                <Row k="Audience" v={y.made_for_kids ? "Made for kids" : "Not made for kids"} />
              </>
            ) : platform === "facebook" ? (
              <Row k="Description" v={[content.facebook.description, tagStr(content.facebook.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
            ) : (
              <>
                <Row k="Caption" v={[i.caption, tagStr(i.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
                <Row k="Cover frame" v={`${(i.cover_offset_ms / 1000).toFixed(1)}s into the video`} />
              </>
            )}
          </dl>
          <div className="mt-3"><EditLink onClick={onEdit} /></div>
        </div>
      )}
    </div>
  );
}

function SuccessView({ done, timeZone, media, platforms, conn, onAnother, onClose }: {
  done: { status: "draft" | "scheduled" | "now"; at: string | null }; timeZone: string; media: Clip; platforms: Pid[];
  conn: (p: string) => PlatformConnection | undefined; onAnother: () => void; onClose: () => void;
}) {
  const title = done.status === "draft" ? "Saved as a draft" : done.status === "now" ? "Publishing started" : "Your post is scheduled!";
  const sub = done.status === "draft"
    ? "It's on your calendar as a draft. Schedule it whenever you're ready."
    : done.status === "now"
      ? "It's going out now. The calendar shows each platform's progress."
      : "Your content is ready to publish at the selected time.";
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[#54D045]/15">
        <Check className="h-7 w-7 text-[#54D045]" strokeWidth={3} />
      </span>
      <h3 className="text-xl font-semibold">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-[#94A3B8]">{sub}</p>
      <div className="mt-6 flex w-full max-w-sm items-center gap-3 rounded-2xl border border-[#253449] bg-[#111C2B] p-3 text-left">
        <span className="relative h-20 w-12 shrink-0 overflow-hidden rounded-lg bg-black">
          {media.thumbnail_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media.thumbnail_url} alt="" className="h-full w-full object-cover" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{media.title}</p>
          {done.at && <p className="mt-0.5 text-xs text-[#94A3B8]">{readableDate(done.at, timeZone)} · {readableTime(done.at, timeZone)}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {platforms.map((p) => (
              <span key={p} className="inline-flex items-center gap-1 rounded-md bg-[#0A121F] px-1.5 py-0.5 text-[11px]">
                <PlatformLogo id={p} size="xs" /> {conn(p)?.account_name ?? p}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onAnother} className="h-10 rounded-xl border border-[#253449] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04]">Schedule another post</button>
        <button type="button" onClick={onClose} className="h-10 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#0B1120] hover:bg-[#62dd52]">View scheduled posts</button>
      </div>
    </div>
  );
}
