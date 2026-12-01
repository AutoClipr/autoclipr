"use client";

/**
 * Admin → Subscriptions: recurring revenue, subscription health, plan mix,
 * retention and the full subscription list. Every number comes from
 * /admin/subscriptions/analytics (computed from billing rows); metrics that
 * can't be computed show "—" with the reason instead of 0%.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarClock, ChevronDown, ChevronUp, Columns3, CreditCard, Download, Loader2, RefreshCw,
  Repeat, Search, ShieldAlert, Users, Wallet, X, XCircle,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { cn } from "@/lib/utils";
import { Delta, EmptyState, InfoTip, Panel, Skeleton, Sparkline, downloadCsv, fmtInr, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";
import { cleanName } from "./executive-dashboard";

/* ── Types ─────────────────────────────────────────────────────────── */

type Analytics = {
  rangeDays: number;
  generatedAt: string;
  definitions: Record<string, string>;
  kpis: {
    mrr: { value: number; changePct: number | null; spark: number[] };
    active: { value: number; newInPeriod: number; changePct: number | null; newChangePct: number | null };
    arr: { value: number; monthlyGrowthPct: number | null };
    churn: { value: number | null; previous: number | null; changePts: number | null };
    arpu: { value: number | null; changePct: number | null; spark: number[] };
  };
  bridge: { starting: number; new: number; expansion: number; contraction: number; churned: number; ending: number };
  series: { month: string; partial: boolean; mrr: number; arr: number; revenue: number; netNewMrr: number; churnPct: number | null }[];
  health: {
    active: { count: number; mrr: number };
    pastDue: { count: number; atRiskMrr: number; failedCharges: number };
    cancelled: { count: number };
    upcomingRenewals: { count: number; amount: number };
  };
  plans: { plan: string; active: number; mrrPaise: number; contributionPct: number | null; monthly: number; yearly: number; upgrades: number; downgrades: number }[];
  retention: {
    customerRetentionPct: number | null;
    revenueRetentionPct: number | null;
    churnTrend: { month: string; partial: boolean; churnPct: number | null }[];
    planChurn: { plan: string; startCustomers: number; churned: number; churnPct: number | null }[];
    reasons: { reason: string; count: number }[];
    voluntary: number;
    involuntary: number;
  };
  alerts: { id: string; severity: "high" | "medium" | "low"; title: string; count: number; detail: string; filter?: Record<string, string> }[];
};

type SubStatus = "active" | "past_due" | "cancelling" | "cancelled" | "expired";
type Row = {
  userId: string; name: string | null; email: string | null; plan: string; cycle: "monthly" | "yearly" | null; status: SubStatus;
  amountRupees: number | null; startedAt: string; nextRenewal: string | null; paymentStatus: "paid" | "failed" | "refunded" | "none";
};
type RowPage = { items: Row[]; total: number; page: number; pageSize: number };
type Filters = { q: string; plan: string; status: string; cycle: string; payment: string; renewal: string; sort: string };

const RANGES = [
  { v: 7, label: "7D" },
  { v: 30, label: "30D" },
  { v: 90, label: "90D" },
  { v: 365, label: "12M" },
];
const PLAN_LABEL: Record<string, string> = { creator: "Creator", pro: "Pro", business: "Business", starter: "Starter" };
const PLAN_COLOR: Record<string, string> = { creator: "#54D045", pro: "#6366F1", business: "#F59E0B" };
const STATUS_STYLE: Record<SubStatus, { label: string; cls: string }> = {
  active: { label: "Active", cls: "bg-[#22C55E]/10 text-[#4ADE80]" },
  cancelling: { label: "Cancels at period end", cls: "bg-[#6366F1]/15 text-[#A5B4FC]" },
  past_due: { label: "Past due", cls: "bg-[#F59E0B]/15 text-[#FBBF24]" },
  cancelled: { label: "Cancelled", cls: "bg-[#EF4444]/10 text-[#F87171]" },
  expired: { label: "Expired", cls: "bg-white/[0.06] text-[#94A3B8]" },
};
const PAY_STYLE: Record<Row["paymentStatus"], string> = {
  paid: "text-[#4ADE80]",
  failed: "text-[#F87171]",
  refunded: "text-[#FBBF24]",
  none: "text-[#64748B]",
};
const REASON_LABEL: Record<string, string> = {
  too_expensive: "Too expensive",
  not_using: "Not using it enough",
  missing_features: "Missing features",
  quality: "Clip quality",
  switching: "Switching to another tool",
  temporary: "Only needed it temporarily",
  other: "Other",
};
const COLUMNS = ["customer", "email", "plan", "cycle", "status", "amount", "started", "renewal", "payment"] as const;
type Col = (typeof COLUMNS)[number];
const COL_LABEL: Record<Col, string> = {
  customer: "Customer", email: "Email", plan: "Plan", cycle: "Billing cycle", status: "Status", amount: "Amount", started: "Started on", renewal: "Next renewal", payment: "Payment",
};
const COLS_KEY = "autoclipr_admin_subs_cols";

const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
};
const ago = (iso: string, now: number) => {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  return mins < 1 ? "just now" : mins === 1 ? "1 minute ago" : mins < 60 ? `${mins} minutes ago` : `${Math.round(mins / 60)} h ago`;
};

async function get<T>(path: string): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(path, { token, skipGlobalLoader: true });
  if (!res.success || !res.data) throw new Error(res.error?.message ?? "Couldn't load data.");
  return res.data;
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function SubscriptionsDashboard() {
  const [range, setRange] = useState(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [filters, setFilters] = useState<Filters>({ q: "", plan: "", status: "", cycle: "", payment: "", renewal: "", sort: "started_desc" });

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await get<Analytics>(`/api/v1/admin/subscriptions/analytics?range=${range}${fresh ? "&fresh=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load subscription analytics.");
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  /** Health cards and alerts jump to the table with a filter applied. */
  const showInTable = (f: Partial<Filters>) => {
    setFilters((cur) => ({ ...cur, plan: "", status: "", cycle: "", payment: "", renewal: "", ...f }));
    requestAnimationFrame(() => document.getElementById("all-subscriptions")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  function exportReport() {
    if (!data) return;
    const k = data.kpis;
    downloadCsv(`subscriptions-report-${range}d.csv`, [
      ["Metric", "Value"],
      ["MRR (₹)", k.mrr.value],
      ["ARR (₹)", k.arr.value],
      ["Active subscriptions", k.active.value],
      [`New subscriptions (${range}d)`, k.active.newInPeriod],
      ["Customer churn (%)", k.churn.value ?? "not available"],
      ["ARPU (₹)", k.arpu.value ?? "not available"],
      [],
      ["MRR bridge (₹)", ""],
      ["Starting", data.bridge.starting], ["New", data.bridge.new], ["Expansion", data.bridge.expansion],
      ["Contraction", data.bridge.contraction], ["Churned", data.bridge.churned], ["Ending", data.bridge.ending],
      [],
      ["Month", "MRR (₹)", "Revenue (₹)", "Net new MRR (₹)", "Churn (%)"],
      ...data.series.slice(-12).map((m) => [m.month + (m.partial ? " (partial)" : ""), m.mrr, m.revenue, m.netNewMrr, m.churnPct ?? ""]),
    ]);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Subscription Analytics</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Monitor recurring revenue, subscriber growth, renewals, and customer retention.</p>
          {data && <p className="mt-1 text-[11px] text-[#64748B]">Last updated: {ago(data.generatedAt, now)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#253449] bg-[#111C2B] p-0.5" role="radiogroup" aria-label="Date range">
            {RANGES.map((r) => (
              <button key={r.v} type="button" role="radio" aria-checked={range === r.v} onClick={() => setRange(r.v)}
                className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", range === r.v ? "bg-[#54D045] text-[#080F1C]" : "text-[#94A3B8] hover:text-[#F8FAFC]")}>
                {r.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={exportReport} disabled={!data}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253449] bg-[#111C2B] px-3 text-xs font-medium text-[#CBD5E1] hover:bg-[#162235] disabled:opacity-40">
            <Download className="h-3.5 w-3.5" /> Export report
          </button>
          <button type="button" onClick={() => void load(true)} disabled={loading} aria-label="Refresh"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#253449] bg-[#111C2B] text-[#CBD5E1] hover:bg-[#162235] disabled:opacity-40">
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </header>

      {error && !data ? (
        <Panel>
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <AlertTriangle className="h-6 w-6 text-[#F87171]" />
            <p className="text-sm text-[#F8FAFC]">Couldn&apos;t load subscription analytics</p>
            <p className="text-xs text-[#94A3B8]">{error}</p>
            <button type="button" onClick={() => void load()} className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253449] px-3 text-xs text-[#F8FAFC] hover:bg-white/[0.04]">
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        </Panel>
      ) : !data ? (
        <LoadingSkeleton />
      ) : (
        <div className={cn("space-y-6 transition-opacity", loading && "opacity-60")}>
          <Kpis data={data} range={range} />

          {data.alerts.length > 0 && <Alerts alerts={data.alerts} onAction={showInTable} />}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
            <RevenuePerformance data={data} />
            <BridgePanel data={data} range={range} />
          </div>

          <Health data={data} range={range} onOpen={showInTable} />

          <div className="grid gap-4 xl:grid-cols-2">
            <PlanPerformance data={data} range={range} />
            <Retention data={data} range={range} />
          </div>
        </div>
      )}

      <SubscriptionsTable filters={filters} setFilters={setFilters} />
    </div>
  );
}

/* ── KPIs ──────────────────────────────────────────────────────────── */

function Kpi({ label, value, help, children, spark, accent = "#54D045" }: { label: string; value: string; help?: string; children?: React.ReactNode; spark?: number[]; accent?: string }) {
  return (
    <div className="rounded-xl border border-[#253449] bg-[#111C2B] p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#94A3B8]">{label}</span>
        <InfoTip text={help} />
      </div>
      <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-[#F8FAFC]">{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
      <div className="mt-2 h-8">{spark && <Sparkline values={spark} color={accent} />}</div>
    </div>
  );
}

function Kpis({ data, range }: { data: Analytics; range: number }) {
  const k = data.kpis;
  const d = data.definitions;
  const per = range === 365 ? "12 months" : `${range} days`;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Kpi label="Monthly recurring revenue" value={fmtInr(k.mrr.value)} help={d.mrr} spark={k.mrr.spark}>
        <Delta pct={k.mrr.changePct} />
      </Kpi>
      <Kpi label="Active subscriptions" value={fmtNum(k.active.value)} help={`${d.activeSubscriptions} New: ${d.newSubscriptions}`} accent="#6366F1">
        <Delta pct={k.active.changePct} />
        <span>+{fmtNum(k.active.newInPeriod)} new in {per}</span>
      </Kpi>
      <Kpi label="Annual recurring revenue" value={fmtInr(k.arr.value)} help={d.arr}>
        <Delta pct={k.arr.monthlyGrowthPct} label="vs last month" />
      </Kpi>
      <Kpi label="Customer churn" value={k.churn.value == null ? "—" : `${k.churn.value}%`} help={k.churn.value == null ? `${d.churn} Not available: no paying customers at the start of the period.` : d.churn} accent="#EF4444">
        {k.churn.changePts == null ? (
          <span>— vs prev.</span>
        ) : (
          <span className={cn("inline-flex items-center gap-0.5 font-semibold", k.churn.changePts > 0 ? "text-[#F87171]" : k.churn.changePts < 0 ? "text-[#54D045]" : "text-[#94A3B8]")}>
            {k.churn.changePts > 0 ? <ArrowUpRight className="h-3 w-3" /> : k.churn.changePts < 0 ? <ArrowDownRight className="h-3 w-3" /> : null}
            {Math.abs(k.churn.changePts)} pts <span className="font-normal text-[#64748B]">vs prev.</span>
          </span>
        )}
      </Kpi>
      <Kpi label="Avg revenue per user" value={k.arpu.value == null ? "—" : fmtInr(k.arpu.value)} help={d.arpu} spark={k.arpu.spark} accent="#6366F1">
        <Delta pct={k.arpu.changePct} />
      </Kpi>
    </div>
  );
}

/* ── Alerts ────────────────────────────────────────────────────────── */

function Alerts({ alerts, onAction }: { alerts: Analytics["alerts"]; onAction: (f: Partial<Filters>) => void }) {
  const tone = { high: "border-[#EF4444]/40 text-[#F87171]", medium: "border-[#F59E0B]/40 text-[#FBBF24]", low: "border-[#6366F1]/40 text-[#A5B4FC]" };
  return (
    <Panel title="Needs attention" subtitle="Only issues with matching records are shown.">
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {alerts.map((a) => (
          <li key={a.id} className={cn("flex items-center gap-3 rounded-lg border bg-[#0D1726] p-3", tone[a.severity])}>
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[#F8FAFC]">{a.title} <span className="tabular-nums text-[#94A3B8]">· {a.count}</span></p>
              <p className="truncate text-xs text-[#94A3B8]">{a.detail}</p>
            </div>
            <span className="sr-only">Severity {a.severity}</span>
            {a.filter && (
              <button type="button" onClick={() => onAction(a.filter!)} className="shrink-0 rounded-md border border-[#253449] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:bg-white/[0.04]">
                Review
              </button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ── Revenue chart ─────────────────────────────────────────────────── */

const METRICS = [
  { key: "mrr", label: "MRR" },
  { key: "arr", label: "ARR" },
  { key: "revenue", label: "Total revenue" },
  { key: "netNewMrr", label: "Net new MRR" },
] as const;
type MetricKey = (typeof METRICS)[number]["key"];

function RevenuePerformance({ data }: { data: Analytics }) {
  const [metric, setMetric] = useState<MetricKey>("mrr");
  const rows = useMemo(() => {
    const cur = data.series.slice(-12);
    const prev = data.series.slice(0, 12);
    return cur.map((m, i) => ({ month: monthLabel(m.month), partial: m.partial, value: m[metric], previous: prev[i]?.[metric] ?? null }));
  }, [data.series, metric]);
  const empty = rows.every((r) => !r.value && !r.previous);
  const partial = rows[rows.length - 1];
  return (
    <Panel
      title="Revenue performance"
      subtitle={metric === "revenue" ? data.definitions.totalRevenue : "Last 12 months · dashed line is the same month a year earlier"}
      action={
        <div className="flex flex-wrap rounded-lg border border-[#253449] bg-[#0D1726] p-0.5" role="radiogroup" aria-label="Chart metric">
          {METRICS.map((m) => (
            <button key={m.key} type="button" role="radio" aria-checked={metric === m.key} onClick={() => setMetric(m.key)}
              className={cn("rounded-md px-2.5 py-1 text-[11px] font-medium", metric === m.key ? "bg-[#162235] text-[#F8FAFC]" : "text-[#94A3B8] hover:text-[#F8FAFC]")}>
              {m.label}
            </button>
          ))}
        </div>
      }
    >
      {empty ? (
        <EmptyState icon={Wallet} title="No revenue data yet" text="Paid charges will appear here as they come in." />
      ) : (
        <div className="-mx-2 overflow-x-auto">
          <div className="h-[260px] min-w-[560px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                <defs>
                  <linearGradient id="subsArea" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor="#54D045" stopOpacity={0.3} />
                    <stop offset="1" stopColor="#54D045" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#1C2A3F" vertical={false} />
                <XAxis dataKey="month" tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} width={56} tickFormatter={(v: number) => fmtInr(v)} />
                {partial?.partial && <ReferenceArea x1={partial.month} x2={partial.month} fill="#6366F1" fillOpacity={0.08} />}
                <Tooltip
                  cursor={{ stroke: "#35445a" }}
                  contentStyle={{ background: "#162235", border: "1px solid #253449", borderRadius: 10, fontSize: 12 }}
                  labelStyle={{ color: "#F8FAFC" }}
                  formatter={(v, name) => [`₹${Number(v ?? 0).toLocaleString("en-IN")}`, name === "value" ? "This year" : "Year before"]}
                  labelFormatter={(l, p) => `${l}${p?.[0]?.payload?.partial ? " (month to date)" : ""}`}
                />
                <Line dataKey="previous" stroke="#64748B" strokeDasharray="4 4" dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Area dataKey="value" stroke="#54D045" strokeWidth={2} fill="url(#subsArea)" dot={{ r: 2, fill: "#54D045" }} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      <p className="mt-2 text-[11px] text-[#64748B]">The shaded month is in progress, so its values are partial.</p>
    </Panel>
  );
}

function BridgePanel({ data, range }: { data: Analytics; range: number }) {
  const b = data.bridge;
  const row = (label: string, v: number, sign: "" | "+" | "−", tone?: string) => (
    <div className="flex items-center justify-between py-1.5 text-sm">
      <span className="text-[#94A3B8]">{label}</span>
      <span className={cn("font-medium tabular-nums", tone ?? "text-[#F8FAFC]")}>{sign}{fmtInr(v)}</span>
    </div>
  );
  return (
    <Panel title="MRR movement" subtitle={`Last ${range === 365 ? "12 months" : `${range} days`}`} action={<InfoTip text="Starting + new + expansion − contraction − churned = ending. Each customer's MRR is the paid charge covering that moment." />}>
      {row("Starting MRR", b.starting, "")}
      {row("New", b.new, "+", "text-[#4ADE80]")}
      {row("Expansion", b.expansion, "+", "text-[#4ADE80]")}
      {row("Contraction", b.contraction, "−", "text-[#FBBF24]")}
      {row("Churned", b.churned, "−", "text-[#F87171]")}
      <div className="mt-1 border-t border-[#253449] pt-1">{row("Ending MRR", b.ending, "", "text-base font-semibold text-[#F8FAFC]")}</div>
    </Panel>
  );
}

/* ── Health ────────────────────────────────────────────────────────── */

function Health({ data, range, onOpen }: { data: Analytics; range: number; onOpen: (f: Partial<Filters>) => void }) {
  const h = data.health;
  const cards = [
    { icon: CreditCard, label: "Active", value: fmtNum(h.active.count), sub: `${fmtInr(h.active.mrr)} MRR`, tone: "text-[#4ADE80]", f: { status: "active" } },
    { icon: AlertTriangle, label: "Past due", value: fmtNum(h.pastDue.count), sub: h.pastDue.count ? `${fmtInr(h.pastDue.atRiskMrr)} MRR at risk · retried by the payment provider` : `${fmtNum(h.pastDue.failedCharges)} failed charges in period`, tone: "text-[#FBBF24]", f: { status: "past_due" }, help: data.definitions.pastDue },
    { icon: XCircle, label: "Cancelled", value: fmtNum(h.cancelled.count), sub: `Ended in the last ${range === 365 ? "12 months" : `${range} days`}`, tone: "text-[#F87171]", f: { status: "cancelled" } },
    { icon: CalendarClock, label: "Upcoming renewals", value: fmtNum(h.upcomingRenewals.count), sub: h.upcomingRenewals.count ? `${fmtInr(h.upcomingRenewals.amount)} due in 7 days` : "None in the next 7 days", tone: "text-[#A5B4FC]", f: { renewal: "7d" }, help: data.definitions.upcomingRenewals },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {cards.map((c) => (
        <button key={c.label} type="button" onClick={() => onOpen(c.f)}
          className="rounded-xl border border-[#253449] bg-[#111C2B] p-4 text-left transition-colors hover:border-[#35445a] hover:bg-[#162235] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#54D045]/50">
          <span className="flex items-center gap-1.5 text-xs font-medium text-[#94A3B8]">
            <c.icon className={cn("h-3.5 w-3.5", c.tone)} /> {c.label}
            {c.help && <InfoTip text={c.help} />}
          </span>
          <p className="mt-2 text-xl font-semibold tabular-nums text-[#F8FAFC]">{c.value}</p>
          <p className="mt-0.5 text-[11px] text-[#64748B]">{c.sub}</p>
        </button>
      ))}
    </div>
  );
}

/* ── Plans ─────────────────────────────────────────────────────────── */

function PlanPerformance({ data, range }: { data: Analytics; range: number }) {
  const max = Math.max(1, ...data.plans.map((p) => p.mrrPaise));
  const any = data.plans.some((p) => p.active);
  return (
    <Panel title="Plan performance" subtitle={`Paying customers today · upgrades and downgrades in the last ${range === 365 ? "12 months" : `${range} days`}`}>
      {!any ? (
        <EmptyState icon={Users} title="No paying customers yet" />
      ) : (
        <div className="space-y-4">
          {data.plans.map((p) => (
            <div key={p.plan}>
              <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="font-medium text-[#F8FAFC]">{PLAN_LABEL[p.plan] ?? p.plan}</span>
                <span className="tabular-nums text-[#F8FAFC]">
                  {fmtInr(Math.round(p.mrrPaise / 100))} <span className="text-xs text-[#64748B]">MRR · {p.contributionPct ?? 0}%</span>
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[#0D1726]">
                <div className="h-full rounded-full" style={{ width: `${(p.mrrPaise / max) * 100}%`, background: PLAN_COLOR[p.plan] ?? "#94A3B8" }} />
              </div>
              <p className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-[#64748B]">
                <span>{fmtNum(p.active)} active</span>
                <span>{p.monthly} monthly · {p.yearly} yearly</span>
                <span className="text-[#4ADE80]">↑ {p.upgrades} upgrades</span>
                <span className="text-[#FBBF24]">↓ {p.downgrades} downgrades</span>
              </p>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/* ── Retention ─────────────────────────────────────────────────────── */

function Retention({ data, range }: { data: Analytics; range: number }) {
  const r = data.retention;
  const trend = r.churnTrend.filter((m) => m.churnPct != null);
  const maxChurn = Math.max(1, ...trend.map((m) => m.churnPct ?? 0));
  const totalEnded = r.voluntary + r.involuntary;
  return (
    <Panel title="Retention & cancellations" subtitle={`Last ${range === 365 ? "12 months" : `${range} days`}`}>
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Customer retention" value={r.customerRetentionPct == null ? "—" : `${r.customerRetentionPct}%`} help={data.definitions.customerRetention} />
        <Stat label="Net revenue retention" value={r.revenueRetentionPct == null ? "—" : `${r.revenueRetentionPct}%`} help={data.definitions.revenueRetention} />
      </div>

      <p className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Monthly churn</p>
      {trend.length ? (
        <div className="flex h-20 items-end gap-1">
          {r.churnTrend.map((m) => (
            <div key={m.month} className="group relative flex flex-1 flex-col items-center justify-end" title={`${monthLabel(m.month)}: ${m.churnPct == null ? "no paying customers" : `${m.churnPct}%`}${m.partial ? " (month to date)" : ""}`}>
              <div className={cn("w-full rounded-t", m.partial ? "bg-[#EF4444]/40" : "bg-[#EF4444]/80")} style={{ height: `${m.churnPct == null ? 0 : Math.max(3, (m.churnPct / maxChurn) * 100)}%` }} />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-[#64748B]">Not enough history yet.</p>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Churn by plan</p>
          <ul className="space-y-1 text-xs">
            {r.planChurn.map((p) => (
              <li key={p.plan} className="flex justify-between">
                <span className="text-[#94A3B8]">{PLAN_LABEL[p.plan] ?? p.plan}</span>
                <span className="tabular-nums text-[#F8FAFC]">{p.churnPct == null ? "—" : `${p.churnPct}%`} <span className="text-[#64748B]">({p.churned}/{p.startCustomers})</span></span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Ended subscriptions</p>
          {totalEnded ? (
            <ul className="space-y-1 text-xs">
              <li className="flex justify-between"><span className="text-[#94A3B8]">Voluntary (user cancelled)</span><span className="tabular-nums text-[#F8FAFC]">{r.voluntary}</span></li>
              <li className="flex justify-between"><span className="text-[#94A3B8]">Involuntary (lapsed / payment)</span><span className="tabular-nums text-[#F8FAFC]">{r.involuntary}</span></li>
            </ul>
          ) : (
            <p className="text-xs text-[#64748B]">None in this period.</p>
          )}
        </div>
      </div>

      {r.reasons.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Cancellation reasons</p>
          <ul className="space-y-1.5">
            {r.reasons.map((x) => (
              <li key={x.reason} className="text-xs">
                <div className="flex justify-between"><span className="text-[#CBD5E1]">{REASON_LABEL[x.reason] ?? x.reason}</span><span className="tabular-nums text-[#94A3B8]">{x.count}</span></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#0D1726]"><div className="h-full rounded-full bg-[#F59E0B]" style={{ width: `${(x.count / r.reasons[0].count) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function Stat({ label, value, help }: { label: string; value: string; help?: string }) {
  return (
    <div className="rounded-lg border border-[#253449] bg-[#0D1726] p-3">
      <p className="flex items-center gap-1 text-[11px] text-[#64748B]">{label} <InfoTip text={help} /></p>
      <p className="mt-1 text-lg font-semibold tabular-nums text-[#F8FAFC]">{value}</p>
    </div>
  );
}

/* ── Table ─────────────────────────────────────────────────────────── */

const PAGE_SIZE = 20;

function SubscriptionsTable({ filters, setFilters }: { filters: Filters; setFilters: React.Dispatch<React.SetStateAction<Filters>> }) {
  const [page, setPage] = useState(1);
  const [qInput, setQInput] = useState(filters.q);
  const [data, setData] = useState<RowPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [cols, setCols] = useState<Set<Col>>(new Set(COLUMNS));
  const [colsOpen, setColsOpen] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) ?? "null");
      if (Array.isArray(saved) && saved.length) setCols(new Set(saved.filter((c: string) => (COLUMNS as readonly string[]).includes(c)) as Col[]));
    } catch {}
  }, []);
  function toggleCol(c: Col) {
    setCols((cur) => {
      const next = new Set(cur);
      if (next.has(c) && next.size > 1) next.delete(c);
      else next.add(c);
      try {
        localStorage.setItem(COLS_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  }

  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === qInput.trim() ? f : { ...f, q: qInput.trim() })), 350);
    return () => clearTimeout(t);
  }, [qInput, setFilters]);
  useEffect(() => setPage(1), [filters]);

  const qs = useCallback(
    (p: number, size: number) => {
      const s = new URLSearchParams({ page: String(p), pageSize: String(size) });
      for (const [k, v] of Object.entries(filters)) if (v) s.set(k, v);
      return s.toString();
    },
    [filters],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await get<RowPage>(`/api/v1/admin/subscriptions?${qs(page, PAGE_SIZE)}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load subscriptions.");
    } finally {
      setLoading(false);
    }
  }, [qs, page]);
  useEffect(() => {
    void load();
  }, [load]);

  async function exportCsv() {
    const all = await get<RowPage>(`/api/v1/admin/subscriptions?${qs(1, 100)}`).catch(() => null);
    if (!all) return;
    let items = all.items;
    for (let p = 2; items.length < all.total && p <= 50; p++) {
      const more = await get<RowPage>(`/api/v1/admin/subscriptions?${qs(p, 100)}`).catch(() => null);
      if (!more?.items.length) break;
      items = [...items, ...more.items];
    }
    downloadCsv("subscriptions.csv", [
      ["Customer", "Email", "Plan", "Billing cycle", "Status", "Amount (₹)", "Started on", "Next renewal", "Payment"],
      ...items.map((r) => [cleanName(r.name) ?? "", r.email ?? "", r.plan, r.cycle ?? "", STATUS_STYLE[r.status].label, r.amountRupees ?? "", r.startedAt.slice(0, 10), r.nextRenewal?.slice(0, 10) ?? "", r.paymentStatus]),
    ]);
  }

  const sortBy = (key: "amount" | "renewal") => {
    const next = filters.sort === `${key}_desc` ? `${key}_asc` : `${key}_desc`;
    setFilters((f) => ({ ...f, sort: next }));
  };
  const SortIcon = ({ k }: { k: "amount" | "renewal" }) =>
    filters.sort === `${k}_asc` ? <ChevronUp className="h-3 w-3" /> : filters.sort === `${k}_desc` ? <ChevronDown className="h-3 w-3" /> : null;
  const activeFilters = ["plan", "status", "cycle", "payment", "renewal"].filter((k) => filters[k as keyof Filters]).length + (filters.q ? 1 : 0);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const select = (key: keyof Filters, label: string, options: [string, string][]) => (
    <select value={filters[key]} onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))} aria-label={label}
      className="h-9 rounded-lg border border-[#253449] bg-[#0D1726] px-2.5 text-xs text-[#CBD5E1] outline-none focus:border-[#54D045]/50">
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );

  return (
    <section id="all-subscriptions" className="scroll-mt-20 rounded-xl border border-[#253449] bg-[#111C2B]">
      <div className="flex flex-col gap-3 border-b border-[#253449] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">All subscriptions</h3>
            <p className="text-xs text-[#64748B]">{data ? `${fmtNum(data.total)} paid subscription${data.total === 1 ? "" : "s"}` : "Loading…"}</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button type="button" onClick={() => setColsOpen((o) => !o)} aria-expanded={colsOpen}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253449] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04]">
                <Columns3 className="h-3.5 w-3.5" /> Columns
              </button>
              {colsOpen && (
                <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-[#253449] bg-[#162235] p-1.5 shadow-xl">
                  {COLUMNS.map((c) => (
                    <label key={c} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs text-[#CBD5E1] hover:bg-white/[0.04]">
                      <input type="checkbox" checked={cols.has(c)} onChange={() => toggleCol(c)} className="accent-[#54D045]" /> {COL_LABEL[c]}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <button type="button" onClick={() => void exportCsv()} disabled={!data?.total}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253449] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-40">
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
            <input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search name or email" aria-label="Search subscriptions"
              className="h-9 w-full rounded-lg border border-[#253449] bg-[#0D1726] pl-8 pr-3 text-xs text-[#F8FAFC] outline-none placeholder:text-[#64748B] focus:border-[#54D045]/50" />
          </label>
          {select("plan", "All plans", [["creator", "Creator"], ["pro", "Pro"], ["business", "Business"]])}
          {select("status", "All statuses", [["active", "Active"], ["cancelling", "Cancels at period end"], ["past_due", "Past due"], ["cancelled", "Cancelled"], ["expired", "Expired"]])}
          {select("cycle", "All cycles", [["monthly", "Monthly"], ["yearly", "Yearly"]])}
          {select("payment", "All payments", [["paid", "Paid"], ["failed", "Failed"], ["refunded", "Refunded"], ["none", "No payment"]])}
          {filters.renewal === "7d" && (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-[#6366F1]/15 px-2.5 text-[11px] text-[#A5B4FC]">
              Renews in 7 days
              <button type="button" aria-label="Remove filter" onClick={() => setFilters((f) => ({ ...f, renewal: "" }))}><X className="h-3 w-3" /></button>
            </span>
          )}
          {activeFilters > 0 && (
            <button type="button" onClick={() => { setQInput(""); setFilters((f) => ({ ...f, q: "", plan: "", status: "", cycle: "", payment: "", renewal: "" })); }}
              className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">
              Clear filters
            </button>
          )}
        </div>
      </div>

      {error ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-sm text-[#F8FAFC]">Couldn&apos;t load subscriptions</p>
          <p className="text-xs text-[#94A3B8]">{error}</p>
          <button type="button" onClick={() => void load()} className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#253449] px-3 text-xs text-[#F8FAFC]">
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : !data ? (
        <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : data.items.length === 0 ? (
        <EmptyState icon={Repeat} title={activeFilters ? "No subscriptions match these filters" : "No paid subscriptions yet"} text={activeFilters ? "Try clearing a filter." : "Paid subscriptions show up here once customers upgrade."} />
      ) : (
        <>
          {/* Desktop table */}
          <div className={cn("hidden overflow-x-auto md:block", loading && "opacity-60")}>
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0D1726] text-[#64748B]">
                <tr>
                  {cols.has("customer") && <th className="px-4 py-2.5 font-medium">Customer</th>}
                  {cols.has("email") && <th className="py-2.5 pr-3 font-medium">Email</th>}
                  {cols.has("plan") && <th className="py-2.5 pr-3 font-medium">Plan</th>}
                  {cols.has("cycle") && <th className="py-2.5 pr-3 font-medium">Cycle</th>}
                  {cols.has("status") && <th className="py-2.5 pr-3 font-medium">Status</th>}
                  {cols.has("amount") && (
                    <th className="py-2.5 pr-3 font-medium">
                      <button type="button" onClick={() => sortBy("amount")} className="inline-flex items-center gap-1 hover:text-[#F8FAFC]">Amount <SortIcon k="amount" /></button>
                    </th>
                  )}
                  {cols.has("started") && <th className="py-2.5 pr-3 font-medium">Started</th>}
                  {cols.has("renewal") && (
                    <th className="py-2.5 pr-3 font-medium">
                      <button type="button" onClick={() => sortBy("renewal")} className="inline-flex items-center gap-1 hover:text-[#F8FAFC]">Next renewal <SortIcon k="renewal" /></button>
                    </th>
                  )}
                  {cols.has("payment") && <th className="py-2.5 pr-3 font-medium">Payment</th>}
                  <th className="px-4 py-2.5 text-right font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2A3F]">
                {data.items.map((r) => (
                  <tr key={r.userId} onClick={() => setOpen(r)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setOpen(r)}
                    className="cursor-pointer text-[#CBD5E1] transition-colors hover:bg-[#162235] focus-visible:bg-[#162235] focus-visible:outline-none">
                    {cols.has("customer") && <td className="px-4 py-2.5 font-medium text-[#F8FAFC]">{cleanName(r.name) ?? <span className="italic text-[#64748B]">No name</span>}</td>}
                    {cols.has("email") && <td className="max-w-[220px] truncate py-2.5 pr-3 text-[#94A3B8]">{r.email ?? "—"}</td>}
                    {cols.has("plan") && <td className="py-2.5 pr-3">{PLAN_LABEL[r.plan] ?? r.plan}</td>}
                    {cols.has("cycle") && <td className="py-2.5 pr-3 capitalize">{r.cycle ?? "—"}</td>}
                    {cols.has("status") && <td className="py-2.5 pr-3"><StatusBadge s={r.status} /></td>}
                    {cols.has("amount") && <td className="py-2.5 pr-3 tabular-nums text-[#F8FAFC]">{r.amountRupees == null ? "—" : `₹${r.amountRupees.toLocaleString("en-IN")}`}</td>}
                    {cols.has("started") && <td className="py-2.5 pr-3 tabular-nums">{fmtDate(r.startedAt)}</td>}
                    {cols.has("renewal") && <td className="py-2.5 pr-3 tabular-nums">{fmtDate(r.nextRenewal)}</td>}
                    {cols.has("payment") && <td className={cn("py-2.5 pr-3 capitalize", PAY_STYLE[r.paymentStatus])}>{r.paymentStatus === "none" ? "—" : r.paymentStatus}</td>}
                    <td className="px-4 py-2.5 text-right"><span className="text-[11px] text-[#54D045]">View</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <ul className="divide-y divide-[#1C2A3F] md:hidden">
            {data.items.map((r) => (
              <li key={r.userId}>
                <button type="button" onClick={() => setOpen(r)} className="w-full p-4 text-left">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F8FAFC]">{cleanName(r.name) ?? r.email ?? "No name"}</p>
                      <p className="truncate text-xs text-[#94A3B8]">{r.email ?? "—"}</p>
                    </div>
                    <StatusBadge s={r.status} />
                  </div>
                  <p className="mt-2 text-xs text-[#94A3B8]">
                    {PLAN_LABEL[r.plan] ?? r.plan} · {r.cycle ?? "—"} · {r.amountRupees == null ? "—" : `₹${r.amountRupees.toLocaleString("en-IN")}`}
                    {r.nextRenewal ? ` · renews ${fmtDate(r.nextRenewal)}` : ""}
                  </p>
                </button>
              </li>
            ))}
          </ul>

          {pages > 1 && (
            <div className="border-t border-[#253449] px-4 py-3">
              <Pager page={page} pages={pages} onPage={setPage} />
            </div>
          )}
        </>
      )}

      {open && <SubscriptionDrawer row={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function StatusBadge({ s }: { s: SubStatus }) {
  const st = STATUS_STYLE[s];
  return <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", st.cls)}>{st.label}</span>;
}

/* ── Drawer ────────────────────────────────────────────────────────── */

type Billing = {
  user: { id: string; email: string; full_name: string | null; subscription_tier: string; created_at: string; country?: string | null };
  subscription: { plan_id: string; status: string; current_period_end: string | null; cancelled_at: string | null; created_at: string } | null;
  transactions: { id: string; invoice_number: string; plan_id: string; amount: string; billing_period: string; payment_date: string; status: string }[];
  totalPaidRupees: number;
};

function SubscriptionDrawer({ row, onClose }: { row: Row; onClose: () => void }) {
  const [data, setData] = useState<Billing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    get<Billing>(`/api/v1/admin/customers/${row.userId}/billing`)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load this customer."));
    return () => {
      cancelled = true;
    };
  }, [row.userId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  // Timeline from real events: start, each charge, cancellation.
  const events = useMemo(() => {
    if (!data) return [];
    const out: { at: string; text: string; tone: string }[] = [];
    if (data.subscription?.created_at) out.push({ at: data.subscription.created_at, text: `Subscribed to ${PLAN_LABEL[data.subscription.plan_id] ?? data.subscription.plan_id}`, tone: "bg-[#54D045]" });
    for (const t of data.transactions) {
      out.push({
        at: t.payment_date,
        text: `${t.status === "paid" ? "Charged" : t.status === "refunded" ? "Refunded" : t.status === "failed" ? "Payment failed" : t.status} ${t.amount} · ${PLAN_LABEL[t.plan_id] ?? t.plan_id} ${t.billing_period}`,
        tone: t.status === "paid" ? "bg-[#22C55E]" : t.status === "failed" ? "bg-[#EF4444]" : "bg-[#F59E0B]",
      });
    }
    if (data.subscription?.cancelled_at) out.push({ at: data.subscription.cancelled_at, text: "Subscription ended", tone: "bg-[#EF4444]" });
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, [data]);

  const name = cleanName(row.name);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Subscription details" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[460px] flex-col border-l border-[#253449] bg-[#0D1726] shadow-2xl">
        <div className="flex items-start gap-3 border-b border-[#253449] p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#162235] text-xs font-semibold text-[#94A3B8]">
            {(name || row.email || "?").slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn("truncate font-semibold", name ? "text-[#F8FAFC]" : "italic text-[#64748B]")}>{name ?? "No name"}</p>
            <p className="truncate text-xs text-[#94A3B8]">{row.email ?? "—"}</p>
            <div className="mt-1.5"><StatusBadge s={row.status} /></div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" autoFocus className="flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F8FAFC]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <dl className="grid grid-cols-2 gap-2">
            <Fact label="Plan" value={PLAN_LABEL[row.plan] ?? row.plan} />
            <Fact label="Billing cycle" value={<span className="capitalize">{row.cycle ?? "—"}</span>} />
            <Fact label="Amount" value={row.amountRupees == null ? "—" : `₹${row.amountRupees.toLocaleString("en-IN")}`} />
            <Fact label="Total paid" value={data ? fmtInr(data.totalPaidRupees) : "…"} />
            <Fact label="Started" value={fmtDate(row.startedAt)} />
            <Fact label={row.status === "cancelling" ? "Access ends" : "Next renewal"} value={fmtDate(row.nextRenewal ?? data?.subscription?.current_period_end)} />
            <Fact label="Payment provider" value="Dodo Payments" />
            <Fact label="Customer ID" value={<span className="font-mono text-[11px]">{row.userId.slice(0, 8)}…</span>} />
          </dl>

          {error ? (
            <EmptyState icon={AlertTriangle} title="Couldn't load history" text={error} />
          ) : !data ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-[#64748B]" /></div>
          ) : (
            <>
              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Payments & invoices</p>
                {data.transactions.length ? (
                  <ul className="divide-y divide-[#1C2A3F] rounded-lg border border-[#253449]">
                    {data.transactions.map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <span className="min-w-0">
                          <span className="block font-mono text-[11px] text-[#94A3B8]">{t.invoice_number}</span>
                          <span className="text-[#64748B]">{fmtDate(t.payment_date)} · {PLAN_LABEL[t.plan_id] ?? t.plan_id} {t.billing_period}</span>
                        </span>
                        <span className="text-right">
                          <span className="block font-medium tabular-nums text-[#F8FAFC]">{t.amount}</span>
                          <span className={cn("capitalize", t.status === "paid" ? "text-[#4ADE80]" : t.status === "failed" ? "text-[#F87171]" : "text-[#FBBF24]")}>{t.status}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[#64748B]">No payments recorded.</p>
                )}
              </div>
              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Timeline</p>
                <ol className="space-y-3 border-l border-[#253449] pl-4">
                  {events.map((e, i) => (
                    <li key={i} className="relative text-xs">
                      <span className={cn("absolute -left-[21px] top-1 h-2 w-2 rounded-full", e.tone)} />
                      <p className="text-[#CBD5E1]">{e.text}</p>
                      <p className="text-[#64748B]">{fmtDate(e.at)}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}

          <p className="rounded-lg border border-[#253449] bg-[#111C2B] px-3 py-2 text-[11px] text-[#94A3B8]">
            Plan changes, cancellations, payment retries and refunds are made in the Dodo Payments dashboard; they sync here through webhooks.
          </p>
        </div>
      </aside>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-[#253449] bg-[#111C2B] p-2.5">
      <dt className="text-[10px] uppercase tracking-wide text-[#64748B]">{label}</dt>
      <dd className="mt-0.5 text-sm text-[#F8FAFC]">{value}</dd>
    </div>
  );
}

/* ── Loading ───────────────────────────────────────────────────────── */

function LoadingSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading subscription analytics">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[132px] rounded-xl" />)}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
        <Skeleton className="h-[340px] rounded-xl" />
        <Skeleton className="h-[340px] rounded-xl" />
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[96px] rounded-xl" />)}
      </div>
    </div>
  );
}

