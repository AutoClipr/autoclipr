"use client";

/**
 * Account analytics for the Social Accounts page: summary cards, per-account
 * metrics and growth charts. Every number comes from the API
 * (/social-accounts/analytics); a metric a platform doesn't expose is shown
 * as unavailable, never as 0.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Info, PlugZap, RefreshCw, Users } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

export type MetricStatus = "ok" | "unavailable" | "permission" | "unsupported" | "syncing" | "reconnect";
export type Metric = { value: number | null; available: boolean; status?: MetricStatus; source: "account" | "autoclipr" | null; note?: string; growth?: number | null };
export type AccountAnalytics = {
  platform: string;
  accountId: string | null;
  accountName: string | null;
  username: string | null;
  accountType: string | null;
  connectionStatus: "connected" | "reconnect";
  health: "healthy" | "needs_reconnect" | "sync_failed" | "never_synced";
  healthMessage: string | null;
  analytics: {
    followers: Metric;
    publishedVideos: Metric;
    lifetimeViews: Metric;
    averageViews: Metric;
    accountPosts: number | null;
    publishedViaAutoclipr: number | null;
  };
  lastSyncedAt: string | null;
};
type Total = { value: number | null; accounts: number };
export type AnalyticsOverview = {
  summary: {
    totalFollowers: Total; totalPublished: Total; lifetimeViews: Total; connectedPlatforms: number; totalAccounts: number;
    healthy?: number; needsAttention?: number; lastSyncedAt?: string | null;
  };
  accounts: AccountAnalytics[];
};


export async function token() {
  const { data } = await createClient().auth.getSession();
  return data.session?.access_token ?? null;
}

export function useSocialAnalytics(enabled: boolean) {
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  /** Platforms currently refreshing; "all" for Refresh All. */
  const [syncing, setSyncing] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    const t = await token();
    if (!t) return setLoading(false);
    const res = await apiFetch<AnalyticsOverview>("/api/v1/social-accounts/analytics", { token: t, skipGlobalLoader: true });
    if (res.success && res.data) {
      setData(res.data);
      setError(null);
    } else setError(res.error?.message ?? "Couldn't load analytics.");
    setLoading(false);
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  const sync = useCallback(async (platform?: string): Promise<boolean> => {
    const key = platform ?? "all";
    setSyncing((s) => new Set(s).add(key));
    try {
      const t = await token();
      if (!t) return false;
      const path = platform ? `/api/v1/social-accounts/${platform}/analytics/sync` : "/api/v1/social-accounts/analytics/sync";
      const res = await apiFetch<AccountAnalytics | AnalyticsOverview>(path, { method: "POST", token: t, skipGlobalLoader: true });
      if (!res.success) {
        setError(res.error?.message ?? "Refresh failed. Try again in a minute.");
        return false;
      }
      // The per-platform call returns just that account; reload for fresh totals.
      if (platform) await load();
      else if (res.data) setData(res.data as AnalyticsOverview);
      setError(null);
      return true;
    } finally {
      setSyncing((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
    }
  }, [load]);

  return { data, loading, error, syncing, sync, reload: load };
}

// ── formatting ───────────────────────────────────────────────

export function compact(n: number) {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function timeAgo(iso: string | null) {
  if (!iso) return "Never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

// ── summary ──────────────────────────────────────────────────

export function AnalyticsSummary({
  data,
  loading,
  syncing,
  error,
  onRefreshAll,
}: {
  data: AnalyticsOverview | null;
  loading: boolean;
  syncing: Set<string>;
  error: string | null;
  onRefreshAll: () => void;
}) {
  const s = data?.summary;
  const cards = [
    { label: "Total followers", icon: Users, total: s?.totalFollowers },
  ];
  const refreshingAll = syncing.has("all");

  return (
    <section className="relative mt-10" aria-label="Analytics summary">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#F8FAFC]">Account performance</h2>
        <button
          type="button"
          onClick={onRefreshAll}
          disabled={refreshingAll || !data?.accounts.length}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#253244] bg-[#0B1220] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] transition-colors hover:border-[#54D045]/40 hover:text-[#F8FAFC] disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshingAll && "animate-spin")} />
          {refreshingAll ? "Refreshing…" : "Refresh all"}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {cards.map(({ label, icon: Icon, total }) => (
          <div key={label} className="rounded-[18px] border border-[#253244] bg-[#101824] p-4">
            <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
              <Icon className="h-3.5 w-3.5 text-[#54D045]" /> {label}
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#F8FAFC]">
              {loading ? <span className="inline-block h-7 w-16 animate-pulse rounded bg-[#0B1220]" /> : total?.value != null ? compact(total.value) : "–"}
            </div>
            <p className="mt-1 text-[11px] text-[#94A3B8]/80">
              {!loading && total && s ? `From ${total.accounts} of ${s.totalAccounts} account${s.totalAccounts === 1 ? "" : "s"}` : " "}
            </p>
          </div>
        ))}
        <div className="rounded-[18px] border border-[#253244] bg-[#101824] p-4">
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <PlugZap className="h-3.5 w-3.5 text-[#54D045]" /> Connected platforms
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-[#F8FAFC]">
            {loading ? <span className="inline-block h-7 w-10 animate-pulse rounded bg-[#0B1220]" /> : (s?.connectedPlatforms ?? 0)}
          </div>
          <p className="mt-1 text-[11px] text-[#94A3B8]/80">With analytics</p>
        </div>
      </div>
      <p className="mt-2 flex items-start gap-1.5 text-[11px] text-[#94A3B8]/80">
        <Info className="mt-0.5 h-3 w-3 shrink-0" />
        Totals only include data each platform makes available.
      </p>
      {error && (
        <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-rose-300">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
    </section>
  );
}

// ── growth charts ────────────────────────────────────────────

export type Point = { date: string; followers: number | null; views: number | null; published: number | null };
export type History = { range: string; available: boolean; series: Record<string, Point[]> };
const RANGES = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "all", label: "All time" },
] as const;
const METRICS = [
  { id: "followers", label: "Followers" },
  { id: "views", label: "Views" },
  { id: "published", label: "Published" },
] as const;
export const COLORS: Record<string, string> = { youtube: "#FF4D4D", instagram: "#E1306C", facebook: "#4C8DFF" };
const NAMES: Record<string, string> = { youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" };

export function AnalyticsTrends({ version }: { version: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30d");
  const [metric, setMetric] = useState<(typeof METRICS)[number]["id"]>("followers");
  /** Platforms switched off via the legend. */
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (p: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  const [history, setHistory] = useState<History | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const t = await token();
      if (!t) return;
      const res = await apiFetch<History>(`/api/v1/social-accounts/analytics/history?range=${range}`, { token: t, skipGlobalLoader: true });
      if (!cancelled && res.success && res.data) setHistory(res.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [range, version]);

  const { rows, platforms } = useMemo(() => {
    const series = history?.series ?? {};
    const ps = Object.keys(series).filter((p) => series[p].some((pt) => pt[metric] != null));
    const byDate = new Map<string, Record<string, number | string | null>>();
    for (const p of ps) for (const pt of series[p]) {
      const row = byDate.get(pt.date) ?? { date: pt.date };
      row[p] = pt[metric];
      byDate.set(pt.date, row);
    }
    return { rows: [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date))), platforms: ps };
  }, [history, metric]);

  // Only real history: hide the section until there are at least two days of snapshots.
  if (!history?.available) return null;

  return (
    <section className="relative mt-8 rounded-[20px] border border-[#253244] bg-[#101824] p-5" aria-label="Growth over time">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[#F8FAFC]">Growth over time</h2>
        <div className="flex flex-wrap gap-2">
          <Segmented options={METRICS} value={metric} onChange={setMetric} />
          <Segmented options={RANGES} value={range} onChange={setRange} />
        </div>
      </div>
      {rows.length < 2 ? (
        <p className="mt-6 text-center text-xs text-[#94A3B8]">Not enough data in this period yet.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <div className="h-64 min-w-[480px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#253244" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="date" tick={{ fill: "#94A3B8", fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} stroke="#253244" />
                <YAxis tick={{ fill: "#94A3B8", fontSize: 11 }} tickFormatter={(v: number) => compact(v)} stroke="#253244" width={48} />
                <Tooltip
                  cursor={{ fill: "rgba(148,163,184,0.08)" }}
                  contentStyle={{ background: "#0B1220", border: "1px solid #253244", borderRadius: 12, fontSize: 12 }}
                  formatter={(v) => (typeof v === "number" ? v.toLocaleString() : String(v ?? "–"))}
                />
                {platforms.map((p) => (
                  <Bar key={p} hide={hidden.has(p)} dataKey={p} name={NAMES[p] ?? p} fill={COLORS[p] ?? "#54D045"} radius={[4, 4, 0, 0]} maxBarSize={28} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      {rows.length >= 2 && (
        <div className="mt-3 flex flex-wrap justify-center gap-2" role="group" aria-label="Show or hide platforms">
          {platforms.map((p) => {
            const off = hidden.has(p);
            return (
              <button
                key={p}
                type="button"
                onClick={() => toggle(p)}
                aria-pressed={!off}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#54D045]",
                  off ? "border-[#253244] text-[#94A3B8]/60 line-through" : "border-[#253244] bg-[#0B1220] text-[#F8FAFC] hover:border-[#35445a]",
                )}
              >
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: COLORS[p] ?? "#54D045", opacity: off ? 0.3 : 1 }} />
                {NAMES[p] ?? p}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-full border border-[#253244] bg-[#0B1220] p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          className={cn(
            "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
            value === o.id ? "bg-[#54D045] text-[#070B12]" : "text-[#94A3B8] hover:text-[#F8FAFC]",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 90 days of daily snapshots per platform, for the per-card mini charts. */
export function useAnalyticsHistory(enabled: boolean, version: string) {
  const [history, setHistory] = useState<History | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      const t = await token();
      if (!t) return;
      const res = await apiFetch<History>("/api/v1/social-accounts/analytics/history?range=90d", { token: t, skipGlobalLoader: true });
      if (!cancelled && res.success && res.data) setHistory(res.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, version]);
  return history;
}
