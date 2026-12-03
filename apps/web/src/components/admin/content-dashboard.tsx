"use client";

/**
 * Admin → Videos & Clips analytics. Everything comes from
 * GET /admin/content/analytics (videos, clips and processing_jobs rows).
 * What the data can't support (clip file sizes, a storage quota that isn't
 * configured) is labelled as unavailable rather than estimated.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, AlertTriangle, CheckCircle2, Clock, Crown, Database, Download, Film, Layers, Loader2, RefreshCw, Scissors, Search, Upload, User, Video, X, XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { adminApi } from "./coupon-ui";
import { Delta, EmptyState, InfoTip, Skeleton, Sparkline, downloadCsv, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";

/* ── Types ─────────────────────────────────────────────────────────── */

type Creator = { id: string; name: string | null; email: string | null; avatar_url: string | null; plan: string; videos: number; clips: number; videosInRange: number; clipsInRange: number; bytes: number; lastActivity: string | null };
type Event = { id: string; type: "video_uploaded" | "clip_generated" | "processing_completed" | "processing_failed"; at: string; title: string; thumbnail: string | null; status: string; creator: { id: string; name: string | null; email: string | null } };
type Data = {
  generatedAt: string;
  range: { from: string; to: string; all: boolean };
  kpis: {
    videos: { total: number; inRange: number; today: number; changePct: number | null; spark: number[] };
    clips: { total: number; inRange: number; today: number; changePct: number | null; spark: number[] };
    storage: { bytes: number; growthBytes: number; spark: number[] };
    avgDuration: { seconds: number | null; allTimeSeconds: number | null; changePct: number | null; spark: number[] };
    clipsPerVideo: { value: number | null; allTime: number | null; changePct: number | null };
  };
  series: { date: string; videos: number; clips: number }[];
  summary: { videos: number; clips: number; busiestDay: { date: string; total: number } | null; clipsPerDay: number; successRate: number | null };
  storage: { totalBytes: number; sourceBytes: number; clipBytes: number | null; videosWithoutSize: number; quotaBytes: number | null; growthBytes: number; series: { date: string; bytes: number }[] };
  processing: { queued: number; processing: number; completed: number; failed: number; tracked: boolean; jobs: { successRate: number; avgSeconds: number | null; count: number } | null };
  creators: Creator[];
  recent: Event[];
};
type RangeKey = "7" | "30" | "90" | "all" | "custom";

/* ── Helpers ───────────────────────────────────────────────────────── */

/** Stored thumbnail/avatar URLs can be http://; serve them over https so the page stays secure. */
const secure = (url: string | null | undefined) => (url ? url.replace(/^http:\/\//i, "https://") : null);

const C = { bg: "#070D19", surface: "#0D1523", card: "#111B2A", raised: "#152132", border: "rgba(148,163,184,0.14)", green: "#54D045", blue: "#60A5FA", purple: "#A78BFA", amber: "#FBBF24", red: "#F87171" };
const card = "rounded-xl border border-[rgba(148,163,184,0.14)] bg-[#111B2A] shadow-[0_1px_0_rgba(255,255,255,0.02)_inset]";
const input = "h-9 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#0D1523] px-3 text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";
const ghost = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#111B2A] px-3 text-sm text-[#CBD5E1] hover:bg-[#152132] disabled:opacity-50";

export function fmtBytes(b: number | null | undefined) {
  if (b == null) return "—";
  if (b >= 1e12) return `${(b / 1e12).toFixed(2)} TB`;
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  if (b >= 1e3) return `${(b / 1e3).toFixed(1)} KB`;
  return `${b} B`;
}
const fmtDur = (s: number | null | undefined) => (s == null ? "—" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { ...opts, timeZone: "UTC" });
const fmtAgo = (iso: string | null) => {
  if (!iso) return "—";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const PLAN: Record<string, { label: string; cls: string }> = {
  starter: { label: "Starter", cls: "bg-white/[0.06] text-[#94A3B8]" },
  free: { label: "Starter", cls: "bg-white/[0.06] text-[#94A3B8]" },
  creator: { label: "Creator", cls: "bg-[#60A5FA]/12 text-[#93C5FD]" },
  pro: { label: "Pro", cls: "bg-[#A78BFA]/14 text-[#C4B5FD]" },
  business: { label: "Business", cls: "bg-[#54D045]/12 text-[#8fe383]" },
};
const PlanBadge = ({ plan }: { plan: string }) => { const p = PLAN[plan] ?? { label: plan, cls: "bg-white/[0.06] text-[#94A3B8]" }; return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", p.cls)}>{p.label}</span>; };
const who = (x: { name: string | null; email: string | null }) => x.name || x.email || "Deleted user";

function Avatar({ name, email, url, size = 32 }: { name: string | null; email: string | null; url?: string | null; size?: number }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={secure(url) ?? undefined} alt="" referrerPolicy="no-referrer" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return <span className="flex shrink-0 items-center justify-center rounded-full bg-[#1E2C42] text-[11px] font-semibold text-[#A5B4FC]" style={{ width: size, height: size }}>{(name || email || "?").slice(0, 2).toUpperCase()}</span>;
}

function useDebounced<T>(v: T, ms = 250) {
  const [x, setX] = useState(v);
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return x;
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function ContentDashboard() {
  const [range, setRange] = useState<RangeKey>("30");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creator, setCreator] = useState<{ id: string; tab: "videos" | "clips" } | null>(null);

  const query = range === "custom" ? (custom.from && custom.to ? `from=${custom.from}&to=${custom.to}` : null) : range === "all" ? "range=all" : `days=${range}`;
  const load = useCallback(async (fresh = false) => {
    if (!query) return;
    setLoading(true);
    setError(null);
    try {
      setData(await adminApi<Data>(`/api/v1/admin/content/analytics?${query}${fresh ? "&fresh=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load analytics.");
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => { void load(); }, [load]);

  const exportReport = () => {
    if (!data) return;
    const r = data.range;
    const rows: (string | number | null)[][] = [
      ["AutoClipr — Videos & Clips report"],
      ["Range", r.all ? "All time" : `${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}`],
      ["Generated", data.generatedAt],
      [],
      ["Metric", "Value"],
      ["Total videos", data.kpis.videos.total], ["Videos in range", data.kpis.videos.inRange],
      ["Total clips", data.kpis.clips.total], ["Clips in range", data.kpis.clips.inRange],
      ["Storage used (bytes, source videos)", data.storage.totalBytes], ["Storage growth in range (bytes)", data.storage.growthBytes],
      ["Average source duration (s)", data.kpis.avgDuration.seconds], ["Clips per video (range)", data.kpis.clipsPerVideo.value],
      ["Processing success rate (%)", data.summary.successRate],
      ["Queued", data.processing.queued], ["Processing", data.processing.processing], ["Completed", data.processing.completed], ["Failed", data.processing.failed],
      [],
      ["Date", "Videos uploaded", "Clips generated"],
      ...data.series.map((s) => [s.date, s.videos, s.clips]),
      [],
      ["Creator", "Email", "Plan", "Videos (all time)", "Clips (all time)", "Videos in range", "Clips in range", "Storage (bytes)", "Last activity"],
      ...data.creators.map((c) => [c.name ?? "", c.email ?? "", c.plan, c.videos, c.clips, c.videosInRange, c.clipsInRange, c.bytes, c.lastActivity ?? ""]),
    ];
    downloadCsv(`videos-clips-${new Date().toISOString().slice(0, 10)}.csv`, rows);
  };

  return (
    <div className="space-y-5 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F1F5F9]">Videos &amp; Clips Analytics</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Monitor video processing, clip generation, storage consumption, and creator activity.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={exportReport} disabled={!data} className={ghost}><Download className="h-4 w-4" /> Export Report</button>
          <button type="button" onClick={() => void load(true)} disabled={loading} className={ghost}><RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /> Refresh Analytics</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Date range" className="inline-flex flex-wrap rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#0D1523] p-0.5">
          {([["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["all", "All time"], ["custom", "Custom range"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={range === k} onClick={() => setRange(k)}
              className={cn("h-8 rounded-md px-3 text-xs font-medium", range === k ? "bg-[#152132] text-[#F1F5F9] shadow-sm" : "text-[#94A3B8] hover:text-[#F1F5F9]")}>{l}</button>
          ))}
        </div>
        {range === "custom" && (
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <input type="date" aria-label="From" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
            <span>to</span>
            <input type="date" aria-label="To" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
          </div>
        )}
        {data && <span className="ml-auto text-[11px] text-[#64748B]">Updated {new Date(data.generatedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</span>}
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 p-4 text-sm text-[#F87171]">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {error}</span>
          <button type="button" onClick={() => void load(true)} className="rounded-lg border border-[#F87171]/40 px-3 py-1 text-xs hover:bg-[#F87171]/10">Retry</button>
        </div>
      )}
      {range === "custom" && !query && <p className="text-xs text-[#94A3B8]">Pick a start and end date.</p>}

      <Kpis data={data} />

      <div className={cn("grid gap-4 xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]", loading && data && "opacity-70 transition-opacity")}>
        <ActivityChart data={data} />
        <ActivitySummary data={data} />
      </div>

      <StorageSection data={data} />
      <ProcessingSection data={data} />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
        <CreatorTable data={data} onOpen={(id, tab) => setCreator({ id, tab })} />
        <div className="space-y-4">
          <Leaderboard data={data} onOpen={(id) => setCreator({ id, tab: "clips" })} />
          <RecentActivity data={data} onOpen={(id) => setCreator({ id, tab: "videos" })} />
        </div>
      </div>

      {creator && <CreatorDrawer id={creator.id} initialTab={creator.tab} onClose={() => setCreator(null)} />}
    </div>
  );
}

/* ── KPIs ──────────────────────────────────────────────────────────── */

function Kpi({ icon: Icon, accent, label, value, help, children, spark }: { icon: React.ElementType; accent: string; label: string; value: string; help?: string; children?: React.ReactNode; spark?: number[] }) {
  return (
    <div className={cn(card, "p-4 transition-colors hover:bg-[#152132]")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium text-[#94A3B8]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${accent}1f`, color: accent }}><Icon className="h-3.5 w-3.5" /></span>
          {label}
        </span>
        <InfoTip text={help} />
      </div>
      <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight text-[#F1F5F9]">{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
      {spark && spark.some((x) => x > 0) && <div className="mt-2"><Sparkline values={spark} color={accent} /></div>}
    </div>
  );
}
const NoCmp = () => <span>No comparison data</span>;

function Kpis({ data }: { data: Data | null }) {
  if (!data) return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 2xl:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[132px] rounded-xl" />)}</div>;
  const k = data.kpis;
  const quota = data.storage.quotaBytes;
  const used = quota ? Math.min(100, (data.storage.totalBytes / quota) * 100) : null;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 2xl:grid-cols-5">
      <Kpi icon={Video} accent={C.blue} label="Total Videos" value={fmtNum(k.videos.total)} spark={k.videos.spark} help="Source videos that exist now (deleted videos aren't counted). The change compares uploads in this period with the previous one.">
        <span className="text-[#94A3B8]">+{k.videos.today} today</span>
        {k.videos.changePct == null ? <NoCmp /> : <Delta pct={k.videos.changePct} />}
      </Kpi>
      <Kpi icon={Scissors} accent={C.green} label="Total Clips Generated" value={fmtNum(k.clips.total)} spark={k.clips.spark}>
        <span className="text-[#94A3B8]">+{k.clips.today} today</span>
        {k.clips.changePct == null ? <NoCmp /> : <Delta pct={k.clips.changePct} />}
      </Kpi>
      <Kpi icon={Database} accent={C.amber} label="Total Storage Used" value={fmtBytes(data.storage.totalBytes)} spark={k.storage.spark} help="Source video files. Clip files have no recorded size, so they aren't included.">
        {used != null ? (
          <span className="flex w-full items-center gap-2">
            <span className="flex h-1.5 flex-1 gap-0.5">{Array.from({ length: 10 }, (_, i) => <span key={i} className="flex-1 rounded-sm" style={{ background: i < Math.round(used / 10) ? (used > 90 ? C.red : used >= 70 ? C.amber : C.green) : "#1E2C42" }} />)}</span>
            <span>{used.toFixed(0)}%</span>
          </span>
        ) : <span>+{fmtBytes(k.storage.growthBytes)} this period</span>}
      </Kpi>
      <Kpi icon={Clock} accent={C.purple} label="Average Source Video Duration" value={fmtDur(k.avgDuration.seconds)} spark={k.avgDuration.spark}
        help={k.avgDuration.seconds === k.avgDuration.allTimeSeconds && data.kpis.videos.inRange === 0 ? "No uploads in this period, so this is the all-time average." : "Average length of videos uploaded in this period."}>
        {k.avgDuration.changePct == null ? <NoCmp /> : <Delta pct={k.avgDuration.changePct} />}
      </Kpi>
      <Kpi icon={Layers} accent={C.green} label="Average Clips Per Video" value={k.clipsPerVideo.value == null ? "—" : k.clipsPerVideo.value.toFixed(1)} help="Clips generated ÷ videos uploaded in this period.">
        {k.clipsPerVideo.changePct == null ? <NoCmp /> : <Delta pct={k.clipsPerVideo.changePct} />}
        {k.clipsPerVideo.allTime != null && <span>· {k.clipsPerVideo.allTime.toFixed(1)} all time</span>}
      </Kpi>
    </div>
  );
}

/* ── Activity chart + summary ──────────────────────────────────────── */

function bucket(series: Data["series"], by: "day" | "week" | "month") {
  if (by === "day") return series.map((s) => ({ label: fmtDay(s.date), videos: s.videos, clips: s.clips }));
  const m = new Map<string, { label: string; videos: number; clips: number }>();
  for (const s of series) {
    const d = new Date(`${s.date}T00:00:00Z`);
    let key: string;
    let label: string;
    if (by === "week") {
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      key = d.toISOString().slice(0, 10);
      label = `Wk of ${fmtDay(key)}`;
    } else {
      key = s.date.slice(0, 7);
      label = fmtDay(`${key}-01`, { month: "short", year: "2-digit" });
    }
    const b = m.get(key) ?? { label, videos: 0, clips: 0 };
    b.videos += s.videos;
    b.clips += s.clips;
    m.set(key, b);
  }
  return [...m.values()];
}

function ActivityChart({ data }: { data: Data | null }) {
  const days = data?.series.length ?? 0;
  const [agg, setAgg] = useState<"day" | "week" | "month">("day");
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  // Pick a sensible default when the range changes.
  useEffect(() => { setAgg(days > 180 ? "month" : days > 45 ? "week" : "day"); }, [days]);
  const points = useMemo(() => (data ? bucket(data.series, agg) : []), [data, agg]);
  const empty = data && points.every((p) => !p.videos && !p.clips);
  const series = [{ key: "videos", name: "Videos Uploaded", color: C.blue }, { key: "clips", name: "Clips Generated", color: C.green }] as const;
  return (
    <section className={cn(card, "p-5")}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Video &amp; Clip Activity</h2>
          <p className="text-xs text-[#94A3B8]">Track video uploads and clip generation over time.</p>
        </div>
        <div className="inline-flex rounded-md border border-[rgba(148,163,184,0.14)] p-0.5" role="radiogroup" aria-label="Aggregation">
          {(["day", "week", "month"] as const).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={agg === a} onClick={() => setAgg(a)}
              className={cn("h-6 rounded px-2 text-[11px] font-medium capitalize", agg === a ? "bg-[#152132] text-[#F1F5F9]" : "text-[#64748B] hover:text-[#F1F5F9]")}>{a === "day" ? "Daily" : a === "week" ? "Weekly" : "Monthly"}</button>
          ))}
        </div>
      </div>
      <div className="mb-2 flex gap-3">
        {series.map((s) => (
          <button key={s.key} type="button" aria-pressed={!hidden[s.key]} onClick={() => setHidden((h) => ({ ...h, [s.key]: !h[s.key] }))}
            className={cn("inline-flex items-center gap-1.5 text-xs", hidden[s.key] ? "text-[#64748B] line-through" : "text-[#CBD5E1]")}>
            <span className="h-2 w-2 rounded-full" style={{ background: hidden[s.key] ? "#334155" : s.color }} />{s.name}
          </button>
        ))}
      </div>
      {!data ? <Skeleton className="h-[280px]" /> : empty ? (
        <div className="flex h-[280px] items-center justify-center"><EmptyState icon={Activity} title="No activity in this period" text="Upload and clip activity will appear here once creators start processing videos." /></div>
      ) : (
        <div className="h-[280px]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                {series.map((s) => (
                  <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke="rgba(148,163,184,0.1)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} width={44} />
              <Tooltip contentStyle={{ background: "#152132", border: "1px solid rgba(148,163,184,0.2)", borderRadius: 8, fontSize: 12 }} labelStyle={{ color: "#F1F5F9" }} cursor={{ stroke: "rgba(148,163,184,0.3)" }} />
              {series.filter((s) => !hidden[s.key]).map((s) => (
                <Area key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} fill={`url(#g-${s.key})`} activeDot={{ r: 4, strokeWidth: 2, stroke: "#0D1523" }} animationDuration={400} />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

function ActivitySummary({ data }: { data: Data | null }) {
  const s = data?.summary;
  const rows: [string, React.ReactNode, React.ElementType, string][] = s ? [
    ["Videos uploaded", fmtNum(s.videos), Upload, C.blue],
    ["Clips generated", fmtNum(s.clips), Scissors, C.green],
    ["Most active day", s.busiestDay ? `${fmtDay(s.busiestDay.date, { weekday: "short", day: "numeric", month: "short" })} · ${s.busiestDay.total} events` : "—", Crown, C.amber],
    ["Avg clips per day", s.clipsPerDay.toLocaleString("en-IN"), Activity, C.purple],
    ["Processing success rate", s.successRate == null ? "No finished videos" : `${s.successRate}%`, CheckCircle2, C.green],
  ] : [];
  return (
    <section className={cn(card, "p-5")}>
      <h2 className="text-sm font-semibold text-[#F1F5F9]">Activity Summary</h2>
      <p className="mb-4 text-xs text-[#94A3B8]">{data ? (data.range.all ? "All time" : `${fmtDay(data.range.from)} – ${fmtDay(data.range.to, { day: "numeric", month: "short", year: "numeric" })}`) : " "}</p>
      {!data ? <div className="space-y-3">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div> : (
        <ul className="space-y-2.5">
          {rows.map(([k, v, Icon, color]) => (
            <li key={k} className="flex items-center gap-3 rounded-lg bg-[#0D1523] px-3 py-2.5">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${color}1a`, color }}><Icon className="h-3.5 w-3.5" /></span>
              <span className="flex-1 text-xs text-[#94A3B8]">{k}</span>
              <span className="text-right text-sm font-semibold tabular-nums text-[#F1F5F9]">{v}</span>
            </li>
          ))}
        </ul>
      )}
      {s && <p className="mt-3 text-[11px] text-[#64748B]">Success rate is completed ÷ (completed + failed) among videos uploaded in this period.</p>}
    </section>
  );
}

/* ── Storage ───────────────────────────────────────────────────────── */

function StorageSection({ data }: { data: Data | null }) {
  if (!data) return <Skeleton className="h-[220px] rounded-xl" />;
  const st = data.storage;
  const quota = st.quotaBytes;
  const pctUsed = quota ? (st.totalBytes / quota) * 100 : null;
  const level = pctUsed == null ? null : pctUsed > 90 ? { label: "Critical", color: C.red } : pctUsed >= 70 ? { label: "Warning", color: C.amber } : { label: "Normal", color: C.green };
  const trend = st.series.map((s) => ({ label: fmtDay(s.date), mb: Math.round((s.bytes / 1e6) * 10) / 10 }));
  return (
    <section className={cn(card, "p-5")}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Storage Intelligence</h2>
          <p className="text-xs text-[#94A3B8]">What creators&apos; files take up, and how fast it&apos;s growing.</p>
        </div>
        {level && <span className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold" style={{ background: `${level.color}1f`, color: level.color }}>{level.label}</span>}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-[#64748B]">Total storage used</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums text-[#F1F5F9]">{fmtBytes(st.totalBytes)}</p>

          {/* Breakdown bar: only known segments get width. */}
          <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-[#1E2C42]" role="img" aria-label="Storage breakdown">
            {st.totalBytes > 0 && <span style={{ width: quota ? `${Math.min(100, (st.sourceBytes / quota) * 100)}%` : "100%", background: level?.color ?? C.blue }} />}
          </div>
          <ul className="mt-3 space-y-1.5 text-xs">
            <li className="flex justify-between"><span className="flex items-center gap-2 text-[#94A3B8]"><span className="h-2 w-2 rounded-full" style={{ background: level?.color ?? C.blue }} />Source videos</span><span className="tabular-nums text-[#F1F5F9]">{fmtBytes(st.sourceBytes)}</span></li>
            <li className="flex justify-between"><span className="flex items-center gap-2 text-[#94A3B8]"><span className="h-2 w-2 rounded-full bg-[#334155]" />Generated clips</span><span className="text-[#64748B]">Size not recorded</span></li>
            <li className="flex justify-between"><span className="flex items-center gap-2 text-[#94A3B8]"><span className="h-2 w-2 rounded-full bg-[#334155]" />Exported files</span><span className="text-[#64748B]">Size not recorded</span></li>
          </ul>
          {!quota && <p className="mt-2 text-[11px] text-[#64748B]">Without a quota the bar shows the breakdown, not how full storage is.</p>}

          <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Storage quota", quota ? fmtBytes(quota) : "Storage quota not configured"],
              ["Available", quota ? fmtBytes(Math.max(0, quota - st.totalBytes)) : "—"],
              ["Utilization", pctUsed == null ? "—" : `${pctUsed.toFixed(1)}%`],
              ["Growth this period", `+${fmtBytes(st.growthBytes)}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-[#0D1523] p-2.5">
                <dt className="text-[11px] text-[#64748B]">{k}</dt>
                <dd className={cn("mt-0.5 text-sm font-medium", v === "Storage quota not configured" ? "text-xs text-[#94A3B8]" : "tabular-nums text-[#F1F5F9]")}>{v}</dd>
              </div>
            ))}
          </dl>
          {st.videosWithoutSize > 0 && <p className="mt-2 text-[11px] text-[#64748B]">{st.videosWithoutSize} video{st.videosWithoutSize === 1 ? " has" : "s have"} no recorded file size and {st.videosWithoutSize === 1 ? "isn't" : "aren't"} counted.</p>}
        </div>
        <div>
          <p className="mb-2 text-xs text-[#94A3B8]">Storage of current videos, by upload date</p>
          {trend.length < 2 || trend.every((p) => p.mb === trend[0].mb) && trend[0].mb === 0 ? (
            <div className="flex h-[180px] items-center justify-center"><EmptyState icon={Database} title="No storage history yet" text="This fills in as videos are uploaded." /></div>
          ) : (
            <div className="h-[180px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trend} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
                  <defs><linearGradient id="g-storage" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={C.amber} stopOpacity={0.25} /><stop offset="100%" stopColor={C.amber} stopOpacity={0} /></linearGradient></defs>
                  <CartesianGrid stroke="rgba(148,163,184,0.1)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={28} />
                  <YAxis tick={{ fill: "#64748B", fontSize: 10 }} tickLine={false} axisLine={false} width={48} unit=" MB" />
                  <Tooltip contentStyle={{ background: "#152132", border: "1px solid rgba(148,163,184,0.2)", borderRadius: 8, fontSize: 12 }} formatter={(v) => [`${v} MB`, "Storage"]} />
                  <Area type="monotone" dataKey="mb" stroke={C.amber} strokeWidth={2} fill="url(#g-storage)" dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
          <p className="mt-2 text-[11px] text-[#64748B]">Deleted videos aren&apos;t in this history, so earlier totals may be lower than what was actually stored then.</p>
        </div>
      </div>
    </section>
  );
}

/* ── Processing ────────────────────────────────────────────────────── */

function ProcessingSection({ data }: { data: Data | null }) {
  if (!data) return <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>;
  const p = data.processing;
  const cards: [string, number, React.ElementType, string, string][] = [
    ["Processing Queue", p.queued, Clock, C.blue, "Uploading, importing or waiting for a worker"],
    ["Processing", p.processing, Loader2, C.purple, "A worker is generating clips"],
    ["Completed", p.completed, CheckCircle2, C.green, "Ready, clips generated"],
    ["Failed", p.failed, XCircle, C.red, "Processing stopped with an error"],
  ];
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Processing Insights</h2>
          <p className="text-xs text-[#94A3B8]">Current state of every video. Counts are live, not limited to the date range.</p>
        </div>
        {p.jobs && (
          <p className="text-xs text-[#94A3B8]">
            Jobs this period: <span className="font-semibold text-[#F1F5F9]">{p.jobs.successRate}%</span> success
            {p.jobs.avgSeconds != null && <> · avg <span className="font-semibold text-[#F1F5F9]">{fmtDur(p.jobs.avgSeconds)}</span> per job</>}
            <span className="text-[#64748B]"> ({p.jobs.count} finished)</span>
          </p>
        )}
      </div>
      {!p.tracked ? (
        <div className={cn(card, "p-4 text-sm text-[#94A3B8]")}>Processing metrics unavailable — no videos yet.</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map(([label, n, Icon, color, help]) => (
            <div key={label} className={cn(card, "relative overflow-hidden p-4")}>
              <span className="absolute inset-y-0 left-0 w-0.5" style={{ background: color }} />
              <div className="flex items-center justify-between">
                <span className="text-xs text-[#94A3B8]">{label}</span>
                <Icon className={cn("h-4 w-4", label === "Processing" && n > 0 && "animate-spin")} style={{ color }} />
              </div>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-[#F1F5F9]">{fmtNum(n)}</p>
              <p className="text-[11px] text-[#64748B]">{help}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ── Creators ──────────────────────────────────────────────────────── */

type SortKey = "clips" | "videos" | "storage" | "recent";

function CreatorTable({ data, onOpen }: { data: Data | null; onOpen: (id: string, tab: "videos" | "clips") => void }) {
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim().toLowerCase());
  const [plan, setPlan] = useState("all");
  const [sort, setSort] = useState<SortKey>("clips");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  useEffect(() => setPage(1), [search, plan, sort, size]);
  const rows = useMemo(() => {
    let list = data?.creators ?? [];
    if (search) list = list.filter((c) => c.name?.toLowerCase().includes(search) || c.email?.toLowerCase().includes(search));
    if (plan !== "all") list = list.filter((c) => (plan === "starter" ? ["starter", "free"].includes(c.plan) : c.plan === plan));
    const key: Record<SortKey, (c: Creator) => number | string> = { clips: (c) => c.clips, videos: (c) => c.videos, storage: (c) => c.bytes, recent: (c) => c.lastActivity ?? "" };
    return [...list].sort((a, b) => { const x = key[sort](a); const y = key[sort](b); return x < y ? 1 : x > y ? -1 : 0; });
  }, [data, search, plan, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const view = rows.slice((page - 1) * size, page * size);
  const act = "inline-flex h-7 items-center rounded-md px-2 text-[11px] text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F1F5F9]";

  return (
    <section className={cn(card, "min-w-0 p-5")}>
      <div className="mb-4">
        <h2 className="text-sm font-semibold text-[#F1F5F9]">Creator Video Activity</h2>
        <p className="text-xs text-[#94A3B8]">Explore video uploads and clip generation by user.</p>
      </div>
      <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="relative md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or email" aria-label="Search creators" className={cn(input, "w-full pl-9")} />
        </div>
        <div className="flex gap-2">
          <select aria-label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)} className={cn(input, "h-8 text-xs")}>
            <option value="all">All plans</option><option value="starter">Starter</option><option value="creator">Creator</option><option value="pro">Pro</option><option value="business">Business</option>
          </select>
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className={cn(input, "h-8 text-xs")}>
            <option value="clips">Most clips</option><option value="videos">Most videos</option><option value="storage">Most storage</option><option value="recent">Recently active</option>
          </select>
        </div>
      </div>
      {!data ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div> : rows.length === 0 ? (
        <EmptyState icon={User} title={data.creators.length ? "No creators match" : "No creator activity yet"} text={data.creators.length ? "Try another search or plan." : "Creators appear here once they upload a video."} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[rgba(148,163,184,0.14)]">
                  <th scope="col" className="px-3 py-2.5 font-medium">Creator</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Plan</th>
                  {([["videos", "Videos"], ["clips", "Clips"], ["storage", "Storage"]] as const).map(([k, l]) => (
                    <th key={k} scope="col" aria-sort={sort === k ? "descending" : "none"} className="px-3 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => setSort(k)} className={cn("hover:text-[#F1F5F9]", sort === k && "text-[#F1F5F9]")}>{l}{sort === k && " ↓"}</button>
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2.5 font-medium"><button type="button" onClick={() => setSort("recent")} className={cn("uppercase hover:text-[#F1F5F9]", sort === "recent" && "text-[#F1F5F9]")}>Last activity{sort === "recent" && " ↓"}</button></th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {view.map((c) => (
                  <tr key={c.id} className="border-b border-[rgba(148,163,184,0.08)] transition-colors hover:bg-[#152132]">
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={c.name} email={c.email} url={c.avatar_url} />
                        <div className="min-w-0">
                          <p className="max-w-[200px] truncate font-medium text-[#F1F5F9]">{c.name ?? c.email ?? "Deleted user"}</p>
                          {c.name && <p className="max-w-[200px] truncate text-xs text-[#64748B]">{c.email}</p>}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5"><PlanBadge plan={c.plan} /></td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{fmtNum(c.videos)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[#F1F5F9]">{fmtNum(c.clips)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{fmtBytes(c.bytes)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#94A3B8]">{fmtAgo(c.lastActivity)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      {c.email && <Link href={`/admin/users?q=${encodeURIComponent(c.email)}`} className={act}>View creator</Link>}
                      <button type="button" onClick={() => onOpen(c.id, "videos")} className={act}>Videos</button>
                      <button type="button" onClick={() => onOpen(c.id, "clips")} className={act}>Clips</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-col items-center justify-between gap-2 text-xs text-[#94A3B8] sm:flex-row">
            <div className="flex items-center gap-2">
              <span>{fmtNum(rows.length)} creator{rows.length === 1 ? "" : "s"}</span>
              <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))} className={cn(input, "h-8 text-xs")}>
                {[10, 25, 50].map((n) => <option key={n} value={n}>{n} per page</option>)}
              </select>
            </div>
            <Pager page={page} pages={pages} onPage={setPage} />
          </div>
        </>
      )}
    </section>
  );
}

function Leaderboard({ data, onOpen }: { data: Data | null; onOpen: (id: string) => void }) {
  const top = useMemo(() => (data?.creators ?? []).filter((c) => c.clipsInRange > 0).sort((a, b) => b.clipsInRange - a.clipsInRange).slice(0, 5), [data]);
  const max = top[0]?.clipsInRange ?? 1;
  const medal = ["#FBBF24", "#CBD5E1", "#D97706"];
  return (
    <section className={cn(card, "p-5")}>
      <h2 className="text-sm font-semibold text-[#F1F5F9]">Top Creators</h2>
      <p className="mb-4 text-xs text-[#94A3B8]">Most clips generated in this period.</p>
      {!data ? <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div> : top.length === 0 ? (
        <EmptyState icon={Crown} title="No creator activity" text="Nobody generated clips in this period." />
      ) : (
        <ol className="space-y-2.5">
          {top.map((c, i) => (
            <li key={c.id}>
              <button type="button" onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 rounded-lg px-1 py-1 text-left hover:bg-[#152132]">
                <span className="w-5 text-center text-xs font-bold tabular-nums" style={{ color: medal[i] ?? "#64748B" }}>{i + 1}</span>
                <Avatar name={c.name} email={c.email} url={c.avatar_url} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2"><span className="truncate text-sm text-[#F1F5F9]">{c.name ?? c.email ?? "Deleted user"}</span><PlanBadge plan={c.plan} /></span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-[#1E2C42]"><span className="block h-full rounded-full bg-[#54D045]" style={{ width: `${(c.clipsInRange / max) * 100}%`, opacity: i < 3 ? 1 : 0.6 }} /></span>
                </span>
                <span className="text-sm font-semibold tabular-nums text-[#F1F5F9]">{fmtNum(c.clipsInRange)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const EVENT: Record<Event["type"], { label: string; icon: React.ElementType; color: string }> = {
  video_uploaded: { label: "Video uploaded", icon: Upload, color: C.blue },
  clip_generated: { label: "Clip generated", icon: Scissors, color: C.green },
  processing_completed: { label: "Processing completed", icon: CheckCircle2, color: C.green },
  processing_failed: { label: "Processing failed", icon: XCircle, color: C.red },
};

function RecentActivity({ data, onOpen }: { data: Data | null; onOpen: (creatorId: string) => void }) {
  return (
    <section className={cn(card, "p-5")}>
      <h2 className="text-sm font-semibold text-[#F1F5F9]">Recent Activity</h2>
      <p className="mb-4 text-xs text-[#94A3B8]">Latest uploads, clips and processing results.</p>
      {!data ? <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div> : data.recent.length === 0 ? (
        <EmptyState icon={Film} title="No activity yet" />
      ) : (
        <ul className="space-y-1">
          {data.recent.slice(0, 10).map((e) => {
            const ev = EVENT[e.type];
            return (
              <li key={e.id}>
                <button type="button" onClick={() => onOpen(e.creator.id)} className="flex w-full items-center gap-3 rounded-lg px-1 py-1.5 text-left hover:bg-[#152132]">
                  <span className="relative h-9 w-14 shrink-0 overflow-hidden rounded-md bg-[#1E2C42]">
                    {e.thumbnail
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={secure(e.thumbnail) ?? undefined} alt="" className="h-full w-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
                      : <Film className="absolute inset-0 m-auto h-4 w-4 text-[#64748B]" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-[#F1F5F9]">{e.title}</span>
                    <span className="flex items-center gap-1 text-[11px] text-[#64748B]">
                      <ev.icon className="h-3 w-3" style={{ color: ev.color }} /> {ev.label} · <span className="truncate">{who(e.creator)}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-[#64748B]">{fmtAgo(e.at)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ── Creator drawer ────────────────────────────────────────────────── */

type CreatorDetail = {
  creator: { id: string; name: string | null; email: string | null; avatar_url: string | null; plan: string };
  videos: { id: string; title: string; thumbnail_url: string | null; duration_seconds: number | null; file_size_bytes: number | null; status: string; created_at: string }[];
  clips: { id: string; title: string; thumbnail_url: string | null; status: string; ai_score: number | null; created_at: string }[];
};

function CreatorDrawer({ id, initialTab, onClose }: { id: string; initialTab: "videos" | "clips"; onClose: () => void }) {
  const [d, setD] = useState<CreatorDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(initialTab);
  const load = useCallback(async () => {
    setError(null);
    try { setD(await adminApi<CreatorDetail>(`/api/v1/admin/content/creators/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't load this creator."); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const list = d ? (tab === "videos" ? d.videos : d.clips) : [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Creator content" onClick={(e) => e.stopPropagation()} className="flex h-full w-full max-w-lg flex-col border-l border-[rgba(148,163,184,0.14)] bg-[#0D1523] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-5 py-4">
          {d ? (
            <div className="flex min-w-0 items-center gap-3">
              <Avatar name={d.creator.name} email={d.creator.email} url={d.creator.avatar_url} size={36} />
              <div className="min-w-0">
                <p className="flex items-center gap-2 truncate text-sm font-semibold text-[#F1F5F9]">{d.creator.name ?? d.creator.email}<PlanBadge plan={d.creator.plan} /></p>
                {d.creator.email && <Link href={`/admin/users?q=${encodeURIComponent(d.creator.email)}`} className="text-xs text-[#54D045] hover:underline">Open in Users</Link>}
              </div>
            </div>
          ) : <span className="text-sm text-[#94A3B8]">Creator</span>}
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F1F5F9]"><X className="h-4 w-4" /></button>
        </div>
        <div role="tablist" className="flex gap-1 border-b border-[rgba(148,163,184,0.14)] px-5">
          {(["videos", "clips"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={cn("-mb-px border-b-2 px-3 py-2 text-sm capitalize", tab === t ? "border-[#54D045] text-[#F1F5F9]" : "border-transparent text-[#94A3B8]")}>
              {t} {d && <span className="text-xs text-[#64748B]">{(t === "videos" ? d.videos : d.clips).length}</span>}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {error && <p className="rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 p-3 text-sm text-[#F87171]">{error} <button type="button" onClick={() => void load()} className="underline">Retry</button></p>}
          {!d && !error && <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div>}
          {d && list.length === 0 && <EmptyState icon={tab === "videos" ? Video : Scissors} title={`No ${tab}`} />}
          {d && list.length > 0 && (
            <ul className="space-y-1.5">
              {list.map((x) => (
                <li key={x.id} className="flex items-center gap-3 rounded-lg bg-[#111B2A] p-2">
                  <span className="relative h-10 w-16 shrink-0 overflow-hidden rounded-md bg-[#1E2C42]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {x.thumbnail_url ? <img src={secure(x.thumbnail_url) ?? undefined} alt="" className="h-full w-full object-cover" loading="lazy" referrerPolicy="no-referrer" /> : <Film className="absolute inset-0 m-auto h-4 w-4 text-[#64748B]" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-[#F1F5F9]">{x.title}</span>
                    <span className="text-[11px] text-[#64748B]">
                      {fmtAgo(x.created_at)}
                      {"duration_seconds" in x && x.duration_seconds != null && ` · ${fmtDur(x.duration_seconds)}`}
                      {"file_size_bytes" in x && x.file_size_bytes != null && ` · ${fmtBytes(x.file_size_bytes)}`}
                      {"ai_score" in x && x.ai_score != null && ` · score ${Math.round(x.ai_score)}`}
                    </span>
                  </span>
                  <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", x.status === "failed" ? "bg-[#F87171]/10 text-[#F87171]" : x.status === "ready" || x.status === "completed" ? "bg-[#54D045]/12 text-[#8fe383]" : "bg-white/[0.06] text-[#94A3B8]")}>{x.status}</span>
                </li>
              ))}
            </ul>
          )}
          {d && list.length >= 200 && <p className="mt-2 text-[11px] text-[#64748B]">Showing the latest 200.</p>}
        </div>
      </aside>
    </div>
  );
}
