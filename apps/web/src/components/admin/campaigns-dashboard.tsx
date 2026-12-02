"use client";

/**
 * Admin → Email campaigns. KPIs and the chart come from
 * /admin/campaigns/overview; the table is server-paginated from
 * /admin/campaigns/search. Metrics the provider doesn't report show
 * "Not tracked", never an estimate.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, CalendarDays, Eye, Filter, Mail, MailCheck, MailOpen, MoreHorizontal, Plus, RefreshCw, Repeat, Search, Send, Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { adminApi } from "./coupon-ui";
import { Delta, EmptyState, InfoTip, Panel, Skeleton, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";
import { CampaignCalendar, type CalEvent } from "./campaign-calendar";
import { ACTION_ICON, ACTION_LABEL, ActionKind, CampaignDrawer, CampaignPreview, actionsFor, useCampaignActions } from "./campaign-drawer";
import { CampaignWizard } from "./campaign-wizard";
import { Campaign, CampaignListRow, CampaignStatusBadge, KIND_LABEL, fmtTime, fmtWhen, pct, tzShort, whenOf } from "./campaign-ui";

type Overview = {
  generatedAt: string;
  tracking: { delivery: boolean; opens: boolean; clicks: boolean; webhookConfigured: boolean };
  kpis: {
    campaigns: { value: number; total: number; changePct: number | null };
    sent: { value: number; changePct: number | null };
    deliveryRate: { value: number | null } | null;
    openRate: { value: number | null; changePts: number | null } | null;
    clickRate: { value: number | null };
  };
  series: { date: string; sent: number; delivered: number; opened: number; clicked: number }[];
  statusCounts: Record<string, number>;
  system: { senderEnabled: boolean; lastTick: { at: string; error: string | null } | null; dailyCap: number };
  automation: { name: string; enabled: boolean; schedule: string; nextRuns: string[]; featuredCoupon: { code: string; description: string } | null };
  calendar: CalEvent[];
};
type ListResult = { rows: CampaignListRow[]; total: number; page: number; size: number };

const card = "rounded-xl border border-[#263449] bg-[#121B2B]";
const input = "h-9 rounded-lg border border-[#263449] bg-[#0D1726] px-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";
const ghost = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263449] bg-[#121B2B] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50";
const TABS = [["all", "All"], ["scheduled", "Scheduled"], ["running", "Running"], ["completed", "Completed"], ["skipped", "Skipped"], ["failed", "Failed"], ["draft", "Drafts"], ["cancelled", "Cancelled"]] as const;

export function CampaignsDashboard() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const get = (k: string, d = "") => params.get(k) ?? d;

  // Filter and page state lives in the URL so it survives reloads and back/forward.
  const setParams = useCallback((patch: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    if (resetPage && !("page" in patch)) next.delete("page");
    router.replace(`${pathname}${next.toString() ? `?${next}` : ""}`, { scroll: false });
  }, [params, pathname, router]);

  const [range, setRange] = useState<{ key: "7" | "30" | "90" | "custom"; from: string; to: string }>({ key: "30", from: "", to: "" });
  const [overview, setOverview] = useState<Overview | null>(null);
  const [ovError, setOvError] = useState<string | null>(null);
  const [list, setList] = useState<ListResult | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [q, setQ] = useState(get("q"));
  const [showFilters, setShowFilters] = useState(false);
  const [drawer, setDrawer] = useState<string | null>(null);
  const [preview, setPreview] = useState<Campaign | null>(null);
  const [wizard, setWizard] = useState<{ campaign?: Campaign | null; date?: string | null } | null>(null);
  const [calendar, setCalendar] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const ovQuery = range.key === "custom" ? (range.from && range.to ? `from=${range.from}&to=${range.to}` : null) : `days=${range.key}`;
  const loadOverview = useCallback(async () => {
    if (!ovQuery) return;
    setOvError(null);
    try {
      setOverview(await adminApi<Overview>(`/api/v1/admin/campaigns/overview?${ovQuery}`));
    } catch (e) {
      setOvError(e instanceof Error ? e.message : "Couldn't load campaign analytics.");
    }
  }, [ovQuery]);
  useEffect(() => { void loadOverview(); }, [loadOverview]);

  const listQuery = useMemo(() => {
    const s = new URLSearchParams();
    for (const k of ["q", "status", "type", "coupon", "from", "to", "sort", "page", "size"]) { const v = params.get(k); if (v) s.set(k, v); }
    return s.toString();
  }, [params]);
  const loadList = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      setList(await adminApi<ListResult>(`/api/v1/admin/campaigns/search?${listQuery}`));
    } catch (e) {
      setListError(e instanceof Error ? e.message : "Couldn't load campaigns.");
    } finally {
      setLoadingList(false);
    }
  }, [listQuery]);
  useEffect(() => { void loadList(); }, [loadList]);

  // Debounced search into the URL.
  useEffect(() => {
    const t = setTimeout(() => { if (q.trim() !== get("q")) setParams({ q: q.trim() || null }); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const refreshAll = useCallback(() => { void loadOverview(); void loadList(); setRefreshKey((k) => k + 1); }, [loadOverview, loadList]);
  const { start, dialogs } = useCampaignActions({
    onChanged: refreshAll,
    onEdit: (c) => { setPreview(null); setWizard({ campaign: c }); },
    onPreview: (c) => setPreview(c),
  });
  const openDetailsCampaign = useCallback(async (id: string, then: (c: Campaign) => void) => {
    try {
      const d = await adminApi<{ campaign: Campaign }>(`/api/v1/admin/campaigns/${id}/details`);
      then(d.campaign);
    } catch {
      /* the drawer shows its own error */
    }
  }, []);
  const act = useCallback((k: ActionKind, c: Campaign) => {
    // Editing needs the full content, which list rows carry; details rows too.
    start(k, c);
  }, [start]);

  const previewNext = () => {
    const next = overview?.calendar.filter((e) => e.id && e.status === "scheduled" && e.at >= new Date().toISOString()).sort((a, b) => a.at.localeCompare(b.at))[0]
      ?? overview?.calendar.filter((e) => e.id && e.type !== "custom").sort((a, b) => b.at.localeCompare(a.at))[0];
    if (next?.id) void openDetailsCampaign(next.id, setPreview);
  };

  const status = (() => {
    if (!overview) return null;
    const s = overview.system;
    if (!s.senderEnabled) return { tone: "warn", text: "Sender is turned off on this server" };
    if (s.lastTick?.error) return { tone: "bad", text: `Sender error: ${s.lastTick.error}` };
    return { tone: "ok", text: "Campaign system operational" };
  })();

  const page = Number(get("page", "1"));
  const size = Number(get("size", "10"));
  const pages = list ? Math.max(1, Math.ceil(list.total / size)) : 1;
  const tab = get("status", "all");
  const counts = overview?.statusCounts ?? {};
  const allCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const filtersActive = ["type", "coupon", "from", "to"].filter((k) => params.get(k)).length;

  return (
    <div className="space-y-5 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Email Campaigns</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Create, schedule, and monitor email campaigns for your AutoClipr users.</p>
          {status && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[#263449] bg-[#121B2B] px-2.5 py-0.5 text-[11px] text-[#94A3B8]" title={overview?.system.lastTick ? `Sender last ran ${fmtWhen(overview.system.lastTick.at, { hour: "numeric", minute: "2-digit" })}` : "Sender hasn't run since this server started"}>
              <span className={cn("h-1.5 w-1.5 rounded-full", status.tone === "ok" ? "bg-[#22C55E]" : status.tone === "warn" ? "bg-[#F59E0B]" : "bg-[#EF4444]")} />
              {status.text}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setCalendar(true)} disabled={!overview} className={ghost}><CalendarDays className="h-4 w-4" /> Campaign Calendar</button>
          <button type="button" onClick={previewNext} disabled={!overview?.calendar.some((e) => e.id)} className={ghost}><Eye className="h-4 w-4" /> Preview Campaign</button>
          <button type="button" onClick={() => setWizard({})} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-3.5 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52]"><Plus className="h-4 w-4" /> Create Campaign</button>
        </div>
      </div>

      {ovError && <ErrorBar text={ovError} onRetry={() => void loadOverview()} />}

      {/* KPIs */}
      {!overview ? (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[112px] rounded-xl" />)}</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Kpi icon={Mail} accent="#A78BFA" label="Total campaigns" value={fmtNum(overview.kpis.campaigns.total)} help="All campaigns ever created, including automated weekend-offer waves. The change compares campaigns created in this period with the previous one.">
            <span>{overview.kpis.campaigns.value} in period</span>
            {overview.kpis.campaigns.changePct == null ? <span>· no comparison</span> : <Delta pct={overview.kpis.campaigns.changePct} />}
          </Kpi>
          <Kpi icon={Send} accent="#3B82F6" label="Emails sent" value={fmtNum(overview.kpis.sent.value)} help="Emails the provider accepted in the selected period.">
            {overview.kpis.sent.changePct == null ? <span>No comparison data</span> : <Delta pct={overview.kpis.sent.changePct} />}
          </Kpi>
          <Kpi icon={MailCheck} accent="#22C55E" label="Delivery rate" value={overview.kpis.deliveryRate?.value != null ? `${overview.kpis.deliveryRate.value}%` : overview.kpis.deliveryRate ? "—" : "Not tracked"}
            help={overview.tracking.delivery ? "Delivered ÷ sent, from the provider's delivery webhooks." : overview.tracking.webhookConfigured ? "The provider hasn't reported any deliveries yet." : "Set RESEND_WEBHOOK_SECRET and add the webhook in Resend to track deliveries."} muted={!overview.kpis.deliveryRate}>
            {overview.kpis.deliveryRate?.value != null
              ? <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1E2C42]"><div className="h-full rounded-full bg-[#22C55E]" style={{ width: `${overview.kpis.deliveryRate.value}%` }} /></div>
              : <span>Needs the provider&apos;s delivery webhook</span>}
          </Kpi>
          <Kpi icon={MailOpen} accent="#F59E0B" label="Open rate" value={overview.kpis.openRate?.value != null ? `${overview.kpis.openRate.value}%` : overview.kpis.openRate ? "—" : "Not tracked"}
            help="Unique opens ÷ delivered emails. Opens are reported by the provider and undercount readers who block images." muted={!overview.kpis.openRate}>
            {overview.kpis.openRate
              ? overview.kpis.openRate.changePts == null ? <span>No comparison data</span> : <span className={overview.kpis.openRate.changePts >= 0 ? "text-[#54D045]" : "text-[#F87171]"}>{overview.kpis.openRate.changePts >= 0 ? "▲" : "▼"} {Math.abs(overview.kpis.openRate.changePts)} pts vs prev.</span>
              : <span>Click rate: {overview.kpis.clickRate.value == null ? "—" : `${overview.kpis.clickRate.value}%`}</span>}
          </Kpi>
        </div>
      )}

      {/* Chart */}
      <PerformanceChart overview={overview} range={range} setRange={setRange} />

      {/* Automation */}
      {overview && (
        <div className={cn(card, "flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between")}>
          <div className="flex items-start gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#54D045]/12 text-[#54D045]"><Zap className="h-4 w-4" /></span>
            <div>
              <p className="text-sm font-medium text-[#F8FAFC]">{overview.automation.name} · <span className="font-normal text-[#94A3B8]">{overview.automation.schedule}</span></p>
              <p className="text-xs text-[#94A3B8]">
                {overview.automation.enabled ? `Next run ${fmtWhen(overview.automation.nextRuns[0], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} ${tzShort()}. ` : "Automatic runs are off (CAMPAIGN_SATURDAY_ENABLED). "}
                {overview.automation.featuredCoupon ? `Will advertise ${overview.automation.featuredCoupon.code} (${overview.automation.featuredCoupon.description}).` : <span className="text-[#FBBF24]">No active public coupon — runs will be skipped.</span>}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Management */}
      <Panel title="All Campaigns" subtitle="Manage scheduled, completed, and recurring email campaigns.">
        <div role="tablist" aria-label="Campaign status" className="-mx-1 mb-3 flex gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-[#263449] px-1">
          {TABS.map(([k, l]) => {
            const n = k === "all" ? allCount : counts[k] ?? 0;
            if (k !== "all" && !["scheduled", "running", "completed", "skipped", "failed"].includes(k) && !n) return null;
            return (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ status: k === "all" ? null : k })}
                className={cn("-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm", tab === k ? "border-[#54D045] text-[#F8FAFC]" : "border-transparent text-[#94A3B8] hover:text-[#F8FAFC]")}>
                {l}<span className="rounded-full bg-[#172235] px-1.5 text-[10px] tabular-nums text-[#94A3B8]">{n}</span>
              </button>
            );
          })}
        </div>

        <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div className="relative md:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search campaigns by name..." aria-label="Search campaigns" className={cn(input, "w-full pl-9")} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} className={cn(ghost, "h-8 text-xs lg:hidden")}><Filter className="h-3.5 w-3.5" /> Filters{filtersActive ? ` (${filtersActive})` : ""}</button>
            <div className={cn("flex-wrap items-center gap-2", showFilters ? "flex" : "hidden lg:flex")}>
              <select aria-label="Campaign type" value={get("type")} onChange={(e) => setParams({ type: e.target.value || null })} className={cn(input, "h-8 text-xs")}>
                <option value="">All types</option><option value="one_time">One-time</option><option value="recurring">Recurring</option><option value="automated">Automated</option>
              </select>
              <select aria-label="Coupon" value={get("coupon")} onChange={(e) => setParams({ coupon: e.target.value || null })} className={cn(input, "h-8 text-xs")}>
                <option value="">Any coupon</option><option value="with">With coupon</option><option value="without">Without coupon</option>
              </select>
              <input type="date" aria-label="Scheduled from" value={get("from")} onChange={(e) => setParams({ from: e.target.value || null })} className={cn(input, "h-8 text-xs [color-scheme:dark]")} />
              <input type="date" aria-label="Scheduled to" value={get("to")} onChange={(e) => setParams({ to: e.target.value || null })} className={cn(input, "h-8 text-xs [color-scheme:dark]")} />
              {filtersActive > 0 && <button type="button" onClick={() => setParams({ type: null, coupon: null, from: null, to: null })} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">Clear</button>}
            </div>
            <select aria-label="Sort" value={get("sort", "newest")} onChange={(e) => setParams({ sort: e.target.value === "newest" ? null : e.target.value })} className={cn(input, "h-8 text-xs")}>
              <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="volume">Highest delivery volume</option><option value="name">Campaign name</option>
            </select>
          </div>
        </div>

        {listError ? <ErrorBar text={listError} onRetry={() => void loadList()} /> : loadingList && !list ? (
          <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : !list || list.rows.length === 0 ? (
          allCount === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#54D045]/10 text-[#54D045]"><Mail className="h-6 w-6" /></span>
              <p className="text-sm font-medium text-[#F8FAFC]">No campaigns yet</p>
              <p className="max-w-sm text-xs text-[#94A3B8]">Create your first campaign, or wait for the automatic weekend offer.</p>
              <button type="button" onClick={() => setWizard({})} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A]"><Plus className="h-4 w-4" /> Create Campaign</button>
            </div>
          ) : <EmptyState icon={Search} title="No campaigns match" text="Try another search, tab or filter." />
        ) : (
          <div className={cn(loadingList && "opacity-60 transition-opacity")}>
            {/* Desktop */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[980px] text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-[#64748B]">
                  <tr className="border-b border-[#263449]">
                    {["Campaign", "Type", "Scheduled", "Recipients", "Delivered", "Engagement", "Status", ""].map((h, i) => (
                      <th key={i} scope="col" className={cn("px-3 py-2.5 font-medium", (h === "Recipients" || h === "Delivered") && "text-right")}>{h || <span className="sr-only">Actions</span>}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((c) => (
                    <tr key={c.id} onClick={() => setDrawer(c.id)} className="cursor-pointer border-b border-[#263449]/60 transition-colors hover:bg-[#172235]">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#3B82F6]/12 text-[#93C5FD]">{c.kind === "automated" ? <Zap className="h-4 w-4" /> : <Mail className="h-4 w-4" />}</span>
                          <div className="min-w-0">
                            <p className="max-w-[240px] truncate font-medium text-[#F8FAFC]">{c.name}</p>
                            <p className="max-w-[240px] truncate text-xs text-[#64748B]">{c.subject ?? c.audience_label}{c.coupon && ` · ${c.coupon}`}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5"><KindBadge kind={c.kind} /></td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                        <span className="text-[#F8FAFC]">{fmtWhen(whenOf(c))}</span>
                        <span className="block text-[#64748B]">{c.status === "draft" && !c.send_at ? "Not scheduled" : `${fmtTime(whenOf(c))} ${tzShort()}`}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[#CBD5E1]">{fmtNum(c.stats.recipients)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {overview?.tracking.delivery ? (
                          <><span className="text-[#F8FAFC]">{fmtNum(c.stats.delivered)}</span><span className="block text-xs text-[#64748B]">{pct(c.stats.delivered, c.stats.sent)}</span></>
                        ) : (
                          <><span className="text-[#F8FAFC]">{fmtNum(c.stats.sent)} sent</span><span className="block text-xs text-[#64748B]">delivery not tracked</span></>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span className="block text-[#CBD5E1]">Opens: {overview?.tracking.opens ? pct(c.stats.opened, c.stats.delivered || c.stats.sent) : <span className="text-[#64748B]">not tracked</span>}</span>
                        <span className="block text-[#CBD5E1]">Clicks: {pct(c.stats.clicked, c.stats.sent)}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <CampaignStatusBadge status={c.status} reason={c.skip_reason} />
                        {c.status === "skipped" && c.skip_reason && <p className="mt-1 max-w-[180px] truncate text-[11px] text-[#FBBF24]/80" title={c.skip_reason}>{c.skip_reason}</p>}
                      </td>
                      <td className="relative px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <button type="button" aria-label={`Actions for ${c.name}`} aria-haspopup="menu" aria-expanded={menu === c.id}
                          onClick={(e) => { e.stopPropagation(); setMenu(menu === c.id ? null : c.id); }}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#64748B] hover:bg-white/[0.06] hover:text-[#F8FAFC]"><MoreHorizontal className="h-4 w-4" /></button>
                        {menu === c.id && <ActionMenu c={c} onDetails={() => { setMenu(null); setDrawer(c.id); }} onAction={(k) => { setMenu(null); act(k, c); }} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile */}
            <div className="space-y-2 md:hidden">
              {list.rows.map((c) => (
                <div key={c.id} className="rounded-xl border border-[#263449] bg-[#0D1726] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={() => setDrawer(c.id)} className="min-w-0 text-left">
                      <p className="truncate text-sm font-medium text-[#F8FAFC]">{c.name}</p>
                      <p className="text-xs text-[#64748B]">{fmtWhen(whenOf(c), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {KIND_LABEL[c.kind]}</p>
                    </button>
                    <button type="button" aria-label={`Actions for ${c.name}`} onClick={(e) => { e.stopPropagation(); setMenu(`m-${c.id}`); }} className="rounded-md p-1 text-[#64748B]"><MoreHorizontal className="h-4 w-4" /></button>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <CampaignStatusBadge status={c.status} reason={c.skip_reason} />
                    <span className="text-xs tabular-nums text-[#94A3B8]">{fmtNum(c.stats.sent)} sent · {pct(c.stats.clicked, c.stats.sent)} clicks</span>
                  </div>
                  {c.status === "skipped" && c.skip_reason && <p className="mt-2 text-[11px] text-[#FBBF24]">{c.skip_reason}</p>}
                  {menu === `m-${c.id}` && (
                    <div className="fixed inset-0 z-50 flex items-end bg-black/50" onClick={() => setMenu(null)}>
                      <div role="menu" onClick={(e) => e.stopPropagation()} className="w-full rounded-t-2xl border-t border-[#263449] bg-[#121B2B] p-2 pb-6">
                        <p className="px-3 py-2 text-xs text-[#64748B]">{c.name}</p>
                        <MenuItems c={c} onDetails={() => { setMenu(null); setDrawer(c.id); }} onAction={(k) => { setMenu(null); act(k, c); }} />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-3 flex flex-col items-center justify-between gap-2 text-xs text-[#94A3B8] sm:flex-row">
              <div className="flex items-center gap-2">
                <span>{fmtNum(list.total)} campaign{list.total === 1 ? "" : "s"}</span>
                <select aria-label="Rows per page" value={size} onChange={(e) => setParams({ size: e.target.value === "10" ? null : e.target.value })} className={cn(input, "h-8 text-xs")}>
                  {[10, 25, 50].map((n) => <option key={n} value={n}>{n} per page</option>)}
                </select>
              </div>
              <Pager page={page} pages={pages} disabled={loadingList} onPage={(p) => setParams({ page: p === 1 ? null : String(p) }, false)} />
            </div>
          </div>
        )}
      </Panel>

      {drawer && <CampaignDrawer id={drawer} tracking={overview?.tracking ?? null} refreshKey={refreshKey} onClose={() => setDrawer(null)} onAction={act} />}
      {preview && <CampaignPreview campaign={preview} onClose={() => setPreview(null)} onAction={(k, c) => { if (k !== "edit") setPreview(null); act(k, c); }} />}
      {calendar && overview && (
        <CampaignCalendar events={overview.calendar} automation={overview.automation} onClose={() => setCalendar(false)}
          onOpen={(id) => { setCalendar(false); setDrawer(id); }} onCreate={(date) => { setCalendar(false); setWizard({ date }); }} />
      )}
      {wizard && <CampaignWizard campaign={wizard.campaign} date={wizard.date} onClose={() => setWizard(null)} onSaved={() => { setWizard(null); refreshAll(); }} />}
      {dialogs}
    </div>
  );
}

function Kpi({ icon: Icon, accent, label, value, help, muted, children }: { icon: React.ElementType; accent: string; label: string; value: string; help?: string; muted?: boolean; children?: React.ReactNode }) {
  return (
    <div className={cn(card, "p-4")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium text-[#94A3B8]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${accent}1f`, color: accent }}><Icon className="h-3.5 w-3.5" /></span>
          {label}
        </span>
        <InfoTip text={help} />
      </div>
      <p className={cn("mt-3 font-semibold tabular-nums tracking-tight", muted ? "text-lg text-[#64748B]" : "text-2xl text-[#F8FAFC]")}>{value}</p>
      <div className="mt-1 flex min-h-[16px] flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">{children}</div>
    </div>
  );
}

function KindBadge({ kind }: { kind: Campaign["kind"] }) {
  const Icon = kind === "automated" ? Zap : kind === "recurring" ? Repeat : Send;
  return <span className="inline-flex items-center gap-1 rounded-full border border-[#263449] px-2 py-0.5 text-[11px] text-[#94A3B8]"><Icon className="h-3 w-3" />{KIND_LABEL[kind]}</span>;
}

function MenuItems({ c, onDetails, onAction }: { c: Campaign; onDetails: () => void; onAction: (k: ActionKind) => void }) {
  const item = "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-[#CBD5E1] hover:bg-white/[0.05]";
  const ordered: ActionKind[] = (["preview", "edit", "duplicate", "send", "run", "retry", "cancel"] as ActionKind[]).filter((k) => actionsFor(c).includes(k));
  return (
    <>
      <button type="button" role="menuitem" onClick={onDetails} className={item}><Eye className="h-4 w-4" /> View details</button>
      {ordered.map((k) => {
        const Icon = ACTION_ICON[k];
        return <button key={k} type="button" role="menuitem" onClick={() => onAction(k)} className={cn(item, k === "cancel" && "text-[#F87171]")}><Icon className="h-4 w-4" /> {ACTION_LABEL[k]}</button>;
      })}
    </>
  );
}

function ActionMenu(props: { c: Campaign; onDetails: () => void; onAction: (k: ActionKind) => void }) {
  return (
    <div role="menu" onClick={(e) => e.stopPropagation()} className="absolute right-3 top-11 z-20 w-52 rounded-lg border border-[#263449] bg-[#172235] p-1 text-left shadow-xl">
      <MenuItems {...props} />
    </div>
  );
}

function ErrorBar({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 p-4 text-sm text-[#F87171]">
      <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {text}</span>
      <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 rounded-lg border border-[#EF4444]/40 px-3 py-1 text-xs hover:bg-[#EF4444]/10"><RefreshCw className="h-3 w-3" /> Retry</button>
    </div>
  );
}

function PerformanceChart({ overview, range, setRange }: {
  overview: Overview | null;
  range: { key: "7" | "30" | "90" | "custom"; from: string; to: string };
  setRange: (r: { key: "7" | "30" | "90" | "custom"; from: string; to: string }) => void;
}) {
  const data = useMemo(() => overview?.series.map((d) => ({
    label: new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }),
    sent: d.sent, delivered: d.delivered, opened: d.opened, clicked: d.clicked,
  })) ?? [], [overview]);
  const lines = overview ? [
    { key: "sent", name: "Emails sent", color: "#3B82F6", on: true },
    { key: "delivered", name: "Delivered", color: "#22C55E", on: overview.tracking.delivery },
    { key: "opened", name: "Opens", color: "#F59E0B", on: overview.tracking.opens },
    { key: "clicked", name: "Clicks", color: "#A78BFA", on: overview.tracking.clicks },
  ].filter((l) => l.on) : [];
  const empty = data.every((d) => !d.sent && !d.delivered && !d.opened && !d.clicked);
  return (
    <Panel title="Campaign Performance" subtitle="Monitor email delivery and engagement over time."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#263449] p-0.5" role="radiogroup" aria-label="Chart range">
            {([["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["custom", "Custom range"]] as const).map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={range.key === k} onClick={() => setRange({ ...range, key: k })}
                className={cn("h-7 rounded-md px-2.5 text-xs", range.key === k ? "bg-[#172235] text-[#F8FAFC]" : "text-[#94A3B8] hover:text-[#F8FAFC]")}>{l}</button>
            ))}
          </div>
          {range.key === "custom" && (
            <>
              <input type="date" aria-label="From" value={range.from} max={range.to || undefined} onChange={(e) => setRange({ ...range, from: e.target.value })} className={cn(input, "h-7 text-xs [color-scheme:dark]")} />
              <input type="date" aria-label="To" value={range.to} min={range.from || undefined} onChange={(e) => setRange({ ...range, to: e.target.value })} className={cn(input, "h-7 text-xs [color-scheme:dark]")} />
            </>
          )}
        </div>
      }>
      {!overview ? <Skeleton className="h-[240px]" /> : empty ? (
        <EmptyState icon={Send} title="No emails in this period" text="Sends, deliveries, opens and clicks appear here once a campaign goes out." />
      ) : (
        <div className="h-[240px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="#263449" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={{ fill: "#64748B", fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} width={44} />
              <Tooltip contentStyle={{ background: "#172235", border: "1px solid #263449", borderRadius: 8, fontSize: 12 }} labelStyle={{ color: "#F8FAFC" }} />
              <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11, color: "#94A3B8" }} />
              {lines.map((l) => <Line key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />)}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      {overview && (!overview.tracking.delivery || !overview.tracking.opens) && (
        <p className="mt-2 text-[11px] text-[#64748B]">
          {[!overview.tracking.delivery && "Deliveries", !overview.tracking.opens && "opens"].filter(Boolean).join(" and ")} aren&apos;t tracked yet, so they&apos;re not plotted.
          {!overview.tracking.webhookConfigured && " They need the Resend webhook (RESEND_WEBHOOK_SECRET)."}
        </p>
      )}
    </Panel>
  );
}
