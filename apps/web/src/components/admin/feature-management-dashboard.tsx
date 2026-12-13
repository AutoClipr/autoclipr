"use client";

/**
 * Admin → Feature Management. The single place to switch AutoClipr features on
 * and off, set their credit prices and options. Everything is stored in
 * platform_feature_flags and enforced by the API; each change is validated
 * (dependencies, required options) and recorded in the history + audit log.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, AudioLines, Bot, CalendarClock, Captions, CheckCircle2, Clock, Coins, Download, Film, Globe2, History, Languages, Link2,
  Loader2, Megaphone, Mic, Plug, Scissors, Search, Send, Settings2, SlidersHorizontal, Smile, Sparkles, Subtitles, Upload, Users, Video,
  Wand2, X, XCircle, Zap, type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ConfirmDialog, adminApi } from "./coupon-ui";
import { EmptyState, KpiCard, Skeleton } from "./ui";
import { PaymentGatewaysPanel } from "./payment-gateways-panel";

/* ── Types ─────────────────────────────────────────────────────────── */

type Status = "standard" | "beta" | "premium" | "coming_soon";
type Feature = {
  key: string;
  name: string;
  description: string;
  category: string;
  implemented: boolean;
  enabled: boolean;
  status: Status;
  credit: { unit: "minute" | "clip"; amount: number; default: number } | null;
  configSchema: { kind: "providers"; options: string[]; labels: Record<string, string> } | { kind: "languages"; options: string[] } | null;
  config: { providers?: Record<string, boolean>; languages?: string[] };
  dependsOn: string[];
  dependents: string[];
  costGenerating: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  updatedBy: { id: string | null; email: string | null } | null;
};
type AllResponse = { features: Feature[]; degraded: boolean; upload: { maxBytes: number; formats: string } };
type Patch = { enabled?: boolean; status?: Status; creditCost?: number; config?: Feature["config"] };
type HistoryRow = { id: string; action: string; previous: Record<string, unknown> | null; next: Record<string, unknown> | null; actor_id: string | null; actor_email: string | null; created_at: string };
type Usage = { key: string; windowDays: number; label: string; uses: number | null; tracked: boolean };

/* ── Constants ─────────────────────────────────────────────────────── */

const CATEGORIES: { id: string; label: string; ai?: boolean }[] = [
  { id: "video_creation", label: "Video Creation" },
  { id: "ai_enhancements", label: "AI Enhancements", ai: true },
  { id: "audio_processing", label: "Audio Processing", ai: true },
  { id: "video_editing", label: "Video Editing", ai: true },
  { id: "translation_localization", label: "Translation & Localization", ai: true },
  { id: "social_publishing", label: "Social Publishing" },
  { id: "platform_integrations", label: "Platform Integrations" },
  { id: "account_subscription", label: "Account & Subscription" },
];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]));
const AI_CATEGORIES = new Set(CATEGORIES.filter((c) => c.ai).map((c) => c.id));

const FILTERS = [
  { id: "all", label: "All Features" },
  { id: "enabled", label: "Enabled" },
  { id: "disabled", label: "Disabled" },
  { id: "beta", label: "Beta" },
  { id: "premium", label: "Premium" },
  { id: "coming_soon", label: "Coming Soon" },
] as const;
type FilterId = (typeof FILTERS)[number]["id"];

const ICONS: Record<string, LucideIcon> = {
  video_url_import: Link2, local_video_upload: Upload, ai_clip_generation: Scissors, custom_clip_length: Clock, subtitle_upload: Subtitles,
  ai_captions: Captions, ai_motion_graphics: Sparkles, ai_emojis: Smile, auto_b_roll: Film, ai_hooks: Zap, ai_headlines: Megaphone,
  speech_cleanup: Mic, enhance_audio: AudioLines, auto_sfx: AudioLines, audio_enhancement: Wand2,
  auto_zoom: Video, auto_transitions: Film, auto_color_correction: Wand2, eye_contact_correction: Users,
  voice_dubbing: Languages, caption_translation: Captions,
  social_media_publishing: Send, post_scheduling: CalendarClock,
  youtube_publishing: Globe2, instagram_publishing: Globe2, facebook_publishing: Globe2, tiktok_publishing: Globe2, linkedin_publishing: Globe2, x_publishing: Globe2,
};

const STATUS_STYLE: Record<Status, { label: string; cls: string }> = {
  standard: { label: "Standard", cls: "bg-white/[0.06] text-[#CBD5E1]" },
  beta: { label: "Beta", cls: "bg-[#FBBF24]/12 text-[#FCD34D]" },
  premium: { label: "Premium", cls: "bg-[#A78BFA]/14 text-[#C4B5FD]" },
  coming_soon: { label: "Coming Soon", cls: "bg-[#60A5FA]/12 text-[#93C5FD]" },
};

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", hi: "Hindi", es: "Spanish", fr: "French", de: "German", pt: "Portuguese", it: "Italian", ar: "Arabic", id: "Indonesian", nl: "Dutch", tr: "Turkish",
};

const ACTION_LABEL: Record<string, string> = {
  enabled: "Enabled", disabled: "Disabled", credits_changed: "Credits changed", status_changed: "Classification changed", config_changed: "Configuration changed",
};

const card = "rounded-2xl border border-[#263449] bg-[#111B2A]";
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never";
const creditText = (c: NonNullable<Feature["credit"]>) => (c.amount === 0 ? "Included" : `${c.amount} credit${c.amount === 1 ? "" : "s"} / ${c.unit}`);
const API = "/api/v1/admin/feature-management";

/* ── Small pieces ──────────────────────────────────────────────────── */

function Toggle({ on, busy, disabled, onChange, label }: { on: boolean; busy?: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy || disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#54D045]/60 disabled:cursor-not-allowed disabled:opacity-50",
        on ? "bg-[#54D045]" : "bg-[#334155]",
      )}
    >
      <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform duration-200", on ? "translate-x-[22px]" : "translate-x-0.5")} />
      {busy && <Loader2 className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 animate-spin text-[#0B1220]" />}
    </button>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const s = STATUS_STYLE[status];
  return <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", s.cls)}>{s.label}</span>;
}

function StatePill({ f }: { f: Feature }) {
  if (!f.implemented) return <span className="text-[11px] text-[#64748B]">Not built yet</span>;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[11px] font-medium", f.enabled ? "text-[#8fe383]" : "text-[#94A3B8]")}>
      <span className={cn("h-1.5 w-1.5 rounded-full", f.enabled ? "bg-[#54D045]" : "bg-[#64748B]")} />
      {f.enabled ? "Enabled" : "Disabled"}
    </span>
  );
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function FeatureManagementDashboard() {
  const [data, setData] = useState<AllResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterId>("all");
  const [category, setCategory] = useState<string>("video_creation");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ f: Feature } | null>(null);
  const [blocked, setBlocked] = useState<{ title: string; body: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await adminApi<AllResponse>(API));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load features.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const byKey = useMemo(() => new Map((data?.features ?? []).map((f) => [f.key, f])), [data]);
  const name = (k: string) => byKey.get(k)?.name ?? k;

  /** Save a patch for one feature; returns true on success. */
  async function save(f: Feature, patch: Patch, success: string): Promise<boolean> {
    setBusy(f.key);
    try {
      await adminApi<Feature>(`${API}/${f.key}`, { method: "PATCH", body: JSON.stringify(patch) });
      await load();
      toast.success(success);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save. Nothing was changed.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** Toggle with dependency checks up front (the API checks again). */
  function toggle(f: Feature, on: boolean) {
    if (on) {
      const off = f.dependsOn.filter((d) => !byKey.get(d)?.enabled);
      if (off.length) return setBlocked({ title: `${f.name} needs another feature`, body: `Enable ${off.map(name).join(", ")} first. ${f.name} depends on ${off.length === 1 ? "it" : "them"}.` });
      return void save(f, { enabled: true }, `${f.name} enabled.`);
    }
    const on_ = f.dependents.filter((d) => byKey.get(d)?.enabled);
    if (on_.length) return setBlocked({ title: `Other features depend on ${f.name}`, body: `${on_.map(name).join(", ")} ${on_.length === 1 ? "needs" : "need"} ${f.name}. Disable ${on_.length === 1 ? "it" : "them"} first, then disable ${f.name}.` });
    setConfirm({ f });
  }

  const features = data?.features ?? [];
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const visible = features.filter((f) => {
    if (!searching && f.category !== category) return false;
    if (searching && ![f.name, f.description, f.key, CATEGORY_LABEL[f.category] ?? f.category].some((t) => t.toLowerCase().includes(q))) return false;
    switch (filter) {
      case "enabled": return f.enabled;
      case "disabled": return !f.enabled;
      case "beta": return f.status === "beta";
      case "premium": return f.status === "premium";
      case "coming_soon": return f.status === "coming_soon";
      default: return true;
    }
  });

  const enabledCount = features.filter((f) => f.enabled).length;
  const weekAgo = Date.now() - 7 * 86_400_000;
  const recent = features.filter((f) => f.updatedAt && new Date(f.updatedAt).getTime() >= weekAgo);
  const latest = [...features].filter((f) => f.updatedAt).sort((a, b) => (b.updatedAt! > a.updatedAt! ? 1 : -1))[0];
  const countIn = (c: string) => features.filter((f) => f.category === c).length;

  if (error && !data) {
    return (
      <div className={cn(card, "flex flex-col items-center gap-3 px-6 py-14 text-center")}>
        <XCircle className="h-8 w-8 text-[#F87171]" />
        <p className="text-sm text-[#CBD5E1]">{error}</p>
        <button onClick={load} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235]">Try again</button>
      </div>
    );
  }

  const openFeature = openKey ? byKey.get(openKey) : undefined;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            <SlidersHorizontal className="h-5 w-5 text-[#54D045]" /> Feature Management
          </h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Manage platform capabilities, AI services, integrations, and feature availability from one central location.</p>
        </div>
        <p className="inline-flex items-center gap-1.5 rounded-lg border border-[#54D045]/25 bg-[#54D045]/[0.06] px-3 py-1.5 text-xs text-[#8fe383]">
          <Zap className="h-3.5 w-3.5" /> Changes reach every server within about 10 seconds. No deploy needed.
        </p>
      </header>

      {data?.degraded && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Feature settings can&apos;t be read from the database. If migration 048 hasn&apos;t been run, the defaults below are in use and changes can&apos;t be saved yet. If the database is unreachable, paid features are treated as off until it recovers.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!data ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px]" />)
        ) : (
          <>
            <KpiCard icon={SlidersHorizontal} label="Total features" value={String(features.length)} sub={`${features.filter((f) => !f.implemented).length} coming soon`} />
            <KpiCard icon={CheckCircle2} label="Enabled features" value={String(enabledCount)} />
            <KpiCard icon={XCircle} label="Disabled features" value={String(features.length - enabledCount)} accent="#94A3B8" />
            <KpiCard icon={Clock} label="Recently updated" value={String(recent.length)} sub={latest ? `Last: ${latest.name} · ${when(latest.updatedAt)}` : "No changes yet"} accent="#60A5FA" help="Features changed in the last 7 days." />
          </>
        )}
      </div>

      <PaymentGatewaysPanel />

      {/* Search + filters */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <label className="relative block w-full lg:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, description, category or key"
            className="h-10 w-full rounded-xl border border-[#263449] bg-[#0D1523] pl-9 pr-9 text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none" />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[#64748B] hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Filter features">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => setFilter(f.id)}
              className={cn("h-8 rounded-full border px-3 text-xs font-medium transition-colors",
                filter === f.id ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#F8FAFC]" : "border-[#263449] text-[#94A3B8] hover:text-white")}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Category tabs (search looks across all categories) */}
      {!searching && (
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]" role="tablist" aria-label="Feature categories">
          {CATEGORIES.map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={category === c.id} onClick={() => setCategory(c.id)}
              className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors",
                category === c.id ? "bg-[#19251F] text-[#F8FAFC] shadow-[inset_0_0_0_1px_rgba(84,208,69,0.35)]" : "text-[#94A3B8] hover:bg-white/[0.03] hover:text-white")}>
              {c.ai && <Bot className={cn("h-3.5 w-3.5", category === c.id ? "text-[#A78BFA]" : "text-[#64748B]")} />}
              {c.label}
              <span className="rounded-full bg-white/[0.06] px-1.5 text-[10px] tabular-nums text-[#94A3B8]">{countIn(c.id)}</span>
            </button>
          ))}
        </div>
      )}

      {!data ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[200px] rounded-2xl" />)}
        </div>
      ) : visible.length === 0 ? (
        <div className={card}>
          <EmptyState icon={Settings2}
            title={searching ? "No features match your search" : countIn(category) ? "No features match this filter" : "No features in this category yet"}
            text={searching || countIn(category) ? "Try another filter or search term." : "Features added to this category will appear here."} />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((f) => {
            const Icon = ICONS[f.key] ?? Settings2;
            const ai = AI_CATEGORIES.has(f.category);
            return (
              <article key={f.key}
                className={cn(card, "group flex flex-col p-4 transition-colors duration-200 hover:border-[#35445a]",
                  f.enabled && "border-[#54D045]/25", !f.implemented && "opacity-75")}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                      ai ? "bg-[#A78BFA]/12 text-[#C4B5FD]" : "bg-[#54D045]/10 text-[#54D045]")}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-[#F8FAFC]">{f.name}</h3>
                      <code className="text-[11px] text-[#64748B]">{f.key}</code>
                    </div>
                  </div>
                  <Toggle label={f.name} on={f.enabled} busy={busy === f.key} disabled={!f.implemented} onChange={(v) => toggle(f, v)} />
                </div>
                <p className="mt-3 line-clamp-2 text-sm text-[#94A3B8]">{f.description}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <StatusBadge status={f.status} />
                  {searching && <span className="text-[11px] text-[#64748B]">{CATEGORY_LABEL[f.category]}</span>}
                  {f.credit && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#54D045]/10 px-2 py-0.5 text-[10px] font-semibold text-[#8fe383]">
                      <Coins className="h-3 w-3" /> {creditText(f.credit)}
                    </span>
                  )}
                </div>
                <div className="mt-auto flex items-center justify-between border-t border-[#1E2A3B] pt-3 mt-4">
                  <StatePill f={f} />
                  <button type="button" onClick={() => setOpenKey(f.key)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#263449] px-2.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#172235]">
                    <Settings2 className="h-3.5 w-3.5" /> More settings
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {openFeature && data && (
        <FeatureDrawer
          f={openFeature}
          byKey={byKey}
          upload={data.upload}
          busy={busy === openFeature.key}
          onClose={() => setOpenKey(null)}
          onToggle={(v) => toggle(openFeature, v)}
          onSave={(patch, msg) => save(openFeature, patch, msg)}
        />
      )}

      {confirm && (
        <ConfirmDialog
          title={`Disable ${confirm.f.name}?`}
          body={`${confirm.f.name} will become unavailable to users right away, and the API will refuse requests that use it${confirm.f.credit ? " (no credits are charged for it)" : ""}. Work already running is not affected. You can turn it back on at any time.`}
          confirmLabel="Disable"
          danger
          busy={busy === confirm.f.key}
          onConfirm={async () => {
            await save(confirm.f, { enabled: false }, `${confirm.f.name} disabled.`);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}

      {blocked && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" role="alertdialog" aria-modal="true" aria-labelledby="blocked-title">
          <div className="w-full max-w-md rounded-2xl border border-amber-400/30 bg-[#111B2A] p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-300"><AlertTriangle className="h-5 w-5" /></span>
              <div>
                <h2 id="blocked-title" className="font-semibold text-[#F8FAFC]">{blocked.title}</h2>
                <p className="mt-1 text-sm text-[#94A3B8]">{blocked.body}</p>
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <button type="button" onClick={() => setBlocked(null)} className="h-9 rounded-lg bg-[#1A2739] px-4 text-sm font-medium text-white hover:bg-[#22324a]">OK</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Details drawer ────────────────────────────────────────────────── */

function FeatureDrawer({ f, byKey, upload, busy, onClose, onToggle, onSave }: {
  f: Feature;
  byKey: Map<string, Feature>;
  upload: AllResponse["upload"];
  busy: boolean;
  onClose: () => void;
  onToggle: (v: boolean) => void;
  onSave: (patch: Patch, msg: string) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<"settings" | "history" | "usage">("settings");
  const [status, setStatus] = useState<Status>(f.status);
  const [credits, setCredits] = useState<string>(f.credit ? String(f.credit.amount) : "");
  const [providers, setProviders] = useState<Record<string, boolean>>(f.config.providers ?? {});
  const [languages, setLanguages] = useState<string[]>(f.config.languages ?? []);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);

  // Reset the form when the stored values change (after a save).
  useEffect(() => {
    setStatus(f.status);
    setCredits(f.credit ? String(f.credit.amount) : "");
    setProviders(f.config.providers ?? {});
    setLanguages(f.config.languages ?? []);
  }, [f]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (tab === "history") {
      setHistory(null);
      setHistoryError(null);
      adminApi<HistoryRow[]>(`${API}/${f.key}/history`).then(setHistory).catch((e) => setHistoryError(e instanceof Error ? e.message : "Could not load history."));
    }
    if (tab === "usage") {
      setUsage(null);
      setUsageError(null);
      adminApi<Usage>(`${API}/${f.key}/usage`).then(setUsage).catch((e) => setUsageError(e instanceof Error ? e.message : "Could not load usage."));
    }
  }, [tab, f.key, f.updatedAt]);

  const creditNum = Number(credits);
  const creditInvalid = !!f.credit && (credits.trim() === "" || !Number.isInteger(creditNum) || creditNum < 0 || creditNum > 1000);
  const patch: Patch = {};
  if (f.implemented && status !== f.status) patch.status = status;
  if (f.credit && !creditInvalid && creditNum !== f.credit.amount) patch.creditCost = creditNum;
  if (f.configSchema?.kind === "providers" && JSON.stringify(providers) !== JSON.stringify(f.config.providers ?? {})) patch.config = { providers };
  if (f.configSchema?.kind === "languages" && JSON.stringify(languages) !== JSON.stringify(f.config.languages ?? [])) patch.config = { languages };
  const dirty = Object.keys(patch).length > 0;
  const noProviders = f.configSchema?.kind === "providers" && f.enabled && !Object.values(providers).some(Boolean);
  const noLanguages = f.configSchema?.kind === "languages" && f.enabled && languages.length === 0;
  const Icon = ICONS[f.key] ?? Settings2;

  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-black/50" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-labelledby="feature-drawer-title" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-[#263449] bg-[#0D1523] shadow-2xl animate-in slide-in-from-right duration-200">
        <div className="flex items-start justify-between gap-3 border-b border-[#1E2A3B] p-5">
          <div className="flex min-w-0 items-start gap-3">
            <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", AI_CATEGORIES.has(f.category) ? "bg-[#A78BFA]/12 text-[#C4B5FD]" : "bg-[#54D045]/10 text-[#54D045]")}>
              <Icon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 id="feature-drawer-title" className="font-semibold text-[#F8FAFC]">{f.name}</h2>
              <p className="mt-0.5 text-sm text-[#94A3B8]">{f.description}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <StatusBadge status={f.status} />
                <code className="text-[11px] text-[#64748B]">{f.key}</code>
                <span className="text-[11px] text-[#64748B]">· {CATEGORY_LABEL[f.category]}</span>
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-white/[0.06] hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex items-center justify-between gap-3 border-b border-[#1E2A3B] px-5 py-3">
          <div>
            <p className="text-sm font-medium text-[#F8FAFC]">Available to users</p>
            <p className="text-xs text-[#64748B]">{f.implemented ? (f.enabled ? "On: users can use this feature." : "Off: hidden, and the API refuses it.") : "Not built yet, so it can't be turned on."}</p>
          </div>
          <Toggle label={`${f.name} enabled`} on={f.enabled} busy={busy} disabled={!f.implemented} onChange={onToggle} />
        </div>

        <div className="flex gap-1 border-b border-[#1E2A3B] px-5" role="tablist">
          {([["settings", "Configuration", Settings2], ["history", "History", History], ["usage", "Usage", Download]] as const).map(([id, label, I]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={cn("-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium",
                tab === id ? "border-[#54D045] text-[#F8FAFC]" : "border-transparent text-[#94A3B8] hover:text-white")}>
              <I className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {tab === "settings" && (
            <div className="space-y-5">
              <section>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Classification</p>
                {f.implemented ? (
                  <div className="flex gap-1.5">
                    {(["standard", "beta", "premium"] as const).map((s) => (
                      <button key={s} type="button" onClick={() => setStatus(s)} aria-pressed={status === s}
                        className={cn("h-8 rounded-lg border px-3 text-xs font-medium", status === s ? "border-[#54D045]/50 bg-[#54D045]/10 text-white" : "border-[#263449] text-[#94A3B8] hover:text-white")}>
                        {STATUS_STYLE[s].label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-[#94A3B8]">Coming Soon until the feature is built.</p>
                )}
                <p className="mt-1.5 text-[11px] text-[#64748B]">A label for users. Plan access is set by subscription plans, not here.</p>
              </section>

              {f.credit && (
                <section>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Credit cost</p>
                  <div className="flex items-center gap-2">
                    <input type="number" min={0} max={1000} step={1} value={credits} onChange={(e) => setCredits(e.target.value)} aria-label="Credits"
                      className={cn("h-9 w-28 rounded-lg border bg-[#0A111B] px-3 text-sm text-white focus:outline-none", creditInvalid ? "border-rose-400/60" : "border-[#263449] focus:border-[#54D045]/60")} />
                    <span className="text-sm text-[#94A3B8]">credits per {f.credit.unit} {f.credit.unit === "minute" ? "of clip" : ""}</span>
                  </div>
                  <p className={cn("mt-1.5 text-[11px]", creditInvalid ? "text-rose-300" : "text-[#64748B]")}>
                    {creditInvalid ? "Enter a whole number from 0 to 1000." : `Default ${f.credit.default}. Charged up front with the job and settled to the real clip length, through the existing credit ledger.`}
                  </p>
                </section>
              )}

              {f.configSchema?.kind === "providers" && (
                <section>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Supported URL providers</p>
                  <ul className="divide-y divide-[#1E2A3B] rounded-xl border border-[#1E2A3B]">
                    {f.configSchema.options.map((p) => (
                      <li key={p} className="flex items-center justify-between px-3 py-2">
                        <span className="text-sm text-[#CBD5E1]">{(f.configSchema as { labels: Record<string, string> }).labels[p] ?? p}</span>
                        <Toggle label={`${p} links`} on={providers[p] !== false} onChange={(v) => setProviders((x) => ({ ...x, [p]: v }))} />
                      </li>
                    ))}
                  </ul>
                  {noProviders && <p className="mt-1.5 text-[11px] text-rose-300">Keep at least one provider on, or disable URL import.</p>}
                </section>
              )}

              {f.configSchema?.kind === "languages" && (
                <section>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Supported languages</p>
                  <div className="flex flex-wrap gap-1.5">
                    {f.configSchema.options.map((l) => {
                      const on = languages.includes(l);
                      return (
                        <button key={l} type="button" aria-pressed={on} onClick={() => setLanguages((x) => (on ? x.filter((y) => y !== l) : [...x, l]))}
                          className={cn("h-8 rounded-full border px-3 text-xs font-medium", on ? "border-[#54D045]/50 bg-[#54D045]/10 text-white" : "border-[#263449] text-[#94A3B8] hover:text-white")}>
                          {LANGUAGE_NAMES[l] ?? l}
                        </button>
                      );
                    })}
                  </div>
                  {noLanguages && <p className="mt-1.5 text-[11px] text-rose-300">Keep at least one language, or disable {f.name}.</p>}
                </section>
              )}

              {f.key === "local_video_upload" && (
                <section className="rounded-xl border border-[#1E2A3B] p-3 text-sm">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Upload limits (read-only)</p>
                  <p className="text-[#CBD5E1]">Maximum size: {Math.round(upload.maxBytes / (1024 * 1024))} MB</p>
                  <p className="text-[#CBD5E1]">Formats: {upload.formats}</p>
                  <p className="mt-1 text-[11px] text-[#64748B]">Set by storage and the upload form, not here.</p>
                </section>
              )}

              <section>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">Dependencies</p>
                {f.dependsOn.length === 0 && f.dependents.length === 0 ? (
                  <p className="text-sm text-[#94A3B8]">None.</p>
                ) : (
                  <div className="space-y-2 text-sm">
                    {f.dependsOn.length > 0 && (
                      <p className="text-[#94A3B8]">Needs: {f.dependsOn.map((d) => (
                        <span key={d} className="mr-1.5 inline-flex items-center gap-1 text-[#CBD5E1]">
                          <span className={cn("h-1.5 w-1.5 rounded-full", byKey.get(d)?.enabled ? "bg-[#54D045]" : "bg-[#64748B]")} />{byKey.get(d)?.name ?? d}
                        </span>
                      ))}</p>
                    )}
                    {f.dependents.length > 0 && (
                      <p className="text-[#94A3B8]">Required by: {f.dependents.map((d) => byKey.get(d)?.name ?? d).join(", ")}</p>
                    )}
                  </div>
                )}
              </section>

              <section className="grid grid-cols-2 gap-3 border-t border-[#1E2A3B] pt-4 text-xs">
                <div><p className="text-[#64748B]">Created</p><p className="text-[#CBD5E1]">{when(f.createdAt)}</p></div>
                <div><p className="text-[#64748B]">Last updated</p><p className="text-[#CBD5E1]">{when(f.updatedAt)}</p></div>
                <div className="col-span-2"><p className="text-[#64748B]">Updated by</p><p className="text-[#CBD5E1]">{f.updatedBy?.email ?? (f.updatedBy?.id ? "Admin" : "—")}</p></div>
              </section>
            </div>
          )}

          {tab === "history" && (
            historyError ? <p className="text-sm text-rose-300">{historyError}</p>
              : !history ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
              : history.length === 0 ? <EmptyState icon={History} title="No changes yet" text="Every change to this feature will be listed here." />
              : (
                <ol className="space-y-2">
                  {history.map((h) => (
                    <li key={h.id} className="rounded-xl border border-[#1E2A3B] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-[#F8FAFC]">{ACTION_LABEL[h.action] ?? h.action}</p>
                        <p className="text-[11px] text-[#64748B]">{when(h.created_at)}</p>
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">by {h.actor_email ?? "Admin"}</p>
                      <Diff prev={h.previous} next={h.next} />
                    </li>
                  ))}
                </ol>
              )
          )}

          {tab === "usage" && (
            usageError ? <p className="text-sm text-rose-300">{usageError}</p>
              : !usage ? <Skeleton className="h-24" />
              : usage.tracked ? (
                <div className={cn(card, "p-4")}>
                  <p className="text-xs text-[#94A3B8]">{usage.label}</p>
                  <p className="mt-1 text-3xl font-semibold tabular-nums text-[#F8FAFC]">{usage.uses!.toLocaleString("en-IN")}</p>
                </div>
              ) : (
                <EmptyState icon={Download} title="Usage isn't tracked for this feature" text={f.implemented ? "There's no per-feature record to count from yet." : "It isn't built yet."} />
              )
          )}
        </div>

        {tab === "settings" && (
          <div className="flex items-center justify-end gap-2 border-t border-[#1E2A3B] p-4">
            <button type="button" onClick={onClose} className="h-9 rounded-lg px-4 text-sm text-[#94A3B8] hover:text-white">Close</button>
            <button type="button" disabled={!dirty || busy || creditInvalid || noProviders || noLanguages}
              onClick={() => void onSave(patch, `${f.name} saved.`)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dd52] disabled:cursor-not-allowed disabled:opacity-40">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}

/** What changed between two history snapshots. */
function Diff({ prev, next }: { prev: Record<string, unknown> | null; next: Record<string, unknown> | null }) {
  const keys = [...new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})])].filter((k) => JSON.stringify(prev?.[k]) !== JSON.stringify(next?.[k]));
  if (!keys.length) return null;
  const show = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return (
    <dl className="mt-2 space-y-1 text-[11px]">
      {keys.map((k) => (
        <div key={k} className="flex flex-wrap gap-1">
          <dt className="text-[#64748B]">{k}:</dt>
          <dd className="break-all text-[#94A3B8]"><span className="line-through decoration-rose-400/60">{show(prev?.[k])}</span> → <span className="text-[#CBD5E1]">{show(next?.[k])}</span></dd>
        </div>
      ))}
    </dl>
  );
}
