"use client";

/**
 * Admin → AI Usage & Intelligence. Credits and operations come from the
 * credit ledger and job payloads; provider cost from ai_usage_events
 * (estimated from configured model prices). Nothing here is sampled or assumed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Cell, CartesianGrid, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, AlertTriangle, Bot, CheckCircle2, ChevronDown, Clock, Coins, Cpu, Crown, DollarSign, Download, Loader2, Pencil, RefreshCw,
  Search, Sparkles, Users, X, XCircle, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { can, useAdminMe } from "./admin-context";
import { adminApi } from "./coupon-ui";
import { Delta, EmptyState, InfoTip, Skeleton, Sparkline, downloadCsv, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";

/* ── Types ─────────────────────────────────────────────────────────── */

type Category = "content" | "video" | "audio" | "translation";
type Feature = { id: string; name: string; category: Category; pricing: string; operations: number; users: number; credits: number; adoptionPct: number | null; sharePct: number | null; trend: number[] };
type Consumer = { id: string; name: string | null; email: string | null; avatar_url: string | null; plan: string; operations: number; credits: number; lastActivity: string; topFeature: string };
type Failure = { id: string; feature: string; user: { id: string; name: string | null; email: string | null }; error: string | null; category: string; at: string; attempts: number; videoId: string | null };
type CostRow = { provider: string; model: string; feature: string; requests: number; inputTokens: number; outputTokens: number; audioMinutes: number; characters: number; cost: number; unpriced: number };
type Overview = {
  generatedAt: string;
  all: boolean;
  range: { from: string; to: string };
  kpis: {
    credits: { value: number; changePct: number | null; spark: number[] };
    operations: { value: number; changePct: number | null; spark: number[] };
    activeUsers: { value: number; changePct: number | null };
    topFeature: { name: string; operations: number } | null;
    avgCredits: { value: number | null; prev: number | null };
    successRate: { value: number | null; prev: number | null; finished: number };
  };
  series: { date: string; credits: number; operations: number; users: number; prevCredits: number | null; prevOperations: number | null }[];
  features: Feature[];
  consumers: Consumer[];
  health: { completed: number; failed: number; processing: number; queued: number; successRate: number | null; failureRate: number | null; avgSeconds: number | null; retried: number; queueNow: number; failures: Failure[] };
  cost: { tracked: boolean; trackingSince: string | null; totalUsd: number; requests: number; unpriced: number; perOperationUsd: number | null; perUserUsd: number | null; rows: CostRow[] };
  pricing: { feature: string; price: string; source: string }[];
};
type OpRow = { id: string; at: string; status: string; credits: number; charged: number; refunded: number; operation: string; features: string[]; user: { id: string; name: string | null; email: string | null; avatar_url: string | null; plan: string } };
type OpDetail = {
  id: string; at: string; status: string; error: string | null; jobId: string | null; videoId: string | null; operation: string;
  startedAt: string | null; completedAt: string | null; attempts: number; charged: number; refunded: number; net: number;
  split: { feature: string; credits: number }[]; features: string[]; user: OpRow["user"];
  calls: { id: string; created_at: string; feature: string; provider: string; model: string; input_tokens: number | null; output_tokens: number | null; audio_seconds: number | null; characters: number | null; est_cost_usd: number | null }[];
  estCostUsd: number;
};
type PriceRow = { model: string; provider: string; input_per_1m_tokens: number | null; output_per_1m_tokens: number | null; per_audio_minute: number | null; per_1m_characters: number | null; updated_at: string };
type RangeKey = "today" | "7" | "30" | "90" | "all" | "custom";

/* ── Helpers ───────────────────────────────────────────────────────── */

const C = { green: "#54D045", blue: "#60A5FA", purple: "#A78BFA", amber: "#FBBF24", red: "#F87171" };
const card = "rounded-xl border border-[#263449] bg-[#111B2A]";
const input = "h-9 rounded-lg border border-[#263449] bg-[#0D1523] px-3 text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";
const ghost = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263449] bg-[#111B2A] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50";
const CAT: Record<Category, string> = { content: "Content generation", video: "Video enhancement", audio: "Audio enhancement", translation: "Translation" };
const CAT_COLOR: Record<Category, string> = { content: C.green, video: C.blue, audio: C.purple, translation: C.amber };
const PIE = [C.green, C.blue, C.purple, C.amber, "#F472B6", "#34D399", "#64748B"];
const USAGE_LABEL: Record<string, string> = { transcription: "Transcription", clip_analysis: "Clip analysis & titles", hook_generation: "AI hooks", caption_translation: "Caption translation", voice_dubbing: "Voice dubbing", copy_suggestions: "Publish copy assistant", assistant: "Help assistant" };

const usd = (n: number | null | undefined, digits = 2) => (n == null ? "—" : `$${n.toLocaleString("en-US", { minimumFractionDigits: n > 0 && n < 0.01 ? 4 : digits, maximumFractionDigits: n > 0 && n < 0.01 ? 4 : digits })}`);
const fmtDur = (s: number | null) => (s == null ? "—" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
const when = (iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) => (iso ? new Date(iso).toLocaleString("en-IN", opts) : "—");
const ago = (iso: string | null) => {
  if (!iso) return "—";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};
const PLAN: Record<string, { label: string; cls: string }> = {
  starter: { label: "Starter", cls: "bg-white/[0.06] text-[#94A3B8]" }, free: { label: "Starter", cls: "bg-white/[0.06] text-[#94A3B8]" },
  creator: { label: "Creator", cls: "bg-[#60A5FA]/12 text-[#93C5FD]" }, pro: { label: "Pro", cls: "bg-[#A78BFA]/14 text-[#C4B5FD]" }, business: { label: "Business", cls: "bg-[#54D045]/12 text-[#8fe383]" },
};
const PlanBadge = ({ plan }: { plan: string }) => { const p = PLAN[plan] ?? { label: plan, cls: "bg-white/[0.06] text-[#94A3B8]" }; return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", p.cls)}>{p.label}</span>; };
const STATUS: Record<string, { label: string; cls: string }> = {
  completed: { label: "Completed", cls: "bg-[#54D045]/12 text-[#8fe383]" }, failed: { label: "Failed", cls: "bg-[#F87171]/10 text-[#F87171]" },
  processing: { label: "Processing", cls: "bg-[#60A5FA]/12 text-[#93C5FD]" }, queued: { label: "Queued", cls: "bg-[#FBBF24]/12 text-[#FBBF24]" },
  pending: { label: "Queued", cls: "bg-[#FBBF24]/12 text-[#FBBF24]" }, unknown: { label: "No job record", cls: "bg-white/[0.06] text-[#94A3B8]" },
};
const StatusBadge = ({ s }: { s: string }) => { const x = STATUS[s] ?? { label: s, cls: "bg-white/[0.06] text-[#94A3B8]" }; return <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", x.cls)}>{x.label}</span>; };
function Avatar({ name, email, url, size = 28 }: { name: string | null; email: string | null; url?: string | null; size?: number }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url.replace(/^http:\/\//, "https://")} alt="" referrerPolicy="no-referrer" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return <span className="flex shrink-0 items-center justify-center rounded-full bg-[#1E2C42] text-[10px] font-semibold text-[#A5B4FC]" style={{ width: size, height: size }}>{(name || email || "?").slice(0, 2).toUpperCase()}</span>;
}
function useDebounced<T>(v: T, ms = 300) {
  const [x, setX] = useState(v);
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return x;
}
function Section({ title, subtitle, action, children, className }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn(card, "min-w-0 p-5", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-sm font-semibold text-[#F1F5F9]">{title}</h2>{subtitle && <p className="text-xs text-[#94A3B8]">{subtitle}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function AiUsageDashboard() {
  const me = useAdminMe();
  const canPrice = can(me, "settings.manage");
  const [range, setRange] = useState<RangeKey>("30");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [opsSearch, setOpsSearch] = useState("");
  const [detail, setDetail] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const opsRef = useRef<HTMLDivElement>(null);

  const query = range === "custom" ? (custom.from && custom.to ? `range=custom&from=${custom.from}&to=${custom.to}` : null) : `range=${range}`;
  const load = useCallback(async (fresh = false) => {
    if (!query) return;
    setLoading(true);
    setError(null);
    try {
      setData(await adminApi<Overview>(`/api/v1/admin/ai-usage/overview?${query}${fresh ? "&fresh=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load AI usage.");
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!exportOpen) return;
    const close = () => setExportOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [exportOpen]);

  const stamp = new Date().toISOString().slice(0, 10);
  const exports: [string, () => void][] = data ? [
    ["Overall AI usage", () => downloadCsv(`ai-usage-overview-${stamp}.csv`, [
      ["Range", data.all ? "All time" : `${data.range.from.slice(0, 10)} to ${data.range.to.slice(0, 10)}`], [],
      ["Metric", "Value"], ["Credits consumed (net)", data.kpis.credits.value], ["AI operations", data.kpis.operations.value], ["Active AI users", data.kpis.activeUsers.value],
      ["Average credits per operation", data.kpis.avgCredits.value], ["Success rate %", data.kpis.successRate.value], ["Estimated provider cost (USD)", data.cost.totalUsd], [],
      ["Date", "Credits", "Operations", "Active users"], ...data.series.map((s) => [s.date, s.credits, s.operations, s.users]),
    ])],
    ["Feature-wise usage", () => downloadCsv(`ai-features-${stamp}.csv`, [["Feature", "Category", "Operations", "Users", "Credits", "Adoption %", "Share of credits %"], ...data.features.map((f) => [f.name, CAT[f.category], f.operations, f.users, f.credits, f.adoptionPct, f.sharePct])])],
    ["User-wise usage", () => downloadCsv(`ai-users-${stamp}.csv`, [["Name", "Email", "Plan", "Operations", "Credits", "Most used feature", "Last activity"], ...data.consumers.map((u) => [u.name ?? "", u.email ?? "", u.plan, u.operations, u.credits, u.topFeature, u.lastActivity])])],
    ["Provider cost", () => downloadCsv(`ai-provider-cost-${stamp}.csv`, [["Provider", "Model", "Used for", "Requests", "Input tokens", "Output tokens", "Audio minutes", "Characters", "Estimated cost (USD)", "Unpriced requests"], ...data.cost.rows.map((r) => [r.provider, r.model, USAGE_LABEL[r.feature] ?? r.feature, r.requests, r.inputTokens, r.outputTokens, r.audioMinutes, r.characters, r.cost, r.unpriced])])],
    ["Processing failures", () => downloadCsv(`ai-failures-${stamp}.csv`, [["Job", "Operation", "User", "Category", "Error", "Attempts", "When"], ...data.health.failures.map((f) => [f.id, f.feature, f.user.email ?? "", f.category, f.error ?? "", f.attempts, f.at])])],
  ] : [];

  const viewUserUsage = (email: string | null) => {
    if (!email) return;
    setOpsSearch(email);
    opsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="space-y-5 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F1F5F9]">AI Usage &amp; Intelligence</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Monitor AI feature adoption, credit consumption, processing performance, and operational costs across AutoClipr.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="relative">
            <button type="button" onClick={(e) => { e.stopPropagation(); setExportOpen((o) => !o); }} disabled={!data} aria-haspopup="menu" aria-expanded={exportOpen} className={ghost}>
              <Download className="h-4 w-4" /> Export Report <ChevronDown className="h-3.5 w-3.5" />
            </button>
            {exportOpen && (
              <div role="menu" className="absolute right-0 top-11 z-30 w-56 rounded-lg border border-[#263449] bg-[#172235] p-1 shadow-xl">
                {exports.map(([label, fn]) => (
                  <button key={label} type="button" role="menuitem" onClick={() => { fn(); setExportOpen(false); }} className="block w-full rounded-md px-3 py-2 text-left text-xs text-[#CBD5E1] hover:bg-white/[0.05]">{label} (CSV)</button>
                ))}
              </div>
            )}
          </div>
          <button type="button" onClick={() => void load(true)} disabled={loading} className={ghost}><RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /> Refresh Data</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Date range" className="inline-flex flex-wrap rounded-lg border border-[#263449] bg-[#0D1523] p-0.5">
          {([["today", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["all", "All time"], ["custom", "Custom range"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={range === k} onClick={() => setRange(k)}
              className={cn("h-8 rounded-md px-3 text-xs font-medium", range === k ? "bg-[#172235] text-[#F1F5F9] shadow-sm" : "text-[#94A3B8] hover:text-[#F1F5F9]")}>{l}</button>
          ))}
        </div>
        {range === "custom" && (
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <input type="date" aria-label="From" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
            <span>to</span>
            <input type="date" aria-label="To" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
          </div>
        )}
        {data && <span className="ml-auto text-[11px] text-[#64748B]">Last updated: {when(data.generatedAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>}
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 p-4 text-sm text-[#F87171]">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{error}</span>
          <button type="button" onClick={() => void load(true)} className="rounded-lg border border-[#F87171]/40 px-3 py-1 text-xs hover:bg-[#F87171]/10">Retry</button>
        </div>
      )}

      <Kpis data={data} />
      <TrendChart data={data} />
      <div className={cn("grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]", loading && data && "opacity-70 transition-opacity")}>
        <FeaturePanel data={data} />
        <CreditBreakdown data={data} />
      </div>
      <CostSection data={data} canPrice={canPrice} />
      <Consumers data={data} onUsage={viewUserUsage} />
      <Health data={data} />
      <div ref={opsRef} className="scroll-mt-20">
        <Operations query={query} features={data?.features ?? []} search={opsSearch} setSearch={setOpsSearch} onOpen={setDetail} />
      </div>
      <CreditPricing data={data} />

      {detail && <OperationDrawer id={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

/* ── KPIs ──────────────────────────────────────────────────────────── */

function Kpi({ icon: Icon, accent, label, value, help, children, spark, muted }: { icon: React.ElementType; accent: string; label: string; value: string; help?: string; children?: React.ReactNode; spark?: number[]; muted?: boolean }) {
  return (
    <div className={cn(card, "bg-gradient-to-b from-[#132034] to-[#111B2A] p-4")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium text-[#94A3B8]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${accent}1f`, color: accent }}><Icon className="h-3.5 w-3.5" /></span>{label}
        </span>
        <InfoTip text={help} />
      </div>
      <p className={cn("mt-3 truncate font-semibold tabular-nums tracking-tight", muted ? "text-lg text-[#94A3B8]" : "text-2xl text-[#F1F5F9]")}>{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
      {spark && spark.some((x) => x > 0) && <div className="mt-2"><Sparkline values={spark} color={accent} /></div>}
    </div>
  );
}
const NoCmp = () => <span>No comparison data</span>;
const pts = (cur: number | null, prev: number | null, goodUp = true) => {
  if (cur == null || prev == null) return <NoCmp />;
  const d = Math.round((cur - prev) * 10) / 10;
  return <span className={d === 0 ? "text-[#94A3B8]" : (d > 0) === goodUp ? "text-[#54D045]" : "text-[#F87171]"}>{d > 0 ? "▲" : d < 0 ? "▼" : ""} {Math.abs(d)} vs prev.</span>;
};

function Kpis({ data }: { data: Overview | null }) {
  if (!data) return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[132px] rounded-xl" />)}</div>;
  const k = data.kpis;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
      <Kpi icon={Zap} accent={C.green} label="Total Credits Consumed" value={fmtNum(k.credits.value)} spark={k.credits.spark} help="Credits charged for AI processing in the period, minus refunds for failed or shorter-than-charged work.">
        {k.credits.changePct == null ? <NoCmp /> : <Delta pct={k.credits.changePct} />}
      </Kpi>
      <Kpi icon={Cpu} accent={C.blue} label="Total AI Operations" value={fmtNum(k.operations.value)} spark={k.operations.spark} help="AI pipeline runs that were charged (URL imports, uploads and clip generations), successful or not.">
        {k.operations.changePct == null ? <NoCmp /> : <Delta pct={k.operations.changePct} />}
      </Kpi>
      <Kpi icon={Users} accent={C.purple} label="Active AI Users" value={fmtNum(k.activeUsers.value)} help="Users who ran at least one AI operation in the period.">
        {k.activeUsers.changePct == null ? <NoCmp /> : <Delta pct={k.activeUsers.changePct} />}
      </Kpi>
      <Kpi icon={Crown} accent={C.amber} label="Most Used Feature" value={k.topFeature?.name ?? "—"} help="The feature included in the most operations.">
        {k.topFeature ? <span>{fmtNum(k.topFeature.operations)} operations</span> : <span>No operations</span>}
      </Kpi>
      <Kpi icon={Coins} accent={C.green} label="Avg Credits / Operation" value={k.avgCredits.value == null ? "—" : k.avgCredits.value.toLocaleString("en-IN")} help="Net credits ÷ AI operations.">
        {pts(k.avgCredits.value, k.avgCredits.prev, true)}
      </Kpi>
      <Kpi icon={CheckCircle2} accent={k.successRate.value != null && k.successRate.value < 80 ? C.red : C.green} label="Processing Success Rate" value={k.successRate.value == null ? "—" : `${k.successRate.value}%`} help="Completed ÷ (completed + failed) operations. Ones still running aren't counted.">
        {k.successRate.value == null ? <span>No finished operations</span> : pts(k.successRate.value, k.successRate.prev, true)}
      </Kpi>
    </div>
  );
}

/* ── Trends ────────────────────────────────────────────────────────── */

type TMetric = "credits" | "operations" | "users";
function TrendChart({ data }: { data: Overview | null }) {
  const [metric, setMetric] = useState<TMetric>("credits");
  const [agg, setAgg] = useState<"day" | "week" | "month">("day");
  const [showPrev, setShowPrev] = useState(true);
  const days = data?.series.length ?? 0;
  useEffect(() => { setAgg(days > 180 ? "month" : days > 45 ? "week" : "day"); }, [days]);
  const points = useMemo(() => {
    if (!data) return [];
    const m = new Map<string, { label: string; credits: number; operations: number; users: number; prevCredits: number | null; prevOperations: number | null }>();
    for (const s of data.series) {
      const d = new Date(`${s.date}T00:00:00Z`);
      let key = s.date;
      let label = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
      if (agg === "week") { d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); key = d.toISOString().slice(0, 10); label = `Wk ${d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}`; }
      if (agg === "month") { key = s.date.slice(0, 7); label = d.toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }); }
      const b = m.get(key) ?? { label, credits: 0, operations: 0, users: 0, prevCredits: s.prevCredits == null ? null : 0, prevOperations: s.prevOperations == null ? null : 0 };
      b.credits += s.credits; b.operations += s.operations;
      // Daily unique users can't be summed into weekly uniques; show the peak day instead.
      b.users = Math.max(b.users, s.users);
      if (s.prevCredits != null) b.prevCredits = (b.prevCredits ?? 0) + s.prevCredits;
      if (s.prevOperations != null) b.prevOperations = (b.prevOperations ?? 0) + s.prevOperations;
      m.set(key, b);
    }
    return [...m.values()].map((b) => ({ ...b, credits: Math.round(b.credits * 10) / 10, prevCredits: b.prevCredits == null ? null : Math.round(b.prevCredits * 10) / 10 }));
  }, [data, agg]);
  const color = metric === "credits" ? C.green : metric === "operations" ? C.blue : C.purple;
  const prevKey = metric === "credits" ? "prevCredits" : metric === "operations" ? "prevOperations" : null;
  const hasPrev = !!prevKey && points.some((p) => p[prevKey as "prevCredits"] != null);
  const empty = data && points.every((p) => !p.credits && !p.operations);
  return (
    <Section title="AI Consumption Trends" subtitle="Understand how AI usage and credit consumption change over time."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-[#263449] p-0.5">
            {([["credits", "Credit consumption"], ["operations", "Feature operations"], ["users", "Active users"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)} className={cn("h-7 rounded px-2.5 text-xs", metric === k ? "bg-[#172235] text-[#F1F5F9]" : "text-[#94A3B8] hover:text-[#F1F5F9]")}>{l}</button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-[#263449] p-0.5">
            {(["day", "week", "month"] as const).map((a) => (
              <button key={a} type="button" aria-pressed={agg === a} onClick={() => setAgg(a)} className={cn("h-7 rounded px-2 text-[11px] font-medium", agg === a ? "bg-[#172235] text-[#F1F5F9]" : "text-[#64748B] hover:text-[#F1F5F9]")}>{a === "day" ? "Daily" : a === "week" ? "Weekly" : "Monthly"}</button>
            ))}
          </div>
        </div>
      }>
      <div className="mb-2 flex flex-wrap gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5 text-[#CBD5E1]"><span className="h-2 w-2 rounded-full" style={{ background: color }} />This period{metric === "users" && agg !== "day" ? " (busiest day)" : ""}</span>
        {hasPrev && (
          <button type="button" aria-pressed={showPrev} onClick={() => setShowPrev((v) => !v)} className={cn("inline-flex items-center gap-1.5", showPrev ? "text-[#CBD5E1]" : "text-[#64748B] line-through")}>
            <span className="h-0.5 w-3 border-t border-dashed" style={{ borderColor: "#64748B" }} />Previous period
          </button>
        )}
      </div>
      {!data ? <Skeleton className="h-[280px]" /> : empty ? (
        <div className="flex h-[280px] items-center justify-center"><EmptyState icon={Activity} title="No AI usage in this period" text="Credit and operation trends appear once users run AI clipping." /></div>
      ) : (
        <div className="h-[280px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid stroke="rgba(148,163,184,0.1)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={metric === "credits"} width={44} />
              <Tooltip contentStyle={{ background: "#172235", border: "1px solid #263449", borderRadius: 8, fontSize: 12 }} labelStyle={{ color: "#F1F5F9" }} />
              {hasPrev && showPrev && prevKey && <Line type="monotone" dataKey={prevKey} name="Previous period" stroke="#64748B" strokeDasharray="4 4" strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              <Line type="monotone" dataKey={metric} name={metric === "credits" ? "Credits" : metric === "operations" ? "Operations" : "Active users"} stroke={color} strokeWidth={2.2} dot={false} activeDot={{ r: 4 }} animationDuration={400} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Section>
  );
}

/* ── Features ──────────────────────────────────────────────────────── */

function FeaturePanel({ data }: { data: Overview | null }) {
  const [cat, setCat] = useState<"all" | Category>("all");
  const list = (data?.features ?? []).filter((f) => cat === "all" || f.category === cat);
  const maxOps = Math.max(1, ...list.map((f) => f.operations));
  return (
    <Section title="AI Feature Performance" subtitle="Which AI features are being used most across the platform. Only features that are live in the app are listed.">
      <div className="mb-3 flex flex-wrap gap-1">
        {(["all", "content", "video", "audio", "translation"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={cat === k} onClick={() => setCat(k)}
            className={cn("h-7 rounded-full border px-3 text-xs", cat === k ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#F1F5F9]" : "border-[#263449] text-[#94A3B8] hover:text-[#F1F5F9]")}>{k === "all" ? "All Features" : CAT[k]}</button>
        ))}
      </div>
      {!data ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
              <tr className="border-b border-[#263449]">{["Feature", "Operations", "Users", "Credits", "Adoption", "Trend"].map((h) => <th key={h} scope="col" className={cn("px-2 py-2 font-medium", h !== "Feature" && h !== "Adoption" && h !== "Trend" && "text-right")}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.id} className="border-b border-[#263449]/60">
                  <td className="px-2 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${CAT_COLOR[f.category]}1a`, color: CAT_COLOR[f.category] }}><Sparkles className="h-3.5 w-3.5" /></span>
                      <div className="min-w-0">
                        <p className="truncate text-[#F1F5F9]">{f.name}</p>
                        <div className="mt-1 h-1 w-28 overflow-hidden rounded-full bg-[#1E2C42]"><div className="h-full rounded-full" style={{ width: `${(f.operations / maxOps) * 100}%`, background: CAT_COLOR[f.category] }} /></div>
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#F1F5F9]">{fmtNum(f.operations)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#CBD5E1]">{fmtNum(f.users)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#CBD5E1]" title={f.pricing}>{f.credits ? f.credits.toLocaleString("en-IN") : <span className="text-[#64748B]">{f.operations ? "Included" : "0"}</span>}</td>
                  <td className="px-2 py-2.5 text-xs text-[#94A3B8]">{f.adoptionPct == null ? "—" : `${f.adoptionPct}% of users`}</td>
                  <td className="w-24 px-2 py-2.5">{f.trend.length > 1 ? <Sparkline values={f.trend} color={CAT_COLOR[f.category]} /> : <span className="text-[11px] text-[#64748B]">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-[11px] text-[#64748B]">
            Credits per feature come from each run&apos;s own charge: hook credits × clips, the enhancement charge split by each enhancement&apos;s rate, and the rest as AI clipping (transcription, highlight detection and titles). Refunds come off the part they refund.
          </p>
        </div>
      )}
    </Section>
  );
}

function CreditBreakdown({ data }: { data: Overview | null }) {
  const [sort, setSort] = useState<"high" | "low" | "ops">("high");
  const paid = (data?.features ?? []).filter((f) => f.credits > 0);
  const total = paid.reduce((s, f) => s + f.credits, 0);
  const pie = useMemo(() => {
    const sorted = [...paid].sort((a, b) => b.credits - a.credits);
    const head = sorted.slice(0, 6).map((f) => ({ name: f.name, value: f.credits }));
    const rest = sorted.slice(6).reduce((s, f) => s + f.credits, 0);
    return rest ? [...head, { name: "Other AI features", value: rest }] : head;
  }, [paid]);
  const rows = [...paid].sort((a, b) => (sort === "high" ? b.credits - a.credits : sort === "low" ? a.credits - b.credits : b.operations - a.operations));
  return (
    <Section title="Credit Consumption Breakdown" subtitle="Where AI credits go, from actual ledger charges."
      action={
        <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={cn(input, "h-8 text-xs")}>
          <option value="high">Highest credits</option><option value="low">Lowest credits</option><option value="ops">Most operations</option>
        </select>
      }>
      {!data ? <Skeleton className="h-64" /> : !total ? (
        <EmptyState icon={Coins} title="No credits consumed" text="Nothing was charged for AI processing in this period." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-[160px_1fr] xl:grid-cols-1 2xl:grid-cols-[160px_1fr]">
          <div className="relative mx-auto h-40 w-40">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={pie} dataKey="value" nameKey="name" innerRadius={50} outerRadius={75} paddingAngle={2} stroke="none" isAnimationActive={false}>
                  {pie.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}
                </Pie>
                <Tooltip contentStyle={{ background: "#172235", border: "1px solid #263449", borderRadius: 8, fontSize: 12 }} formatter={(v) => [`${Number(v).toLocaleString("en-IN")} credits`, ""]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"><span className="text-lg font-semibold tabular-nums text-[#F1F5F9]">{fmtNum(Math.round(total))}</span><span className="text-[10px] text-[#64748B]">credits</span></div>
          </div>
          <table className="w-full text-xs">
            <thead className="text-left text-[10px] uppercase tracking-wide text-[#64748B]"><tr>{["Feature", "Ops", "Credits", "%"].map((h) => <th key={h} className={cn("pb-1.5 font-medium", h !== "Feature" && "text-right")}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((f) => {
                const i = pie.findIndex((p) => p.name === f.name);
                return (
                  <tr key={f.id} className="border-t border-[#263449]/60">
                    <td className="py-1.5"><span className="inline-flex items-center gap-1.5 text-[#CBD5E1]"><span className="h-2 w-2 rounded-full" style={{ background: PIE[(i < 0 ? 6 : i) % PIE.length] }} />{f.name}</span></td>
                    <td className="py-1.5 text-right tabular-nums text-[#94A3B8]">{fmtNum(f.operations)}</td>
                    <td className="py-1.5 text-right tabular-nums text-[#F1F5F9]">{f.credits.toLocaleString("en-IN")}</td>
                    <td className="py-1.5 text-right tabular-nums text-[#94A3B8]">{f.sharePct ?? 0}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/* ── Cost ──────────────────────────────────────────────────────────── */

function CostSection({ data, canPrice }: { data: Overview | null; canPrice: boolean }) {
  const [prices, setPrices] = useState<{ configured: boolean; rows: PriceRow[] } | null>(null);
  const [editing, setEditing] = useState<Partial<PriceRow> | null>(null);
  const [busy, setBusy] = useState(false);
  const loadPrices = useCallback(() => adminApi<{ configured: boolean; rows: PriceRow[] }>("/api/v1/admin/ai-usage/prices").then(setPrices).catch(() => setPrices({ configured: false, rows: [] })), []);
  useEffect(() => { void loadPrices(); }, [loadPrices]);
  const c = data?.cost;
  const save = async () => {
    if (!editing?.model) return;
    setBusy(true);
    try {
      const num = (v: unknown) => (v === "" || v == null ? null : Number(v));
      await adminApi("/api/v1/admin/ai-usage/prices", { method: "PUT", body: JSON.stringify({
        model: editing.model, provider: editing.provider ?? "openai",
        input_per_1m_tokens: num(editing.input_per_1m_tokens), output_per_1m_tokens: num(editing.output_per_1m_tokens),
        per_audio_minute: num(editing.per_audio_minute), per_1m_characters: num(editing.per_1m_characters),
      }) });
      toast.success("Price saved. New AI calls use it; earlier estimates don't change.");
      setEditing(null);
      void loadPrices();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the price.");
    } finally {
      setBusy(false);
    }
  };
  const unpricedModels = useMemo(() => [...new Set((c?.rows ?? []).filter((r) => r.unpriced).map((r) => r.model))], [c]);

  return (
    <Section title="AI Cost & Profitability" subtitle="What AI processing costs us at the providers. Estimated from configured list prices, not invoices."
      action={<span className="rounded-full border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-2.5 py-0.5 text-[11px] text-[#FBBF24]">Estimated cost</span>}>
      {!data || !c ? <Skeleton className="h-40" /> : !c.tracked ? (
        <div className="rounded-lg border border-dashed border-[#263449] p-6 text-center">
          <DollarSign className="mx-auto h-6 w-6 text-[#64748B]" />
          <p className="mt-2 text-sm font-medium text-[#F1F5F9]">Cost tracking not configured yet</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#94A3B8]">Provider calls are recorded from migration 047 onward. Run it and deploy the API and workers; costs appear here as new AI jobs run. Earlier usage has no provider records.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ["Total AI Provider Cost", usd(c.totalUsd), `${fmtNum(c.requests)} provider requests`],
              ["Avg Cost / Operation", usd(c.perOperationUsd, 4), `${fmtNum(data.kpis.operations.value)} operations`],
              ["Credits Consumed", fmtNum(data.kpis.credits.value), "Net of refunds"],
              ["Est. AI Cost / User", usd(c.perUserUsd, 4), `${fmtNum(data.kpis.activeUsers.value)} active AI users`],
            ].map(([k, v, s]) => (
              <div key={k} className="rounded-lg bg-[#0D1523] p-3"><p className="text-[11px] text-[#94A3B8]">{k}</p><p className="mt-1 text-xl font-semibold tabular-nums text-[#F1F5F9]">{v}</p><p className="text-[11px] text-[#64748B]">{s}</p></div>
            ))}
          </div>
          {(c.unpriced > 0 || (c.trackingSince && new Date(c.trackingSince).getTime() > new Date(data.range.from).getTime())) && (
            <div className="mt-3 space-y-1 text-[11px] text-[#FBBF24]">
              {c.unpriced > 0 && <p>⚠ {fmtNum(c.unpriced)} request{c.unpriced === 1 ? " has" : "s have"} no price ({unpricedModels.join(", ")}), so the total is understated. Add a price below.</p>}
              {c.trackingSince && new Date(c.trackingSince).getTime() > new Date(data.range.from).getTime() && <p>Cost tracking started {when(c.trackingSince, { day: "numeric", month: "short", year: "numeric" })}; earlier days in this range have no provider records.</p>}
            </div>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[#263449]">{["AI Provider", "Model", "Used for", "Requests", "Tokens / units", "Estimated cost"].map((h) => <th key={h} scope="col" className={cn("px-2 py-2 font-medium", (h === "Requests" || h === "Estimated cost") && "text-right")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {c.rows.length === 0 ? (
                  <tr><td colSpan={6} className="py-6 text-center text-xs text-[#64748B]">No provider calls in this period.</td></tr>
                ) : c.rows.map((r) => (
                  <tr key={`${r.provider}${r.model}${r.feature}`} className="border-b border-[#263449]/60">
                    <td className="px-2 py-2 capitalize text-[#CBD5E1]">{r.provider}</td>
                    <td className="px-2 py-2 font-mono text-xs text-[#F1F5F9]">{r.model}</td>
                    <td className="px-2 py-2 text-[#94A3B8]">{USAGE_LABEL[r.feature] ?? r.feature}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-[#CBD5E1]">{fmtNum(r.requests)}</td>
                    <td className="px-2 py-2 text-xs text-[#94A3B8]">
                      {[r.inputTokens && `${fmtNum(r.inputTokens)} in`, r.outputTokens && `${fmtNum(r.outputTokens)} out tokens`, r.audioMinutes && `${r.audioMinutes} audio min`, r.characters && `${fmtNum(r.characters)} chars`].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums text-[#F1F5F9]">{r.unpriced === r.requests ? <span className="text-xs text-[#FBBF24]">No price</span> : usd(r.cost, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[11px] text-[#64748B]">
            Credits are what users spend, not revenue, so there&apos;s no cost-versus-revenue margin here: subscription and credit-pack income would have to be allocated to credits first. USD only; check your provider invoices for actual amounts.
          </p>
        </>
      )}

      <div className="mt-5 border-t border-[#263449] pt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#F1F5F9]">Model prices (USD)</p>
          {canPrice && prices?.configured && <button type="button" onClick={() => setEditing({ provider: "openai" })} className="text-xs text-[#54D045] hover:underline">+ Add model</button>}
        </div>
        {!prices ? <Skeleton className="h-20" /> : !prices.configured ? (
          <p className="text-xs text-[#94A3B8]">Run migration 047_ai_usage_tracking.sql to configure model prices.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-xs">
              <thead className="text-left text-[10px] uppercase tracking-wide text-[#64748B]"><tr>{["Model", "Provider", "Input / 1M tokens", "Output / 1M tokens", "Audio / minute", "Per 1M chars", "Updated", ""].map((h, i) => <th key={i} className="pb-1.5 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {prices.rows.map((p) => (
                  <tr key={p.model} className="border-t border-[#263449]/60">
                    <td className="py-1.5 font-mono text-[#F1F5F9]">{p.model}</td>
                    <td className="py-1.5 capitalize text-[#94A3B8]">{p.provider}</td>
                    {[p.input_per_1m_tokens, p.output_per_1m_tokens, p.per_audio_minute, p.per_1m_characters].map((v, i) => <td key={i} className="py-1.5 tabular-nums text-[#CBD5E1]">{v == null ? "—" : `$${Number(v)}`}</td>)}
                    <td className="py-1.5 text-[#64748B]">{when(p.updated_at, { day: "numeric", month: "short", year: "numeric" })}</td>
                    <td className="py-1.5 text-right">{canPrice && <button type="button" onClick={() => setEditing(p)} aria-label={`Edit ${p.model} price`} className="rounded p-1 text-[#64748B] hover:text-[#F1F5F9]"><Pencil className="h-3.5 w-3.5" /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!canPrice && <p className="mt-2 text-[11px] text-[#64748B]">Only Super Admins can change prices.</p>}
          </div>
        )}
      </div>

      {editing && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => !busy && setEditing(null)}>
          <form role="dialog" aria-modal="true" aria-label="Model price" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void save(); }}
            className="w-full max-w-md space-y-3 rounded-2xl border border-[#263449] bg-[#111B2A] p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-[#F1F5F9]">{prices?.rows.some((r) => r.model === editing.model) ? `Edit ${editing.model}` : "Add model price"}</h3>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-[#94A3B8]">Model<input required value={editing.model ?? ""} onChange={(e) => setEditing({ ...editing, model: e.target.value })} className={cn(input, "mt-1 w-full font-mono")} /></label>
              <label className="text-xs text-[#94A3B8]">Provider<input value={editing.provider ?? ""} onChange={(e) => setEditing({ ...editing, provider: e.target.value })} className={cn(input, "mt-1 w-full")} /></label>
              {([["input_per_1m_tokens", "Input $ / 1M tokens"], ["output_per_1m_tokens", "Output $ / 1M tokens"], ["per_audio_minute", "$ / audio minute"], ["per_1m_characters", "$ / 1M characters"]] as const).map(([k, l]) => (
                <label key={k} className="text-xs text-[#94A3B8]">{l}
                  <input type="number" min={0} step="any" value={editing[k] ?? ""} onChange={(e) => setEditing({ ...editing, [k]: e.target.value === "" ? null : (e.target.value as unknown as number) })} className={cn(input, "mt-1 w-full")} />
                </label>
              ))}
            </div>
            <p className="text-[11px] text-[#64748B]">Leave fields empty that don&apos;t apply. Changes are recorded in the audit log and only affect estimates for new AI calls.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} disabled={busy} className="h-9 rounded-lg border border-[#263449] px-4 text-sm text-[#CBD5E1]">Cancel</button>
              <button type="submit" disabled={busy} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D19] disabled:opacity-50">{busy && <Loader2 className="h-4 w-4 animate-spin" />}Save price</button>
            </div>
          </form>
        </div>
      )}
    </Section>
  );
}

/* ── Consumers ─────────────────────────────────────────────────────── */

function Consumers({ data, onUsage }: { data: Overview | null; onUsage: (email: string | null) => void }) {
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim().toLowerCase());
  const [plan, setPlan] = useState("all");
  const [sort, setSort] = useState<"credits" | "ops" | "recent">("credits");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [term, plan, sort]);
  const ranks = useMemo(() => new Map((data?.consumers ?? []).map((c, i) => [c.id, i + 1])), [data]);
  const rows = useMemo(() => {
    let l = data?.consumers ?? [];
    if (term) l = l.filter((c) => c.name?.toLowerCase().includes(term) || c.email?.toLowerCase().includes(term));
    if (plan !== "all") l = l.filter((c) => (plan === "starter" ? ["starter", "free"].includes(c.plan) : c.plan === plan));
    return [...l].sort((a, b) => (sort === "credits" ? b.credits - a.credits : sort === "ops" ? b.operations - a.operations : b.lastActivity.localeCompare(a.lastActivity)));
  }, [data, term, plan, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  const medal = ["#FBBF24", "#CBD5E1", "#D97706"];
  const act = "inline-flex h-7 items-center rounded-md px-2 text-[11px] text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F1F5F9]";
  return (
    <Section title="Top AI Consumers" subtitle="Users consuming the most AI credits in this period.">
      <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="relative md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or email" aria-label="Search users" className={cn(input, "w-full pl-9")} />
        </div>
        <div className="flex gap-2">
          <select aria-label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)} className={cn(input, "h-8 text-xs")}>
            <option value="all">All Plans</option><option value="starter">Starter</option><option value="creator">Creator</option><option value="pro">Pro</option><option value="business">Business</option>
          </select>
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={cn(input, "h-8 text-xs")}>
            <option value="credits">Highest credits consumed</option><option value="ops">Most AI operations</option><option value="recent">Most recent activity</option>
          </select>
        </div>
      </div>
      {!data ? <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div> : rows.length === 0 ? (
        <EmptyState icon={Users} title={data.consumers.length ? "No users match" : "No AI usage yet"} text={data.consumers.length ? "Try another search or plan." : "Nobody ran AI processing in this period."} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[#263449]">{["#", "User", "Plan", "Operations", "Credits", "Most used feature", "Last activity", ""].map((h, i) => <th key={i} scope="col" className={cn("px-2 py-2 font-medium", (h === "Operations" || h === "Credits") && "text-right")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.slice((page - 1) * 10, page * 10).map((u) => {
                  const rank = ranks.get(u.id) ?? 0;
                  return (
                    <tr key={u.id} className="border-b border-[#263449]/60 hover:bg-[#172235]">
                      <td className="w-8 px-2 py-2.5 text-center text-xs font-bold tabular-nums" style={{ color: medal[rank - 1] ?? "#64748B" }}>{rank}</td>
                      <td className="px-2 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={u.name} email={u.email} url={u.avatar_url} />
                          <div className="min-w-0"><p className="max-w-[200px] truncate text-[#F1F5F9]">{u.name ?? u.email ?? "Deleted user"}</p>{u.name && <p className="max-w-[200px] truncate text-xs text-[#64748B]">{u.email}</p>}</div>
                        </div>
                      </td>
                      <td className="px-2 py-2.5"><PlanBadge plan={u.plan} /></td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-[#CBD5E1]">{fmtNum(u.operations)}</td>
                      <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-[#F1F5F9]">{u.credits.toLocaleString("en-IN")}</td>
                      <td className="px-2 py-2.5 text-xs text-[#94A3B8]">{u.topFeature}</td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-xs text-[#94A3B8]">{ago(u.lastActivity)}</td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right">
                        {u.email && <Link href={`/admin/users?q=${encodeURIComponent(u.email)}`} className={act}>View user</Link>}
                        <button type="button" onClick={() => onUsage(u.email)} className={act}>AI usage</button>
                        <button type="button" onClick={() => onUsage(u.email)} className={act}>Credit transactions</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-[#94A3B8]"><span>{fmtNum(rows.length)} users</span><Pager page={page} pages={pages} onPage={setPage} /></div>
        </>
      )}
    </Section>
  );
}

/* ── Health ────────────────────────────────────────────────────────── */

function Health({ data }: { data: Overview | null }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Skeleton className="h-56 rounded-xl" />;
  const h = data.health;
  const cards: [string, string, React.ElementType, string, string][] = [
    ["Successful Jobs", fmtNum(h.completed), CheckCircle2, C.green, h.successRate == null ? "No finished jobs" : `${h.successRate}% success rate`],
    ["Failed Jobs", fmtNum(h.failed), XCircle, C.red, h.failureRate == null ? "—" : `${h.failureRate}% failure rate · ${h.retried} retried`],
    ["Currently Processing", fmtNum(h.processing), Loader2, C.blue, `${h.queueNow} queued right now`],
    ["Average Processing Time", fmtDur(h.avgSeconds), Clock, C.amber, "Start to finish, completed jobs"],
  ];
  return (
    <Section title="AI Processing Health" subtitle="AI jobs created in this period (URL imports, uploads and clip generations).">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, v, Icon, color, sub]) => (
          <div key={label} className="relative overflow-hidden rounded-lg bg-[#0D1523] p-3">
            <span className="absolute inset-y-0 left-0 w-0.5" style={{ background: color }} />
            <div className="flex items-center justify-between"><span className="text-xs text-[#94A3B8]">{label}</span><Icon className="h-4 w-4" style={{ color }} /></div>
            <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[#F1F5F9]">{v}</p>
            <p className="text-[11px] text-[#64748B]">{sub}</p>
          </div>
        ))}
      </div>
      <p className="mb-2 mt-5 text-xs font-semibold text-[#F1F5F9]">Recent failures</p>
      {h.failures.length === 0 ? <p className="text-xs text-[#64748B]">No failed AI jobs in this period.</p> : (
        <ul className="divide-y divide-[#263449] rounded-lg border border-[#263449]">
          {h.failures.map((f) => (
            <li key={f.id}>
              <button type="button" onClick={() => setOpen(open === f.id ? null : f.id)} aria-expanded={open === f.id} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-xs hover:bg-[#172235]">
                <span className="rounded bg-[#F87171]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#F87171]">{f.category}</span>
                <span className="text-[#F1F5F9]">{f.feature}</span>
                <span className="truncate text-[#94A3B8]">{f.user.name ?? f.user.email ?? "Deleted user"}</span>
                <span className="ml-auto whitespace-nowrap text-[#64748B]">{f.attempts > 1 ? `${f.attempts} attempts · ` : ""}{when(f.at)}</span>
              </button>
              {open === f.id && (
                <div className="space-y-1 bg-[#0D1523] px-3 py-2 text-[11px]">
                  <p className="break-words text-[#F87171]">{f.error ?? "No error message was recorded."}</p>
                  <p className="font-mono text-[#64748B]">Job {f.id}{f.videoId && ` · video ${f.videoId}`}</p>
                  <p className="text-[#64748B]">Credits for failed runs are refunded automatically by the pipeline. There&apos;s no admin retry: the user can run it again.</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ── Operations ────────────────────────────────────────────────────── */

function Operations({ query, features, search, setSearch, onOpen }: { query: string | null; features: Feature[]; search: string; setSearch: (s: string) => void; onOpen: (id: string) => void }) {
  const term = useDebounced(search.trim());
  const [feature, setFeature] = useState("all");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [res, setRes] = useState<{ total: number; rows: OpRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setPage(1), [term, feature, status, sort, size, query]);
  const load = useCallback(async () => {
    if (!query) return;
    setLoading(true);
    setErr(null);
    try {
      const p = new URLSearchParams({ page: String(page), size: String(size), sort, feature, status, ...(term ? { q: term } : {}) });
      setRes(await adminApi(`/api/v1/admin/ai-usage/operations?${query}&${p}`));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't load operations.");
    } finally {
      setLoading(false);
    }
  }, [query, page, size, sort, feature, status, term]);
  useEffect(() => { void load(); }, [load]);
  const pages = res ? Math.max(1, Math.ceil(res.total / size)) : 1;
  return (
    <Section title="Recent AI Activity" subtitle="Every charged AI operation, with its credits and status. Click a row for details.">
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by user name or email" aria-label="Search operations" className={cn(input, "w-full pl-9 pr-8")} />
          {search && <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#F1F5F9]"><X className="h-3.5 w-3.5" /></button>}
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Feature" value={feature} onChange={(e) => setFeature(e.target.value)} className={cn(input, "h-8 text-xs")}>
            <option value="all">All features</option>{features.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={cn(input, "h-8 text-xs")}>
            <option value="all">All statuses</option><option value="completed">Completed</option><option value="failed">Failed</option><option value="processing">Processing / queued</option>
          </select>
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)} className={cn(input, "h-8 text-xs")}>
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="credits">Most credits</option>
          </select>
        </div>
      </div>
      {err ? (
        <div className="flex items-center justify-between rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 p-3 text-xs text-[#F87171]">{err}<button type="button" onClick={() => void load()} className="underline">Retry</button></div>
      ) : !res ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-11" />)}</div> : res.rows.length === 0 ? (
        <EmptyState icon={Bot} title="No AI operations match" text="Try another filter or date range." />
      ) : (
        <div className={cn(loading && "opacity-60 transition-opacity")}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[#263449]">{["User", "Features", "Operation", "Credits", "Status", "Time"].map((h) => <th key={h} scope="col" className={cn("px-2 py-2 font-medium", h === "Credits" && "text-right")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {res.rows.map((o) => (
                  <tr key={o.id} onClick={() => onOpen(o.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onOpen(o.id)} className="cursor-pointer border-b border-[#263449]/60 hover:bg-[#172235]">
                    <td className="px-2 py-2.5"><div className="flex items-center gap-2"><Avatar name={o.user.name} email={o.user.email} url={o.user.avatar_url} size={24} /><span className="max-w-[180px] truncate text-[#F1F5F9]">{o.user.name ?? o.user.email ?? "Deleted user"}</span></div></td>
                    <td className="max-w-[260px] truncate px-2 py-2.5 text-xs text-[#94A3B8]" title={o.features.join(", ")}>{o.features.join(", ")}</td>
                    <td className="px-2 py-2.5 text-xs text-[#CBD5E1]">{o.operation}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-[#F1F5F9]">{o.credits.toLocaleString("en-IN")}{o.refunded > 0 && <span className="block text-[10px] text-[#64748B]">{o.charged} − {o.refunded} refunded</span>}</td>
                    <td className="px-2 py-2.5"><StatusBadge s={o.status} /></td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-xs text-[#94A3B8]">{when(o.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-col items-center justify-between gap-2 text-xs text-[#94A3B8] sm:flex-row">
            <div className="flex items-center gap-2">
              <span>{fmtNum(res.total)} operations</span>
              <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))} className={cn(input, "h-8 text-xs")}>{[10, 25, 50].map((n) => <option key={n} value={n}>{n} per page</option>)}</select>
            </div>
            <Pager page={page} pages={pages} disabled={loading} onPage={setPage} />
          </div>
        </div>
      )}
    </Section>
  );
}

function OperationDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<OpDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    setErr(null);
    try { setD(await adminApi<OpDetail>(`/api/v1/admin/ai-usage/operations/${id}`)); } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't load this operation."); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="AI operation" onClick={(e) => e.stopPropagation()} className="flex h-full w-full max-w-lg flex-col border-l border-[#263449] bg-[#0D1523] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#263449] px-5 py-4">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">AI operation</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F1F5F9]"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
          {err && <p className="rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 p-3 text-[#F87171]">{err} <button type="button" onClick={() => void load()} className="underline">Retry</button></p>}
          {!d && !err && <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-32" /><Skeleton className="h-40" /></div>}
          {d && (
            <>
              <div className="flex items-center gap-3">
                <Avatar name={d.user.name} email={d.user.email} url={d.user.avatar_url} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate font-semibold text-[#F1F5F9]">{d.user.name ?? d.user.email ?? "Deleted user"} <PlanBadge plan={d.user.plan} /></p>
                  {d.user.email && <Link href={`/admin/users?q=${encodeURIComponent(d.user.email)}`} className="text-xs text-[#54D045] hover:underline">Open in Users</Link>}
                </div>
                <StatusBadge s={d.status} />
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                {[
                  ["Operation", d.operation], ["Operation ID", d.id], ["Job ID", d.jobId ?? "—"], ["Video ID", d.videoId ?? "—"],
                  ["Created", when(d.at)], ["Started", when(d.startedAt)], ["Completed", when(d.completedAt)], ["Attempts", String(d.attempts || "—")],
                ].map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-[11px] text-[#64748B]">{k}</dt><dd className="truncate font-mono text-xs text-[#F1F5F9]" title={v}>{v}</dd></div>)}
              </dl>
              <div className="rounded-lg border border-[#263449] bg-[#111B2A] p-3">
                <p className="mb-2 text-xs font-semibold text-[#F1F5F9]">Credit deduction</p>
                <div className="flex gap-4 text-xs">
                  <span className="text-[#94A3B8]">Charged <b className="text-[#F1F5F9]">{d.charged}</b></span>
                  <span className="text-[#94A3B8]">Refunded <b className="text-[#F1F5F9]">{d.refunded}</b></span>
                  <span className="text-[#94A3B8]">Net <b className="text-[#54D045]">{Math.round(d.net * 10) / 10}</b></span>
                </div>
                <ul className="mt-2 space-y-1 text-xs">
                  {d.split.map((s) => <li key={s.feature} className="flex justify-between"><span className="text-[#94A3B8]">{s.feature}</span><span className="tabular-nums text-[#CBD5E1]">{s.credits}</span></li>)}
                </ul>
              </div>
              {d.error && (
                <div className="rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 p-3 text-xs">
                  <p className="font-semibold text-[#F87171]">Error</p>
                  <p className="mt-1 break-words text-[#FCA5A5]">{d.error}</p>
                </div>
              )}
              <div>
                <p className="mb-2 flex items-center justify-between text-xs font-semibold text-[#F1F5F9]">Provider calls <span className="font-normal text-[#94A3B8]">Est. {usd(d.estCostUsd, 4)}</span></p>
                {d.calls.length === 0 ? <p className="text-xs text-[#64748B]">No provider calls recorded (tracking starts with migration 047).</p> : (
                  <ul className="space-y-1.5 text-xs">
                    {d.calls.map((c) => (
                      <li key={c.id} className="rounded-md bg-[#111B2A] px-2.5 py-1.5">
                        <div className="flex justify-between gap-2"><span className="text-[#F1F5F9]">{USAGE_LABEL[c.feature] ?? c.feature}</span><span className="tabular-nums text-[#CBD5E1]">{c.est_cost_usd == null ? "No price" : usd(c.est_cost_usd, 4)}</span></div>
                        <p className="text-[11px] text-[#64748B]">
                          <span className="capitalize">{c.provider}</span> · <span className="font-mono">{c.model}</span>
                          {c.input_tokens != null && ` · ${fmtNum(c.input_tokens)} in / ${fmtNum(c.output_tokens ?? 0)} out tokens`}
                          {c.audio_seconds != null && ` · ${Math.round(Number(c.audio_seconds))}s audio`}
                          {c.characters != null && ` · ${fmtNum(c.characters)} chars`}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

/* ── Credit pricing ────────────────────────────────────────────────── */

function CreditPricing({ data }: { data: Overview | null }) {
  if (!data) return null;
  return (
    <Section title="Credit pricing" subtitle="What each AI feature costs users today, read from the app's configuration. Changing these is a code/config change, so they're shown here read-only.">
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {data.pricing.map((p) => (
          <li key={p.feature} className="flex items-center justify-between gap-3 rounded-lg bg-[#0D1523] px-3 py-2 text-xs">
            <span className="text-[#F1F5F9]">{p.feature}</span>
            <span className="text-right text-[#94A3B8]">{p.price}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
