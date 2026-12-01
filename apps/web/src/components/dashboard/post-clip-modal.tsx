"use client";

/**
 * Publish studio for one clip: Platforms → Content → Preview → Publish.
 *
 * Each platform keeps its own fields (YouTube: title + description; Instagram:
 * caption), with an explicit "copy to all". Only settings the publishers in
 * apps/workers actually send are shown; platforms without a publisher are
 * listed as "Coming soon" rather than pretending to work.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowLeft, ArrowRight, Ban, CalendarClock, Check, CheckCircle2, Copy, ExternalLink, FileText,
  Hash, Heart, Loader2, MessageCircle, Plus, RefreshCw, Send, Share2, Sparkles, Undo2, X, XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { apiFetch, type Clip, type ClipPublication, type PlatformConnection } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { usePlatformAvailability } from "@/hooks/use-platform-availability";

type PostClipModalProps = { clip: Clip; open: boolean; onClose: () => void; onPosted?: () => void };

type Pid = "youtube" | "instagram";
type YtContent = { title: string; description: string; hashtags: string[]; privacy: "public" | "unlisted" | "private"; made_for_kids: boolean };
type IgContent = { caption: string; hashtags: string[]; cover_offset_ms: number };
type Content = { youtube: YtContent; instagram: IgContent };
type Step = 0 | 1 | 2 | 3;
type Phase = "compose" | "progress" | "scheduled";

/* ── Platform catalogue ─────────────────────────────────────────────── */

const ICONS: Record<string, React.ReactNode> = {
  youtube: <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.54 3.5 12 3.5 12 3.5s-7.54 0-9.38.55A3.02 3.02 0 0 0 .5 6.19C0 8.04 0 12 0 12s0 3.96.5 5.81a3.02 3.02 0 0 0 2.12 2.14C4.46 20.5 12 20.5 12 20.5s7.54 0 9.38-.55a3.02 3.02 0 0 0 2.12-2.14C24 15.96 24 12 24 12s0-3.96-.5-5.81zM9.75 15.02V8.98L15.5 12l-5.75 3.02z" />,
  instagram: <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 1 0 0 12.324 6.162 6.162 0 0 0 0-12.324zM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm6.406-11.845a1.44 1.44 0 1 0 0 2.881 1.44 1.44 0 0 0 0-2.881z" />,
  facebook: <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />,
  tiktok: <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34V8.69a8.19 8.19 0 0 0 4.78 1.52V6.76a4.85 4.85 0 0 1-1.01-.07z" />,
  linkedin: <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z" />,
  x: <path d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.63 7.58H.49l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93zm-1.29 19.5h2.04L6.48 3.24H4.3l13.31 17.41z" />,
};

const CATALOG: { id: string; label: string; bg: string; publishable: boolean }[] = [
  { id: "instagram", label: "Instagram Reels", bg: "bg-gradient-to-br from-purple-600 via-pink-500 to-orange-400", publishable: true },
  { id: "youtube", label: "YouTube Shorts", bg: "bg-red-600", publishable: true },
  { id: "facebook", label: "Facebook Reels", bg: "bg-blue-600", publishable: false },
  { id: "tiktok", label: "TikTok", bg: "bg-black border border-white/20", publishable: false },
  { id: "linkedin", label: "LinkedIn", bg: "bg-[#0A66C2]", publishable: false },
  { id: "x", label: "X", bg: "bg-black border border-white/20", publishable: false },
];
const META = Object.fromEntries(CATALOG.map((c) => [c.id, c]));

function PIcon({ id, size = "md" }: { id: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center", META[id]?.bg, size === "sm" ? "h-5 w-5 rounded-md" : size === "lg" ? "h-11 w-11 rounded-xl" : "h-9 w-9 rounded-xl")}>
      <svg viewBox="0 0 24 24" className={cn("fill-white", size === "sm" ? "h-3 w-3" : size === "lg" ? "h-6 w-6" : "h-4 w-4")}>{ICONS[id]}</svg>
    </span>
  );
}

/** Account picture; falls back (e.g. an expired Instagram URL) to the platform logo. */
function AccountAvatar({ src, fallback }: { src: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <>{fallback}</>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-11 w-11 rounded-full object-cover" />;
}

/* ── Limits & validation ────────────────────────────────────────────── */

const LIMITS = { ytTitle: 100, ytDesc: 4500, igCaption: 2200, tags: 30 };
const tagStr = (tags: string[]) => tags.map((t) => `#${t}`).join(" ");
const ytDescLen = (c: YtContent) => c.description.length + (c.hashtags.length ? tagStr(c.hashtags).length + 2 : 0);
const igLen = (c: IgContent) => c.caption.length + (c.hashtags.length ? tagStr(c.hashtags).length + 2 : 0);

function problems(p: Pid, c: Content): string[] {
  const out: string[] = [];
  if (p === "youtube") {
    const y = c.youtube;
    if (!y.title.trim()) out.push("Title is required");
    if (y.title.length > LIMITS.ytTitle) out.push(`Title is over ${LIMITS.ytTitle} characters`);
    if (ytDescLen(y) > LIMITS.ytDesc) out.push(`Description + hashtags are over ${LIMITS.ytDesc} characters`);
    if (y.hashtags.length > LIMITS.tags) out.push(`More than ${LIMITS.tags} hashtags`);
  } else {
    const i = c.instagram;
    if (!i.caption.trim()) out.push("Caption is required");
    if (igLen(i) > LIMITS.igCaption) out.push(`Caption + hashtags are over ${LIMITS.igCaption} characters`);
    if (i.hashtags.length > LIMITS.tags) out.push(`Instagram allows at most ${LIMITS.tags} hashtags`);
  }
  return out;
}

const cleanTag = (t: string) => t.replace(/^#+/, "").replace(/[^\p{L}\p{M}\p{N}_]/gu, "").slice(0, 60);

/** Free, relevant suggestions from the clip's own title (no generic "viral" tags). */
const STOP = new Set("the a an and or but of to in on for with at by from is are was were be been this that it its as how why what when who your you my our we i me us they them their into about than then just so do does did not no yes can will".split(" "));
function titleTags(title: string, platform: Pid): string[] {
  const words = (title.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w));
  const tags = words.slice(0, 6).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return [...new Set([...tags, platform === "youtube" ? "Shorts" : "Reels"])];
}

/* ── Time zones ─────────────────────────────────────────────────────── */

function tzOffsetMs(utcMs: number, tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]),
  );
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - utcMs;
}
/** "2026-12-02" + "18:30" in tz → UTC ISO. */
function zonedToUtc(date: string, time: string, tz: string): string | null {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) return null;
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz);
  return new Date(utc).toISOString();
}
function defaultSlot(tz: string) {
  const t = new Date(Date.now() + 60 * 60 * 1000);
  t.setMinutes(t.getMinutes() < 30 ? 30 : 60, 0, 0);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/* ── API helpers ────────────────────────────────────────────────────── */

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(path, { ...init, token, skipGlobalLoader: true });
  if (!res.success) throw new Error(res.error?.message ?? "Something went wrong.");
  return res.data as T;
}

const draftKey = (id: string) => `autoclipr_publish_draft_${id}`;

/* ── Modal ──────────────────────────────────────────────────────────── */

export function PostClipModal({ clip, open, onClose, onPosted }: PostClipModalProps) {
  const { banned } = usePlatformAvailability();
  const [conns, setConns] = useState<PlatformConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Pid[]>([]);
  const [step, setStep] = useState<Step>(0);
  const [phase, setPhase] = useState<Phase>("compose");
  const initial = useMemo<Content>(() => ({
    youtube: { title: (clip.title ?? "").slice(0, LIMITS.ytTitle), description: "", hashtags: [], privacy: "public", made_for_kids: false },
    instagram: { caption: clip.title ?? "", hashtags: [], cover_offset_ms: 0 },
  }), [clip.title]);
  const [content, setContent] = useState<Content>(initial);
  const [tab, setTab] = useState<Pid>("youtube");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "publish" | "schedule" | "draft">(null);
  const [scheduling, setScheduling] = useState(false);
  const [scheduledAs, setScheduledAs] = useState<"draft" | "scheduled">("scheduled");

  // Restore an unsent draft for this clip.
  useEffect(() => {
    if (!open) return;
    try {
      const raw = localStorage.getItem(draftKey(clip.id));
      if (raw) setContent((c) => ({ youtube: { ...c.youtube, ...JSON.parse(raw).youtube }, instagram: { ...c.instagram, ...JSON.parse(raw).instagram } }));
    } catch {
      /* ignore */
    }
  }, [open, clip.id]);
  useEffect(() => {
    if (!open || phase !== "compose") return;
    try {
      localStorage.setItem(draftKey(clip.id), JSON.stringify(content));
    } catch {
      /* ignore */
    }
  }, [content, open, clip.id, phase]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setStep(0);
    setPhase("compose");
    setScheduling(false);
    setError(null);
    call<PlatformConnection[]>("/api/v1/platforms")
      .then((d) => {
        if (cancelled) return;
        setConns(d ?? []);
        const ready = (d ?? []).filter((c) => (c.platform === "youtube" || c.platform === "instagram") && c.can_post !== false).map((c) => c.platform as Pid);
        setSelected(ready);
        if (ready.length) setTab(ready[0]);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load your accounts."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  const conn = useCallback((p: string) => conns.find((c) => c.platform === p), [conns]);
  const invalid = selected.filter((p) => problems(p, content).length);

  if (!open) return null;

  function payloadContent(platforms: Pid[]) {
    const out: Record<string, unknown> = {};
    if (platforms.includes("youtube")) out.youtube = { ...content.youtube, title: content.youtube.title.trim(), description: content.youtube.description.trim() };
    if (platforms.includes("instagram")) out.instagram = { ...content.instagram, caption: content.instagram.caption.trim() };
    return out;
  }

  async function publish(platforms: Pid[]) {
    setBusy("publish");
    setError(null);
    try {
      await call(`/api/v1/clips/${clip.id}/publish`, { method: "POST", body: JSON.stringify({ platforms, content: payloadContent(platforms) }) });
      setPhase("progress");
      try {
        localStorage.removeItem(draftKey(clip.id));
      } catch {
        /* ignore */
      }
      onPosted?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start publishing.");
    } finally {
      setBusy(null);
    }
  }

  /** One scheduler post per platform, so each keeps its own text and time. */
  async function saveToScheduler(slots: Record<Pid, string | null> | null, tz: string) {
    const isDraft = !slots;
    setBusy(isDraft ? "draft" : "schedule");
    setError(null);
    try {
      for (const p of selected) {
        const y = content.youtube;
        const i = content.instagram;
        const body = p === "youtube"
          ? { title: y.title.trim(), caption: y.description.trim(), hashtags: y.hashtags.join(" ") }
          : { title: (clip.title ?? "").slice(0, 100), caption: i.caption.trim(), hashtags: i.hashtags.join(" ") };
        await call("/api/v1/scheduled-posts", {
          method: "POST",
          body: JSON.stringify({
            clip_id: clip.id,
            ...body,
            targets: [{ platform: p }],
            timezone: tz,
            ...(isDraft ? { status: "draft" } : { status: "scheduled", scheduled_at: slots[p] }),
          }),
        });
      }
      try {
        localStorage.removeItem(draftKey(clip.id));
      } catch {
        /* ignore */
      }
      setScheduling(false);
      setPhase("scheduled");
      setScheduledAs(isDraft ? "draft" : "scheduled");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save to the scheduler.");
    } finally {
      setBusy(null);
    }
  }
  const steps = ["Platforms", "Content", "Preview", "Publish"];
  const canContinue = step === 0 ? selected.length > 0 : true;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B12]/80 p-2 backdrop-blur-md sm:p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Publish your clip"
        className="flex max-h-[94vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-[20px] border border-[#252D38] bg-[#0D131D] text-[#F5F7FA] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.7)] sm:max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-[#263244] px-4 py-3 sm:px-6 sm:py-4">
          <div className="relative h-14 w-9 shrink-0 overflow-hidden rounded-lg bg-[#111A26]">
            {clip.thumbnail_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={clip.thumbnail_url} alt="" className="h-full w-full object-cover" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold sm:text-lg">Publish your clip</h2>
            <p className="truncate text-xs text-[#94A3B8]">
              <span className="hidden sm:inline">Customise your content and publish across your connected platforms · </span>
              <span className="text-[#CBD5E1]">{clip.title}</span>
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-[#94A3B8] transition-colors duration-150 hover:bg-white/[0.06] hover:text-[#F5F7FA]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {phase === "compose" && (
          <nav aria-label="Progress" className="border-b border-[#263244] px-4 py-3 sm:px-6">
            <ol className="flex items-center gap-1 sm:gap-2">
              {steps.map((label, i) => {
                const done = i < step;
                const active = i === step;
                return (
                  <li key={label} className="flex flex-1 items-center gap-1 sm:gap-2">
                    <button type="button" disabled={i > step || busy !== null} onClick={() => setStep(i as Step)}
                      className={cn("flex items-center gap-2 rounded-full py-1 pl-1 pr-2 text-xs font-medium transition-colors duration-150 sm:pr-3",
                        active ? "bg-[#54D045]/10 text-[#8fe383]" : done ? "text-[#CBD5E1] hover:bg-white/[0.04]" : "text-[#64748B]")}
                      aria-current={active ? "step" : undefined}>
                      <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-[11px]",
                        active ? "bg-[#54D045] text-[#0B1120]" : done ? "bg-[#54D045]/20 text-[#8fe383]" : "bg-[#111A26] text-[#64748B] ring-1 ring-[#263244]")}>
                        {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
                      </span>
                      <span className={cn(!active && "hidden sm:inline")}>{label}</span>
                    </button>
                    {i < steps.length - 1 && <span className={cn("h-px flex-1", i < step ? "bg-[#54D045]/40" : "bg-[#263244]")} />}
                  </li>
                );
              })}
            </ol>
          </nav>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {phase === "progress" ? (
            <ProgressView clip={clip} platforms={selected} conn={conn} onRetry={(failed) => publish(failed)} retrying={busy === "publish"} error={error} />
          ) : phase === "scheduled" ? (
            <ScheduledView as={scheduledAs} count={selected.length} />
          ) : loading ? (
            <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-[#54D045]" /></div>
          ) : step === 0 ? (
            <PlatformsStep conns={conns} banned={banned} selected={selected} setSelected={(s) => {
              setSelected(s);
              if (s.length && !s.includes(tab)) setTab(s[0]);
            }} />
          ) : step === 1 ? (
            <ContentStep clip={clip} selected={selected} tab={tab} setTab={setTab} content={content} setContent={setContent} initial={initial} />
          ) : step === 2 ? (
            <PreviewStep clip={clip} selected={selected} content={content} conn={conn} />
          ) : (
            <ConfirmStep clip={clip} selected={selected} content={content} conn={conn} invalid={invalid}
              scheduling={scheduling} setScheduling={setScheduling} busy={busy} onSchedule={(slots, tz) => saveToScheduler(slots, tz)} />
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col gap-2 border-t border-[#263244] px-4 py-3 sm:flex-row sm:items-center sm:px-6">
          {error && phase === "compose" && (
            <p role="alert" className="flex flex-1 items-start gap-2 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </p>
          )}
          <div className={cn("flex gap-2", !(error && phase === "compose") && "sm:ml-auto")}>
            {phase !== "compose" ? (
              <button type="button" onClick={onClose} className="h-10 flex-1 rounded-xl bg-[#F5F7FA] px-5 text-sm font-semibold text-[#0B1120] transition hover:bg-white sm:flex-none">Done</button>
            ) : (
              <>
                <button type="button" onClick={() => (step === 0 ? onClose() : setStep((s) => (s - 1) as Step))} disabled={busy !== null}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#263244] bg-[#111A26] px-4 text-sm font-medium text-[#CBD5E1] transition-colors duration-150 hover:bg-[#162133] disabled:opacity-50 sm:flex-none">
                  {step === 0 ? "Cancel" : <><ArrowLeft className="h-4 w-4" /> Back</>}
                </button>
                {step < 3 ? (
                  <button type="button" disabled={!canContinue} onClick={() => setStep((s) => (s + 1) as Step)}
                    className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#0B1120] transition-colors duration-150 hover:bg-[#62dd52] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none">
                    Continue <ArrowRight className="h-4 w-4" />
                  </button>
                ) : !scheduling && (
                  <>
                    <button type="button" disabled={busy !== null} onClick={() => saveToScheduler(null, Intl.DateTimeFormat().resolvedOptions().timeZone)}
                      className="hidden h-10 items-center gap-1.5 rounded-xl border border-[#263244] px-4 text-sm font-medium text-[#CBD5E1] transition hover:bg-[#162133] disabled:opacity-50 sm:flex">
                      {busy === "draft" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Save as draft
                    </button>
                    <button type="button" disabled={busy !== null || invalid.length > 0} onClick={() => setScheduling(true)}
                      className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#54D045]/40 px-4 text-sm font-medium text-[#8fe383] transition hover:bg-[#54D045]/10 disabled:opacity-40 sm:flex-none">
                      <CalendarClock className="h-4 w-4" /> Schedule
                    </button>
                    <button type="button" disabled={busy !== null || invalid.length > 0 || !selected.length} onClick={() => publish(selected)}
                      className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#0B1120] transition hover:bg-[#62dd52] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none">
                      {busy === "publish" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      Publish to {selected.length} platform{selected.length === 1 ? "" : "s"}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Step 1: platforms ──────────────────────────────────────────────── */

function PlatformsStep({ conns, banned, selected, setSelected }: { conns: PlatformConnection[]; banned: ReadonlySet<string>; selected: Pid[]; setSelected: (s: Pid[]) => void }) {
  return (
    <div className="p-4 sm:p-6">
      <p className="mb-4 text-sm text-[#94A3B8]">Choose where this clip goes. You&apos;ll customise the text for each platform next.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {CATALOG.map((p) => {
          const c = conns.find((x) => x.platform === p.id);
          const isBanned = banned.has(p.id);
          const needsAuth = !!c && c.can_post === false;
          const on = selected.includes(p.id as Pid);
          const selectable = p.publishable && !!c && !needsAuth && !isBanned;
          const status = isBanned ? "Not available in your country" : !p.publishable ? "Publishing coming soon" : !c ? "Not connected" : needsAuth ? "Needs re-authorisation" : "Connected";
          const body = (
            <>
              <div className="relative">
                {c?.avatar_url ? (
                  <>
                    <AccountAvatar src={c.avatar_url} fallback={<PIcon id={p.id} size="lg" />} />
                    <span className="absolute -bottom-1 -right-1"><PIcon id={p.id} size="sm" /></span>
                  </>
                ) : (
                  <PIcon id={p.id} size="lg" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{p.label}</p>
                <p className="truncate text-xs text-[#94A3B8]">{c?.account_name ?? (p.publishable ? "No account linked" : "—")}</p>
                <p className={cn("mt-1 inline-flex items-center gap-1 text-[11px] font-medium",
                  status === "Connected" ? "text-[#8fe383]" : isBanned ? "text-[#F87171]" : "text-[#94A3B8]")}>
                  {status === "Connected" && <span className="h-1.5 w-1.5 rounded-full bg-[#54D045]" />}
                  {isBanned && <Ban className="h-3 w-3" />}
                  {status}
                </p>
              </div>
              {selectable ? (
                <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors duration-150", on ? "bg-[#54D045]" : "ring-1 ring-inset ring-[#3a4a61]")}>
                  {on && <Check className="h-3.5 w-3.5 text-[#0B1120]" strokeWidth={3} />}
                </span>
              ) : p.publishable && !isBanned ? (
                <span className="shrink-0 rounded-lg border border-[#263244] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1]">{needsAuth ? "Reconnect" : "Connect account"}</span>
              ) : (
                <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-[#94A3B8]">{isBanned ? "Blocked" : "Soon"}</span>
              )}
            </>
          );
          const cls = cn("flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition-colors duration-150",
            on && selectable ? "border-[#54D045]/60 bg-[#54D045]/[0.07]" : "border-[#263244] bg-[#111A26]",
            selectable && !on && "hover:border-[#35465e] hover:bg-[#142030]",
            !selectable && (!p.publishable || isBanned) && "opacity-60");
          if (!selectable && p.publishable && !isBanned) {
            return <Link key={p.id} href="/setup/platforms?from=clips" className={cn(cls, "hover:border-[#35465e]")}>{body}</Link>;
          }
          return (
            <button key={p.id} type="button" disabled={!selectable} aria-pressed={on}
              onClick={() => setSelected(on ? selected.filter((x) => x !== p.id) : [...selected, p.id as Pid])}
              className={cn(cls, !selectable && "cursor-not-allowed")}>
              {body}
            </button>
          );
        })}
      </div>
      {!selected.length && <p className="mt-4 text-xs text-[#94A3B8]">Select at least one connected platform to continue.</p>}
    </div>
  );
}

/* ── Step 2: composer ───────────────────────────────────────────────── */

function ContentStep({ clip, selected, tab, setTab, content, setContent, initial }: {
  clip: Clip; selected: Pid[]; tab: Pid; setTab: (p: Pid) => void; content: Content; setContent: React.Dispatch<React.SetStateAction<Content>>; initial: Content;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const active = selected.includes(tab) ? tab : selected[0];
  const videoRef = useRef<HTMLVideoElement>(null);

  function copyToAll() {
    setContent((c) => {
      const next = { ...c, youtube: { ...c.youtube }, instagram: { ...c.instagram } };
      if (active === "youtube") {
        next.instagram.caption = [c.youtube.title, c.youtube.description].filter((s) => s.trim()).join("\n\n").slice(0, LIMITS.igCaption);
        next.instagram.hashtags = [...c.youtube.hashtags];
      } else {
        const [first, ...rest] = c.instagram.caption.split("\n");
        next.youtube.title = first.trim().slice(0, LIMITS.ytTitle);
        next.youtube.description = rest.join("\n").trim();
        next.youtube.hashtags = [...c.instagram.hashtags];
      }
      return next;
    });
    const other = selected.filter((p) => p !== active).map((p) => META[p].label).join(", ");
    setCopied(`Copied to ${other}`);
    setTimeout(() => setCopied(null), 2500);
  }

  return (
    <div className="grid gap-0 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 border-[#263244] p-4 sm:p-6 lg:border-r">
        {/* Platform tabs */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div role="tablist" className="flex gap-1 rounded-xl border border-[#263244] bg-[#111A26] p-1">
            {selected.map((p) => {
              const edited = JSON.stringify(content[p]) !== JSON.stringify(initial[p]);
              const warn = problems(p, content).length > 0;
              return (
                <button key={p} type="button" role="tab" aria-selected={active === p} onClick={() => setTab(p)}
                  className={cn("flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-150",
                    active === p ? "bg-[#1C2A3D] text-[#F5F7FA]" : "text-[#94A3B8] hover:text-[#F5F7FA]")}>
                  <PIcon id={p} size="sm" /> {p === "youtube" ? "YouTube" : "Instagram"}
                  {warn ? <AlertCircle className="h-3.5 w-3.5 text-[#F59E0B]" aria-label="Needs attention" /> : edited ? <span className="h-1.5 w-1.5 rounded-full bg-[#54D045]" aria-label="Edited" /> : null}
                </button>
              );
            })}
          </div>
          {selected.length > 1 && (
            <button type="button" onClick={copyToAll} className="ml-auto flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#94A3B8] transition-colors hover:bg-white/[0.04] hover:text-[#F5F7FA]">
              {copied ? <Check className="h-3.5 w-3.5 text-[#54D045]" /> : <Copy className="h-3.5 w-3.5" />} {copied ?? "Copy content to all platforms"}
            </button>
          )}
        </div>

        {active === "youtube" ? (
          <YoutubeEditor clip={clip} c={content.youtube} set={(y) => setContent((c) => ({ ...c, youtube: { ...c.youtube, ...y } }))} />
        ) : (
          <InstagramEditor clip={clip} c={content.instagram} videoRef={videoRef} set={(i) => setContent((c) => ({ ...c, instagram: { ...c.instagram, ...i } }))} />
        )}
      </div>

      {/* Live preview */}
      <aside className="hidden bg-[#0B111A] p-6 lg:block">
        <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Live preview</p>
        <PhonePreview clip={clip} platform={active} content={content} videoRef={videoRef} />
      </aside>
    </div>
  );
}

function Field({ label, count, max, required, hint, children }: { label: string; count?: number; max?: number; required?: boolean; hint?: string; children: React.ReactNode }) {
  const over = count != null && max != null && count > max;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-[#CBD5E1]">{label}{required && <span className="text-[#F87171]"> *</span>}</label>
        {count != null && max != null && <span className={cn("text-[11px] tabular-nums", over ? "font-semibold text-[#F87171]" : count > max * 0.9 ? "text-[#F59E0B]" : "text-[#64748B]")}>{count.toLocaleString()}/{max.toLocaleString()}</span>}
      </div>
      {children}
      {hint && <p className="mt-1 text-[11px] text-[#64748B]">{hint}</p>}
    </div>
  );
}

const inputCls = "w-full rounded-xl border border-[#263244] bg-[#0B111A] px-3 py-2.5 text-sm text-[#F5F7FA] placeholder:text-[#4B5B72] transition-colors duration-150 focus:border-[#54D045]/60 focus:outline-none focus:ring-2 focus:ring-[#54D045]/15";

function YoutubeEditor({ clip, c, set }: { clip: Clip; c: YtContent; set: (y: Partial<YtContent>) => void }) {
  const [target, setTarget] = useState<"title" | "description">("title");
  return (
    <div className="space-y-4">
      <AiAssistant clip={clip} platform="youtube" target={target} setTarget={setTarget}
        current={target === "title" ? c.title : c.description}
        apply={(text) => set(target === "title" ? { title: text.slice(0, LIMITS.ytTitle) } : { description: text })}
        addTags={(tags) => set({ hashtags: [...new Set([...c.hashtags, ...tags])].slice(0, LIMITS.tags) })} />
      <Field label="Title" required count={c.title.length} max={LIMITS.ytTitle}>
        <input value={c.title} onChange={(e) => set({ title: e.target.value })} onFocus={() => setTarget("title")} placeholder="What's this Short about?" className={inputCls} />
      </Field>
      <Field label="Description" count={ytDescLen(c)} max={LIMITS.ytDesc} hint="Links are allowed. Hashtags are added at the end. “Created with AutoClipr” is appended on YouTube.">
        <textarea value={c.description} onChange={(e) => set({ description: e.target.value })} onFocus={() => setTarget("description")} rows={4} placeholder="Add context, links or a call to action" className={cn(inputCls, "resize-y")} />
      </Field>
      <HashtagInput tags={c.hashtags} onChange={(hashtags) => set({ hashtags })} suggestions={titleTags(clip.title ?? "", "youtube")} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Visibility">
          <Segmented value={c.privacy} onChange={(privacy) => set({ privacy })} options={[["public", "Public"], ["unlisted", "Unlisted"], ["private", "Private"]]} />
        </Field>
        <Field label="Audience" hint="Required by YouTube. Made-for-kids videos have comments turned off.">
          <Segmented value={c.made_for_kids ? "kids" : "not"} onChange={(v) => set({ made_for_kids: v === "kids" })} options={[["not", "Not for kids"], ["kids", "Made for kids"]]} />
        </Field>
      </div>
      <p className="rounded-xl border border-[#263244] bg-[#111A26] px-3 py-2 text-[11px] text-[#94A3B8]">
        Thumbnail: YouTube picks the Shorts thumbnail itself; custom Shorts thumbnails can&apos;t be set through YouTube&apos;s API.
      </p>
    </div>
  );
}

function InstagramEditor({ clip, c, set, videoRef }: { clip: Clip; c: IgContent; set: (i: Partial<IgContent>) => void; videoRef: React.RefObject<HTMLVideoElement | null> }) {
  const duration = clip.duration_seconds ?? Math.max(1, Math.round((clip.end_time_ms - clip.start_time_ms) / 1000));
  return (
    <div className="space-y-4">
      <AiAssistant clip={clip} platform="instagram" current={c.caption} apply={(caption) => set({ caption: caption.slice(0, LIMITS.igCaption) })}
        addTags={(tags) => set({ hashtags: [...new Set([...c.hashtags, ...tags])].slice(0, LIMITS.tags) })} />
      <Field label="Caption" required count={igLen(c)} max={LIMITS.igCaption} hint="The first line shows before “more”, so lead with the hook.">
        <textarea value={c.caption} onChange={(e) => set({ caption: e.target.value })} rows={6} placeholder="Write a caption…" className={cn(inputCls, "resize-y")} />
      </Field>
      <HashtagInput tags={c.hashtags} onChange={(hashtags) => set({ hashtags })} suggestions={titleTags(clip.title ?? "", "instagram")} max={30} />
      <Field label="Cover frame" hint={clip.download_url ? "Drag to pick the frame shown on your profile grid." : "The clip video isn't available to pick a frame from; Instagram will use the first frame."}>
        <div className="flex items-center gap-3">
          <input type="range" min={0} max={Math.max(0, duration * 1000 - 100)} step={100} value={c.cover_offset_ms} disabled={!clip.download_url}
            onChange={(e) => {
              const ms = Number(e.target.value);
              set({ cover_offset_ms: ms });
              if (videoRef.current) {
                videoRef.current.pause();
                videoRef.current.currentTime = ms / 1000;
              }
            }}
            className="h-1.5 flex-1 cursor-pointer accent-[#54D045] disabled:opacity-40" aria-label="Cover frame position" />
          <span className="w-12 text-right text-xs tabular-nums text-[#94A3B8]">{(c.cover_offset_ms / 1000).toFixed(1)}s</span>
        </div>
      </Field>
      <p className="rounded-xl border border-[#263244] bg-[#111A26] px-3 py-2 text-[11px] text-[#94A3B8]">
        Location and first comment aren&apos;t sent yet; add them in Instagram after posting.
      </p>
    </div>
  );
}

function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="flex rounded-xl border border-[#263244] bg-[#0B111A] p-1">
      {options.map(([v, label]) => (
        <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v}
          className={cn("flex-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors duration-150", value === v ? "bg-[#1C2A3D] text-[#F5F7FA]" : "text-[#94A3B8] hover:text-[#F5F7FA]")}>
          {label}
        </button>
      ))}
    </div>
  );
}

function HashtagInput({ tags, onChange, suggestions, max = LIMITS.tags }: { tags: string[]; onChange: (t: string[]) => void; suggestions: string[]; max?: number }) {
  const [draft, setDraft] = useState("");
  const add = (raw: string) => {
    const next = raw.split(/[\s,]+/).map(cleanTag).filter(Boolean);
    if (next.length) onChange([...new Set([...tags, ...next])].slice(0, max));
    setDraft("");
  };
  const unused = suggestions.filter((s) => !tags.some((t) => t.toLowerCase() === s.toLowerCase()));
  return (
    <Field label="Hashtags" count={tags.length} max={max}>
      <div className={cn(inputCls, "flex flex-wrap items-center gap-1.5 py-2")}>
        {tags.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-lg bg-[#54D045]/10 px-2 py-0.5 text-xs text-[#8fe383]">
            #{t}
            <button type="button" onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove #${t}`} className="text-[#8fe383]/70 hover:text-[#F5F7FA]"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={tags.length ? "" : "Type a tag and press Enter"}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "," || e.key === " ") {
              e.preventDefault();
              add(draft);
            } else if (e.key === "Backspace" && !draft && tags.length) onChange(tags.slice(0, -1));
          }}
          onBlur={() => draft && add(draft)}
          className="min-w-[8rem] flex-1 bg-transparent text-sm text-[#F5F7FA] placeholder:text-[#4B5B72] focus:outline-none" aria-label="Add hashtag" />
      </div>
      {unused.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[#64748B]">From your title:</span>
          {unused.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="inline-flex items-center gap-0.5 rounded-lg border border-[#263244] px-2 py-0.5 text-[11px] text-[#94A3B8] transition-colors hover:border-[#54D045]/40 hover:text-[#8fe383]">
              <Plus className="h-3 w-3" />#{s}
            </button>
          ))}
        </div>
      )}
    </Field>
  );
}

/* ── AI assistant ───────────────────────────────────────────────────── */

type Action = "title" | "caption" | "hashtags" | "engaging" | "professional" | "casual" | "rewrite";

function AiAssistant({ clip, platform, current, apply, addTags, target, setTarget }: {
  clip: Clip; platform: Pid; current: string; apply: (t: string) => void; addTags: (t: string[]) => void;
  target?: "title" | "description"; setTarget?: (t: "title" | "description") => void;
}) {
  const [loading, setLoading] = useState<Action | null>(null);
  const [result, setResult] = useState<{ text?: string; hashtags?: string[] } | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(action: Action) {
    setLoading(action);
    setErr(null);
    setResult(null);
    try {
      const out = await call<{ text?: string; hashtags?: string[] }>(`/api/v1/clips/${clip.id}/copy-suggestions`, {
        method: "POST",
        body: JSON.stringify({ platform, action, ...(current.trim() ? { current } : {}) }),
      });
      setResult(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "AI writing failed.");
    } finally {
      setLoading(null);
    }
  }

  const tone = !current.trim();
  const btn = (action: Action, label: string, disabled = false) => (
    <button key={action} type="button" onClick={() => run(action)} disabled={loading !== null || disabled}
      title={disabled ? "Write something first" : undefined}
      className="inline-flex items-center gap-1 rounded-lg border border-[#263244] bg-[#0B111A] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors duration-150 hover:border-[#54D045]/40 hover:text-[#8fe383] disabled:opacity-40">
      {loading === action && <Loader2 className="h-3 w-3 animate-spin" />}{label}
    </button>
  );

  return (
    <div className="rounded-2xl border border-[#263244] bg-gradient-to-br from-[#54D045]/[0.06] to-transparent p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 text-[#54D045]" />
        <span className="text-xs font-semibold">AI assistant</span>
        <span className="text-[11px] text-[#64748B]">uses what&apos;s said in the clip</span>
        {platform === "youtube" && target && setTarget && (
          <span className="ml-auto flex items-center gap-1 text-[11px] text-[#64748B]">
            Edits
            <select value={target} onChange={(e) => setTarget(e.target.value as "title" | "description")} className="rounded-md border border-[#263244] bg-[#0B111A] px-1.5 py-0.5 text-[11px] text-[#CBD5E1] focus:outline-none">
              <option value="title">Title</option>
              <option value="description">Description</option>
            </select>
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {platform === "youtube" && btn("title", "Generate title")}
        {btn("caption", platform === "youtube" ? "Generate description" : "Generate caption")}
        {btn("hashtags", "Generate hashtags")}
        {btn("engaging", "Make it engaging", tone)}
        {btn("professional", "Professional tone", tone)}
        {btn("casual", "Casual tone", tone)}
        {btn("rewrite", "Rewrite", tone)}
      </div>
      {err && <p className="mt-2 text-[11px] text-[#F87171]">{err}</p>}
      {result && (
        <div className="mt-3 rounded-xl border border-[#54D045]/30 bg-[#0B111A] p-3">
          {result.text && <p className="whitespace-pre-wrap text-sm text-[#F5F7FA]">{result.text}</p>}
          {!!result.hashtags?.length && <p className="mt-1.5 text-xs text-[#8fe383]">{tagStr(result.hashtags)}</p>}
          <div className="mt-2.5 flex flex-wrap gap-2">
            {result.text && (
              <button type="button" onClick={() => {
                setUndo(current);
                apply(result.text ?? "");
                setResult(null);
              }} className="rounded-lg bg-[#54D045] px-2.5 py-1 text-[11px] font-semibold text-[#0B1120] hover:bg-[#62dd52]">
                Use {platform === "youtube" ? `as ${target}` : "this"}
              </button>
            )}
            {!!result.hashtags?.length && (
              <button type="button" onClick={() => addTags(result.hashtags ?? [])} className="rounded-lg border border-[#54D045]/40 px-2.5 py-1 text-[11px] font-medium text-[#8fe383] hover:bg-[#54D045]/10">Add hashtags</button>
            )}
            <button type="button" onClick={() => setResult(null)} className="rounded-lg px-2.5 py-1 text-[11px] text-[#94A3B8] hover:text-[#F5F7FA]">Discard</button>
          </div>
        </div>
      )}
      {undo !== null && !result && (
        <button type="button" onClick={() => {
          apply(undo);
          setUndo(null);
        }} className="mt-2 inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-[#F5F7FA]">
          <Undo2 className="h-3 w-3" /> Undo AI change
        </button>
      )}
    </div>
  );
}

/* ── Previews ───────────────────────────────────────────────────────── */

function PhonePreview({ clip, platform, content, videoRef, account, avatar }: { clip: Clip; platform: Pid; content: Content; videoRef?: React.RefObject<HTMLVideoElement | null>; account?: string | null; avatar?: string | null }) {
  const name = account ?? (platform === "youtube" ? "Your channel" : "your_account");
  const text = platform === "youtube" ? content.youtube.title : content.instagram.caption;
  const tags = content[platform].hashtags;
  return (
    <div className="relative mx-auto aspect-[9/16] w-full max-w-[280px] overflow-hidden rounded-[22px] border border-[#263244] bg-black shadow-xl">
      {clip.download_url ? (
        <video ref={videoRef} src={clip.download_url} poster={clip.thumbnail_url ?? undefined} muted loop playsInline autoPlay={!videoRef}
          className="absolute inset-0 h-full w-full object-cover"
          onLoadedMetadata={(e) => {
            if (platform === "instagram" && content.instagram.cover_offset_ms) e.currentTarget.currentTime = content.instagram.cover_offset_ms / 1000;
          }} />
      ) : clip.thumbnail_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={clip.thumbnail_url} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : null}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-3 pt-16">
        <div className="mb-1.5 flex items-center gap-2">
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatar} alt="" referrerPolicy="no-referrer" className="h-6 w-6 rounded-full object-cover" />
          ) : (
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/20 text-[10px] font-semibold">{name.replace(/^@/, "").slice(0, 1).toUpperCase()}</span>
          )}
          <span className="truncate text-xs font-semibold">{platform === "instagram" ? name.replace(/^@?/, "") : `@${name.replace(/\s+/g, "")}`}</span>
          <span className="rounded border border-white/60 px-1.5 text-[9px] font-semibold">{platform === "youtube" ? "Subscribe" : "Follow"}</span>
        </div>
        <p className={cn("text-xs leading-snug text-white", platform === "instagram" ? "line-clamp-2" : "line-clamp-2 font-medium")}>
          {text || <span className="italic text-white/50">{platform === "youtube" ? "No title yet" : "No caption yet"}</span>}
        </p>
        {tags.length > 0 && <p className="mt-0.5 line-clamp-1 text-[11px] text-white/80">{tagStr(tags)}</p>}
      </div>
      <div className="absolute bottom-20 right-2 flex flex-col items-center gap-3 text-white/90">
        <Heart className="h-5 w-5" /><MessageCircle className="h-5 w-5" /><Share2 className="h-5 w-5" />
      </div>
      <span className="absolute left-2 top-2"><PIcon id={platform} size="sm" /></span>
    </div>
  );
}

function PreviewStep({ clip, selected, content, conn }: { clip: Clip; selected: Pid[]; content: Content; conn: (p: string) => PlatformConnection | undefined }) {
  const [p, setP] = useState<Pid>(selected[0]);
  const active = selected.includes(p) ? p : selected[0];
  const y = content.youtube;
  const i = content.instagram;
  return (
    <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <div>
        <div className="mb-3 flex gap-1 rounded-xl border border-[#263244] bg-[#111A26] p-1">
          {selected.map((x) => (
            <button key={x} type="button" onClick={() => setP(x)} aria-pressed={active === x}
              className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors", active === x ? "bg-[#1C2A3D] text-[#F5F7FA]" : "text-[#94A3B8]")}>
              <PIcon id={x} size="sm" /> {x === "youtube" ? "YouTube" : "Instagram"}
            </button>
          ))}
        </div>
        <PhonePreview key={active} clip={clip} platform={active} content={content} account={conn(active)?.account_name} avatar={conn(active)?.avatar_url} />
      </div>
      <div className="space-y-4">
        <div className="rounded-2xl border border-[#263244] bg-[#111A26] p-4">
          <div className="mb-3 flex items-center gap-2"><PIcon id={active} /><div><p className="text-sm font-semibold">{META[active].label}</p><p className="text-xs text-[#94A3B8]">{conn(active)?.account_name ?? "Connected account"}</p></div></div>
          {active === "youtube" ? (
            <dl className="space-y-3 text-sm">
              <Row k="Title" v={y.title || "—"} />
              <Row k="Description" v={[y.description, tagStr(y.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
              <Row k="Visibility" v={y.privacy.charAt(0).toUpperCase() + y.privacy.slice(1)} />
              <Row k="Audience" v={y.made_for_kids ? "Made for kids" : "Not made for kids"} />
            </dl>
          ) : (
            <dl className="space-y-3 text-sm">
              <Row k="Caption" v={[i.caption, tagStr(i.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
              <Row k="Cover frame" v={`${(i.cover_offset_ms / 1000).toFixed(1)}s into the clip`} />
            </dl>
          )}
        </div>
        <Checklist selected={selected} content={content} />
      </div>
    </div>
  );
}

function Row({ k, v, pre }: { k: string; v: string; pre?: boolean }) {
  return (
    <div>
      <dt className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">{k}</dt>
      <dd className={cn("mt-0.5 text-[#E2E8F0]", pre && "whitespace-pre-wrap break-words")}>{v}</dd>
    </div>
  );
}

function Checklist({ selected, content }: { selected: Pid[]; content: Content }) {
  return (
    <div className="rounded-2xl border border-[#263244] bg-[#111A26] p-4">
      <p className="mb-3 text-xs font-semibold">Readiness check</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {selected.map((p) => {
          const issues = problems(p, content);
          const c = content[p];
          const ok: string[] = p === "youtube"
            ? [content.youtube.title.trim() && "Title ready", content.youtube.description.trim() ? "Description ready" : null, c.hashtags.length ? `${c.hashtags.length} hashtags` : null].filter(Boolean) as string[]
            : [content.instagram.caption.trim() && "Caption ready", c.hashtags.length ? `${c.hashtags.length} hashtags` : null].filter(Boolean) as string[];
          const soft = p === "youtube" && !content.youtube.description.trim() ? ["No description (optional)"] : !c.hashtags.length ? ["No hashtags (optional)"] : [];
          return (
            <div key={p}>
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium"><PIcon id={p} size="sm" />{p === "youtube" ? "YouTube" : "Instagram"}</p>
              <ul className="space-y-1 text-xs">
                {issues.map((x) => <li key={x} className="flex items-center gap-1.5 text-[#F87171]"><XCircle className="h-3.5 w-3.5" />{x}</li>)}
                {ok.map((x) => <li key={x} className="flex items-center gap-1.5 text-[#8fe383]"><CheckCircle2 className="h-3.5 w-3.5" />{x}</li>)}
                {soft.map((x) => <li key={x} className="flex items-center gap-1.5 text-[#94A3B8]"><AlertCircle className="h-3.5 w-3.5" />{x}</li>)}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Step 4: confirm / schedule ─────────────────────────────────────── */

function ConfirmStep({ clip, selected, content, conn, invalid, scheduling, setScheduling, busy, onSchedule }: {
  clip: Clip; selected: Pid[]; content: Content; conn: (p: string) => PlatformConnection | undefined; invalid: Pid[];
  scheduling: boolean; setScheduling: (b: boolean) => void; busy: string | null; onSchedule: (slots: Record<Pid, string | null>, tz: string) => void;
}) {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [tz, setTz] = useState(localTz);
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [localTz];
    } catch {
      return [localTz];
    }
  }, [localTz]);
  const [slots, setSlots] = useState<Record<string, { date: string; time: string }>>(() => Object.fromEntries(selected.map((p) => [p, defaultSlot(localTz)])));
  const [schedErr, setSchedErr] = useState<string | null>(null);

  function submitSchedule() {
    const out: Record<string, string | null> = {};
    for (const p of selected) {
      const s = slots[p] ?? defaultSlot(tz);
      const iso = zonedToUtc(s.date, s.time, tz);
      if (!iso) return setSchedErr("Pick a valid date and time for every platform.");
      if (new Date(iso).getTime() < Date.now() + 2 * 60 * 1000) return setSchedErr(`${META[p].label}: pick a time at least a few minutes from now.`);
      out[p] = iso;
    }
    setSchedErr(null);
    onSchedule(out as Record<Pid, string | null>, tz);
  }

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <h3 className="text-xl font-semibold">{scheduling ? "Schedule your post" : "Ready to publish?"}</h3>
      <p className="mt-1 text-sm text-[#94A3B8]">{clip.title}</p>

      {invalid.length > 0 && (
        <div role="alert" className="mt-4 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 p-3 text-xs text-[#FCA5A5]">
          Fix these before publishing:
          <ul className="mt-1 list-disc pl-5">{invalid.flatMap((p) => problems(p, content).map((x) => <li key={p + x}>{META[p].label}: {x}</li>))}</ul>
        </div>
      )}

      <ul className="mt-5 space-y-2">
        {selected.map((p) => (
          <li key={p} className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#263244] bg-[#111A26] p-3">
            <PIcon id={p} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{META[p].label} <span className="font-normal text-[#94A3B8]">· {conn(p)?.account_name ?? "Connected"}</span></p>
              <p className="truncate text-xs text-[#94A3B8]">{p === "youtube" ? content.youtube.title : content.instagram.caption.split("\n")[0]}</p>
            </div>
            {scheduling && (
              <div className="flex w-full gap-2 sm:w-auto">
                <input type="date" value={slots[p]?.date ?? ""} onChange={(e) => setSlots((s) => ({ ...s, [p]: { ...(s[p] ?? defaultSlot(tz)), date: e.target.value } }))}
                  className={cn(inputCls, "w-full py-1.5 text-xs [color-scheme:dark] sm:w-36")} aria-label={`${META[p].label} date`} />
                <input type="time" value={slots[p]?.time ?? ""} onChange={(e) => setSlots((s) => ({ ...s, [p]: { ...(s[p] ?? defaultSlot(tz)), time: e.target.value } }))}
                  className={cn(inputCls, "w-full py-1.5 text-xs [color-scheme:dark] sm:w-28")} aria-label={`${META[p].label} time`} />
              </div>
            )}
          </li>
        ))}
      </ul>

      {scheduling && (
        <div className="mt-4 space-y-3 rounded-2xl border border-[#263244] bg-[#111A26] p-4">
          <Field label="Time zone">
            <select value={tz} onChange={(e) => setTz(e.target.value)} className={cn(inputCls, "py-2 text-xs")}>
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </Field>
          <p className="text-[11px] text-[#64748B]">
            Scheduled posts appear in the Content Scheduler. Scheduled YouTube posts go out as Public; Instagram uses the first frame as cover.
          </p>
          {schedErr && <p className="text-xs text-[#F87171]">{schedErr}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setScheduling(false)} disabled={busy !== null} className="h-9 rounded-xl px-4 text-sm text-[#94A3B8] hover:text-[#F5F7FA]">Cancel</button>
            <button type="button" onClick={submitSchedule} disabled={busy !== null}
              className="flex h-9 items-center gap-1.5 rounded-xl bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dd52] disabled:opacity-50">
              {busy === "schedule" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />} Schedule {selected.length} post{selected.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Progress ───────────────────────────────────────────────────────── */

const STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: "Queued", tone: "text-[#94A3B8]" },
  processing: { label: "Uploading & processing…", tone: "text-[#38BDF8]" },
  posted: { label: "Published", tone: "text-[#8fe383]" },
  failed: { label: "Failed", tone: "text-[#F87171]" },
};

function ProgressView({ clip, platforms, conn, onRetry, retrying, error }: {
  clip: Clip; platforms: Pid[]; conn: (p: string) => PlatformConnection | undefined; onRetry: (failed: Pid[]) => void; retrying: boolean; error: string | null;
}) {
  const [pubs, setPubs] = useState<ClipPublication[]>([]);
  const [tick, setTick] = useState(0);
  const latest = (p: Pid) => pubs.find((x) => x.platform === p);
  const finished = platforms.every((p) => ["posted", "failed"].includes(latest(p)?.status ?? ""));

  useEffect(() => {
    let cancelled = false;
    const load = () => call<ClipPublication[]>(`/api/v1/clips/${clip.id}/publications`).then((d) => !cancelled && setPubs(d ?? [])).catch(() => undefined);
    void load();
    const t = setInterval(() => {
      if (!finished) void load();
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [clip.id, finished, tick]);

  const failed = platforms.filter((p) => latest(p)?.status === "failed");
  const posted = platforms.filter((p) => latest(p)?.status === "posted");

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <h3 className="text-xl font-semibold">{finished ? (failed.length ? "Publishing finished with errors" : "Published!") : "Publishing your clip…"}</h3>
      <p className="mt-1 text-sm text-[#94A3B8]">{finished ? `${posted.length} of ${platforms.length} published.` : "This can take a minute or two. You can close this window; publishing continues in the background."}</p>
      <ul className="mt-5 space-y-2">
        {platforms.map((p) => {
          const pub = latest(p);
          const st = STATUS[pub?.status ?? "pending"] ?? STATUS.pending;
          return (
            <li key={p} className="rounded-2xl border border-[#263244] bg-[#111A26] p-4">
              <div className="flex items-center gap-3">
                <PIcon id={p} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{META[p].label} <span className="font-normal text-[#94A3B8]">· {conn(p)?.account_name ?? ""}</span></p>
                  <p className={cn("mt-0.5 flex items-center gap-1.5 text-xs font-medium", st.tone)}>
                    {pub?.status === "posted" ? <CheckCircle2 className="h-3.5 w-3.5" /> : pub?.status === "failed" ? <XCircle className="h-3.5 w-3.5" /> : <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {st.label}
                  </p>
                </div>
                {pub?.status === "posted" && pub.platform_post_url && (
                  <a href={pub.platform_post_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-[#263244] px-2.5 py-1 text-xs text-[#CBD5E1] hover:text-[#F5F7FA]">
                    View <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {pub?.status === "failed" && (
                  <button type="button" disabled={retrying} onClick={() => {
                    onRetry([p]);
                    setTimeout(() => setTick((t) => t + 1), 800);
                  }} className="inline-flex items-center gap-1 rounded-lg border border-[#F87171]/40 px-2.5 py-1 text-xs text-[#FCA5A5] hover:bg-[#F87171]/10 disabled:opacity-50">
                    <RefreshCw className={cn("h-3 w-3", retrying && "animate-spin")} /> Retry
                  </button>
                )}
              </div>
              {pub?.status === "failed" && pub.error_message && <p className="mt-2 rounded-lg bg-[#F87171]/[0.07] px-3 py-2 text-xs text-[#FCA5A5]">{pub.error_message}</p>}
            </li>
          );
        })}
      </ul>
      {failed.length > 1 && (
        <button type="button" disabled={retrying} onClick={() => {
          onRetry(failed);
          setTimeout(() => setTick((t) => t + 1), 800);
        }} className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#FCA5A5] hover:underline disabled:opacity-50">
          <RefreshCw className="h-3.5 w-3.5" /> Retry all failed ({failed.length})
        </button>
      )}
      {error && <p className="mt-3 text-xs text-[#F87171]">{error}</p>}
      <p className="mt-4 flex items-center gap-1.5 text-[11px] text-[#64748B]"><Hash className="h-3 w-3" />Retrying only re-sends failed platforms; published ones aren&apos;t posted twice.</p>
    </div>
  );
}

function ScheduledView({ as, count }: { as: "draft" | "scheduled"; count: number }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#54D045]/10"><CalendarClock className="h-6 w-6 text-[#54D045]" /></span>
      <h3 className="mt-4 text-xl font-semibold">{as === "draft" ? "Saved as draft" : "Scheduled"}</h3>
      <p className="mt-1 text-sm text-[#94A3B8]">
        {as === "draft" ? `${count} draft${count === 1 ? "" : "s"} saved` : `${count} post${count === 1 ? "" : "s"} scheduled`} in the Content Scheduler.
      </p>
      <Link href="/scheduler" className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-[#263244] px-4 py-2 text-sm text-[#CBD5E1] hover:text-[#F5F7FA]">Open scheduler <ArrowRight className="h-4 w-4" /></Link>
    </div>
  );
}
