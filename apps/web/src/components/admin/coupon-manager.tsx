"use client";

/**
 * Admin → Coupons list: KPIs, redemption analytics and the coupon table with
 * search, filters, sorting, bulk pause and export. All numbers come from
 * /admin/coupons/overview (real redemptions only).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, Check, ChevronDown, ChevronUp, Download, Loader2, MoreHorizontal, Pause, Play, Plus, RefreshCw, Search, Ticket, Trash2, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Delta, EmptyState, InfoTip, Panel, Skeleton, downloadCsv, fmtInr, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";
import {
  ConfirmDialog, CouponStatusBadge, PLAN_LABEL, TYPE_LABEL, adminApi, describeCoupon, displayStatus, fmtDate, plansText, statusLabel,
  type Coupon, type DisplayStatus,
} from "./coupon-ui";

export type { Coupon } from "./coupon-ui";

type Overview = {
  rangeDays: number;
  definitions: Record<string, string>;
  kpis: {
    activeCoupons: number;
    redemptions: { value: number; changePct: number | null };
    discountRupees: { value: number; changePct: number | null };
    conversionPct: { value: number | null; changePts: number | null };
  };
  series: { date: string; redemptions: number; discountRupees: number }[];
  ranking: { id: string; code: string; campaign: string | null; redemptions: number; discountRupees: number; revenueRupees: number }[];
  plans: { plan: string; count: number }[];
  perCoupon: Record<string, number>;
};

const RANGES = [7, 30, 90, 365];
const PAGE_SIZE = 15;
type Sort = "created_desc" | "created_asc" | "redemptions_desc" | "redemptions_asc" | "discount_desc" | "discount_asc";

/** Comparable discount size: % for percentage coupons; others sort after. */
const discountRank = (c: Coupon) => (c.type === "percentage" ? c.value : -1);

export function CouponManager({ initialCoupons }: { initialCoupons?: Coupon[]; token?: string }) {
  const router = useRouter();
  const [coupons, setCoupons] = useState<Coupon[] | null>(initialCoupons ?? null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [range, setRange] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | DisplayStatus>("");
  const [plan, setPlan] = useState("");
  const [campaign, setCampaign] = useState("");
  const [expiry, setExpiry] = useState<"" | "7d" | "30d" | "none" | "past">("");
  const [sort, setSort] = useState<Sort>("created_desc");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | { title: string; body: string; label: string; danger?: boolean; run: () => Promise<void> }>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, ov] = await Promise.all([adminApi<Coupon[]>("/api/v1/admin/coupons"), adminApi<Overview>(`/api/v1/admin/coupons/overview?range=${range}`)]);
      setCoupons(list);
      setOverview(ov);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load coupons.");
    } finally {
      setLoading(false);
    }
  }, [range]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setPage(1), [q, status, plan, campaign, expiry, sort]);

  const now = Date.now();
  const campaigns = useMemo(() => [...new Set((coupons ?? []).map((c) => c.description?.trim()).filter(Boolean) as string[])].sort(), [coupons]);

  const rows = useMemo(() => {
    let list = (coupons ?? []).map((c) => ({ c, st: displayStatus(c, now) }));
    const needle = q.trim().toLowerCase();
    if (needle) list = list.filter(({ c }) => c.code.toLowerCase().includes(needle) || (c.description ?? "").toLowerCase().includes(needle));
    if (status) list = list.filter(({ st }) => st === status);
    if (plan) list = list.filter(({ c }) => (plan === "all" ? c.applicable_plans.length === 0 : c.applicable_plans.length === 0 || c.applicable_plans.includes(plan)));
    if (campaign) list = list.filter(({ c }) => (c.description ?? "").trim() === campaign);
    if (expiry) {
      list = list.filter(({ c }) => {
        const t = c.expires_at ? new Date(c.expires_at).getTime() : null;
        if (expiry === "none") return t == null;
        if (expiry === "past") return t != null && t <= now;
        const days = expiry === "7d" ? 7 : 30;
        return t != null && t > now && t <= now + days * 86400000;
      });
    }
    const [key, dir] = sort.split("_") as ["created" | "redemptions" | "discount", "asc" | "desc"];
    const val = ({ c }: { c: Coupon }) => (key === "created" ? new Date(c.created_at).getTime() : key === "redemptions" ? c.used_count : discountRank(c));
    list.sort((a, b) => (dir === "asc" ? val(a) - val(b) : val(b) - val(a)));
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coupons, q, status, plan, campaign, expiry, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const allOnPage = pageRows.length > 0 && pageRows.every(({ c }) => selected.has(c.id));
  const filtered = !!(q || status || plan || campaign || expiry);

  async function setCouponStatus(ids: string[], next: "active" | "paused" | "expired") {
    setBusy(ids.length > 1 ? "bulk" : ids[0]);
    setNotice(null);
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await adminApi(`/api/v1/admin/coupons/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: next }) });
      } catch (e) {
        failed.push(`${coupons?.find((c) => c.id === id)?.code ?? id}: ${e instanceof Error ? e.message : "failed"}`);
      }
    }
    setBusy(null);
    setSelected(new Set());
    setNotice(failed.length ? `Some coupons weren't updated — ${failed.join("; ")}` : `${ids.length} coupon${ids.length === 1 ? "" : "s"} ${next === "paused" ? "paused" : next === "active" ? "activated" : "expired"}.`);
    await load();
    router.refresh();
  }

  async function remove(c: Coupon) {
    setBusy(c.id);
    try {
      await adminApi(`/api/v1/admin/coupons/${c.id}`, { method: "DELETE" });
      setNotice(`${c.code} deleted.`);
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't delete the coupon.");
    } finally {
      setBusy(null);
    }
  }

  function exportCsv(list: Coupon[]) {
    downloadCsv(`coupons-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Code", "Campaign", "Type", "Value", "Status", "Plans", "Used", "Max uses", "Per user", "Starts", "Expires", "Visibility", "Created"],
      ...list.map((c) => [c.code, c.description ?? "", TYPE_LABEL[c.type], c.value, statusLabel(displayStatus(c)), plansText(c.applicable_plans), c.used_count, c.max_uses ?? "unlimited", c.max_uses_per_user, c.starts_at ?? "", c.expires_at ?? "", c.visibility, c.created_at]),
    ]);
  }

  const selectedCoupons = (coupons ?? []).filter((c) => selected.has(c.id));
  const pausable = selectedCoupons.filter((c) => c.status === "active");
  const sortBy = (key: "redemptions" | "discount" | "created") => setSort((s) => (s === `${key}_desc` ? (`${key}_asc` as Sort) : (`${key}_desc` as Sort)));
  const SortIcon = ({ k }: { k: string }) => (sort === `${k}_asc` ? <ChevronUp className="h-3 w-3" /> : sort === `${k}_desc` ? <ChevronDown className="h-3 w-3" /> : null);

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F5F7FA]">Coupons</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Manage discount codes, campaigns, and promotional offers.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#263448] bg-[#111B2B] p-0.5" role="radiogroup" aria-label="Analytics range">
            {RANGES.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}
                className={cn("rounded-md px-2.5 py-1.5 text-xs font-medium", range === r ? "bg-[#54D045] text-[#080E1B]" : "text-[#94A3B8] hover:text-[#F5F7FA]")}>
                {r === 365 ? "12M" : `${r}D`}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => exportCsv(rows.map((r) => r.c))} disabled={!rows.length}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263448] bg-[#111B2B] px-3 text-xs font-medium text-[#CBD5E1] hover:bg-[#172438] disabled:opacity-40">
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
          <Link href="/admin/coupons/new" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-3.5 text-xs font-semibold text-[#080E1B] hover:bg-[#62dd52]">
            <Plus className="h-3.5 w-3.5" /> Create coupon
          </Link>
        </div>
      </header>

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-[#263448] bg-[#111B2B] px-4 py-2.5 text-sm text-[#CBD5E1]">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="h-4 w-4 text-[#94A3B8]" /></button>
        </div>
      )}

      {error && !coupons ? (
        <Panel>
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <AlertTriangle className="h-6 w-6 text-[#F87171]" />
            <p className="text-sm text-[#F5F7FA]">Couldn&apos;t load coupons</p>
            <p className="text-xs text-[#94A3B8]">{error}</p>
            <button type="button" onClick={() => void load()} className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA]">
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        </Panel>
      ) : (
        <>
          {/* KPIs */}
          {!overview ? (
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px] rounded-xl" />)}</div>
          ) : (
            <div className={cn("grid grid-cols-2 gap-3 xl:grid-cols-4", loading && "opacity-60")}>
              <Kpi label="Active coupons" value={fmtNum(overview.kpis.activeCoupons)} help={overview.definitions.activeCoupons}>
                <span>{fmtNum((coupons ?? []).length)} total</span>
              </Kpi>
              <Kpi label="Total redemptions" value={fmtNum(overview.kpis.redemptions.value)} help={overview.definitions.redemptions}>
                <Delta pct={overview.kpis.redemptions.changePct} />
              </Kpi>
              <Kpi label="Total discount given" value={fmtInr(overview.kpis.discountRupees.value)} help={overview.definitions.discountGiven}>
                <Delta pct={overview.kpis.discountRupees.changePct} goodWhenUp={false} />
              </Kpi>
              <Kpi label="Coupon conversion rate" value={overview.kpis.conversionPct.value == null ? "—" : `${overview.kpis.conversionPct.value}%`}
                help={overview.kpis.conversionPct.value == null ? `${overview.definitions.conversion} Not available: no paid checkouts in this period.` : overview.definitions.conversion}>
                {overview.kpis.conversionPct.changePts == null ? <span>— vs prev.</span> : <span className="tabular-nums">{overview.kpis.conversionPct.changePts > 0 ? "+" : ""}{overview.kpis.conversionPct.changePts} pts vs prev.</span>}
              </Kpi>
            </div>
          )}

          {/* Analytics */}
          {overview && <Analytics overview={overview} />}

          {/* Table */}
          <section className="rounded-xl border border-[#263448] bg-[#111B2B]">
            <div className="flex flex-col gap-3 border-b border-[#263448] p-4">
              {selected.size > 0 ? (
                <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Bulk actions">
                  <span className="text-xs font-semibold text-[#8fe383]">{selected.size} selected</span>
                  <button type="button" disabled={!pausable.length || busy === "bulk"}
                    onClick={() => setConfirm({ title: `Pause ${pausable.length} coupon${pausable.length === 1 ? "" : "s"}?`, body: "Redemptions stop immediately. You can reactivate them later.", label: "Pause", run: () => setCouponStatus(pausable.map((c) => c.id), "paused") })}
                    title={pausable.length ? undefined : "Only active coupons can be paused"}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA] hover:bg-white/[0.04] disabled:opacity-40">
                    {busy === "bulk" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pause className="h-3.5 w-3.5" />} Pause{pausable.length ? ` (${pausable.length})` : ""}
                  </button>
                  <button type="button" onClick={() => exportCsv(selectedCoupons)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA] hover:bg-white/[0.04]">
                    <Download className="h-3.5 w-3.5" /> Export
                  </button>
                  <button type="button" onClick={() => setSelected(new Set())} className="inline-flex h-8 items-center gap-1 px-2 text-xs text-[#94A3B8] hover:text-[#F5F7FA]">
                    <X className="h-3.5 w-3.5" /> Clear
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search code or campaign" aria-label="Search coupons"
                      className="h-9 w-full rounded-lg border border-[#263448] bg-[#0D1726] pl-8 pr-3 text-xs text-[#F5F7FA] outline-none placeholder:text-[#64748B] focus:border-[#54D045]/50" />
                  </label>
                  <Select value={status} onChange={(v) => setStatus(v as DisplayStatus | "")} label="All statuses"
                    options={[["active", "Active"], ["scheduled", "Scheduled"], ["draft", "Draft"], ["paused", "Paused"], ["expired", "Expired"], ["exhausted", "Used up"]]} />
                  <Select value={plan} onChange={setPlan} label="All plans" options={[["creator", "Creator"], ["pro", "Pro"], ["business", "Business"], ["all", "Valid on all plans"]]} />
                  {campaigns.length > 0 && <Select value={campaign} onChange={setCampaign} label="All campaigns" options={campaigns.map((c) => [c, c])} />}
                  <Select value={expiry} onChange={(v) => setExpiry(v as typeof expiry)} label="Any expiry"
                    options={[["7d", "Expires in 7 days"], ["30d", "Expires in 30 days"], ["none", "No expiry"], ["past", "Already expired"]]} />
                  {filtered && (
                    <button type="button" onClick={() => { setQ(""); setStatus(""); setPlan(""); setCampaign(""); setExpiry(""); }} className="text-xs text-[#94A3B8] hover:text-[#F5F7FA]">
                      Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {!coupons ? (
              <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
            ) : rows.length === 0 ? (
              filtered ? (
                <EmptyState icon={Search} title="No coupons match these filters" text="Try clearing a filter." />
              ) : (
                <div className="flex flex-col items-center gap-3 py-12 text-center">
                  <Ticket className="h-8 w-8 text-[#64748B]" />
                  <p className="text-sm font-medium text-[#F5F7FA]">No coupons yet</p>
                  <p className="text-xs text-[#94A3B8]">Create one to run a campaign or give a partner a code.</p>
                  <Link href="/admin/coupons/new" className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-3.5 text-xs font-semibold text-[#080E1B]"><Plus className="h-3.5 w-3.5" /> Create coupon</Link>
                </div>
              )
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0D1726] text-[#64748B]">
                      <tr>
                        <th className="w-10 px-4 py-2.5">
                          <input type="checkbox" aria-label="Select all on this page" checked={allOnPage} className="accent-[#54D045]"
                            onChange={() => setSelected((s) => { const n = new Set(s); pageRows.forEach(({ c }) => (allOnPage ? n.delete(c.id) : n.add(c.id))); return n; })} />
                        </th>
                        <th className="py-2.5 pr-3 font-medium">Coupon</th>
                        <th className="py-2.5 pr-3 font-medium"><button type="button" onClick={() => sortBy("discount")} className="inline-flex items-center gap-1 hover:text-[#F5F7FA]">Discount <SortIcon k="discount" /></button></th>
                        <th className="py-2.5 pr-3 font-medium">Plans</th>
                        <th className="py-2.5 pr-3 font-medium"><button type="button" onClick={() => sortBy("redemptions")} className="inline-flex items-center gap-1 hover:text-[#F5F7FA]">Redemptions <SortIcon k="redemptions" /></button></th>
                        <th className="py-2.5 pr-3 font-medium">Window</th>
                        <th className="py-2.5 pr-3 font-medium">Status</th>
                        <th className="py-2.5 pr-3 font-medium"><button type="button" onClick={() => sortBy("created")} className="inline-flex items-center gap-1 hover:text-[#F5F7FA]">Created <SortIcon k="created" /></button></th>
                        <th className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1C2A3F]">
                      {pageRows.map(({ c, st }) => (
                        <tr key={c.id} className={cn("text-[#CBD5E1] transition-colors hover:bg-[#172438]", selected.has(c.id) && "bg-[#54D045]/[0.04]")}>
                          <td className="px-4 py-3">
                            <input type="checkbox" aria-label={`Select ${c.code}`} checked={selected.has(c.id)} className="accent-[#54D045]"
                              onChange={() => setSelected((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })} />
                          </td>
                          <td className="py-3 pr-3">
                            <Link href={`/admin/coupons/${c.id}`} className="rounded-md bg-[#172438] px-2 py-1 font-mono text-[12px] font-semibold text-[#F5F7FA] hover:text-[#8fe383]">{c.code}</Link>
                            <p className="mt-1 truncate text-[11px] text-[#64748B]">{c.description || (c.visibility === "private" ? "Private code" : "—")}</p>
                          </td>
                          <td className="py-3 pr-3"><span className="font-medium text-[#F5F7FA]">{describeCoupon(c)}</span><p className="text-[11px] text-[#64748B]">{TYPE_LABEL[c.type]}</p></td>
                          <td className="py-3 pr-3">{plansText(c.applicable_plans)}</td>
                          <td className="py-3 pr-3"><Progress used={c.used_count} max={c.max_uses} /></td>
                          <td className="py-3 pr-3 tabular-nums">
                            <p>{c.starts_at ? fmtDate(c.starts_at) : "Immediately"}</p>
                            <p className="text-[11px] text-[#64748B]">→ {c.expires_at ? fmtDate(c.expires_at) : "No expiry"}</p>
                          </td>
                          <td className="py-3 pr-3"><CouponStatusBadge status={st} /></td>
                          <td className="py-3 pr-3 tabular-nums text-[#94A3B8]">{fmtDate(c.created_at)}</td>
                          <td className="px-4 py-3 text-right"><RowMenu c={c} busy={busy === c.id} onStatus={(s) => s === "expired"
                            ? setConfirm({ title: `Expire ${c.code}?`, body: "It stops working immediately and can't be reactivated. Its redemption history is kept.", label: "Expire", danger: true, run: () => setCouponStatus([c.id], "expired") })
                            : void setCouponStatus([c.id], s)}
                            onDelete={() => setConfirm({ title: `Delete ${c.code}?`, body: c.used_count ? `It has been redeemed ${c.used_count} times, so the server will refuse; expire it instead to keep its history.` : "This can't be undone.", label: "Delete", danger: true, run: () => remove(c) })} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="divide-y divide-[#1C2A3F] md:hidden">
                  {pageRows.map(({ c, st }) => (
                    <li key={c.id} className="flex items-start gap-3 p-4">
                      <input type="checkbox" aria-label={`Select ${c.code}`} checked={selected.has(c.id)} className="mt-1 accent-[#54D045]"
                        onChange={() => setSelected((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })} />
                      <Link href={`/admin/coupons/${c.id}`} className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-sm font-semibold text-[#F5F7FA]">{c.code}</span>
                          <CouponStatusBadge status={st} />
                        </div>
                        <p className="mt-1 text-xs text-[#94A3B8]">{describeCoupon(c)} · {plansText(c.applicable_plans)}</p>
                        <div className="mt-2"><Progress used={c.used_count} max={c.max_uses} /></div>
                      </Link>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center justify-between gap-2 border-t border-[#263448] px-4 py-3 text-xs text-[#64748B]">
                  <span>{fmtNum(rows.length)} coupon{rows.length === 1 ? "" : "s"}</span>
                  {pages > 1 && <Pager page={page} pages={pages} onPage={setPage} />}
                </div>
              </>
            )}
          </section>
        </>
      )}

      {confirm && (
        <ConfirmDialog title={confirm.title} body={confirm.body} confirmLabel={confirm.label} danger={confirm.danger} busy={!!busy}
          onCancel={() => setConfirm(null)} onConfirm={async () => { const run = confirm.run; setConfirm(null); await run(); }} />
      )}
    </div>
  );
}

function Kpi({ label, value, help, children }: { label: string; value: string; help?: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[#263448] bg-[#111B2B] p-4">
      <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-[#94A3B8]">{label}</span><InfoTip text={help} /></div>
      <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-[#F5F7FA]">{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
    </div>
  );
}

function Progress({ used, max }: { used: number; max: number | null }) {
  const pct = max ? Math.min(100, (used / max) * 100) : null;
  return (
    <div className="w-28">
      <p className="tabular-nums text-[#F5F7FA]">{fmtNum(used)} <span className="text-[#64748B]">/ {max ? fmtNum(max) : "∞"}</span></p>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#0D1726]">
        {pct != null ? <div className={cn("h-full rounded-full", pct >= 90 ? "bg-[#F59E0B]" : "bg-[#54D045]")} style={{ width: `${pct}%` }} /> : <div className="h-full w-full bg-[#263448]/40" />}
      </div>
    </div>
  );
}

function Select({ value, onChange, label, options }: { value: string; onChange: (v: string) => void; label: string; options: [string, string][] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}
      className="h-9 max-w-[180px] rounded-lg border border-[#263448] bg-[#0D1726] px-2.5 text-xs text-[#CBD5E1] outline-none focus:border-[#54D045]/50">
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

function RowMenu({ c, busy, onStatus, onDelete }: { c: Coupon; busy: boolean; onStatus: (s: "active" | "paused" | "expired") => void; onDelete: () => void }) {
  const terminal = c.status === "expired" || c.status === "exhausted";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${c.code}`} disabled={busy}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F5F7FA] disabled:opacity-40">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem asChild><Link href={`/admin/coupons/${c.id}`}>View details</Link></DropdownMenuItem>
        {!terminal && c.status !== "active" && <DropdownMenuItem onSelect={() => onStatus("active")}><Play className="mr-2 h-4 w-4" /> Activate</DropdownMenuItem>}
        {c.status === "active" && <DropdownMenuItem onSelect={() => onStatus("paused")}><Pause className="mr-2 h-4 w-4" /> Pause</DropdownMenuItem>}
        {!terminal && <DropdownMenuItem onSelect={() => onStatus("expired")}><Check className="mr-2 h-4 w-4" /> Expire</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onDelete} className="text-[#F87171] focus:text-[#F87171]"><Trash2 className="mr-2 h-4 w-4" /> Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Analytics({ overview }: { overview: Overview }) {
  const chart = overview.series.map((d) => ({ ...d, label: new Date(d.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }) }));
  const totalPlans = overview.plans.reduce((s, p) => s + p.count, 0);
  const empty = overview.kpis.redemptions.value === 0;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <Panel title="Redemption trend" subtitle={`Daily redemptions, last ${overview.rangeDays === 365 ? "12 months" : `${overview.rangeDays} days`}`}>
        {empty ? (
          <EmptyState icon={Ticket} title="No redemptions in this period" />
        ) : (
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                <defs>
                  <linearGradient id="cpnArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#54D045" stopOpacity={0.3} /><stop offset="1" stopColor="#54D045" stopOpacity={0} /></linearGradient>
                </defs>
                <CartesianGrid stroke="#1C2A3F" vertical={false} />
                <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis allowDecimals={false} tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} width={36} />
                <Tooltip contentStyle={{ background: "#172438", border: "1px solid #263448", borderRadius: 10, fontSize: 12 }} labelStyle={{ color: "#F5F7FA" }}
                  formatter={(v, n, p) => (n === "redemptions" ? [`${v} (₹${Number(p?.payload?.discountRupees ?? 0).toLocaleString("en-IN")} off)`, "Redemptions"] : [String(v), String(n)])} />
                <Area dataKey="redemptions" stroke="#54D045" strokeWidth={2} fill="url(#cpnArea)" isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>
      <div className="grid gap-4">
        <Panel title="Top coupons" subtitle="By redemptions in the period">
          {overview.ranking.length ? (
            <ol className="space-y-2.5">
              {overview.ranking.map((r, i) => (
                <li key={r.id} className="flex items-center gap-2 text-xs">
                  <span className="w-4 text-[#64748B]">{i + 1}</span>
                  <Link href={`/admin/coupons/${r.id}`} className="min-w-0 flex-1 truncate font-mono font-semibold text-[#F5F7FA] hover:text-[#8fe383]">{r.code}</Link>
                  <span className="tabular-nums text-[#F5F7FA]">{fmtNum(r.redemptions)}</span>
                  <span className="w-16 text-right tabular-nums text-[#64748B]">{fmtInr(r.revenueRupees)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-xs text-[#64748B]">No redemptions yet.</p>}
        </Panel>
        <Panel title="Plan distribution" subtitle="Redemptions by plan">
          {totalPlans ? (
            <ul className="space-y-2">
              {overview.plans.map((p) => (
                <li key={p.plan} className="text-xs">
                  <div className="flex justify-between"><span className="text-[#CBD5E1]">{PLAN_LABEL[p.plan] ?? p.plan}</span><span className="tabular-nums text-[#94A3B8]">{p.count} · {Math.round((p.count / totalPlans) * 100)}%</span></div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#0D1726]"><div className="h-full rounded-full bg-[#5865F2]" style={{ width: `${(p.count / totalPlans) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-[#64748B]">No redemptions yet.</p>}
        </Panel>
      </div>
    </div>
  );
}
