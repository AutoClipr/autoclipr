"use client";

/** Users page. Same endpoint as the executive dashboard (GET /admin/stats), user-focused view. */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CreditCard, Download, Loader2, Mail, Percent, Phone, RefreshCw, Search, UserPlus, Users, Wifi } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { cn } from "@/lib/utils";
import { type Stats, PlanSplit, cleanName } from "./executive-dashboard";
import { Delta, EmptyState, KpiCard, Panel, SectionLabel, Skeleton, downloadCsv, fmtNum } from "./ui";

const RANGES = [7, 30, 90] as const;
const TIP = { background: "#1A2739", border: "1px solid #263449", borderRadius: 10, fontSize: 12, color: "#F8FAFC" };
const PAID = (tier: string) => !["free", "starter"].includes(tier);

const METHOD_LABEL: Record<string, string> = { google: "Google", email: "Email", phone: "Phone" };
const methodLabel = (m?: string | null) => (m ? METHOD_LABEL[m] ?? m.charAt(0).toUpperCase() + m.slice(1) : "Unknown");

function GoogleG({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.5 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z" />
    </svg>
  );
}

/** How the account was created; tooltip lists sign-in methods linked since. */
export function SignupMethod({ method, providers = [] }: { method?: string | null; providers?: string[] }) {
  const extra = providers.filter((p) => p !== method).map(methodLabel);
  const title = extra.length ? `Signed up with ${methodLabel(method)} · also linked: ${extra.join(", ")}` : `Signed up with ${methodLabel(method)}`;
  const icon = method === "google" ? <GoogleG className="h-3.5 w-3.5" /> : method === "email" ? <Mail className="h-3.5 w-3.5 text-[#38BDF8]" /> : method === "phone" ? <Phone className="h-3.5 w-3.5 text-[#F59E0B]" /> : null;
  return (
    <span title={title} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
      method ? "border-[#263449] bg-[#0F192A] text-[#CBD5E1]" : "border-transparent text-[#64748B]")}>
      {icon}
      {methodLabel(method)}
      {extra.length > 0 && <span className="text-[#64748B]">+{extra.length}</span>}
    </span>
  );
}

/** "IN" → 🇮🇳 India. Unknown until the user is next seen signed in. */
const flag = (cc: string) => String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
let regionNames: Intl.DisplayNames | null = null;
const countryName = (cc: string) => {
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(cc.toUpperCase()) ?? cc;
  } catch {
    return cc;
  }
};
export function CountryCell({ code }: { code?: string | null }) {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) {
    return <span className="text-xs text-[#64748B]" title="Recorded the next time they sign in">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-[#CBD5E1]" title={`${countryName(code)} (from IP when first seen)`}>
      <span className="text-base leading-none" aria-hidden>{flag(code)}</span>
      <span className="max-w-[9rem] truncate">{countryName(code)}</span>
    </span>
  );
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

export function UsersDashboard() {
  const router = useRouter();
  const params = useSearchParams();
  const days = RANGES.includes(Number(params.get("days")) as 7) ? Number(params.get("days")) : 30;
  const [data, setData] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Your session expired. Please sign in again.");
      const res = await apiFetch<Stats>(`/api/v1/admin/stats?days=${days}`, { token, skipGlobalLoader: true });
      if (!res.success || !res.data) throw new Error(res.error?.message ?? "Couldn't load users.");
      setData(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load users.");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const setDays = (d: number) => router.replace(d === 30 ? "/admin/users" : `/admin/users?days=${d}`, { scroll: false });

  return (
    <div className="mx-auto max-w-[1600px] space-y-8 pb-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Users</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Accounts, sign-ups and paid conversion · last {days} days vs the {days} before · UTC</p>
        </div>
        <div className="flex items-center gap-2">
          <div role="radiogroup" aria-label="Date range" className="flex rounded-lg border border-[#263449] bg-[#141F30] p-1">
            {RANGES.map((d) => (
              <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => setDays(d)}
                className={cn("h-8 rounded-md px-3 text-xs font-medium", days === d ? "bg-[#54D045] text-[#0B1120]" : "text-[#94A3B8] hover:text-[#F8FAFC]")}>
                {d}d
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} aria-label="Refresh" title="Refresh"
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#263449] bg-[#141F30] text-[#94A3B8] hover:text-[#F8FAFC]">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {error && !data ? (
        <div className="rounded-xl border border-[#263449] bg-[#141F30]">
          <EmptyState icon={AlertTriangle} title="Couldn't load users" text={error} />
          <div className="pb-8 text-center"><button type="button" onClick={() => void load()} className="text-sm font-medium text-[#8fe383] hover:underline">Try again</button></div>
        </div>
      ) : !data ? (
        <UsersSkeleton />
      ) : (
        <UsersBody data={data} />
      )}
    </div>
  );
}

export function UsersBody({ data }: { data: Stats }) {
  const u = data.users;
  const d = data.definitions;
  const t = data.trends.newUsers;
  const days = data.period.days;

  return (
    <div className="space-y-8">
      <section>
        <SectionLabel>Accounts</SectionLabel>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          <KpiCard icon={Users} label="Total users" value={fmtNum(u.total)} sub={`+${fmtNum(u.newToday)} today`} help="All accounts, any plan." />
          <KpiCard icon={UserPlus} label={`New sign-ups · ${days}d`} value={fmtNum(t.current)} help={d.newUsers} delta={t.changePct} series={t.series.map((x) => x.value)} accent="#38BDF8" />
          <KpiCard icon={CreditCard} label="Paid users" value={fmtNum(u.paid)} sub="Creator, Pro or Business" accent="#8B5CF6" help="Accounts on a paid plan right now." />
          <KpiCard icon={Users} label="Free users" value={fmtNum(u.free)} sub="Starter plan" accent="#94A3B8" help="Accounts on the free Starter plan." />
          <KpiCard icon={Percent} label="Paid conversion" value={`${u.conversionRate}%`} sub="paid ÷ all users" accent="#F59E0B" help="Share of all accounts that are on a paid plan." />
          <KpiCard icon={Wifi} label="Online now" value={fmtNum(u.online)} sub="last 5 minutes" accent="#54D045" help={d.onlineUsers} />
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel className="xl:col-span-2" title="Sign-ups by month" subtitle="New accounts per calendar month (UTC), last 6 months"
          action={<span className="text-right text-xs text-[#64748B]"><span className="block text-lg font-semibold tabular-nums text-[#F8FAFC]">{fmtNum(t.current)}</span><Delta pct={t.changePct} /> · last {days}d</span>}>
          <Growth rows={u.growth} />
        </Panel>
        <Panel title="Plan split" subtitle="Free vs paid, and active paid plans">
          <PlanSplit data={data} />
        </Panel>
      </div>

      <Panel title="All users" subtitle="Every account, newest first · 8 per page">
        <UserDirectory fallback={u.recent} />
      </Panel>
    </div>
  );
}

function Growth({ rows }: { rows: Stats["users"]["growth"] }) {
  const total = rows.reduce((a, r) => a + r.total, 0);
  if (!rows.length || !total) return <EmptyState icon={UserPlus} title="No sign-ups in the last 6 months" />;
  const best = rows.reduce((a, b) => (b.total > a.total ? b : a));
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const mom = prev?.total ? Math.round(((last.total - prev.total) / prev.total) * 1000) / 10 : null;
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-xs text-[#64748B]">
        <span>This month <span className="ml-1 font-semibold text-[#F8FAFC]">{fmtNum(last.total)}</span> <Delta pct={mom} label="MoM" /></span>
        <span>Best month <span className="ml-1 font-semibold text-[#F8FAFC]">{best.month} · {fmtNum(best.total)}</span></span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#38BDF8]" />Sign-ups</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#8B5CF6]" />Now paying</span>
        </span>
      </div>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 8, left: -12, bottom: 0 }} barGap={4}>
            <CartesianGrid stroke="#263449" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="month" tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} />
            <YAxis allowDecimals={false} tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={TIP} cursor={{ fill: "rgba(255,255,255,0.03)" }}
              formatter={(v, name) => [fmtNum(Number(v)), name === "total" ? "Sign-ups" : "Now paying"]} />
            <Bar dataKey="total" fill="#38BDF8" radius={[6, 6, 0, 0]} maxBarSize={36} />
            <Bar dataKey="paid" fill="#8B5CF6" radius={[6, 6, 0, 0]} maxBarSize={36} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

type UserRow = Stats["users"]["recent"][number];
type UserPage = { items: UserRow[]; total: number; page: number; pageSize: number; pages: number };
const PAGE_SIZE = 8;

/** All users, newest first: server-side pages of 8 and search across every account. */
function UserDirectory({ fallback }: { fallback: UserRow[] }) {
  const params = useSearchParams();
  const [page, setPage] = useState(1);
  // ?q= pre-fills the search (used by links from other admin pages).
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const [query, setQuery] = useState(() => (params.get("q") ?? "").trim());
  const [data, setData] = useState<UserPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Debounce typing, and go back to page 1 for a new search.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const token = await getAccessToken();
        if (!token) throw new Error("Your session expired. Please sign in again.");
        const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
        if (query) qs.set("q", query);
        const res = await apiFetch<UserPage>(`/api/v1/admin/users?${qs}`, { token, skipGlobalLoader: true });
        if (!res.success || !res.data) throw new Error(res.error?.message ?? "Couldn't load users.");
        if (!cancelled) setData(res.data);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load users.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [page, query]);

  // Before the first page arrives, show the newest accounts we already have.
  const items = data?.items ?? (query ? [] : fallback.slice(0, PAGE_SIZE));
  const total = data?.total ?? 0;
  const pages = data?.pages ?? 1;
  const from = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(page * PAGE_SIZE, total);

  return (
    <div>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex h-10 flex-1 items-center gap-2 rounded-lg border border-[#263449] bg-[#0F192A] px-3">
          <Search className="h-4 w-4 text-[#64748B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all users by name or email" aria-label="Search users"
            className="h-full flex-1 bg-transparent text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none" />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-[#64748B]" aria-label="Loading" />}
        </div>
        <button type="button" disabled={!items.length}
          onClick={() => downloadCsv(`autoclipr-users-page-${page}-${new Date().toISOString().slice(0, 10)}.csv`, [["Name", "Email", "Country", "Signed up with", "Also linked", "Plan", "Credits", "Joined (UTC)"], ...items.map((r) => [cleanName(r.full_name) ?? "", r.email, r.country ? countryName(r.country) : "", methodLabel(r.signup_method), (r.providers ?? []).filter((p) => p !== r.signup_method).map(methodLabel).join(" "), r.subscription_tier, r.credits, r.created_at])])}
          className="flex h-10 items-center justify-center gap-2 rounded-lg border border-[#263449] bg-[#141F30] px-3 text-xs font-medium text-[#F8FAFC] hover:border-[#35445a] disabled:opacity-50">
          <Download className="h-4 w-4" /> Export page
        </button>
      </div>

      {error && !items.length ? (
        <EmptyState icon={AlertTriangle} title="Couldn't load users" text={error} />
      ) : items.length === 0 ? (
        <EmptyState icon={Users} title={query ? `No users match “${query}”` : "No users yet"} />
      ) : (
        <div className={cn("-mx-5 overflow-x-auto transition-opacity", loading && data && "opacity-60")}>
          <table className="w-full min-w-[880px] text-sm">
            <thead>
              <tr className="border-b border-[#263449] text-left text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                <th className="px-5 pb-3">User</th><th className="pb-3 pr-4">Country</th><th className="pb-3 pr-4">Signed up with</th><th className="pb-3 pr-4">Plan</th><th className="pb-3 pr-4 text-right">Credits</th><th className="pb-3 pr-5 text-right">Joined</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => {
                const name = cleanName(r.full_name);
                return (
                  <tr key={r.id} className="border-b border-[#263449]/60 last:border-0 hover:bg-white/[0.02]">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#1A2739] text-[11px] font-semibold text-[#94A3B8]">
                          {(name || r.email).slice(0, 2).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <p className={cn("truncate", name ? "text-[#F8FAFC]" : "italic text-[#64748B]")}>{name ?? "No name"}</p>
                          <p className="truncate text-xs text-[#64748B]">{r.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 pr-4"><CountryCell code={r.country} /></td>
                    <td className="py-3 pr-4"><SignupMethod method={r.signup_method} providers={r.providers} /></td>
                    <td className="py-3 pr-4">
                      <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize",
                        PAID(r.subscription_tier) ? "bg-[#54D045]/10 text-[#8fe383]" : "bg-white/[0.06] text-[#94A3B8]")}>
                        {r.subscription_tier}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums text-[#CBD5E1]">{fmtNum(r.credits)}</td>
                    <td className="py-3 pr-5 text-right text-xs text-[#94A3B8]" title={new Date(r.created_at).toUTCString()}>{ago(r.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && total > 0 && (
        <div className="mt-4 flex flex-col items-center justify-between gap-3 border-t border-[#263449] pt-4 sm:flex-row">
          <p className="text-xs text-[#64748B]">
            <span className="tabular-nums text-[#CBD5E1]">{fmtNum(from)}–{fmtNum(to)}</span> of <span className="tabular-nums text-[#CBD5E1]">{fmtNum(total)}</span> users{query ? ` matching “${query}”` : ""}
          </p>
          <Pager page={page} pages={pages} disabled={loading} onPage={setPage} />
        </div>
      )}
    </div>
  );
}

/** Prev · 1 … 4 5 6 … 141 · Next */
export function Pager({ page, pages, disabled, onPage }: { page: number; pages: number; disabled?: boolean; onPage: (p: number) => void }) {
  const nums = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const list = [...nums].sort((a, b) => a - b);
  const btn = "flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-medium tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-40";
  return (
    <nav aria-label="Pagination" className="flex items-center gap-1">
      <button type="button" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}
        className={cn(btn, "border-[#263449] text-[#CBD5E1] hover:bg-white/[0.04]")} aria-label="Previous page">Prev</button>
      {list.map((n, i) => (
        <span key={n} className="flex items-center gap-1">
          {i > 0 && n - list[i - 1] > 1 && <span className="px-1 text-xs text-[#64748B]">…</span>}
          <button type="button" disabled={disabled} onClick={() => onPage(n)} aria-current={n === page ? "page" : undefined}
            className={cn(btn, n === page ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#8fe383]" : "border-[#263449] text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F8FAFC]")}>
            {fmtNum(n)}
          </button>
        </span>
      ))}
      <button type="button" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}
        className={cn(btn, "border-[#263449] text-[#CBD5E1] hover:bg-white/[0.04]")} aria-label="Next page">Next</button>
    </nav>
  );
}

function UsersSkeleton() {
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>
      <div className="grid gap-4 xl:grid-cols-3"><Skeleton className="h-96 xl:col-span-2" /><Skeleton className="h-96" /></div>
      <Skeleton className="h-80" />
    </div>
  );
}
