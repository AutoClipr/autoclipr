"use client";

/**
 * Admin → coupon detail: status and actions, KPIs, redemption and revenue
 * charts, filterable redemption history with CSV export, and the activity
 * log (admin actions recorded since coupon logging started, plus the
 * creation, first-redemption and expiry dates the coupon itself carries).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Archive, ArrowLeft, Copy, Download, Loader2, Pause, Pencil, Play, RefreshCw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PlanMultiSelect } from "@/components/admin/plan-multi-select";
import { EmptyState, InfoTip, Panel, Skeleton, downloadCsv, fmtNum } from "./ui";
import { Pager } from "./users-dashboard";
import { cleanName } from "./executive-dashboard";
import {
  ConfirmDialog, CouponStatusBadge, PLAN_LABEL, TYPE_LABEL, adminApi, describeCoupon, fmtDate, fmtDateTime, paiseToInr, plansText,
  type Coupon, type DisplayStatus,
} from "./coupon-ui";

type Redemption = {
  id: string; userId: string | null; email: string | null; name: string | null; plan: string | null;
  originalPaise: number; discountPaise: number; finalPaise: number; currency: string; at: string;
};
type Activity = { action: string; actor_email: string | null; previous: unknown; next: unknown; created_at: string };
type Details = {
  coupon: Coupon & { display_status: DisplayStatus };
  totals: { redemptions: number; uniqueCustomers: number; discountPaise: number; revenuePaise: number };
  redemptions: Redemption[];
  activity: Activity[];
};

/** Kept for older imports. */
export type CouponDetailData = unknown;

const RANGES = [
  { v: 0, label: "All time" },
  { v: 7, label: "7D" },
  { v: 30, label: "30D" },
  { v: 90, label: "90D" },
];
const PAGE = 15;
const ACTION_LABEL: Record<string, string> = {
  "coupon.created": "Coupon created",
  "coupon.updated": "Settings changed",
  "coupon.status.active": "Activated",
  "coupon.status.paused": "Paused",
  "coupon.status.expired": "Expired",
  "coupon.status.draft": "Moved to draft",
  "coupon.deleted": "Deleted",
};

export function CouponDetail({ id }: { id: string; data?: unknown; token?: string }) {
  const router = useRouter();
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<null | "expire" | "delete">(null);
  const [range, setRange] = useState(0);
  const [planF, setPlanF] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await adminApi<Details>(`/api/v1/admin/coupons/${id}/details`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load this coupon.");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setPage(1), [range, planF, q]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      await load();
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(() => {
    if (!data) return [];
    const since = range ? Date.now() - range * 86400000 : 0;
    const needle = q.trim().toLowerCase();
    return data.redemptions.filter((r) =>
      new Date(r.at).getTime() >= since &&
      (!planF || r.plan === planF) &&
      (!needle || (r.email ?? "").toLowerCase().includes(needle) || (r.name ?? "").toLowerCase().includes(needle)));
  }, [data, range, planF, q]);

  const daily = useMemo(() => {
    const m = new Map<string, { day: string; redemptions: number; revenue: number; discount: number }>();
    for (const r of [...filtered].reverse()) {
      const day = r.at.slice(0, 10);
      const cur = m.get(day) ?? { day, redemptions: 0, revenue: 0, discount: 0 };
      cur.redemptions++;
      cur.revenue += r.finalPaise / 100;
      cur.discount += r.discountPaise / 100;
      m.set(day, cur);
    }
    return [...m.values()].map((d) => ({ ...d, label: new Date(d.day).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }) }));
  }, [filtered]);

  if (error && !data) {
    return (
      <Panel>
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <AlertTriangle className="h-6 w-6 text-[#F87171]" />
          <p className="text-sm text-[#F5F7FA]">Couldn&apos;t load this coupon</p>
          <p className="text-xs text-[#94A3B8]">{error}</p>
          <button type="button" onClick={() => void load()} className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA]"><RefreshCw className="h-3.5 w-3.5" /> Retry</button>
        </div>
      </Panel>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-20 rounded-xl" />
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  const c = data.coupon;
  const st = c.display_status;
  const terminal = c.status === "expired" || c.status === "exhausted";
  const t = data.totals;
  const fTotals = {
    redemptions: filtered.length,
    customers: new Set(filtered.map((r) => r.userId).filter(Boolean)).size,
    discount: filtered.reduce((s, r) => s + r.discountPaise, 0),
    revenue: filtered.reduce((s, r) => s + r.finalPaise, 0),
  };
  const shown = range || planF || q ? fTotals : { redemptions: t.redemptions, customers: t.uniqueCustomers, discount: t.discountPaise, revenue: t.revenuePaise };
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const plans = [...new Set(data.redemptions.map((r) => r.plan).filter(Boolean) as string[])];

  // Timeline: recorded admin actions plus dates the coupon itself carries.
  const events: { at: string; text: string; by?: string | null; tone: string }[] = [
    ...data.activity.map((a) => ({ at: a.created_at, text: ACTION_LABEL[a.action] ?? a.action.replace(/^coupon\./, ""), by: a.actor_email, tone: a.action.includes("paused") || a.action.includes("expired") ? "bg-[#F59E0B]" : "bg-[#5865F2]" })),
  ];
  if (!data.activity.some((a) => a.action === "coupon.created")) events.push({ at: c.created_at, text: "Coupon created", tone: "bg-[#54D045]" });
  const first = data.redemptions[data.redemptions.length - 1];
  if (first) events.push({ at: first.at, text: "First redemption", tone: "bg-[#54D045]" });
  if (c.starts_at) events.push({ at: c.starts_at, text: new Date(c.starts_at).getTime() > Date.now() ? "Scheduled to start" : "Start date", tone: "bg-[#5865F2]" });
  if (c.expires_at) events.push({ at: c.expires_at, text: new Date(c.expires_at).getTime() > Date.now() ? "Scheduled to expire" : "Expiry date", tone: "bg-[#EF4444]" });
  events.sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="space-y-6">
      <Link href="/admin/coupons" className="inline-flex items-center gap-1.5 text-sm text-[#94A3B8] hover:text-[#F5F7FA]"><ArrowLeft className="h-4 w-4" /> All coupons</Link>

      {/* Header */}
      <header className="flex flex-col gap-4 rounded-xl border border-[#263448] bg-[#111B2B] p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-mono text-2xl font-semibold tracking-wide text-[#F5F7FA]">{c.code}</h1>
            <button type="button" aria-label="Copy code" onClick={() => { void navigator.clipboard?.writeText(c.code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
              className="rounded-md p-1 text-[#64748B] hover:text-[#F5F7FA]">{copied ? <span className="text-[11px] text-[#8fe383]">Copied</span> : <Copy className="h-4 w-4" />}</button>
            <CouponStatusBadge status={st} />
          </div>
          <p className="mt-1 text-sm text-[#94A3B8]">
            {c.description || "No campaign name"} · {describeCoupon(c)} · {plansText(c.applicable_plans)} · {c.visibility === "private" ? "Private" : "Public"}
          </p>
          <p className="mt-0.5 text-xs text-[#64748B]">
            {c.starts_at ? `From ${fmtDateTime(c.starts_at)}` : "No start date"} · {c.expires_at ? `until ${fmtDateTime(c.expires_at)}` : "no expiry"} · {c.max_uses_per_user} use{c.max_uses_per_user === 1 ? "" : "s"} per customer
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!terminal && (
            <button type="button" onClick={() => setEditing((e) => !e)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA] hover:bg-white/[0.04]">
              {editing ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />} {editing ? "Close editor" : "Edit"}
            </button>
          )}
          {!terminal && (
            <button type="button" disabled={busy}
              onClick={() => void act(() => adminApi(`/api/v1/admin/coupons/${c.id}/status`, { method: "PATCH", body: JSON.stringify({ status: c.status === "active" ? "paused" : "active" }) }), c.status === "active" ? "Coupon paused." : "Coupon activated.")}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#F5F7FA] hover:bg-white/[0.04] disabled:opacity-40">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : c.status === "active" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {c.status === "active" ? "Pause" : "Activate"}
            </button>
          )}
          {!terminal && (
            <button type="button" disabled={busy} onClick={() => setConfirm("expire")} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 px-3 text-xs text-[#FBBF24] hover:bg-[#F59E0B]/10 disabled:opacity-40">
              <Archive className="h-3.5 w-3.5" /> Expire
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setConfirm("delete")} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#EF4444]/40 px-3 text-xs text-[#F87171] hover:bg-[#EF4444]/10 disabled:opacity-40">
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        </div>
      </header>

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-[#263448] bg-[#111B2B] px-4 py-2.5 text-sm text-[#CBD5E1]">
          {notice}<button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="h-4 w-4 text-[#94A3B8]" /></button>
        </div>
      )}

      {editing && <EditCouponForm coupon={c} onSaved={() => { setEditing(false); void act(async () => {}, "Changes saved."); }} />}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-[#263448] bg-[#111B2B] p-0.5" role="radiogroup" aria-label="Date range">
          {RANGES.map((r) => (
            <button key={r.v} type="button" role="radio" aria-checked={range === r.v} onClick={() => setRange(r.v)}
              className={cn("rounded-md px-2.5 py-1.5 text-xs font-medium", range === r.v ? "bg-[#54D045] text-[#080E1B]" : "text-[#94A3B8] hover:text-[#F5F7FA]")}>{r.label}</button>
          ))}
        </div>
        {plans.length > 0 && (
          <select value={planF} onChange={(e) => setPlanF(e.target.value)} aria-label="Plan" className="h-9 rounded-lg border border-[#263448] bg-[#111B2B] px-2.5 text-xs text-[#CBD5E1]">
            <option value="">All plans</option>
            {plans.map((p) => <option key={p} value={p}>{PLAN_LABEL[p] ?? p}</option>)}
          </select>
        )}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by customer" aria-label="Filter by customer"
          className="h-9 w-48 rounded-lg border border-[#263448] bg-[#111B2B] px-3 text-xs text-[#F5F7FA] outline-none placeholder:text-[#64748B] focus:border-[#54D045]/50" />
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi label="Total redemptions" value={fmtNum(shown.redemptions)} sub={c.max_uses ? `of ${fmtNum(c.max_uses)} allowed` : "No usage cap"} />
        <Kpi label="Unique customers" value={fmtNum(shown.customers)} />
        <Kpi label="Total discount given" value={paiseToInr(shown.discount)} />
        <Kpi label="Revenue generated" value={paiseToInr(shown.revenue)} help="What customers paid after the discount on checkouts that used this coupon." />
      </div>

      {/* Charts */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Redemption trend" subtitle="Redemptions per day">
          {daily.length ? <MiniBars data={daily} dataKey="redemptions" color="#54D045" fmt={(v) => `${v}`} /> : <EmptyState icon={Download} title="No redemptions in this view" />}
        </Panel>
        <Panel title="Revenue performance" subtitle="Paid after discount, per day (₹)">
          {daily.length ? <MiniBars data={daily} dataKey="revenue" color="#5865F2" fmt={(v) => `₹${Math.round(v).toLocaleString("en-IN")}`} /> : <EmptyState icon={Download} title="No revenue in this view" />}
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* History */}
        <section className="rounded-xl border border-[#263448] bg-[#111B2B]">
          <div className="flex items-center justify-between gap-2 border-b border-[#263448] p-4">
            <div>
              <h3 className="text-sm font-semibold text-[#F5F7FA]">Redemption history</h3>
              <p className="text-xs text-[#64748B]">{fmtNum(filtered.length)} redemption{filtered.length === 1 ? "" : "s"}</p>
            </div>
            <button type="button" disabled={!filtered.length}
              onClick={() => downloadCsv(`${c.code}-redemptions.csv`, [["Date", "Customer", "Email", "Plan", "Original (₹)", "Discount (₹)", "Final (₹)", "Currency", "Payment"],
                ...filtered.map((r) => [r.at, cleanName(r.name) ?? "", r.email ?? "", r.plan ?? "", r.originalPaise / 100, r.discountPaise / 100, r.finalPaise / 100, r.currency, "paid"])])}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#263448] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-40">
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
          </div>
          {filtered.length === 0 ? (
            <EmptyState icon={Download} title="No redemptions" text={data.redemptions.length ? "Nothing matches these filters." : "This coupon hasn't been used yet."} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="bg-[#0D1726] text-[#64748B]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Date</th><th className="py-2.5 pr-3 font-medium">Customer</th><th className="py-2.5 pr-3 font-medium">Plan</th>
                      <th className="py-2.5 pr-3 text-right font-medium">Original</th><th className="py-2.5 pr-3 text-right font-medium">Discount</th><th className="py-2.5 pr-3 text-right font-medium">Final</th>
                      <th className="px-4 py-2.5 font-medium"><span className="inline-flex items-center gap-1">Payment <InfoTip text="A redemption is only recorded after its payment is confirmed." /></span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1C2A3F] text-[#CBD5E1]">
                    {filtered.slice((page - 1) * PAGE, page * PAGE).map((r) => (
                      <tr key={r.id} className="hover:bg-[#172438]">
                        <td className="px-4 py-2.5 tabular-nums">{fmtDateTime(r.at)}</td>
                        <td className="py-2.5 pr-3"><p className="text-[#F5F7FA]">{cleanName(r.name) ?? (r.userId ? "No name" : "Deleted user")}</p><p className="text-[11px] text-[#64748B]">{r.email ?? "—"}</p></td>
                        <td className="py-2.5 pr-3">{r.plan ? PLAN_LABEL[r.plan] ?? r.plan : "—"}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{r.originalPaise ? paiseToInr(r.originalPaise) : "—"}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-[#FBBF24]">−{paiseToInr(r.discountPaise)}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-[#F5F7FA]">{r.finalPaise ? paiseToInr(r.finalPaise) : "—"}</td>
                        <td className="px-4 py-2.5"><span className="rounded-full bg-[#54D045]/12 px-2 py-0.5 text-[11px] font-semibold text-[#8fe383]">Paid</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pages > 1 && <div className="border-t border-[#263448] px-4 py-3"><Pager page={page} pages={pages} onPage={setPage} /></div>}
            </>
          )}
        </section>

        {/* Activity */}
        <Panel title="Activity" subtitle="Admin actions are recorded from now on">
          <ol className="space-y-3 border-l border-[#263448] pl-4">
            {events.map((e, i) => (
              <li key={i} className="relative text-xs">
                <span className={cn("absolute -left-[21px] top-1 h-2 w-2 rounded-full", e.tone)} />
                <p className="text-[#CBD5E1]">{e.text}</p>
                <p className="text-[#64748B]">{fmtDateTime(e.at)}{e.by ? ` · ${e.by}` : ""}</p>
              </li>
            ))}
          </ol>
        </Panel>
      </div>

      {confirm && (
        <ConfirmDialog
          title={confirm === "expire" ? `Expire ${c.code}?` : `Delete ${c.code}?`}
          body={confirm === "expire"
            ? "It stops working immediately and can't be reactivated. Its redemption history is kept."
            : c.used_count > 0
              ? `It has been redeemed ${c.used_count} times, so deleting is blocked to protect that history. Expire it instead.`
              : "This can't be undone."}
          confirmLabel={confirm === "expire" ? "Expire" : "Delete"}
          danger
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const which = confirm;
            setConfirm(null);
            if (which === "expire") void act(() => adminApi(`/api/v1/admin/coupons/${c.id}/status`, { method: "PATCH", body: JSON.stringify({ status: "expired" }) }), "Coupon expired.");
            else {
              setBusy(true);
              adminApi(`/api/v1/admin/coupons/${c.id}`, { method: "DELETE" })
                .then(() => { router.push("/admin/coupons"); router.refresh(); })
                .catch((e) => { setNotice(e instanceof Error ? e.message : "Couldn't delete."); setBusy(false); });
            }
          }}
        />
      )}
    </div>
  );
}

function Kpi({ label, value, sub, help }: { label: string; value: string; sub?: string; help?: string }) {
  return (
    <div className="rounded-xl border border-[#263448] bg-[#111B2B] p-4">
      <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-[#94A3B8]">{label}</span><InfoTip text={help} /></div>
      <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-[#F5F7FA]">{value}</p>
      {sub && <p className="mt-1 text-[11px] text-[#64748B]">{sub}</p>}
    </div>
  );
}

function MiniBars({ data, dataKey, color, fmt }: { data: Record<string, unknown>[]; dataKey: string; color: string; fmt: (v: number) => string }) {
  return (
    <div className="h-[200px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
          <CartesianGrid stroke="#1C2A3F" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={20} />
          <YAxis tick={{ fill: "#64748B", fontSize: 11 }} axisLine={false} tickLine={false} width={44} allowDecimals={false} />
          <Tooltip cursor={{ fill: "rgba(255,255,255,0.03)" }} contentStyle={{ background: "#172438", border: "1px solid #263448", borderRadius: 10, fontSize: 12 }} labelStyle={{ color: "#F5F7FA" }}
            formatter={(v) => [fmt(Number(v ?? 0)), ""]} />
          <Bar dataKey={dataKey} fill={color} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function EditCouponForm({ coupon, onSaved }: { coupon: Coupon; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const form = new FormData(e.currentTarget);
    const maxUses = String(form.get("max_uses") ?? "").trim();
    const expiresAt = String(form.get("expires_at") ?? "").trim();
    const startsAt = String(form.get("starts_at") ?? "").trim();
    // One value per ticked plan; none ticked means every plan.
    const plans = form.getAll("applicable_plans").map(String);

    try {
      await adminApi(`/api/v1/admin/coupons/${coupon.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          value: Number(form.get("value")),
          max_uses_per_user: Number(form.get("max_uses_per_user")),
          applicable_plans: plans,
          description: String(form.get("description") ?? ""),
          visibility: form.get("visibility") || coupon.visibility,
          ...(maxUses ? { max_uses: Number(maxUses) } : {}),
          ...(expiresAt ? { expires_at: new Date(expiresAt).toISOString() } : {}),
          ...(startsAt ? { starts_at: new Date(startsAt).toISOString() } : {}),
        }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the coupon.");
    } finally {
      setSaving(false);
    }
  }

  // datetime-local wants a local wall-clock string, not an instant.
  const toLocalInput = (iso: string | null) =>
    iso
      ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 16)
      : "";
  const expiresLocal = toLocalInput(coupon.expires_at);
  const startsLocal = toLocalInput(coupon.starts_at);

  const valueLabel =
    coupon.type === "percentage"
      ? "Percent off"
      : coupon.type === "free_trial"
        ? "Trial days"
        : "Bonus credits";

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-[#263448] bg-[#111B2B] p-5">
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      <p className="text-xs text-white/40">
        The code and type cannot be changed — the code is already in circulation and identifies
        this discount with the payment provider.
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={valueLabel} hint={coupon.type === "percentage" ? "1–100%" : undefined}>
          <input
            name="value"
            type="number"
            required
            defaultValue={coupon.value}
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>

        <Field label="Max uses" hint={`Cannot go below ${coupon.used_count} already redeemed`}>
          <input
            name="max_uses"
            type="number"
            min={coupon.used_count || 1}
            defaultValue={coupon.max_uses ?? ""}
            placeholder="Unlimited"
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white placeholder:text-white/25 focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>

        <Field label="Uses per user">
          <input
            name="max_uses_per_user"
            type="number"
            min={1}
            defaultValue={coupon.max_uses_per_user}
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>

        <Field label="Starts" hint="Blank to start immediately">
          <input
            name="starts_at"
            type="datetime-local"
            defaultValue={startsLocal}
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>

        <Field label="Expires" hint="Blank for no expiry">
          <input
            name="expires_at"
            type="datetime-local"
            defaultValue={expiresLocal}
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>

        <PlanMultiSelect defaultValue={coupon.applicable_plans} />

        <Field label="Visibility" hint="Private codes are never listed to users">
          <select
            name="visibility"
            defaultValue={coupon.visibility}
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white focus:border-[#54D045]/60 focus:outline-none"
          >
            <option value="public">Public</option>
            <option value="private">Private</option>
          </select>
        </Field>

        <Field label="Description">
          <input
            name="description"
            defaultValue={coupon.description ?? ""}
            placeholder="Autumn creator campaign"
            className="w-full rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2 text-sm text-white placeholder:text-white/25 focus:border-[#54D045]/60 focus:outline-none"
          />
        </Field>
      </div>

      {coupon.type === "percentage" && (
        <p className="text-xs text-white/40">
          Changing the value, expiry or usage cap updates the payment provider first. If it
          refuses, nothing changes here either.
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-[#54D045] px-5 py-2 text-sm font-semibold text-[#080E1B] transition-colors hover:bg-[#62dd52] disabled:opacity-50"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {saving ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-white/60">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-white/25">{hint}</span>}
    </label>
  );
}
