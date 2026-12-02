"use client";

/**
 * Admin → Affiliates: program KPIs, performance chart, the affiliate table,
 * referrals, payouts and commission tiers. Everything comes from
 * GET /admin/affiliates/overview (computed from affiliates, referrals,
 * commissions and payouts); nothing is estimated or sampled.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ArrowDown, ArrowUp, BadgePercent, Download, Eye, Link2, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Settings2,
  ShieldOff, Target, Trash2, TrendingUp, UserPlus, Users, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { can, useAdminMe } from "./admin-context";
import { ConfirmDialog, PLAN_LABEL, adminApi, fmtDate, fmtDateTime, paiseToInr } from "./coupon-ui";
import { Delta, EmptyState, InfoTip, Panel, Skeleton, downloadCsv, fmtInr, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";
import {
  AddAffiliateDialog, AffiliateDrawer, AffiliateStatusBadge, CopyButton, EditAffiliateDialog, Initials, referralLink,
} from "./affiliate-drawer";

/* ── Types ─────────────────────────────────────────────────────────── */

type Tier = { id: string; name: string; min_conversions: number; max_conversions: number | null; rate: number };
type AffiliateRow = {
  id: string; ref_code: string; status: string; email: string | null; full_name: string | null; avatar_url: string | null;
  channel_url: string | null; applied_at: string; commission_rate: number; commission_rate_override: number | null;
  referrals: number; conversions: number; conversionPct: number | null; revenuePaise: number; commissionPaise: number;
  unpaidPaise: number; availablePaise: number; tierId: string | null; nextTier: { id: string; name: string; needed: number } | null; effectiveRate: number;
};
type Payout = {
  id: string; affiliate_id: string; affiliate: { name: string | null; email: string | null; ref_code: string; avatar_url: string | null } | null;
  amount_paise: number; currency: string; status: string; payment_method: string; payment_details: string | null;
  admin_note: string | null; reference: string | null; reviewed_at: string | null; paid_at: string | null; created_at: string;
};
type ReferralRow = {
  id: string; affiliate_id: string; affiliate: { name: string | null; email: string | null; ref_code: string } | null;
  email: string | null; plan: string | null; signed_up_at: string; converted_at: string | null; revenuePaise: number; commissionPaise: number;
};
type Overview = {
  generatedAt: string;
  definitions: Record<string, string>;
  kpis: {
    totalAffiliates: { value: number; changePct: number | null };
    activeAffiliates: { value: number; sharePct: number | null };
    referrals: { value: number; changePct: number | null };
    conversion: { value: number | null; signups: number; changePts: number | null };
    liabilityPaise: number;
    pendingPayouts: number;
  };
  totals: { revenuePaise: number; commissionPaise: number };
  series: { date: string; referrals: number; signups: number; signupsConverted: number; revenuePaise: number; commissionPaise: number }[];
  tiers: (Tier & { affiliates: number })[];
  tiersConfigurable: boolean;
  affiliates: AffiliateRow[];
  payouts: Payout[];
  recentReferrals: ReferralRow[];
};

type RangeKey = "7" | "30" | "90" | "year" | "custom";
type Tab = "overview" | "affiliates" | "referrals" | "payouts" | "rules";

const card = "rounded-xl border border-[#253247] bg-[#111B2B]";
const input = "h-9 rounded-lg border border-[#253247] bg-[#0D1726] px-3 text-sm text-[#F3F6FA] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";
const ghostBtn = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253247] bg-[#111B2B] px-3 text-sm text-[#CBD5E1] hover:bg-[#162235] disabled:opacity-50";
const METHOD_LABEL: Record<string, string> = { paypal: "PayPal", bank_transfer: "Bank transfer", upi: "UPI" };
const rupees = (paise: number) => fmtInr(Math.round(paise / 100));
const nameOf = (a: { full_name?: string | null; name?: string | null; email: string | null }) => (a.full_name ?? a.name)?.trim() || a.email || "Unnamed";

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/* ── Page ──────────────────────────────────────────────────────────── */

export function AffiliatesDashboard() {
  const me = useAdminMe();
  const canManage = can(me, "affiliates.manage");
  const [range, setRange] = useState<RangeKey>("30");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>("overview");
  const [drawer, setDrawer] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const query = useMemo(() => {
    if (range === "custom") return custom.from && custom.to ? `from=${custom.from}&to=${custom.to}` : null;
    if (range === "year") return `from=${new Date().getFullYear()}-01-01&to=${new Date().toISOString().slice(0, 10)}`;
    return `days=${range}`;
  }, [range, custom]);

  const load = useCallback(async (fresh = false) => {
    if (!query) return;
    setLoading(true);
    setError(null);
    try {
      setData(await adminApi<Overview>(`/api/v1/admin/affiliates/overview?${query}${fresh ? "&fresh=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the affiliate program.");
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  const refresh = useCallback(() => void load(true), [load]);

  const exportReport = () => {
    if (!data) return;
    downloadCsv(`affiliates-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Name", "Email", "Code", "Status", "Referrals", "Conversions", "Conversion %", "Revenue (INR)", "Commission (INR)", "Unpaid (INR)", "Rate %", "Joined"],
      ...data.affiliates.map((a) => [
        a.full_name ?? "", a.email ?? "", a.ref_code, a.status, a.referrals, a.conversions, a.conversionPct ?? "",
        (a.revenuePaise / 100).toFixed(2), (a.commissionPaise / 100).toFixed(2), (a.unpaidPaise / 100).toFixed(2), a.effectiveRate, a.applied_at.slice(0, 10),
      ]),
    ]);
  };

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "affiliates", label: "Affiliates", count: data?.affiliates.length },
    { id: "referrals", label: "Referrals" },
    { id: "payouts", label: "Payouts", count: data?.kpis.pendingPayouts || undefined },
    { id: "rules", label: "Commission rules" },
  ];

  return (
    <div className="space-y-5 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F3F6FA]">Affiliate Program</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Manage partners, track referrals, monitor commissions, and grow your affiliate network.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={exportReport} disabled={!data?.affiliates.length} className={ghostBtn}><Download className="h-4 w-4" /> Export report</button>
          <button type="button" onClick={() => setTab("rules")} className={ghostBtn}><Settings2 className="h-4 w-4" /> Commission settings</button>
          {canManage && (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-3.5 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52]">
              <Plus className="h-4 w-4" /> Add affiliate
            </button>
          )}
        </div>
      </div>

      {/* Date filter */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Date range" className="inline-flex rounded-lg border border-[#253247] bg-[#0D1726] p-0.5">
          {([["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["year", "This year"], ["custom", "Custom range"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={range === k} onClick={() => setRange(k)}
              className={cn("h-8 rounded-md px-3 text-xs font-medium transition-colors", range === k ? "bg-[#162235] text-[#F3F6FA] shadow-sm" : "text-[#94A3B8] hover:text-[#F3F6FA]")}>{l}</button>
          ))}
        </div>
        {range === "custom" && (
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <input type="date" aria-label="From" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
            <span>to</span>
            <input type="date" aria-label="To" value={custom.to} min={custom.from || undefined} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={cn(input, "h-8 [color-scheme:dark]")} />
          </div>
        )}
        <button type="button" onClick={refresh} disabled={loading} className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-[#64748B] hover:text-[#F3F6FA]" aria-label="Refresh">
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          {data && <span className="hidden sm:inline">Updated {fmtDateTime(data.generatedAt)}</span>}
        </button>
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label="Affiliate sections" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-[#253247]">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={cn("-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors", tab === t.id ? "border-[#54D045] text-[#F3F6FA]" : "border-transparent text-[#94A3B8] hover:text-[#F3F6FA]")}>
            {t.label}
            {t.count != null && <span className="rounded-full bg-[#162235] px-1.5 text-[10px] tabular-nums text-[#94A3B8]">{t.count}</span>}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 p-4 text-sm text-[#F87171]">
          {error}
          <button type="button" onClick={refresh} className="rounded-lg border border-[#EF4444]/40 px-3 py-1 text-xs hover:bg-[#EF4444]/10">Retry</button>
        </div>
      )}
      {range === "custom" && !query && <p className="text-xs text-[#94A3B8]">Pick a start and end date.</p>}

      {tab === "overview" && (
        <>
          <KpiGrid data={data} loading={loading && !data} />
          <PerformanceChart data={data} loading={loading && !data} />
          <AffiliateTable data={data} loading={loading && !data} canManage={canManage} onOpen={setDrawer} onChanged={refresh} onAdd={() => setAdding(true)} />
        </>
      )}
      {tab === "affiliates" && <AffiliateTable data={data} loading={loading && !data} canManage={canManage} onOpen={setDrawer} onChanged={refresh} onAdd={() => setAdding(true)} />}
      {tab === "referrals" && <ReferralsTable data={data} loading={loading && !data} onOpen={setDrawer} />}
      {tab === "payouts" && <PayoutsTable data={data} loading={loading && !data} canManage={canManage} onOpen={setDrawer} onChanged={refresh} />}
      {tab === "rules" && <CommissionRules data={data} loading={loading && !data} canManage={canManage} onChanged={refresh} />}

      {drawer && <AffiliateDrawer id={drawer} canManage={canManage} onClose={() => setDrawer(null)} onChanged={refresh} />}
      {adding && <AddAffiliateDialog onClose={() => setAdding(false)} onDone={() => { setAdding(false); refresh(); }} />}
    </div>
  );
}

/* ── KPIs ──────────────────────────────────────────────────────────── */

function Kpi({ icon: Icon, accent, label, value, help, children }: { icon: React.ElementType; accent: string; label: string; value: string; help?: string; children?: React.ReactNode }) {
  return (
    <div className={cn(card, "p-4 transition-colors hover:border-[#35445a] hover:bg-[#162235]")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium text-[#94A3B8]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${accent}1f`, color: accent }}><Icon className="h-3.5 w-3.5" /></span>
          {label}
        </span>
        <InfoTip text={help} />
      </div>
      <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight text-[#F3F6FA]">{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
    </div>
  );
}
const NoComparison = () => <span className="text-[11px] text-[#64748B]">No comparison data</span>;

function KpiGrid({ data, loading }: { data: Overview | null; loading: boolean }) {
  if (loading || !data) return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[112px] rounded-xl" />)}</div>;
  const k = data.kpis;
  const d = data.definitions;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <Kpi icon={Users} accent="#A78BFA" label="Total affiliates" value={fmtNum(k.totalAffiliates.value)} help={d.totalAffiliates}>
        {k.totalAffiliates.changePct == null ? <NoComparison /> : <Delta pct={k.totalAffiliates.changePct} />}
      </Kpi>
      <Kpi icon={UserPlus} accent="#22C55E" label="Active affiliates" value={fmtNum(k.activeAffiliates.value)} help={d.activeAffiliates}>
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />{k.activeAffiliates.sharePct == null ? "—" : `${k.activeAffiliates.sharePct}% of all affiliates`}</span>
      </Kpi>
      <Kpi icon={TrendingUp} accent="#60A5FA" label="Successful referrals" value={fmtNum(k.referrals.value)} help={d.referrals}>
        {k.referrals.changePct == null ? <NoComparison /> : <Delta pct={k.referrals.changePct} />}
      </Kpi>
      <Kpi icon={Target} accent="#5865F2" label="Conversion rate" value={k.conversion.value == null ? "—" : `${k.conversion.value}%`} help={d.conversion}>
        {k.conversion.value == null ? <span>No referral sign-ups in this period</span>
          : k.conversion.changePts == null ? <NoComparison />
          : <span className={cn("font-semibold", k.conversion.changePts > 0 ? "text-[#54D045]" : k.conversion.changePts < 0 ? "text-[#F87171]" : "text-[#94A3B8]")}>
              {k.conversion.changePts > 0 ? "▲" : k.conversion.changePts < 0 ? "▼" : ""} {Math.abs(k.conversion.changePts)} pts <span className="font-normal text-[#64748B]">vs prev.</span>
            </span>}
      </Kpi>
      <Kpi icon={Wallet} accent="#F59E0B" label="Commission liability" value={rupees(k.liabilityPaise)} help={d.liability}>
        <span className="flex items-center gap-1.5">
          <span className={cn("h-1.5 w-1.5 rounded-full", k.pendingPayouts ? "bg-[#F59E0B]" : "bg-[#64748B]")} />
          {k.pendingPayouts ? `${k.pendingPayouts} payout${k.pendingPayouts === 1 ? "" : "s"} awaiting action` : "No payouts awaiting action"}
        </span>
      </Kpi>
    </div>
  );
}

/* ── Chart ─────────────────────────────────────────────────────────── */

type Metric = "referrals" | "revenue" | "commission" | "conversion";
const METRICS: { id: Metric; label: string }[] = [
  { id: "referrals", label: "Referrals" },
  { id: "revenue", label: "Revenue generated" },
  { id: "commission", label: "Commission earned" },
  { id: "conversion", label: "Conversion rate" },
];

function PerformanceChart({ data, loading }: { data: Overview | null; loading: boolean }) {
  const [metric, setMetric] = useState<Metric>("referrals");
  const [period, setPeriod] = useState<7 | 30 | 90 | 365>(30);

  const points = useMemo(() => {
    if (!data) return [];
    const slice = data.series.slice(-period);
    type B = { label: string; referrals: number; signups: number; conv: number; revenue: number; commission: number };
    const buckets: B[] = [];
    if (period === 365) {
      const m = new Map<string, B>();
      for (const d of slice) {
        const key = d.date.slice(0, 7);
        const b = m.get(key) ?? { label: new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }), referrals: 0, signups: 0, conv: 0, revenue: 0, commission: 0 };
        b.referrals += d.referrals; b.signups += d.signups; b.conv += d.signupsConverted; b.revenue += d.revenuePaise; b.commission += d.commissionPaise;
        m.set(key, b);
      }
      buckets.push(...m.values());
    } else {
      for (const d of slice) buckets.push({ label: new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }), referrals: d.referrals, signups: d.signups, conv: d.signupsConverted, revenue: d.revenuePaise, commission: d.commissionPaise });
    }
    return buckets.map((b) => ({
      label: b.label,
      referrals: b.referrals,
      revenue: Math.round(b.revenue / 100),
      commission: Math.round(b.commission / 100),
      conversion: b.signups ? Math.round((b.conv / b.signups) * 1000) / 10 : null,
    }));
  }, [data, period]);

  const empty = data && points.every((p) => !p.referrals && !p.revenue && !p.commission && p.conversion == null);
  const periodTotals = useMemo(() => {
    if (!data) return null;
    const s = data.series.slice(-period);
    return { revenue: s.reduce((x, d) => x + d.revenuePaise, 0), commission: s.reduce((x, d) => x + d.commissionPaise, 0) };
  }, [data, period]);

  const lines: { key: "referrals" | "revenue" | "commission" | "conversion"; name: string; color: string; axis: "l" | "r" }[] =
    metric === "referrals" ? [{ key: "referrals", name: "Successful referrals", color: "#60A5FA", axis: "l" }, { key: "commission", name: "Commission earned (₹)", color: "#54D045", axis: "r" }]
      : metric === "revenue" ? [{ key: "revenue", name: "Revenue generated (₹)", color: "#A78BFA", axis: "l" }]
      : metric === "commission" ? [{ key: "commission", name: "Commission earned (₹)", color: "#54D045", axis: "l" }]
      : [{ key: "conversion", name: "Sign-up → paid (%)", color: "#5865F2", axis: "l" }];

  return (
    <Panel title="Affiliate performance" subtitle="Referral and commission performance over time."
      action={periodTotals && (
        <div className="flex gap-4 text-right">
          <div><p className="text-[11px] text-[#64748B]">Referred revenue</p><p className="text-sm font-semibold tabular-nums text-[#F3F6FA]">{rupees(periodTotals.revenue)}</p></div>
          <div><p className="text-[11px] text-[#64748B]">Commission generated</p><p className="text-sm font-semibold tabular-nums text-[#54D045]">{rupees(periodTotals.commission)}</p></div>
        </div>
      )}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {METRICS.map((m) => (
            <button key={m.id} type="button" aria-pressed={metric === m.id} onClick={() => setMetric(m.id)}
              className={cn("h-7 rounded-md px-2.5 text-xs", metric === m.id ? "bg-[#162235] text-[#F3F6FA]" : "text-[#94A3B8] hover:text-[#F3F6FA]")}>{m.label}</button>
          ))}
        </div>
        <div className="inline-flex rounded-md border border-[#253247] p-0.5">
          {([[7, "7D"], [30, "30D"], [90, "90D"], [365, "12M"]] as const).map(([p, l]) => (
            <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
              className={cn("h-6 rounded px-2 text-[11px] font-medium", period === p ? "bg-[#162235] text-[#F3F6FA]" : "text-[#64748B] hover:text-[#F3F6FA]")}>{l}</button>
          ))}
        </div>
      </div>
      {loading || !data ? <Skeleton className="h-[260px]" /> : empty ? (
        <EmptyState icon={TrendingUp} title="No referrals yet" text="Your affiliate partners haven't generated any successful referrals yet. Share your affiliate program to start growing." />
      ) : (
        <div className="h-[260px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid stroke="#253247" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis yAxisId="l" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} width={48} />
              {lines.some((l) => l.axis === "r") && <YAxis yAxisId="r" orientation="right" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} width={56} />}
              <Tooltip
                contentStyle={{ background: "#162235", border: "1px solid #253247", borderRadius: 8, fontSize: 12 }}
                labelStyle={{ color: "#F3F6FA" }}
                formatter={(v, n) => [v == null ? "—" : String(n).includes("₹") ? `₹${Number(v).toLocaleString("en-IN")}` : String(n).includes("%") ? `${v}%` : String(v), String(n).replace(/ \((₹|%)\)/, "")]}
              />
              {lines.map((l) => (
                <Line key={l.key} yAxisId={l.axis} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} dot={false} connectNulls activeDot={{ r: 4, strokeWidth: 2, stroke: "#0D1726" }} isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      {metric === "conversion" && <p className="mt-2 text-[11px] text-[#64748B]">{data?.definitions.conversion}</p>}
    </Panel>
  );
}

/* ── Affiliate table ───────────────────────────────────────────────── */

type Filter = "all" | "active" | "pending" | "suspended" | "top";
type SortKey = "referrals" | "revenue" | "commission" | "joined" | "conversion" | "unpaid";
const SORT_FIELD: Record<SortKey, (a: AffiliateRow) => number> = {
  referrals: (a) => a.conversions,
  revenue: (a) => a.revenuePaise,
  commission: (a) => a.commissionPaise,
  joined: (a) => new Date(a.applied_at).getTime(),
  conversion: (a) => a.conversionPct ?? -1,
  unpaid: (a) => a.unpaidPaise,
};

function AffiliateTable({ data, loading, canManage, onOpen, onChanged, onAdd }: {
  data: Overview | null; loading: boolean; canManage: boolean; onOpen: (id: string) => void; onChanged: () => void; onAdd: () => void;
}) {
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim().toLowerCase());
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "referrals", dir: -1 });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [menu, setMenu] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ row: AffiliateRow; rate: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ row: AffiliateRow; to: "active" | "suspended" } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setPage(1), [search, filter, sort, size]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const counts = useMemo(() => {
    const list = data?.affiliates ?? [];
    return { all: list.length, active: list.filter((a) => a.status === "active").length, pending: list.filter((a) => a.status === "pending").length, suspended: list.filter((a) => a.status === "suspended").length };
  }, [data]);

  const rows = useMemo(() => {
    let list = data?.affiliates ?? [];
    if (search) list = list.filter((a) => [a.full_name, a.email, a.ref_code].some((v) => v?.toLowerCase().includes(search)));
    if (filter === "top") {
      // The 10 affiliates with the most referred revenue (only those who have converted someone).
      list = [...list].filter((a) => a.conversions > 0).sort((a, b) => b.revenuePaise - a.revenuePaise).slice(0, 10);
    } else if (filter !== "all") list = list.filter((a) => a.status === filter);
    const f = SORT_FIELD[sort.key];
    return [...list].sort((a, b) => (f(a) - f(b)) * sort.dir || a.ref_code.localeCompare(b.ref_code));
  }, [data, search, filter, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / size));
  const view = rows.slice((page - 1) * size, page * size);
  const tierRate = (a: AffiliateRow) => data?.tiers.find((t) => t.id === a.tierId)?.rate;

  const setStatus = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      await adminApi(`/api/v1/admin/affiliates/${confirm.row.id}/status`, { method: "POST", body: JSON.stringify({ status: confirm.to }) });
      toast.success(confirm.to === "suspended" ? "Affiliate suspended." : "Affiliate is active.");
      setConfirm(null);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't change the status.");
    } finally {
      setBusy(false);
    }
  };

  const SortHead = ({ k, children, right }: { k: SortKey; children: React.ReactNode; right?: boolean }) => (
    <th scope="col" aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={cn("px-3 py-2.5 font-medium", right && "text-right")}>
      <button type="button" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : -1 }))} className={cn("inline-flex items-center gap-1 hover:text-[#F3F6FA]", sort.key === k && "text-[#F3F6FA]")}>
        {children}
        {sort.key === k && (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </th>
  );

  const noAffiliates = data && data.affiliates.length === 0;

  return (
    <Panel title="All affiliates" subtitle="View and manage your affiliate partners.">
      {noAffiliates ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#54D045]/10 text-[#54D045]"><Link2 className="h-6 w-6" /></span>
          <p className="text-sm font-medium text-[#F3F6FA]">Add your first affiliate</p>
          <p className="max-w-sm text-xs text-[#94A3B8]">Creators can apply from the affiliate page, or you can add someone who already has an AutoClipr account.</p>
          {canManage && <button type="button" onClick={onAdd} className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52]"><Plus className="h-4 w-4" /> Add affiliate</button>}
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative lg:w-80">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email, or affiliate code..." aria-label="Search affiliates" className={cn(input, "w-full pl-9")} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap gap-1">
                {([["all", "All affiliates", counts.all], ["active", "Active", counts.active], ["pending", "Pending approval", counts.pending], ["suspended", "Suspended", counts.suspended], ["top", "Top performers", undefined]] as const).map(([k, l, n]) => (
                  <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
                    className={cn("h-8 rounded-full border px-3 text-xs", filter === k ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#F3F6FA]" : "border-[#253247] text-[#94A3B8] hover:text-[#F3F6FA]")}>
                    {l}{n != null && <span className="ml-1 tabular-nums text-[#64748B]">{n}</span>}
                  </button>
                ))}
              </div>
              <select aria-label="Sort affiliates" value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(":"); setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 }); }} className={cn(input, "h-8 text-xs")}>
                <option value="referrals:-1">Highest referrals</option>
                <option value="revenue:-1">Highest revenue</option>
                <option value="commission:-1">Highest commission</option>
                <option value="joined:-1">Recently joined</option>
                {!["referrals:-1", "revenue:-1", "commission:-1", "joined:-1"].includes(`${sort.key}:${sort.dir}`) && <option value={`${sort.key}:${sort.dir}`}>Custom sort</option>}
              </select>
            </div>
          </div>

          {loading || !data ? (
            <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : rows.length === 0 ? (
            <EmptyState icon={Search} title="No affiliates match" text="Try a different search or filter." />
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[1080px] text-sm">
                  <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                    <tr className="border-b border-[#253247]">
                      <th scope="col" className="px-3 py-2.5 font-medium">Affiliate</th>
                      <th scope="col" className="px-3 py-2.5 font-medium">Code</th>
                      <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                      <SortHead k="referrals" right>Referrals</SortHead>
                      <SortHead k="conversion" right>Conv.</SortHead>
                      <SortHead k="revenue" right>Revenue</SortHead>
                      <SortHead k="commission" right>Commission</SortHead>
                      <SortHead k="unpaid" right>Pending payout</SortHead>
                      <SortHead k="joined">Joined</SortHead>
                      <th scope="col" className="px-3 py-2.5 text-right font-medium"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.map((a) => (
                      <tr key={a.id} onClick={() => onOpen(a.id)} className="cursor-pointer border-b border-[#253247]/60 transition-colors hover:bg-[#162235]">
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <Initials name={a.full_name} email={a.email} url={a.avatar_url} />
                            <div className="min-w-0">
                              <p className="max-w-[200px] truncate font-medium text-[#F3F6FA]">{nameOf(a)}</p>
                              <p className="max-w-[200px] truncate text-xs text-[#64748B]">{a.email ?? "—"}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5"><span className="flex items-center gap-1 font-mono text-xs text-[#CBD5E1]">{a.ref_code}<CopyButton value={a.ref_code} label="Copy affiliate code" /></span></td>
                        <td className="px-3 py-2.5"><AffiliateStatusBadge status={a.status} /></td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#F3F6FA]" title={`${a.referrals} sign-ups, ${a.conversions} paid`}>{fmtNum(a.conversions)}<span className="text-[#64748B]"> / {fmtNum(a.referrals)}</span></td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{a.conversionPct == null ? "—" : `${a.conversionPct}%`}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{paiseToInr(a.revenuePaise)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#86EFAC]">{paiseToInr(a.commissionPaise)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#FBBF24]">{a.unpaidPaise ? paiseToInr(a.unpaidPaise) : <span className="text-[#64748B]">—</span>}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#94A3B8]">{fmtDate(a.applied_at)}</td>
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <RowActions a={a} canManage={canManage} menuOpen={menu === a.id} onMenu={(open) => setMenu(open ? a.id : null)}
                            onView={() => onOpen(a.id)} onEdit={(rate) => setEdit({ row: a, rate })} onStatus={(to) => setConfirm({ row: a, to })} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile cards */}
              <div className="space-y-2 md:hidden">
                {view.map((a) => (
                  <div key={a.id} role="button" tabIndex={0} onClick={() => onOpen(a.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(a.id)} className="rounded-xl border border-[#253247] bg-[#0D1726] p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Initials name={a.full_name} email={a.email} url={a.avatar_url} />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-[#F3F6FA]">{nameOf(a)}</p>
                          <p className="truncate font-mono text-[11px] text-[#64748B]">{a.ref_code}</p>
                        </div>
                      </div>
                      <AffiliateStatusBadge status={a.status} />
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                      <div><p className="text-[#64748B]">Referrals</p><p className="tabular-nums text-[#F3F6FA]">{a.conversions} / {a.referrals}</p></div>
                      <div><p className="text-[#64748B]">Revenue</p><p className="tabular-nums text-[#F3F6FA]">{paiseToInr(a.revenuePaise)}</p></div>
                      <div><p className="text-[#64748B]">Unpaid</p><p className="tabular-nums text-[#FBBF24]">{paiseToInr(a.unpaidPaise)}</p></div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-3 flex flex-col items-center justify-between gap-2 text-xs text-[#94A3B8] sm:flex-row">
                <div className="flex items-center gap-2">
                  <span>{fmtNum(rows.length)} affiliate{rows.length === 1 ? "" : "s"}</span>
                  <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))} className={cn(input, "h-8 text-xs")}>
                    {[10, 25, 50].map((n) => <option key={n} value={n}>{n} per page</option>)}
                  </select>
                </div>
                <Pager page={page} pages={pages} onPage={setPage} />
              </div>
            </>
          )}
        </>
      )}

      {edit && (
        <EditAffiliateDialog affiliate={edit.row} tierRate={tierRate(edit.row)} focusRate={edit.rate}
          onClose={() => setEdit(null)} onDone={() => { setEdit(null); onChanged(); }} />
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.to === "suspended" ? `Suspend ${nameOf(confirm.row)}?` : `${confirm.row.status === "pending" ? "Approve" : "Reactivate"} ${nameOf(confirm.row)}?`}
          body={confirm.to === "suspended" ? "Their referral link stops tracking new sign-ups and they can't request payouts. Commissions already earned are kept." : "Their referral link starts tracking sign-ups again and they can request payouts."}
          confirmLabel={confirm.to === "suspended" ? "Suspend" : confirm.row.status === "pending" ? "Approve" : "Reactivate"}
          danger={confirm.to === "suspended"} busy={busy} onConfirm={() => void setStatus()} onCancel={() => setConfirm(null)} />
      )}
    </Panel>
  );
}

function RowActions({ a, canManage, menuOpen, onMenu, onView, onEdit, onStatus }: {
  a: AffiliateRow; canManage: boolean; menuOpen: boolean; onMenu: (open: boolean) => void; onView: () => void; onEdit: (rate: boolean) => void; onStatus: (to: "active" | "suspended") => void;
}) {
  const icon = "inline-flex h-7 w-7 items-center justify-center rounded-md text-[#64748B] hover:bg-white/[0.06] hover:text-[#F3F6FA]";
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#CBD5E1] hover:bg-white/[0.05]";
  const copyLink = async () => {
    onMenu(false);
    try {
      await navigator.clipboard.writeText(referralLink(a.ref_code));
      toast.success("Referral link copied.");
    } catch {
      toast.error("Couldn't copy the link.");
    }
  };
  return (
    <div className="relative flex items-center justify-end gap-0.5">
      <button type="button" onClick={onView} aria-label="View details" title="View details" className={icon}><Eye className="h-4 w-4" /></button>
      {canManage && <button type="button" onClick={() => onEdit(false)} aria-label="Edit affiliate" title="Edit affiliate" className={icon}><Pencil className="h-4 w-4" /></button>}
      {canManage && a.status === "active" && <button type="button" onClick={() => onStatus("suspended")} aria-label="Suspend affiliate" title="Suspend affiliate" className={cn(icon, "hover:text-[#F87171]")}><ShieldOff className="h-4 w-4" /></button>}
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={menuOpen} onClick={(e) => { e.stopPropagation(); onMenu(!menuOpen); }} className={icon}><MoreHorizontal className="h-4 w-4" /></button>
      {menuOpen && (
        <div role="menu" onClick={(e) => e.stopPropagation()} className="absolute right-0 top-8 z-20 w-48 overflow-hidden rounded-lg border border-[#253247] bg-[#162235] py-1 shadow-xl">
          <button type="button" role="menuitem" onClick={() => void copyLink()} className={item}><Link2 className="h-3.5 w-3.5" /> Copy referral link</button>
          {canManage && <button type="button" role="menuitem" onClick={() => { onMenu(false); onEdit(true); }} className={item}><BadgePercent className="h-3.5 w-3.5" /> Change commission rate</button>}
          {canManage && a.status !== "active" && (
            <button type="button" role="menuitem" onClick={() => { onMenu(false); onStatus("active"); }} className={item}><UserPlus className="h-3.5 w-3.5" /> {a.status === "pending" ? "Approve" : "Reactivate"}</button>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Referrals ─────────────────────────────────────────────────────── */

function ReferralsTable({ data, loading, onOpen }: { data: Overview | null; loading: boolean; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim().toLowerCase());
  const [only, setOnly] = useState<"all" | "paid" | "signed">("all");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [search, only]);
  const rows = useMemo(() => (data?.recentReferrals ?? []).filter((r) =>
    (only === "all" || (only === "paid" ? !!r.converted_at : !r.converted_at)) &&
    (!search || [r.email, r.affiliate?.email, r.affiliate?.name, r.affiliate?.ref_code].some((v) => v?.toLowerCase().includes(search)))), [data, search, only]);
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const view = rows.slice((page - 1) * 25, page * 25);
  return (
    <Panel title="Referrals" subtitle="The latest 200 sign-ups through affiliate links.">
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by user or affiliate..." aria-label="Search referrals" className={cn(input, "w-full pl-9")} />
        </div>
        <div className="flex gap-1">
          {([["all", "All"], ["paid", "Paid"], ["signed", "Signed up only"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)} className={cn("h-8 rounded-full border px-3 text-xs", only === k ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#F3F6FA]" : "border-[#253247] text-[#94A3B8]")}>{l}</button>
          ))}
        </div>
      </div>
      {loading || !data ? <Skeleton className="h-64" /> : rows.length === 0 ? (
        <EmptyState icon={Users} title={data.recentReferrals.length ? "No referrals match" : "No referrals yet"}
          text={data.recentReferrals.length ? "Try a different search or filter." : "Your affiliate partners haven't referred anyone yet. Share your affiliate program to start growing."} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[#253247]">{["User", "Affiliate", "Plan", "Signed up", "Status", "Revenue", "Commission"].map((h) => <th key={h} scope="col" className={cn("px-3 py-2.5 font-medium", (h === "Revenue" || h === "Commission") && "text-right")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {view.map((r) => (
                  <tr key={r.id} className="border-b border-[#253247]/60 hover:bg-[#162235]">
                    <td className="max-w-[220px] truncate px-3 py-2.5 text-[#F3F6FA]">{r.email ?? "Deleted user"}</td>
                    <td className="px-3 py-2.5">
                      {r.affiliate ? <button type="button" onClick={() => onOpen(r.affiliate_id)} className="max-w-[200px] truncate text-left text-[#A5B4FC] hover:underline">{nameOf(r.affiliate)}</button> : <span className="text-[#64748B]">Removed</span>}
                    </td>
                    <td className="px-3 py-2.5 text-[#CBD5E1]">{r.plan ? PLAN_LABEL[r.plan] ?? r.plan : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#94A3B8]">{fmtDate(r.signed_up_at)}</td>
                    <td className="px-3 py-2.5 text-xs">{r.converted_at ? <span className="text-[#86EFAC]">Paid · {fmtDate(r.converted_at)}</span> : <span className="text-[#94A3B8]">Signed up</span>}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{paiseToInr(r.revenuePaise)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[#86EFAC]">{paiseToInr(r.commissionPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-[#94A3B8]"><span>{fmtNum(rows.length)} referrals</span><Pager page={page} pages={pages} onPage={setPage} /></div>
        </>
      )}
    </Panel>
  );
}

/* ── Payouts ───────────────────────────────────────────────────────── */

const PAYOUT_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "bg-[#F59E0B]/12 text-[#FBBF24]" },
  approved: { label: "Approved", cls: "bg-[#5865F2]/15 text-[#A5B4FC]" },
  processing: { label: "Processing", cls: "bg-[#60A5FA]/12 text-[#93C5FD]" },
  paid: { label: "Paid", cls: "bg-[#22C55E]/12 text-[#86EFAC]" },
  failed: { label: "Failed", cls: "bg-[#EF4444]/10 text-[#F87171]" },
  rejected: { label: "Rejected", cls: "bg-white/[0.06] text-[#94A3B8]" },
  cancelled: { label: "Cancelled", cls: "bg-white/[0.06] text-[#94A3B8]" },
};
const PayoutBadge = ({ status }: { status: string }) => {
  const s = PAYOUT_STATUS[status] ?? { label: status, cls: "bg-white/[0.06] text-[#94A3B8]" };
  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold", s.cls)}>{s.label}</span>;
};

type PayoutAction = "approve" | "processing" | "paid" | "reject" | "fail";
const ACTIONS: Record<PayoutAction, { label: string; from: string[]; danger?: boolean; needs?: "note" | "reference"; body: string }> = {
  approve: { label: "Approve payout", from: ["pending"], body: "Confirms the request is valid. No money moves yet: you'll send it yourself and then mark it paid." },
  processing: { label: "Mark processing", from: ["approved"], body: "Use this once you've started the transfer." },
  paid: { label: "Mark as paid", from: ["approved", "processing"], needs: "reference", body: "Only do this after the money has left your account. The reference is stored with the payout and in the audit log." },
  reject: { label: "Reject payout", from: ["pending", "approved"], danger: true, needs: "note", body: "The amount goes back to the affiliate's available balance. The reason is recorded in the audit log." },
  fail: { label: "Mark failed", from: ["processing"], danger: true, needs: "note", body: "Use this when the transfer bounced. The amount goes back to the affiliate's available balance." },
};

function PayoutsTable({ data, loading, canManage, onOpen, onChanged }: { data: Overview | null; loading: boolean; canManage: boolean; onOpen: (id: string) => void; onChanged: () => void }) {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<Payout | null>(null);
  useEffect(() => setPage(1), [status]);
  const all = data?.payouts ?? [];
  const rows = all.filter((p) => status === "all" || (status === "open" ? ["pending", "approved", "processing"].includes(p.status) : p.status === status));
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const list = rows.slice((page - 1) * 25, page * 25);
  return (
    <Panel title="Payouts" subtitle="Review payout requests. Every action is recorded in the admin audit log.">
      <div className="mb-3 flex flex-wrap gap-1">
        {[["open", "Needs action"], ["all", "All"], ["pending", "Pending"], ["approved", "Approved"], ["processing", "Processing"], ["paid", "Paid"], ["failed", "Failed"], ["rejected", "Rejected"]].map(([k, l]) => (
          <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}
            className={cn("h-8 rounded-full border px-3 text-xs", status === k ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#F3F6FA]" : "border-[#253247] text-[#94A3B8] hover:text-[#F3F6FA]")}>
            {l}<span className="ml-1 tabular-nums text-[#64748B]">{k === "all" ? all.length : k === "open" ? all.filter((p) => ["pending", "approved", "processing"].includes(p.status)).length : all.filter((p) => p.status === k).length}</span>
          </button>
        ))}
      </div>
      {loading || !data ? <Skeleton className="h-64" /> : rows.length === 0 ? (
        <EmptyState icon={Wallet} title={all.length ? "Nothing here" : "No payout requests yet"} text={all.length ? "No payouts with this status." : "Affiliates request payouts from their dashboard once they have at least ₹1,000 cleared."} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                <tr className="border-b border-[#253247]">{["Affiliate", "Amount", "Currency", "Status", "Method", "Requested", ""].map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2.5 font-medium", h === "Amount" && "text-right")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id} className="border-b border-[#253247]/60 hover:bg-[#162235]">
                    <td className="px-3 py-2.5">
                      {p.affiliate ? (
                        <button type="button" onClick={() => onOpen(p.affiliate_id)} className="flex items-center gap-2 text-left">
                          <Initials name={p.affiliate.name} email={p.affiliate.email} url={p.affiliate.avatar_url} size={28} />
                          <span className="min-w-0"><span className="block max-w-[180px] truncate text-[#F3F6FA] hover:underline">{nameOf(p.affiliate)}</span><span className="block font-mono text-[11px] text-[#64748B]">{p.affiliate.ref_code}</span></span>
                        </button>
                      ) : <span className="text-[#64748B]">Removed affiliate</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-[#F3F6FA]">{paiseToInr(p.amount_paise)}</td>
                    <td className="px-3 py-2.5 text-xs text-[#94A3B8]">{p.currency}</td>
                    <td className="px-3 py-2.5"><PayoutBadge status={p.status} /></td>
                    <td className="px-3 py-2.5 text-xs text-[#CBD5E1]">{METHOD_LABEL[p.payment_method] ?? p.payment_method}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#94A3B8]">{fmtDate(p.created_at)}</td>
                    <td className="px-3 py-2.5 text-right">
                      <button type="button" onClick={() => setView(p)} className="h-7 rounded-md border border-[#253247] px-2.5 text-xs text-[#CBD5E1] hover:bg-white/[0.04]">
                        {canManage && Object.values(ACTIONS).some((a) => a.from.includes(p.status)) ? "Review" : "Details"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-[#94A3B8]"><span>{fmtNum(rows.length)} payouts</span><Pager page={page} pages={pages} onPage={setPage} /></div>
        </>
      )}
      {view && <PayoutDialog payout={view} canManage={canManage} onClose={() => setView(null)} onDone={() => { setView(null); onChanged(); }} />}
    </Panel>
  );
}

function PayoutDialog({ payout, canManage, onClose, onDone }: { payout: Payout; canManage: boolean; onClose: () => void; onDone: () => void }) {
  const [action, setAction] = useState<PayoutAction | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const available = (Object.keys(ACTIONS) as PayoutAction[]).filter((k) => ACTIONS[k].from.includes(payout.status));
  const cfg = action ? ACTIONS[action] : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = async () => {
    if (!action || !cfg) return;
    setBusy(true);
    try {
      await adminApi(`/api/v1/admin/affiliates/payouts/${payout.id}/action`, {
        method: "POST",
        body: JSON.stringify({ action, ...(cfg.needs === "reference" ? { reference: text.trim() } : cfg.needs === "note" ? { note: text.trim() } : {}) }),
      });
      toast.success(`${cfg.label.replace(/ payout$/, "")}: done.`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the payout.");
    } finally {
      setBusy(false);
    }
  };

  const rows: [string, React.ReactNode][] = [
    ["Affiliate", payout.affiliate ? `${nameOf(payout.affiliate)} (${payout.affiliate.ref_code})` : "Removed affiliate"],
    ["Amount", `${paiseToInr(payout.amount_paise)} ${payout.currency}`],
    ["Status", <PayoutBadge key="s" status={payout.status} />],
    ["Method", METHOD_LABEL[payout.payment_method] ?? payout.payment_method],
    ["Pay to", payout.payment_details?.trim() || "Not provided"],
    ["Requested", fmtDateTime(payout.created_at)],
  ];
  if (payout.reviewed_at) rows.push(["Last reviewed", fmtDateTime(payout.reviewed_at)]);
  if (payout.paid_at) rows.push(["Paid", fmtDateTime(payout.paid_at)]);
  if (payout.reference) rows.push(["Reference", payout.reference]);
  if (payout.admin_note) rows.push(["Note", payout.admin_note]);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Payout details" onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-[#253247] bg-[#111B2B] p-5 shadow-2xl">
        <h3 className="text-base font-semibold text-[#F3F6FA]">Payout details</h3>
        <dl className="mt-4 space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4"><dt className="shrink-0 text-[#94A3B8]">{k}</dt><dd className="break-all text-right text-[#F3F6FA]">{v}</dd></div>
          ))}
        </dl>

        {canManage && cfg ? (
          <div className="mt-5 space-y-3 rounded-xl border border-[#253247] bg-[#0D1726] p-3">
            <p className="text-sm font-medium text-[#F3F6FA]">{cfg.label}?</p>
            <p className="text-xs text-[#94A3B8]">{cfg.body}</p>
            {cfg.needs && (
              <input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={cfg.needs === "reference" ? 120 : 500}
                placeholder={cfg.needs === "reference" ? "Payment reference (UTR / transaction ID)" : "Reason"} className={cn(input, "w-full")} />
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setAction(null); setText(""); }} disabled={busy} className="h-8 rounded-lg border border-[#253247] px-3 text-xs text-[#CBD5E1]">Back</button>
              <button type="button" onClick={() => void run()} disabled={busy || (!!cfg.needs && !text.trim())}
                className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50", cfg.danger ? "bg-[#EF4444] text-white" : "bg-[#54D045] text-[#080E1B]")}>
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Confirm
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onClose} className="h-9 rounded-lg border border-[#253247] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04]">Close</button>
            {canManage && available.map((k) => (
              <button key={k} type="button" onClick={() => setAction(k)}
                className={cn("h-9 rounded-lg px-3 text-sm font-semibold", ACTIONS[k].danger ? "border border-[#EF4444]/40 text-[#F87171] hover:bg-[#EF4444]/10" : "bg-[#54D045] text-[#080E1B] hover:bg-[#62dd52]")}>
                {ACTIONS[k].label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Commission rules ──────────────────────────────────────────────── */

function CommissionRules({ data, loading, canManage, onChanged }: { data: Overview | null; loading: boolean; canManage: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<Tier[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (loading || !data) return <div className="grid gap-3 md:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-44 rounded-xl" />)}</div>;
  const tiers = data.tiers;
  // The tier most affiliates are in gets the highlight.
  const busiest = tiers.reduce<string | null>((best, t) => (t.affiliates > (tiers.find((x) => x.id === best)?.affiliates ?? 0) ? t.id : best), null);

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await adminApi<{ affiliatesUpdated: number }>("/api/v1/admin/affiliates/tiers", { method: "PUT", body: JSON.stringify({ tiers: editing }) });
      toast.success(`Commission tiers saved.${r.affiliatesUpdated ? ` ${r.affiliatesUpdated} affiliate rate${r.affiliatesUpdated === 1 ? "" : "s"} updated.` : ""}`);
      setEditing(null);
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't save the tiers.");
    } finally {
      setBusy(false);
    }
  };
  const patch = (i: number, p: Partial<Tier>) => setEditing((list) => list && list.map((t, j) => (j === i ? { ...t, ...p } : t)));
  const num = (v: string) => (v === "" ? 0 : Math.max(0, Math.floor(Number(v))));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#F3F6FA]">Commission tiers</h2>
          <p className="text-xs text-[#94A3B8]">Affiliates move up a tier as their paid conversions grow. A custom rate on an affiliate overrides these.</p>
        </div>
        {canManage && !editing && (
          <button type="button" disabled={!data.tiersConfigurable} onClick={() => setEditing(tiers.map(({ affiliates: _a, ...t }) => t))} className={ghostBtn}
            title={data.tiersConfigurable ? undefined : "Run migration 045 first"}>
            <Settings2 className="h-4 w-4" /> Manage commission rules
          </button>
        )}
      </div>
      {!data.tiersConfigurable && (
        <p className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-3 text-xs text-[#FBBF24]">Showing the built-in tiers. Run migration 045_affiliate_admin.sql to make them editable.</p>
      )}

      {!editing ? (
        <div className="grid gap-3 md:grid-cols-3">
          {tiers.map((t, i) => {
            const next = tiers[i + 1];
            const highlight = t.id === busiest;
            return (
              <div key={t.id} className={cn(card, "relative p-5", highlight && "border-[#54D045]/60 shadow-[0_0_0_1px_rgba(84,208,69,0.15)]")}>
                {highlight && <span className="absolute right-4 top-4 rounded-full bg-[#54D045]/12 px-2 py-0.5 text-[10px] font-semibold text-[#86EFAC]">Most affiliates</span>}
                <p className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">{t.name}</p>
                <p className="mt-2 text-3xl font-semibold tabular-nums text-[#F3F6FA]">{t.rate}%</p>
                <p className="text-xs text-[#94A3B8]">commission</p>
                <div className="mt-4 space-y-1.5 text-xs">
                  <p className="flex justify-between"><span className="text-[#64748B]">Conversions</span><span className="text-[#CBD5E1]">{t.max_conversions == null ? `${t.min_conversions}+` : `${t.min_conversions}–${t.max_conversions}`}</span></p>
                  <p className="flex justify-between"><span className="text-[#64748B]">Affiliates in tier</span><span className="tabular-nums text-[#CBD5E1]">{t.affiliates}</span></p>
                </div>
                <div className="mt-4">
                  {next ? (
                    <>
                      <div className="mb-1 flex justify-between text-[11px] text-[#64748B]"><span>Share of affiliates</span><span>{data.affiliates.length ? Math.round((t.affiliates / data.affiliates.length) * 100) : 0}%</span></div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-[#1E2C42]"><div className="h-full rounded-full bg-[#54D045]" style={{ width: `${data.affiliates.length ? (t.affiliates / data.affiliates.length) * 100 : 0}%` }} /></div>
                      <p className="mt-2 text-[11px] text-[#64748B]">{next.min_conversions} conversions to reach {next.name} ({next.rate}%).</p>
                    </>
                  ) : <p className="text-[11px] text-[#64748B]">Top tier.</p>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={cn(card, "p-4")}>
          <div className="space-y-2">
            {editing.map((t, i) => {
              const last = i === editing.length - 1;
              return (
                <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_90px_90px_80px_36px]">
                  <label className="text-[11px] text-[#94A3B8]">Name<input value={t.name} onChange={(e) => patch(i, { name: e.target.value, id: t.id || e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32) })} className={cn(input, "mt-1 w-full")} /></label>
                  <label className="text-[11px] text-[#94A3B8]">ID<input value={t.id} onChange={(e) => patch(i, { id: e.target.value.toLowerCase() })} className={cn(input, "mt-1 w-full font-mono")} /></label>
                  <label className="text-[11px] text-[#94A3B8]">From<input type="number" min={0} value={t.min_conversions} onChange={(e) => patch(i, { min_conversions: num(e.target.value) })} className={cn(input, "mt-1 w-full")} disabled={i === 0} /></label>
                  <label className="text-[11px] text-[#94A3B8]">To<input type="number" min={0} value={last ? "" : t.max_conversions ?? ""} placeholder={last ? "No limit" : ""} disabled={last} onChange={(e) => patch(i, { max_conversions: e.target.value === "" ? null : num(e.target.value) })} className={cn(input, "mt-1 w-full")} /></label>
                  <label className="text-[11px] text-[#94A3B8]">Rate %<input type="number" min={1} max={90} value={t.rate} onChange={(e) => patch(i, { rate: num(e.target.value) })} className={cn(input, "mt-1 w-full")} /></label>
                  <button type="button" aria-label={`Remove ${t.name || "tier"}`} disabled={editing.length === 1}
                    onClick={() => setEditing((l) => l && l.filter((_, j) => j !== i).map((x, j, arr) => (j === arr.length - 1 ? { ...x, max_conversions: null } : x)))}
                    className="flex h-9 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#EF4444]/10 hover:text-[#F87171] disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
                </div>
              );
            })}
          </div>
          <button type="button" disabled={editing.length >= 10} onClick={() => setEditing((l) => {
            if (!l) return l;
            const prev = l[l.length - 1];
            const start = prev.min_conversions + 10;
            return [...l.slice(0, -1), { ...prev, max_conversions: start - 1 }, { id: "", name: "", min_conversions: start, max_conversions: null, rate: Math.min(90, prev.rate + 5) }];
          })} className="mt-3 inline-flex items-center gap-1 text-xs text-[#54D045] hover:underline disabled:opacity-40"><Plus className="h-3.5 w-3.5" /> Add tier</button>
          <p className="mt-3 text-[11px] text-[#64748B]">Tiers must start at 0 and follow on without gaps; the last one has no upper limit. Saving re-rates affiliates without a custom rate. Commissions already earned don&apos;t change.</p>
          {err && <p className="mt-2 text-xs text-[#F87171]">{err}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => { setEditing(null); setErr(null); }} disabled={busy} className="h-9 rounded-lg border border-[#253247] px-4 text-sm text-[#CBD5E1]">Cancel</button>
            <button type="button" onClick={() => void save()} disabled={busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] disabled:opacity-50">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save tiers
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
