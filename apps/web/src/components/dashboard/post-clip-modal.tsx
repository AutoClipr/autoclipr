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
import { AccountAvatar, PlatformLogo } from "@/components/platform-logo";
import { apiFetch, type Clip, type ClipPublication, type PlatformConnection } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import {
  CATALOG, Checklist, ContentStep, Field, LIMITS, META, PIcon, PhonePreview, PreviewStep, Row, call, defaultSlot, inputCls, problems, tagStr, zonedToUtc,
  emptyContent, type Content, type Phase, type Pid, type Step,
} from "@/components/publishing/composer";
import { usePlatformAvailability } from "@/hooks/use-platform-availability";
import { PLATFORM_FEATURE, useFeatures } from "@/lib/feature-config";

type PostClipModalProps = { clip: Clip; open: boolean; onClose: () => void; onPosted?: () => void };

const draftKey = (id: string) => `autoclipr_publish_draft_${id}`;

/* ── Modal ──────────────────────────────────────────────────────────── */

export function PostClipModal({ clip, open, onClose, onPosted }: PostClipModalProps) {
  const { on: featureOn } = useFeatures();
  const { banned } = usePlatformAvailability();
  const [conns, setConns] = useState<PlatformConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Pid[]>([]);
  const [step, setStep] = useState<Step>(0);
  const [phase, setPhase] = useState<Phase>("compose");
  const initial = useMemo<Content>(() => emptyContent(clip.title ?? ""), [clip.title]);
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
      if (raw) {
        const d = JSON.parse(raw);
        setContent((c) => ({ youtube: { ...c.youtube, ...d.youtube }, instagram: { ...c.instagram, ...d.instagram }, facebook: { ...c.facebook, ...d.facebook } }));
      }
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
        const ready = (d ?? []).filter((c) => (c.platform === "youtube" || c.platform === "instagram" || c.platform === "facebook") && c.can_post !== false).map((c) => c.platform as Pid);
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
    if (platforms.includes("facebook")) out.facebook = { ...content.facebook, description: content.facebook.description.trim() };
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
        const f = content.facebook;
        const body = p === "youtube"
          ? { title: y.title.trim(), caption: y.description.trim(), hashtags: y.hashtags.join(" ") }
          : p === "facebook"
            ? { title: (clip.title ?? "").slice(0, 100), caption: f.description.trim(), hashtags: f.hashtags.join(" ") }
            : { title: (clip.title ?? "").slice(0, 100), caption: i.caption.trim(), hashtags: i.hashtags.join(" ") };
        await call("/api/v1/scheduled-posts", {
          method: "POST",
          body: JSON.stringify({
            clip_id: clip.id,
            ...body,
            targets: [{ platform: p, content: payloadContent([p]) }],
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
            <ContentStep clip={clip} selected={selected} tab={tab} setTab={setTab} content={content} setContent={setContent} initial={initial} conn={conn} />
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
                    {featureOn("post_scheduling") && <button type="button" disabled={busy !== null} onClick={() => saveToScheduler(null, Intl.DateTimeFormat().resolvedOptions().timeZone)}
                      className="hidden h-10 items-center gap-1.5 rounded-xl border border-[#263244] px-4 text-sm font-medium text-[#CBD5E1] transition hover:bg-[#162133] disabled:opacity-50 sm:flex">
                      {busy === "draft" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Save as draft
                    </button>}
                    {featureOn("post_scheduling") && <button type="button" disabled={busy !== null || invalid.length > 0} onClick={() => setScheduling(true)}
                      className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#54D045]/40 px-4 text-sm font-medium text-[#8fe383] transition hover:bg-[#54D045]/10 disabled:opacity-40 sm:flex-none">
                      <CalendarClock className="h-4 w-4" /> Schedule
                    </button>}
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
  // Feature Management: publishing as a whole, and each built platform, can be switched off.
  const { on } = useFeatures();
  if (!on("social_media_publishing")) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <Ban className="h-6 w-6 text-[#94A3B8]" />
        <p className="text-sm font-semibold text-[#F5F7FA]">Publishing is temporarily unavailable</p>
        <p className="max-w-sm text-xs text-[#94A3B8]">You can still download this clip and post it yourself. Please check back later.</p>
      </div>
    );
  }
  return (
    <div className="p-4 sm:p-6">
      <p className="mb-4 text-sm text-[#94A3B8]">Choose where this clip goes. You&apos;ll customise the text for each platform next.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {CATALOG.filter((p) => !(p.publishable && PLATFORM_FEATURE[p.id] && !on(PLATFORM_FEATURE[p.id]))).map((p) => {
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
              <p className="truncate text-xs text-[#94A3B8]">{p === "youtube" ? content.youtube.title : (p === "facebook" ? content.facebook.description : content.instagram.caption).split("\n")[0]}</p>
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
