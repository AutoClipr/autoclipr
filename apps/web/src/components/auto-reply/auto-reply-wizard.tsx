"use client";

/**
 * New / edit auto-reply: Content → Trigger → DM → Destination → Review.
 * State lives here for the whole flow, so Back never loses anything.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, Check, Film, Heart, Image as ImageIcon, Info, Link2, Loader2, Lock, MessageCircle, Plus, RefreshCw, Trash2, UserRound, X, Zap,
} from "lucide-react";
import { toast } from "sonner";
import Link from "next/link";
import { cn } from "@/lib/utils";
import {
  BUTTON_MAX, DM_MAX, MAX_REPLIES, REPLY_MAX, autoReplyApi, charCount, isHttpUrl, previewDm,
  type Automation, type AutomationDraft, type IgAccount, type IgMedia, type MediaScope,
} from "@/lib/auto-reply";

const STEPS = ["Content", "Trigger", "Message", "Destination", "Review"] as const;

type Props = {
  account: IgAccount;
  paidScopes: boolean;
  /** Existing automation being edited, or null for a new one. */
  editing: Automation | null;
  initial: AutomationDraft;
  /** Destinations already used by other automations, offered in step 4. */
  savedDestinations: { url: string; label: string | null }[];
  onClose: () => void;
  onSaved: () => void;
};

export function AutoReplyWizard({ account, paidScopes, editing, initial, savedDestinations, onClose, onSaved }: Props) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<AutomationDraft>(initial);
  const [media, setMedia] = useState<IgMedia[] | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [saving, setSaving] = useState<"draft" | "activate" | null>(null);
  const [touched, setTouched] = useState(false);
  const [mounted, setMounted] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const set = useCallback(<K extends keyof AutomationDraft>(key: K, value: AutomationDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
  }, []);

  const loadMedia = useCallback(async (refresh: boolean) => {
    setLoadingMedia(true);
    setMediaError(null);
    const res = await autoReplyApi<IgMedia[]>(`/media${refresh ? "?refresh=1" : ""}`);
    if (res.success && res.data) {
      setMedia(res.data);
      // First visit with an empty cache: fetch from Instagram once.
      if (!refresh && res.data.length === 0) void loadMedia(true);
    } else {
      setMediaError(res.error?.message ?? "Couldn't load your posts.");
      setMedia((m) => m ?? []);
    }
    setLoadingMedia(false);
  }, []);

  useEffect(() => {
    setMounted(true);
    void loadMedia(false);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [loadMedia]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    setTouched(false);
  }, [step]);

  const selectedMedia = useMemo(
    () => media?.find((m) => m.ig_media_id === draft.ig_media_id) ?? (draft.ig_media_id && editing ? {
      ig_media_id: draft.ig_media_id,
      caption: editing.media_caption,
      thumbnail_url: editing.media_thumbnail_url,
      permalink: editing.media_permalink,
      media_type: null, media_product_type: null, posted_at: null, like_count: null, comments_count: null,
    } : null),
    [media, draft.ig_media_id, editing],
  );

  const stepError = useMemo(() => validate(step, draft), [step, draft]);
  const firstInvalid = useMemo(() => [0, 1, 2, 3].find((s) => validate(s, draft) !== null) ?? null, [draft]);

  const next = () => {
    setTouched(true);
    if (stepError) return;
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const save = async (activate: boolean) => {
    if (firstInvalid !== null) {
      setStep(firstInvalid);
      setTouched(true);
      return;
    }
    setSaving(activate ? "activate" : "draft");
    const body = JSON.stringify({
      ...draft,
      ig_media_id: draft.media_scope === "specific_media" ? draft.ig_media_id : undefined,
      keywords: draft.trigger_type === "keywords" ? draft.keywords : [],
      public_replies: draft.public_replies_enabled ? draft.public_replies.map((r) => r.trim()).filter(Boolean) : [],
      destination_label: draft.destination_label.trim() || undefined,
      activate,
    });
    const res = editing
      ? await autoReplyApi<Automation>(`/automations/${editing.id}`, { method: "PUT", body })
      : await autoReplyApi<Automation>("/automations", { method: "POST", body });
    setSaving(null);
    if (!res.success) {
      toast.error(res.error?.message ?? "Couldn't save the automation.");
      return;
    }
    toast.success(activate ? "Auto-reply is live" : "Saved as draft");
    onSaved();
  };

  if (!mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-stretch justify-center bg-[#080F1C]/85 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auto-reply-title"
    >
      <div className="flex h-[100dvh] w-full min-w-0 flex-col overflow-hidden border-[#253244] bg-[#0B1220] sm:h-auto sm:max-h-[min(860px,92vh)] sm:max-w-2xl sm:rounded-2xl sm:border">
        {/* Header */}
        <div className="shrink-0 border-b border-[#1A2739] px-4 pb-4 pt-4 sm:px-6 sm:pt-5">
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <button type="button" onClick={() => setStep(step - 1)} className="-ml-1 rounded-lg p-1.5 text-[#94A3B8] hover:bg-[#1A2739] hover:text-[#F8FAFC]" aria-label="Back">
                <ArrowLeft className="h-5 w-5" />
              </button>
            ) : null}
            <h2 id="auto-reply-title" className="min-w-0 flex-1 truncate text-lg font-semibold text-[#F8FAFC]">
              {editing ? "Edit auto-reply" : "New auto-reply"}
            </h2>
            <button type="button" onClick={onClose} className="-mr-1 rounded-lg p-1.5 text-[#94A3B8] hover:bg-[#1A2739] hover:text-[#F8FAFC]" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-[#1A2739]" aria-hidden>
            <div className="h-full rounded-full bg-[#54D045] transition-all duration-300" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
          </div>
          <p className="mt-2 text-xs text-[#94A3B8]">
            Step {step + 1} of {STEPS.length} · <span className="text-[#CBD5E1]">{STEPS[step]}</span>
          </p>
        </div>

        {/* Body */}
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
          {step === 0 && (
            <ContentStep
              draft={draft}
              set={set}
              paidScopes={paidScopes}
              media={media}
              loading={loadingMedia}
              error={mediaError}
              onRefresh={() => loadMedia(true)}
            />
          )}
          {step === 1 && <TriggerStep draft={draft} set={set} />}
          {step === 2 && <MessageStep draft={draft} set={set} account={account} />}
          {step === 3 && <DestinationStep draft={draft} set={set} saved={savedDestinations} />}
          {step === 4 && <ReviewStep draft={draft} media={selectedMedia} account={account} onEdit={setStep} />}
          {touched && stepError ? (
            <p role="alert" className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{stepError}</p>
          ) : null}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-[#1A2739] bg-[#0B1220] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {step < STEPS.length - 1 ? (
            <div className="flex gap-2">
              {step > 0 ? (
                <button type="button" onClick={() => setStep(step - 1)} className="h-11 rounded-xl border border-[#253244] px-4 text-sm font-medium text-[#F8FAFC] hover:border-[#35445a]">
                  Back
                </button>
              ) : null}
              <button
                type="button"
                onClick={next}
                className={cn(
                  "h-11 flex-1 rounded-xl text-sm font-semibold transition",
                  stepError ? "bg-[#1A2739] text-[#64748B]" : "bg-[#54D045] text-[#070B12] hover:bg-[#62dc53]",
                )}
              >
                Next
              </button>
            </div>
          ) : (
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <button
                type="button"
                disabled={saving !== null}
                onClick={() => save(false)}
                className="h-11 rounded-xl border border-[#253244] px-4 text-sm font-medium text-[#F8FAFC] hover:border-[#35445a] disabled:opacity-60 sm:w-40"
              >
                {saving === "draft" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : editing && editing.status === "active" ? "Save changes" : "Save as draft"}
              </button>
              {editing?.status === "active" ? null : (
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => save(true)}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#54D045] text-sm font-semibold text-[#070B12] hover:bg-[#62dc53] disabled:opacity-60"
                >
                  {saving === "activate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} Activate
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function validate(step: number, d: AutomationDraft): string | null {
  if (step === 0) {
    if (d.media_scope === "specific_media" && !d.ig_media_id) return "Pick the post or reel to watch.";
  }
  if (step === 1) {
    if (d.trigger_type === "keywords" && d.keywords.length === 0) return "Add at least one keyword.";
  }
  if (step === 2) {
    if (!d.dm_text.trim()) return "Write the message to send.";
    if (charCount(d.dm_text) > DM_MAX) return `Keep the message under ${DM_MAX} characters.`;
    if (!d.button_label.trim()) return "Add a button label.";
    if (charCount(d.button_label) > BUTTON_MAX) return `Keep the button label under ${BUTTON_MAX} characters.`;
    if (d.public_replies_enabled) {
      const replies = d.public_replies.map((r) => r.trim()).filter(Boolean);
      if (replies.length === 0) return "Add at least one public reply, or turn public replies off.";
      if (d.public_replies.some((r) => charCount(r) > REPLY_MAX)) return `Public replies are limited to ${REPLY_MAX} characters.`;
    }
  }
  if (step === 3) {
    if (!isHttpUrl(d.destination_url)) return "Enter a full link starting with https://";
  }
  return null;
}

type StepProps = { draft: AutomationDraft; set: <K extends keyof AutomationDraft>(k: K, v: AutomationDraft[K]) => void };

function Heading({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-4">
      <h3 className="text-base font-semibold text-[#F8FAFC]">{title}</h3>
      {sub ? <p className="mt-1 text-sm text-[#94A3B8]">{sub}</p> : null}
    </div>
  );
}

function Radio({ checked, onSelect, disabled, children }: { checked: boolean; onSelect: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 rounded-xl border px-3.5 py-3 text-left text-sm transition",
        checked ? "border-[#54D045]/60 bg-[#54D045]/[0.07] text-[#F8FAFC]" : "border-[#253244] text-[#CBD5E1] hover:border-[#35445a]",
        disabled && "cursor-not-allowed opacity-60 hover:border-[#253244]",
      )}
    >
      <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", checked ? "border-[#54D045]" : "border-[#475569]")}>
        {checked ? <span className="h-2 w-2 rounded-full bg-[#54D045]" /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</span>
    </button>
  );
}

function UpgradeChip() {
  return (
    <Link href="/subscription" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 rounded-full bg-[#54D045]/15 px-2 py-0.5 text-[11px] font-semibold text-[#8fe383] hover:bg-[#54D045]/25">
      <Lock className="h-3 w-3" /> Upgrade
    </Link>
  );
}

function ContentStep({
  draft, set, paidScopes, media, loading, error, onRefresh,
}: StepProps & { paidScopes: boolean; media: IgMedia[] | null; loading: boolean; error: string | null; onRefresh: () => void }) {
  const scopes: { id: MediaScope; label: string; hint?: string; paid?: boolean }[] = [
    { id: "specific_media", label: "One specific post or reel" },
    { id: "all_media", label: "All posts or reels", hint: "Any comment on any post", paid: true },
    { id: "next_media", label: "Next post or reel", hint: "The first one you publish after activating", paid: true },
  ];
  return (
    <div>
      <Heading title="What should trigger your automatic DM?" />
      <div className="grid gap-2" role="radiogroup">
        {scopes.map((s) => {
          const locked = s.paid && !paidScopes;
          return (
            <Radio key={s.id} checked={draft.media_scope === s.id} disabled={locked} onSelect={() => set("media_scope", s.id)}>
              <span className="font-medium">{s.label}</span>
              {s.hint ? <span className="text-xs text-[#64748B]">{s.hint}</span> : null}
              {locked ? <UpgradeChip /> : null}
            </Radio>
          );
        })}
      </div>

      {draft.media_scope === "specific_media" ? (
        <div className="mt-6">
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="text-sm font-medium text-[#F8FAFC]">Your posts and reels</p>
            <button type="button" onClick={onRefresh} disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg border border-[#253244] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#35445a] disabled:opacity-60">
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
            </button>
          </div>
          {error ? <p className="mb-3 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{error}</p> : null}
          {media === null || (loading && media.length === 0) ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => <div key={i} className="aspect-[4/5] animate-pulse rounded-xl bg-[#101824]" />)}
            </div>
          ) : media.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#253244] px-4 py-8 text-center text-sm text-[#94A3B8]">No posts found on this account yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {media.map((m) => (
                <MediaTile key={m.ig_media_id} m={m} selected={draft.ig_media_id === m.ig_media_id} onSelect={() => set("ig_media_id", m.ig_media_id)} />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function mediaKind(m: Pick<IgMedia, "media_type" | "media_product_type">): string {
  if (m.media_product_type === "REELS") return "Reel";
  if (m.media_type === "CAROUSEL_ALBUM") return "Carousel";
  if (m.media_type === "VIDEO") return "Video";
  return "Post";
}

function MediaTile({ m, selected, onSelect }: { m: IgMedia; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "group relative flex min-w-0 flex-col overflow-hidden rounded-xl border text-left transition",
        selected ? "border-[#54D045] ring-2 ring-[#54D045]/40" : "border-[#253244] hover:border-[#35445a]",
      )}
    >
      <div className="relative aspect-[4/5] w-full bg-[#101824]">
        {m.thumbnail_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- Instagram CDN URLs are signed and short-lived.
          <img src={m.thumbnail_url} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center text-[#475569]"><Film className="h-6 w-6" /></div>
        )}
        <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {m.media_type === "IMAGE" ? <ImageIcon className="h-3 w-3" /> : <Film className="h-3 w-3" />} {mediaKind(m)}
        </span>
        {selected ? (
          <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[#54D045] text-[#070B12]"><Check className="h-4 w-4" /></span>
        ) : null}
      </div>
      <div className="min-w-0 space-y-1 p-2">
        <p className="line-clamp-2 min-h-[2rem] break-words text-xs text-[#CBD5E1]">{m.caption || <span className="text-[#64748B]">No caption</span>}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#64748B]">
          {m.posted_at ? <span>{new Date(m.posted_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span> : null}
          {m.like_count != null ? <span className="inline-flex items-center gap-0.5"><Heart className="h-3 w-3" />{m.like_count}</span> : null}
          {m.comments_count != null ? <span className="inline-flex items-center gap-0.5"><MessageCircle className="h-3 w-3" />{m.comments_count}</span> : null}
        </div>
      </div>
    </button>
  );
}

function ChipInput({ values, onChange, placeholder, tone = "green" }: { values: string[]; onChange: (v: string[]) => void; placeholder: string; tone?: "green" | "red" }) {
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    const next = [...values];
    for (const p of parts) if (!next.some((v) => v.toLowerCase() === p.toLowerCase()) && next.length < 20) next.push(p.slice(0, 100));
    onChange(next);
    setText("");
  };
  return (
    <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-1.5 rounded-xl border border-[#253244] bg-[#101824] px-2 py-1.5 focus-within:border-[#54D045]/60">
      {values.map((v) => (
        <span key={v} className={cn("inline-flex max-w-full items-center gap-1 rounded-lg px-2 py-1 text-xs", tone === "green" ? "bg-[#54D045]/15 text-[#b7f0ae]" : "bg-red-500/15 text-red-200")}>
          <span className="truncate">{v}</span>
          <button type="button" onClick={() => onChange(values.filter((x) => x !== v))} aria-label={`Remove ${v}`} className="opacity-70 hover:opacity-100">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        value={text}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(text);
          } else if (e.key === "Backspace" && !text && values.length) onChange(values.slice(0, -1));
        }}
        onBlur={() => add(text)}
        placeholder={values.length ? "" : placeholder}
        className="h-8 min-w-[8rem] flex-1 bg-transparent px-1 text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
      />
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn("relative h-6 w-11 shrink-0 rounded-full transition", checked ? "bg-[#54D045]" : "bg-[#253244]")}
    >
      <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

function TriggerStep({ draft, set }: StepProps) {
  return (
    <div>
      <Heading title="Define your trigger" sub="Which comments should get a DM?" />
      <div className="grid gap-2" role="radiogroup">
        <Radio checked={draft.trigger_type === "any"} onSelect={() => set("trigger_type", "any")}>
          <span className="font-medium">Any comment</span>
        </Radio>
        <Radio checked={draft.trigger_type === "keywords"} onSelect={() => set("trigger_type", "keywords")}>
          <span className="font-medium">Only comments with specific keywords</span>
        </Radio>
      </div>

      {draft.trigger_type === "keywords" ? (
        <div className="mt-5 space-y-4">
          <div>
            <p className="mb-1.5 text-sm font-medium text-[#F8FAFC]">Keywords</p>
            <ChipInput values={draft.keywords} onChange={(v) => set("keywords", v)} placeholder="e.g. link, guide, pdf — press Enter" />
            <p className="mt-1.5 text-xs text-[#64748B]">A comment matching any keyword triggers the DM. Case doesn&apos;t matter.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {(["contains", "exact"] as const).map((mode) => (
              <Radio key={mode} checked={draft.match_mode === mode} onSelect={() => set("match_mode", mode)}>
                <span className="font-medium">{mode === "contains" ? "Contains the keyword" : "Is exactly the keyword"}</span>
              </Radio>
            ))}
          </div>
          {draft.match_mode === "contains" ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#253244] px-3.5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[#F8FAFC]">Whole words only</p>
                <p className="text-xs text-[#64748B]">&quot;link&quot; won&apos;t match &quot;linktree&quot;.</p>
              </div>
              <Toggle checked={draft.whole_word} onChange={(v) => set("whole_word", v)} label="Whole words only" />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-5">
        <p className="mb-1.5 text-sm font-medium text-[#F8FAFC]">Exclude comments containing <span className="font-normal text-[#64748B]">(optional)</span></p>
        <ChipInput values={draft.exclude_keywords} onChange={(v) => set("exclude_keywords", v)} placeholder="e.g. spam, unfollow" tone="red" />
      </div>

      <p className="mt-5 flex gap-2 text-xs text-[#94A3B8]">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Your own comments and comments that already got a reply are always skipped.
      </p>
    </div>
  );
}

function DmBubble({ text, button, account }: { text: string; button: string; account: IgAccount }) {
  return (
    <div className="flex items-end gap-2">
      {account.profile_picture_url ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed Instagram CDN URL
        <img src={account.profile_picture_url} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
      ) : (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1A2739] text-[#94A3B8]"><UserRound className="h-4 w-4" /></span>
      )}
      <div className="w-full max-w-[280px] min-w-0 overflow-hidden rounded-2xl rounded-bl-md bg-[#262626]">
        <p className="whitespace-pre-wrap break-words px-3.5 py-3 text-sm text-white">{previewDm(text) || <span className="text-white/40">Your message</span>}</p>
        <div className="mx-1.5 mb-1.5 truncate rounded-xl bg-[#3a3a3a] px-3 py-2.5 text-center text-sm font-semibold text-white">{button || "Button"}</div>
      </div>
    </div>
  );
}

function MessageStep({ draft, set, account }: StepProps & { account: IgAccount }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const dmLen = charCount(draft.dm_text);
  const btnLen = charCount(draft.button_label);
  const insertUsername = () => {
    const el = ref.current;
    const at = el?.selectionStart ?? draft.dm_text.length;
    const end = el?.selectionEnd ?? at;
    set("dm_text", `${draft.dm_text.slice(0, at)}{{username}}${draft.dm_text.slice(end)}`);
    requestAnimationFrame(() => el?.focus());
  };
  const replies = draft.public_replies;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)]">
      <div className="min-w-0">
        <Heading title="Write your DM" sub="Sent automatically with a button that opens your link." />
        <label className="block rounded-xl border border-[#253244] bg-[#101824] px-3.5 pb-2 pt-2.5 focus-within:border-[#54D045]/60">
          <span className="text-xs text-[#94A3B8]">Message</span>
          <textarea
            ref={ref}
            value={draft.dm_text}
            onChange={(e) => set("dm_text", e.target.value)}
            rows={4}
            className="mt-1 block w-full resize-y bg-transparent text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
            placeholder="Hey {{username}}, here's the link you asked for 👇"
          />
          <span className="mt-1 flex items-center justify-between gap-2">
            <button type="button" onClick={insertUsername} className="rounded-md border border-[#253244] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-[#54D045]/60">
              + {"{{username}}"}
            </button>
            <span className={cn("text-xs tabular-nums", dmLen > DM_MAX ? "text-red-300" : "text-[#64748B]")}>{dmLen}/{DM_MAX}</span>
          </span>
        </label>

        <label className="mt-3 block rounded-xl border border-[#253244] bg-[#101824] px-3.5 py-2.5 focus-within:border-[#54D045]/60">
          <span className="flex items-center justify-between text-xs text-[#94A3B8]">
            Button label <span className={cn("tabular-nums", btnLen > BUTTON_MAX ? "text-red-300" : "text-[#64748B]")}>{btnLen}/{BUTTON_MAX}</span>
          </span>
          <input
            value={draft.button_label}
            onChange={(e) => set("button_label", e.target.value)}
            className="mt-1 block w-full bg-transparent text-sm text-[#F8FAFC] focus:outline-none"
          />
        </label>
      </div>

      <div className="min-w-0 rounded-xl border border-[#1A2739] bg-[#070B12] p-4">
        <p className="mb-3 text-xs font-medium uppercase tracking-wide text-[#64748B]">Preview</p>
        <DmBubble text={draft.dm_text} button={draft.button_label} account={account} />
      </div>

      <div className="min-w-0">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[#F8FAFC]">Set up to four public replies</p>
            <p className="text-xs text-[#64748B]">One is picked at random for each comment, so replies feel more personal.</p>
          </div>
          <Toggle checked={draft.public_replies_enabled} onChange={(v) => set("public_replies_enabled", v)} label="Public replies" />
        </div>
        {draft.public_replies_enabled ? (
          <div className="mt-3 space-y-2">
            {replies.map((r, i) => (
              <div key={i} className="flex min-w-0 items-center gap-2">
                <input
                  value={r}
                  maxLength={REPLY_MAX}
                  onChange={(e) => set("public_replies", replies.map((x, j) => (j === i ? e.target.value : x)))}
                  aria-label={`Public reply ${i + 1}`}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[#253244] bg-[#101824] px-3 text-sm text-[#F8FAFC] focus:border-[#54D045]/60 focus:outline-none"
                />
                <button type="button" onClick={() => set("public_replies", replies.filter((_, j) => j !== i))} aria-label={`Remove reply ${i + 1}`} className="rounded-lg p-2 text-[#64748B] hover:bg-[#1A2739] hover:text-red-300">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            {replies.length < MAX_REPLIES ? (
              <button type="button" onClick={() => set("public_replies", [...replies, ""])} className="inline-flex items-center gap-1 text-xs font-medium text-[#8fe383] hover:underline">
                <Plus className="h-3.5 w-3.5" /> Add reply
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DestinationStep({ draft, set, saved }: StepProps & { saved: { url: string; label: string | null }[] }) {
  const options = saved.filter((s) => s.url);
  const host = isHttpUrl(draft.destination_url) ? new URL(draft.destination_url.trim()).hostname : null;
  return (
    <div>
      <Heading title="What should the DM link to?" />
      <div className="grid gap-2" role="radiogroup">
        <Radio checked={draft.destination_type === "url"} onSelect={() => set("destination_type", "url")}>
          <span className="font-medium">A new URL</span>
        </Radio>
        <Radio
          checked={draft.destination_type === "resource"}
          disabled={options.length === 0}
          onSelect={() => {
            set("destination_type", "resource");
            if (options[0] && !options.some((o) => o.url === draft.destination_url)) {
              set("destination_url", options[0].url);
              set("destination_label", options[0].label ?? "");
            }
          }}
        >
          <span className="font-medium">A link you already use</span>
          {options.length === 0 ? <span className="text-xs text-[#64748B]">None yet</span> : null}
        </Radio>
      </div>

      {draft.destination_type === "url" ? (
        <div className="mt-5 space-y-3">
          <label className="block rounded-xl border border-[#253244] bg-[#101824] px-3.5 py-2.5 focus-within:border-[#54D045]/60">
            <span className="text-xs text-[#94A3B8]">Link</span>
            <input
              value={draft.destination_url}
              onChange={(e) => set("destination_url", e.target.value)}
              inputMode="url"
              placeholder="https://your-site.com/guide"
              className="mt-1 block w-full bg-transparent text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
            />
          </label>
          <label className="block rounded-xl border border-[#253244] bg-[#101824] px-3.5 py-2.5 focus-within:border-[#54D045]/60">
            <span className="text-xs text-[#94A3B8]">Name <span className="text-[#64748B]">(optional, only you see it)</span></span>
            <input
              value={draft.destination_label}
              maxLength={120}
              onChange={(e) => set("destination_label", e.target.value)}
              placeholder="Free guide"
              className="mt-1 block w-full bg-transparent text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
            />
          </label>
        </div>
      ) : (
        <div className="mt-5 grid gap-2">
          {options.map((o) => (
            <Radio
              key={o.url}
              checked={draft.destination_url === o.url}
              onSelect={() => {
                set("destination_url", o.url);
                set("destination_label", o.label ?? "");
              }}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{o.label || new URL(o.url).hostname}</span>
                <span className="block truncate text-xs text-[#64748B]">{o.url}</span>
              </span>
            </Radio>
          ))}
        </div>
      )}

      {host ? (
        <div className="mt-5 flex min-w-0 items-center gap-3 rounded-xl border border-[#1A2739] bg-[#070B12] p-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#1A2739] text-[#8fe383]"><Link2 className="h-5 w-5" /></span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-[#F8FAFC]">{draft.destination_label || host}</p>
            <p className="truncate text-xs text-[#64748B]">{draft.destination_url.trim()}</p>
          </div>
        </div>
      ) : null}
      <p className="mt-4 flex gap-2 text-xs text-[#94A3B8]">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> The DM uses a tracked AutoClipr link that counts the click, then forwards to this page.
      </p>
    </div>
  );
}

function ReviewStep({ draft, media, account, onEdit }: { draft: AutomationDraft; media: Pick<IgMedia, "thumbnail_url" | "caption"> | null; account: IgAccount; onEdit: (s: number) => void }) {
  const Section = ({ title, step, children }: { title: string; step: number; children: React.ReactNode }) => (
    <section className="min-w-0 rounded-xl border border-[#253244] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-[#F8FAFC]">{title}</h4>
        <button type="button" onClick={() => onEdit(step)} className="text-xs font-medium text-[#8fe383] hover:underline">Edit</button>
      </div>
      {children}
    </section>
  );
  const scopeLabel = draft.media_scope === "all_media" ? "All posts and reels" : draft.media_scope === "next_media" ? "Your next post or reel" : null;
  const trigger = draft.trigger_type === "any"
    ? "Any comment"
    : `${draft.match_mode === "exact" ? "Exactly" : "Contains"}${draft.whole_word && draft.match_mode === "contains" ? " (whole word)" : ""}: ${draft.keywords.join(", ")}`;
  const replies = draft.public_replies.map((r) => r.trim()).filter(Boolean);
  return (
    <div className="space-y-3">
      <Section title="When someone comments on" step={0}>
        <div className="flex min-w-0 items-center gap-3">
          {scopeLabel ? (
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-[#1A2739] text-[#8fe383]"><Film className="h-6 w-6" /></span>
          ) : media?.thumbnail_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed Instagram CDN URL
            <img src={media.thumbnail_url} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
          ) : (
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-[#1A2739] text-[#475569]"><Film className="h-6 w-6" /></span>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm text-[#F8FAFC]">{scopeLabel ?? (media?.caption || "Selected post")}</p>
            <p className="mt-0.5 break-words text-xs text-[#94A3B8]">Trigger: {trigger}</p>
            {draft.exclude_keywords.length ? <p className="break-words text-xs text-[#64748B]">Except: {draft.exclude_keywords.join(", ")}</p> : null}
          </div>
        </div>
      </Section>
      <Section title="Send this DM" step={2}>
        <DmBubble text={draft.dm_text} button={draft.button_label} account={account} />
      </Section>
      {draft.public_replies_enabled && replies.length ? (
        <Section title="Publicly reply with one of" step={2}>
          <ul className="space-y-1.5">
            {replies.map((r, i) => <li key={i} className="break-words text-sm text-[#CBD5E1]">“{r}”</li>)}
          </ul>
        </Section>
      ) : null}
      <Section title="When they tap the button" step={3}>
        <p className="break-all text-sm text-[#CBD5E1]">{draft.destination_label ? <span className="font-medium text-[#F8FAFC]">{draft.destination_label} · </span> : null}{draft.destination_url}</p>
      </Section>
      <div className="flex gap-3 rounded-xl border border-sky-400/20 bg-sky-500/10 p-4">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
        <div className="min-w-0 text-sm">
          <p className="font-semibold text-sky-200">Instagram sends 1 DM per comment</p>
          <p className="mt-0.5 text-sky-100/80">If several automations match the same comment, only the highest one in your list sends. Drag automations to change their order.</p>
        </div>
      </div>
    </div>
  );
}

