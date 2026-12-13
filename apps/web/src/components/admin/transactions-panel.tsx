"use client";

/**
 * Revenue page transactions: server-side pages of 5 with search. Clicking a
 * row opens the payer's details with their full transaction history.
 */

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Download, Loader2, Receipt, Search, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { cn } from "@/lib/utils";
import { cleanName } from "./executive-dashboard";
import { toast } from "sonner";
import { adminApi } from "./coupon-ui";
import { can, useAdminMe } from "./admin-context";
import { CountryCell, Pager, SignupMethod } from "./users-dashboard";
import { EmptyState, downloadCsv, fmtInr, fmtNum } from "./ui";

type Tx = {
  id: string;
  invoice_number: string;
  plan_id: string;
  amount: string;
  billing_period: string;
  payment_date: string;
  user_id: string | null;
  email: string | null;
  full_name: string | null;
};
type TxPage = { items: Tx[]; total: number; page: number; pageSize: number; pages: number };
type Billing = {
  user: { id: string; email: string; full_name: string | null; subscription_tier: string; credits: number; created_at: string; country?: string | null; signup_method?: string | null; providers?: string[] };
  subscription: { plan_id: string; status: string; current_period_end: string | null; cancelled_at: string | null; created_at: string } | null;
  transactions: { id: string; invoice_number: string; plan_id: string; amount: string; billing_period: string; payment_date: string; status: string }[];
  totalPaidRupees: number;
};

const PAGE_SIZE = 5;
const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

async function get<T>(path: string): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(path, { token, skipGlobalLoader: true });
  if (!res.success || !res.data) throw new Error(res.error?.message ?? "Couldn't load data.");
  return res.data;
}

export function TransactionsPanel() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<TxPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Tx | null>(null);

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
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (query) qs.set("q", query);
    get<TxPage>(`/api/v1/admin/transactions?${qs}`)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load transactions."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [page, query]);

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const from = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(page * PAGE_SIZE, total);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search invoice, plan or period" aria-label="Search transactions"
            className="h-8 w-full rounded-lg border border-[#263449] bg-[#0F192A] pl-8 pr-8 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#54D045]/50 focus:outline-none" />
          {loading && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[#64748B]" aria-label="Loading" />}
        </label>
        <button type="button" disabled={!items.length}
          onClick={() => downloadCsv(`autoclipr-transactions-page-${page}.csv`, [["Invoice", "Customer", "Email", "Plan", "Amount", "Period", "Date"], ...items.map((r) => [r.invoice_number, cleanName(r.full_name) ?? "", r.email ?? "", r.plan_id, r.amount, r.billing_period, r.payment_date])])}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#263449] px-2.5 text-xs text-[#CBD5E1] hover:text-[#F8FAFC] disabled:opacity-50">
          <Download className="h-3.5 w-3.5" /> CSV
        </button>
      </div>

      {error && !items.length ? (
        <EmptyState icon={AlertTriangle} title="Couldn't load transactions" text={error} />
      ) : !data && loading ? (
        <div className="space-y-2">{Array.from({ length: PAGE_SIZE }, (_, i) => <div key={i} className="h-9 animate-pulse rounded bg-white/[0.03]" />)}</div>
      ) : !items.length ? (
        <EmptyState icon={Receipt} title={query ? `No transactions match “${query}”` : "No transactions yet"} />
      ) : (
        <div className={cn("overflow-x-auto transition-opacity", loading && "opacity-60")}>
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-[#64748B]">
              <tr>
                <th className="pb-2 font-medium">Invoice</th>
                <th className="pb-2 font-medium">Customer</th>
                <th className="pb-2 font-medium">Plan</th>
                <th className="pb-2 font-medium">Amount</th>
                <th className="pb-2 font-medium">Period</th>
                <th className="pb-2 text-right font-medium">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1c2a3f]">
              {items.map((r) => {
                const name = cleanName(r.full_name);
                return (
                  <tr key={r.id} tabIndex={0} role="button" aria-label={`Open ${r.invoice_number}`}
                    onClick={() => setOpen(r)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(r))}
                    className="cursor-pointer hover:bg-white/[0.03] focus:bg-white/[0.03] focus:outline-none">
                    <td className="py-2.5 font-mono text-[11px] text-[#94A3B8]">{r.invoice_number}</td>
                    <td className="max-w-[220px] py-2.5">
                      <p className={cn("truncate", name ? "text-[#F8FAFC]" : "italic text-[#64748B]")}>{name ?? "No name"}</p>
                      <p className="truncate text-[11px] text-[#64748B]">{r.email ?? "Deleted user"}</p>
                    </td>
                    <td className="py-2.5 capitalize text-[#CBD5E1]">{r.plan_id}</td>
                    <td className="py-2.5 font-medium tabular-nums text-[#F8FAFC]">{r.amount}</td>
                    <td className="py-2.5 capitalize text-[#94A3B8]">{r.billing_period}</td>
                    <td className="py-2.5 text-right tabular-nums text-[#94A3B8]">{fmtDate(r.payment_date)}</td>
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
            <span className="tabular-nums text-[#CBD5E1]">{fmtNum(from)}–{fmtNum(to)}</span> of <span className="tabular-nums text-[#CBD5E1]">{fmtNum(total)}</span> transactions
          </p>
          <Pager page={page} pages={data.pages} disabled={loading} onPage={setPage} />
        </div>
      )}

      {open && <CustomerDialog tx={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

type Refundable = { transactionId: string; orderId: string; provider: string; remainingMinor: number };

function CustomerDialog({ tx, onClose }: { tx: Tx; onClose: () => void }) {
  const [data, setData] = useState<Billing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const me = useAdminMe();
  const canRefund = can(me, "refunds.manage");
  const [refundable, setRefundable] = useState<Map<string, Refundable>>(new Map());
  const [refunding, setRefunding] = useState<{ t: Billing["transactions"][number]; r: Refundable } | null>(null);

  const loadRefundable = useCallback(() => {
    if (!tx.user_id || !canRefund) return;
    adminApi<Refundable[]>(`/api/v1/admin/payments/refundable?userId=${encodeURIComponent(tx.user_id)}`)
      .then((list) => setRefundable(new Map(list.map((r) => [r.transactionId, r]))))
      .catch(() => setRefundable(new Map()));
  }, [tx.user_id, canRefund]);
  useEffect(loadRefundable, [loadRefundable]);

  useEffect(() => {
    if (!tx.user_id) {
      setError("This payment isn't linked to an account (the user may have been deleted).");
      return;
    }
    let cancelled = false;
    get<Billing>(`/api/v1/admin/customers/${tx.user_id}/billing`)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load this customer."));
    return () => {
      cancelled = true;
    };
  }, [tx.user_id]);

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

  const u = data?.user;
  const name = cleanName(u?.full_name ?? tx.full_name);
  const email = u?.email ?? tx.email;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Customer details" onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#263449] bg-[#141F30] shadow-2xl">
        <div className="flex items-start gap-3 border-b border-[#263449] p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1A2739] text-xs font-semibold text-[#94A3B8]">
            {(name || email || "?").slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn("truncate font-semibold", name ? "text-[#F8FAFC]" : "italic text-[#64748B]")}>{name ?? "No name"}</p>
            <p className="truncate text-xs text-[#94A3B8]">{email ?? "—"}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" autoFocus
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F8FAFC]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          {error ? (
            <EmptyState icon={AlertTriangle} title="Couldn't load customer" text={error} />
          ) : !data || !u ? (
            <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-[#64748B]" /></div>
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Fact label="Total paid" value={fmtInr(data.totalPaidRupees)} strong />
                <Fact label="Plan" value={<span className="capitalize">{u.subscription_tier}</span>} />
                <Fact label="Subscription" value={data.subscription ? <span className="capitalize">{data.subscription.status}</span> : "—"} />
                <Fact label={data.subscription?.cancelled_at ? "Access ends" : "Renews"} value={fmtDate(data.subscription?.current_period_end)} />
                <Fact label="Credits" value={fmtNum(u.credits)} />
                <Fact label="Joined" value={fmtDate(u.created_at)} />
                <Fact label="Country" value={<CountryCell code={u.country} />} />
                <Fact label="Signed up with" value={<SignupMethod method={u.signup_method} providers={u.providers} />} />
                <Fact label="Payments" value={fmtNum(data.transactions.length)} />
              </div>

              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Transaction history</p>
                {data.transactions.length ? (
                  <div className="overflow-x-auto rounded-xl border border-[#263449]">
                    <table className="w-full min-w-[520px] text-left text-xs">
                      <thead className="bg-[#0F192A] text-[#64748B]">
                        <tr><th className="px-3 py-2 font-medium">Invoice</th><th className="py-2 font-medium">Plan</th><th className="py-2 font-medium">Amount</th><th className="py-2 font-medium">Status</th><th className="px-3 py-2 text-right font-medium">Date</th>{canRefund && <th className="px-3 py-2 text-right font-medium"><span className="sr-only">Actions</span></th>}</tr>
                      </thead>
                      <tbody className="divide-y divide-[#1c2a3f]">
                        {data.transactions.map((t) => (
                          <tr key={t.id} className={cn(t.id === tx.id && "bg-[#54D045]/[0.06]")}>
                            <td className="px-3 py-2 font-mono text-[11px] text-[#94A3B8]">{t.invoice_number}</td>
                            <td className="py-2 capitalize text-[#CBD5E1]">{t.plan_id} <span className="text-[#64748B]">· {t.billing_period}</span></td>
                            <td className="py-2 font-medium tabular-nums text-[#F8FAFC]">{t.amount}</td>
                            <td className="py-2"><Status s={t.status} /></td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#94A3B8]">{fmtDate(t.payment_date)}</td>
                            {canRefund && (
                              <td className="px-3 py-2 text-right">
                                {refundable.get(t.id) ? (
                                  <button type="button" onClick={() => setRefunding({ t, r: refundable.get(t.id)! })}
                                    className="h-7 rounded-md border border-[#F87171]/40 px-2.5 text-[11px] font-semibold text-[#F87171] hover:bg-[#F87171]/10">
                                    Refund
                                  </button>
                                ) : null}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState icon={Receipt} title="No transactions" />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {refunding && (
        <RefundDialog invoice={refunding.t.invoice_number} r={refunding.r} onClose={() => setRefunding(null)}
          onDone={() => { setRefunding(null); loadRefundable(); }} />
      )}
    </div>
  );
}

/** Full or partial refund, sent to the gateway that took the payment. */
function RefundDialog({ invoice, r, onClose, onDone }: { invoice: string; r: Refundable; onClose: () => void; onDone: () => void }) {
  const max = r.remainingMinor / 100;
  const [amount, setAmount] = useState(max.toFixed(2));
  const [busy, setBusy] = useState(false);
  const paise = Math.round(Number(amount) * 100);
  const valid = Number.isFinite(paise) && paise >= 100 && paise <= r.remainingMinor;

  async function submit() {
    setBusy(true);
    try {
      await adminApi(`/api/v1/admin/payments/orders/${r.orderId}/refund`, {
        method: "POST",
        body: JSON.stringify(paise === r.remainingMinor ? {} : { amountMinor: paise }),
      });
      toast.success(`Refund of ${fmtInr(paise / 100)} requested. Status updates when ${r.provider} confirms it.`);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={(e) => { e.stopPropagation(); if (!busy) onClose(); }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="refund-title" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-2xl border border-[#263448] bg-[#111B2B] p-5 shadow-2xl sm:rounded-2xl">
        <h3 id="refund-title" className="text-base font-semibold text-[#F5F7FA]">Refund {invoice}</h3>
        <p className="mt-2 text-sm text-[#94A3B8]">
          The money goes back through <span className="capitalize">{r.provider}</span> to the original payment method. This can&apos;t be undone. A full refund also ends the plan this payment bought (back to Starter); a partial refund keeps it.
        </p>
        <label className="mt-4 block">
          <span className="text-xs font-medium text-[#CBD5E1]">Amount (₹, up to {max.toFixed(2)})</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
            className="mt-1 h-10 w-full rounded-lg border border-[#263449] bg-[#0D1523] px-3 text-sm text-[#F1F5F9] focus:border-[#54D045]/60 focus:outline-none" />
        </label>
        {!valid && <p className="mt-1 text-xs text-[#F87171]">Enter between ₹1.00 and ₹{max.toFixed(2)}.</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} disabled={busy} autoFocus className="h-10 rounded-lg border border-[#263448] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={busy || !valid}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#EF4444] px-4 text-sm font-semibold text-white hover:bg-[#dc2626] disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Refund {valid ? fmtInr(paise / 100) : ""}
          </button>
        </div>
      </div>
    </div>
  );
}

function Fact({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="rounded-lg border border-[#263449] bg-[#0F192A] p-3">
      <p className="text-[11px] text-[#64748B]">{label}</p>
      <div className={cn("mt-1 text-sm text-[#F8FAFC]", strong && "text-base font-semibold text-[#8fe383]")}>{value}</div>
    </div>
  );
}

function Status({ s }: { s: string }) {
  const tone = s === "paid" ? "bg-[#54D045]/10 text-[#8fe383]" : s === "failed" ? "bg-[#F87171]/10 text-[#F87171]" : "bg-white/[0.06] text-[#94A3B8]";
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize", tone)}>{s}</span>;
}
