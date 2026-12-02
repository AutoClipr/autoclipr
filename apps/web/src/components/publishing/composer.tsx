"use client";

/**
 * Shared publishing composer: per-platform editors, AI assistant, hashtag
 * input and live phone preview. Used by the Publish popup and the scheduler,
 * so both flows look and behave the same.
 */

import { useRef, useState } from "react";
import { AlertCircle, Check, CheckCircle2, Copy, Heart, Loader2, MessageCircle, Plus, Share2, Sparkles, Undo2, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { PlatformLogo } from "@/components/platform-logo";
import { apiFetch, type Clip, type PlatformConnection } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";

export type Pid = "youtube" | "instagram" | "facebook";
export type YtContent = { title: string; description: string; hashtags: string[]; privacy: "public" | "unlisted" | "private"; made_for_kids: boolean };
export type IgContent = { caption: string; hashtags: string[]; cover_offset_ms: number };
export type FbContent = { description: string; hashtags: string[] };
export type Content = { youtube: YtContent; instagram: IgContent; facebook: FbContent };
/** Short tab / label name per platform. */
export const PNAME: Record<Pid, string> = { youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" };
/** Starting content for a clip title, shared by the publish popup and the scheduler. */
export const emptyContent = (title: string): Content => ({
  youtube: { title: title.slice(0, 100), description: "", hashtags: [], privacy: "public", made_for_kids: false },
  instagram: { caption: title, hashtags: [], cover_offset_ms: 0 },
  facebook: { description: title, hashtags: [] },
});
export type Step = 0 | 1 | 2 | 3;
export type Phase = "compose" | "progress" | "scheduled";

/* ── Platform catalogue ─────────────────────────────────────────────── */


export const CATALOG: { id: string; label: string; bg: string; publishable: boolean }[] = [
  { id: "instagram", label: "Instagram Reels", bg: "bg-gradient-to-br from-purple-600 via-pink-500 to-orange-400", publishable: true },
  { id: "youtube", label: "YouTube Shorts", bg: "bg-red-600", publishable: true },
  { id: "facebook", label: "Facebook Reels", bg: "bg-blue-600", publishable: true },
  { id: "tiktok", label: "TikTok", bg: "bg-black border border-white/20", publishable: false },
  { id: "linkedin", label: "LinkedIn", bg: "bg-[#0A66C2]", publishable: false },
  { id: "x", label: "X", bg: "bg-black border border-white/20", publishable: false },
];
export const META = Object.fromEntries(CATALOG.map((c) => [c.id, c]));

export function PIcon({ id, size = "md" }: { id: string; size?: "sm" | "md" | "lg" }) {
  return <PlatformLogo id={id} size={size} />;
}

/* ── Limits & validation ────────────────────────────────────────────── */

export const LIMITS = { ytTitle: 100, ytDesc: 4500, igCaption: 2200, fbDesc: 2200, tags: 30 };
export const tagStr = (tags: string[]) => tags.map((t) => `#${t}`).join(" ");
export const ytDescLen = (c: YtContent) => c.description.length + (c.hashtags.length ? tagStr(c.hashtags).length + 2 : 0);
export const igLen = (c: IgContent) => c.caption.length + (c.hashtags.length ? tagStr(c.hashtags).length + 2 : 0);
export const fbLen = (c: FbContent) => c.description.length + (c.hashtags.length ? tagStr(c.hashtags).length + 2 : 0);

export function problems(p: Pid, c: Content): string[] {
  const out: string[] = [];
  if (p === "youtube") {
    const y = c.youtube;
    if (!y.title.trim()) out.push("Title is required");
    if (y.title.length > LIMITS.ytTitle) out.push(`Title is over ${LIMITS.ytTitle} characters`);
    if (ytDescLen(y) > LIMITS.ytDesc) out.push(`Description + hashtags are over ${LIMITS.ytDesc} characters`);
    if (y.hashtags.length > LIMITS.tags) out.push(`More than ${LIMITS.tags} hashtags`);
  } else if (p === "facebook") {
    const f = c.facebook;
    if (!f.description.trim()) out.push("Description is required");
    if (fbLen(f) > LIMITS.fbDesc) out.push(`Description + hashtags are over ${LIMITS.fbDesc} characters`);
    if (f.hashtags.length > LIMITS.tags) out.push(`More than ${LIMITS.tags} hashtags`);
  } else {
    const i = c.instagram;
    if (!i.caption.trim()) out.push("Caption is required");
    if (igLen(i) > LIMITS.igCaption) out.push(`Caption + hashtags are over ${LIMITS.igCaption} characters`);
    if (i.hashtags.length > LIMITS.tags) out.push(`Instagram allows at most ${LIMITS.tags} hashtags`);
  }
  return out;
}

export const cleanTag = (t: string) => t.replace(/^#+/, "").replace(/[^\p{L}\p{M}\p{N}_]/gu, "").slice(0, 60);

/** Free, relevant suggestions from the clip's own title (no generic "viral" tags). */
export const STOP = new Set("the a an and or but of to in on for with at by from is are was were be been this that it its as how why what when who your you my our we i me us they them their into about than then just so do does did not no yes can will".split(" "));
export function titleTags(title: string, platform: Pid): string[] {
  const words = (title.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w));
  const tags = words.slice(0, 6).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return [...new Set([...tags, platform === "youtube" ? "Shorts" : "Reels"])];
}

/* ── Time zones ─────────────────────────────────────────────────────── */

export function tzOffsetMs(utcMs: number, tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]),
  );
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - utcMs;
}
/** "2026-12-02" + "18:30" in tz → UTC ISO. */
export function zonedToUtc(date: string, time: string, tz: string): string | null {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) return null;
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz);
  return new Date(utc).toISOString();
}
export function defaultSlot(tz: string) {
  const t = new Date(Date.now() + 60 * 60 * 1000);
  t.setMinutes(t.getMinutes() < 30 ? 30 : 60, 0, 0);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/* ── API helpers ────────────────────────────────────────────────────── */

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(path, { ...init, token, skipGlobalLoader: true });
  if (!res.success) throw new Error(res.error?.message ?? "Something went wrong.");
  return res.data as T;
}


/* ── Step 2: composer ───────────────────────────────────────────────── */

export function ContentStep({ clip, selected, tab, setTab, content, setContent, initial, conn }: {
  clip: Clip; selected: Pid[]; tab: Pid; setTab: (p: Pid) => void; content: Content; setContent: React.Dispatch<React.SetStateAction<Content>>; initial: Content;
  /** Connected account per platform, for the preview's name and picture. */
  conn?: (p: string) => PlatformConnection | undefined;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const active = selected.includes(tab) ? tab : selected[0];
  const videoRef = useRef<HTMLVideoElement>(null);

  function copyToAll() {
    setContent((c) => {
      // One text + tags from the active platform, written into every other one.
      const text = active === "youtube" ? [c.youtube.title, c.youtube.description].filter((x) => x.trim()).join("\n\n")
        : active === "instagram" ? c.instagram.caption : c.facebook.description;
      const tags = [...c[active].hashtags];
      const next: Content = { youtube: { ...c.youtube }, instagram: { ...c.instagram }, facebook: { ...c.facebook } };
      if (active !== "youtube") {
        const [first, ...rest] = text.split("\n");
        next.youtube.title = first.trim().slice(0, LIMITS.ytTitle);
        next.youtube.description = rest.join("\n").trim();
        next.youtube.hashtags = tags;
      }
      if (active !== "instagram") next.instagram = { ...next.instagram, caption: text.slice(0, LIMITS.igCaption), hashtags: tags };
      if (active !== "facebook") next.facebook = { description: text.slice(0, LIMITS.fbDesc), hashtags: tags };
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
                  <PIcon id={p} size="sm" /> {PNAME[p]}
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
        ) : active === "facebook" ? (
          <FacebookEditor clip={clip} c={content.facebook} set={(f) => setContent((c) => ({ ...c, facebook: { ...c.facebook, ...f } }))} />
        ) : (
          <InstagramEditor clip={clip} c={content.instagram} videoRef={videoRef} set={(i) => setContent((c) => ({ ...c, instagram: { ...c.instagram, ...i } }))} />
        )}
      </div>

      {/* Live preview */}
      <aside className="hidden bg-[#0B111A] p-6 lg:block">
        <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Live preview</p>
        <PhonePreview clip={clip} platform={active} content={content} videoRef={videoRef} account={conn?.(active)?.account_name} avatar={conn?.(active)?.avatar_url} />
      </aside>
    </div>
  );
}

export function Field({ label, count, max, required, hint, children }: { label: string; count?: number; max?: number; required?: boolean; hint?: string; children: React.ReactNode }) {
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

export const inputCls = "w-full rounded-xl border border-[#263244] bg-[#0B111A] px-3 py-2.5 text-sm text-[#F5F7FA] placeholder:text-[#4B5B72] transition-colors duration-150 focus:border-[#54D045]/60 focus:outline-none focus:ring-2 focus:ring-[#54D045]/15";

export function YoutubeEditor({ clip, c, set }: { clip: Clip; c: YtContent; set: (y: Partial<YtContent>) => void }) {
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

export function InstagramEditor({ clip, c, set, videoRef }: { clip: Clip; c: IgContent; set: (i: Partial<IgContent>) => void; videoRef: React.RefObject<HTMLVideoElement | null> }) {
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

export function FacebookEditor({ clip, c, set }: { clip: Clip; c: FbContent; set: (f: Partial<FbContent>) => void }) {
  return (
    <div className="space-y-4">
      <AiAssistant clip={clip} platform="facebook" current={c.description} apply={(description) => set({ description: description.slice(0, LIMITS.fbDesc) })}
        addTags={(tags) => set({ hashtags: [...new Set([...c.hashtags, ...tags])].slice(0, LIMITS.tags) })} />
      <Field label="Description" required count={fbLen(c)} max={LIMITS.fbDesc} hint="Facebook Reels have no title: this text is the post. The first line shows before “See more”.">
        <textarea value={c.description} onChange={(e) => set({ description: e.target.value })} rows={6} placeholder="Describe your Reel…" className={cn(inputCls, "resize-y")} />
      </Field>
      <HashtagInput tags={c.hashtags} onChange={(hashtags) => set({ hashtags })} suggestions={titleTags(clip.title ?? "", "facebook")} />
      <p className="rounded-xl border border-[#263244] bg-[#111A26] px-3 py-2 text-[11px] text-[#94A3B8]">
        Posts as a Reel on your connected Facebook Page. Facebook picks the cover frame.
      </p>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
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

export function HashtagInput({ tags, onChange, suggestions, max = LIMITS.tags }: { tags: string[]; onChange: (t: string[]) => void; suggestions: string[]; max?: number }) {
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

export type Action = "title" | "caption" | "hashtags" | "engaging" | "professional" | "casual" | "rewrite";

export function AiAssistant({ clip, platform, current, apply, addTags, target, setTarget }: {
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

  if (!clip.id) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-[#263244] bg-[#111A26] p-3 text-[11px] text-[#94A3B8]">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
        AI writing reads the clip&apos;s transcript, so it&apos;s available for clips from your AutoClipr library, not uploaded videos.
      </div>
    );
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
        <span className="text-[11px] text-[#64748B]">Generate engaging content from your clip</span>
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

export function PhonePreview({ clip, platform, content, videoRef, account, avatar }: { clip: Clip; platform: Pid; content: Content; videoRef?: React.RefObject<HTMLVideoElement | null>; account?: string | null; avatar?: string | null }) {
  const name = account ?? (platform === "youtube" ? "Your channel" : "your_account");
  const text = platform === "youtube" ? content.youtube.title : platform === "facebook" ? content.facebook.description : content.instagram.caption;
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
          <span className="truncate text-xs font-semibold">{platform === "instagram" ? name.replace(/^@?/, "") : platform === "facebook" ? name : `@${name.replace(/\s+/g, "")}`}</span>
          <span className="rounded border border-white/60 px-1.5 text-[9px] font-semibold">{platform === "youtube" ? "Subscribe" : "Follow"}</span>
        </div>
        <p className={cn("text-xs leading-snug text-white", platform === "youtube" ? "line-clamp-2 font-medium" : "line-clamp-2")}>
          {text || <span className="italic text-white/50">{platform === "youtube" ? "No title yet" : platform === "facebook" ? "No description yet" : "No caption yet"}</span>}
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

export function PreviewStep({ clip, selected, content, conn }: { clip: Clip; selected: Pid[]; content: Content; conn: (p: string) => PlatformConnection | undefined }) {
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
              <PIcon id={x} size="sm" /> {PNAME[x]}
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
          ) : active === "facebook" ? (
            <dl className="space-y-3 text-sm">
              <Row k="Description" v={[content.facebook.description, tagStr(content.facebook.hashtags)].filter(Boolean).join("\n\n") || "—"} pre />
              <Row k="Posted to" v="Your Facebook Page, as a Reel" />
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

export function Row({ k, v, pre }: { k: string; v: string; pre?: boolean }) {
  return (
    <div>
      <dt className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">{k}</dt>
      <dd className={cn("mt-0.5 text-[#E2E8F0]", pre && "whitespace-pre-wrap break-words")}>{v}</dd>
    </div>
  );
}

export function Checklist({ selected, content }: { selected: Pid[]; content: Content }) {
  return (
    <div className="rounded-2xl border border-[#263244] bg-[#111A26] p-4">
      <p className="mb-3 text-xs font-semibold">Readiness check</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {selected.map((p) => {
          const issues = problems(p, content);
          const c = content[p];
          const ok: string[] = p === "youtube"
            ? [content.youtube.title.trim() && "Title ready", content.youtube.description.trim() ? "Description ready" : null, c.hashtags.length ? `${c.hashtags.length} hashtags` : null].filter(Boolean) as string[]
            : [(p === "facebook" ? content.facebook.description : content.instagram.caption).trim() && (p === "facebook" ? "Description ready" : "Caption ready"), c.hashtags.length ? `${c.hashtags.length} hashtags` : null].filter(Boolean) as string[];
          const soft = p === "youtube" && !content.youtube.description.trim() ? ["No description (optional)"] : !c.hashtags.length ? ["No hashtags (optional)"] : [];
          return (
            <div key={p}>
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium"><PIcon id={p} size="sm" />{PNAME[p]}</p>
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

