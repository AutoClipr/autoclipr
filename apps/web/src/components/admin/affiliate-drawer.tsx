"use client";

/** Affiliate profile drawer plus the add / edit affiliate dialogs. */

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, Pencil, Users, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { SITE_URL } from "@/lib/seo";
import { ConfirmDialog, PLAN_LABEL, adminApi, fmtDate, fmtDateTime, paiseToInr } from "./coupon-ui";
import { EmptyState, Skeleton } from "./ui";

export const referralLink = (code: string) => `${SITE_URL}/?ref=${encodeURIComponent(code)}`;

export type AffiliateStatus = "active" | "pending" | "suspended";

export function AffiliateStatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; cls: string; dot: string }> = {
    active: { label: "Active", cls: "bg-[#22C55E]/12 text-[#86EFAC]", dot: "bg-[#22C55E]" },
    pending: { label: "Pending", cls: "bg-[#F59E0B]/12 text-[#FBBF24]", dot: "bg-[#F59E0B]" },
    suspended: { label: "Suspended", cls: "bg-[#EF4444]/10 text-[#F87171]", dot: "bg-[#EF4444]" },
  };
  const s = map[status] ?? { label: status, cls: "bg-white/[0.06] text-[#94A3B8]", dot: "bg-[#94A3B8]" };
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", s.cls)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

export function Initials({ name, email, url, size = 32 }: { name: string | null; email: string | null; url?: string | null; size?: number }) {
  const label = (name?.trim() || email || "?").slice(0, 2).toUpperCase();
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" width={size} height={size} referrerPolicy="no-referrer" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-[#1E2C42] text-[11px] font-semibold text-[#A5B4FC]" style={{ width: size, height: size }}>{label}</span>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={label} title={label}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Couldn't copy. Copy it by hand.");
        }
      }}
      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#64748B] hover:bg-white/[0.06] hover:text-[#F3F6FA]">
      {done ? <Check className="h-3.5 w-3.5 text-[#54D045]" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

const field = "h-9 w-full rounded-lg border border-[#253247] bg-[#0D1726] px-3 text-sm text-[#F3F6FA] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#253247] bg-[#111B2B] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#F3F6FA]">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F3F6FA]"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function RateInput({ value, onChange, tierRate }: { value: string; onChange: (v: string) => void; tierRate?: number }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Custom commission rate (optional)</span>
      <div className="relative">
        <input type="number" min={1} max={90} inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} placeholder={tierRate ? `Tier rate (${tierRate}%)` : "Use tier rate"} className={cn(field, "pr-8")} />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#64748B]">%</span>
      </div>
      <span className="mt-1 block text-[11px] text-[#64748B]">Leave empty to follow the commission tiers. Applies to future commissions only.</span>
    </label>
  );
}

const rateOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
const rateError = (v: string) => {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? null : "Rate must be a whole number from 1 to 90.";
};

export function AddAffiliateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [channel, setChannel] = useState("");
  const [rate, setRate] = useState("");
  const [busy, setBusy] = useState(false);
  const err = rateError(rate);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await adminApi<{ ref_code: string }>("/api/v1/admin/affiliates", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), refCode: code.trim() || undefined, channelUrl: channel.trim() || undefined, rateOverride: rateOrNull(rate) }),
      });
      toast.success(`Affiliate added with code ${r.ref_code}. They've been emailed their link.`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't add the affiliate.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Add affiliate" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!err) void submit(); }}>
        <p className="text-xs text-[#94A3B8]">The person needs an AutoClipr account. They&apos;re activated right away and emailed their referral link.</p>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Account email</span>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="creator@example.com" className={field} autoFocus />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Affiliate code (optional)</span>
          <input value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} placeholder="Generated if empty" maxLength={32} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Channel URL (optional)</span>
          <input value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="https://youtube.com/@…" className={field} />
        </label>
        <RateInput value={rate} onChange={setRate} />
        {err && <p className="text-xs text-[#F87171]">{err}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-[#253247] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04]">Cancel</button>
          <button type="submit" disabled={busy || !email.trim() || !!err} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Add affiliate
          </button>
        </div>
      </form>
    </Modal>
  );
}

export type EditableAffiliate = { id: string; email: string | null; channel_url: string | null; commission_rate_override: number | null; ref_code: string };

export function EditAffiliateDialog({ affiliate, tierRate, focusRate, onClose, onDone }: { affiliate: EditableAffiliate; tierRate?: number; focusRate?: boolean; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState(affiliate.email ?? "");
  const [channel, setChannel] = useState(affiliate.channel_url ?? "");
  const [rate, setRate] = useState(affiliate.commission_rate_override != null ? String(affiliate.commission_rate_override) : "");
  const [busy, setBusy] = useState(false);
  const err = rateError(rate);
  const submit = async () => {
    const body: Record<string, unknown> = {};
    if (email.trim() && email.trim() !== (affiliate.email ?? "")) body.email = email.trim();
    if (channel.trim() !== (affiliate.channel_url ?? "")) body.channelUrl = channel.trim() || null;
    if (rateOrNull(rate) !== affiliate.commission_rate_override) body.rateOverride = rateOrNull(rate);
    if (!Object.keys(body).length) return onClose();
    setBusy(true);
    try {
      await adminApi(`/api/v1/admin/affiliates/${affiliate.id}`, { method: "PATCH", body: JSON.stringify(body) });
      toast.success("Affiliate updated.");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={focusRate ? "Change commission rate" : "Edit affiliate"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!err) void submit(); }}>
        {!focusRate && (
          <>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Contact email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[#94A3B8]">Channel URL</span>
              <input value={channel} onChange={(e) => setChannel(e.target.value)} className={field} />
            </label>
            <p className="text-[11px] text-[#64748B]">The affiliate code <span className="font-mono text-[#CBD5E1]">{affiliate.ref_code}</span> can&apos;t be changed: links already shared use it.</p>
          </>
        )}
        <RateInput value={rate} onChange={setRate} tierRate={tierRate} />
        {err && <p className="text-xs text-[#F87171]">{err}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-[#253247] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04]">Cancel</button>
          <button type="submit" disabled={busy || !!err} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Drawer ────────────────────────────────────────────────────────── */

type Details = {
  affiliate: EditableAffiliate & { status: string; full_name: string | null; avatar_url: string | null; applied_at: string; approved_at: string | null; commission_rate: number };
  stats: {
    referrals: number; conversions: number; conversionPct: number | null; revenuePaise: number; commissionPaise: number;
    paidOutPaise: number; unpaidPaise: number; holdPaise: number; availablePaise: number; effectiveRate: number;
    tierId: string | null; nextTier: { name: string; needed: number } | null;
  };
  referrals: { id: string; email: string | null; name: string | null; plan: string | null; signed_up_at: string; converted_at: string | null; revenuePaise: number; commissionPaise: number; payments: number }[];
  payouts: { id: string; amount_paise: number; status: string; payment_method: string; created_at: string }[];
  tiers: { id: string; name: string; rate: number }[];
  activity: { action: string; actor_email: string | null; created_at: string; next: Record<string, unknown> | null }[];
};

const ACTION_LABEL: Record<string, string> = {
  "affiliate.created": "Added by an admin",
  "affiliate.updated": "Details changed",
  "affiliate.approved": "Approved",
  "affiliate.suspended": "Suspended",
  "affiliate.reactivated": "Reactivated",
  "affiliate.payout.approved": "Payout approved",
  "affiliate.payout.processing": "Payout marked processing",
  "affiliate.payout.paid": "Payout marked paid",
  "affiliate.payout.rejected": "Payout rejected",
  "affiliate.payout.failed": "Payout marked failed",
};

export function AffiliateDrawer({ id, canManage, onClose, onChanged }: { id: string; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<null | "details" | "rate">(null);
  const [confirm, setConfirm] = useState<null | "suspended" | "active">(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await adminApi<Details>(`/api/v1/admin/affiliates/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load this affiliate.");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !edit && !confirm && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, edit, confirm]);

  const changed = () => { setEdit(null); void load(); onChanged(); };
  const setStatus = async (status: "active" | "suspended") => {
    setBusy(true);
    try {
      await adminApi(`/api/v1/admin/affiliates/${id}/status`, { method: "POST", body: JSON.stringify({ status }) });
      toast.success(status === "suspended" ? "Affiliate suspended." : "Affiliate is active.");
      setConfirm(null);
      changed();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't change the status.");
    } finally {
      setBusy(false);
    }
  };

  const a = data?.affiliate;
  const s = data?.stats;
  const tierRate = data && s?.tierId ? data.tiers.find((t) => t.id === s.tierId)?.rate : undefined;
  const link = a ? referralLink(a.ref_code) : "";

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Affiliate profile" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-[#253247] bg-[#0D1726] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#253247] px-5 py-4">
          <h2 className="text-sm font-semibold text-[#F3F6FA]">Affiliate profile</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F3F6FA]"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && (
            <div className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 p-3 text-sm text-[#F87171]">
              {error} <button type="button" onClick={() => void load()} className="ml-2 underline">Retry</button>
            </div>
          )}
          {!data && !error && (
            <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-28" /><Skeleton className="h-48" /></div>
          )}
          {a && s && data && (
            <>
              <div className="flex items-start gap-3">
                <Initials name={a.full_name} email={a.email} url={a.avatar_url} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-base font-semibold text-[#F3F6FA]">{a.full_name?.trim() || a.email || "Unnamed affiliate"}</p>
                    <AffiliateStatusBadge status={a.status} />
                  </div>
                  <p className="truncate text-xs text-[#94A3B8]">{a.email ?? "No email"}</p>
                  <p className="mt-1 text-[11px] text-[#64748B]">Joined {fmtDate(a.applied_at)}{a.channel_url && <> · <a href={a.channel_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-[#CBD5E1]">Channel <ExternalLink className="h-3 w-3" /></a></>}</p>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-[#253247] bg-[#111B2B] p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Affiliate code</span>
                  <span className="flex items-center gap-1 font-mono text-[#F3F6FA]">{a.ref_code}<CopyButton value={a.ref_code} label="Copy code" /></span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Referral URL</span>
                  <span className="flex min-w-0 items-center gap-1 text-[#F3F6FA]"><span className="truncate">{link}</span><CopyButton value={link} label="Copy referral link" /></span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Commission rate</span>
                  <span className="text-[#F3F6FA]">{s.effectiveRate}% {a.commission_rate_override != null ? <span className="text-[#FBBF24]">(custom)</span> : <span className="text-[#64748B]">(tier)</span>}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[
                  ["Total referrals", String(s.referrals)],
                  ["Conversions", String(s.conversions)],
                  ["Conversion rate", s.conversionPct == null ? "—" : `${s.conversionPct}%`],
                  ["Revenue generated", paiseToInr(s.revenuePaise)],
                  ["Commission earned", paiseToInr(s.commissionPaise)],
                  ["Commission unpaid", paiseToInr(s.unpaidPaise)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-lg border border-[#253247] bg-[#111B2B] p-3">
                    <p className="text-[11px] text-[#94A3B8]">{k}</p>
                    <p className="mt-1 text-sm font-semibold tabular-nums text-[#F3F6FA]">{v}</p>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[#64748B]">
                Of the unpaid commission, {paiseToInr(s.holdPaise)} is still in the 30-day hold and {paiseToInr(s.availablePaise)} can be withdrawn.
                {s.nextTier && ` ${s.nextTier.needed} more conversion${s.nextTier.needed === 1 ? "" : "s"} to reach ${s.nextTier.name}.`}
              </p>

              {canManage && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setEdit("details")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#253247] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04]"><Pencil className="h-3.5 w-3.5" /> Edit details</button>
                  <button type="button" onClick={() => setEdit("rate")} className="h-8 rounded-lg border border-[#253247] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04]">Change commission rate</button>
                  {a.status === "active" ? (
                    <button type="button" onClick={() => setConfirm("suspended")} className="h-8 rounded-lg border border-[#EF4444]/40 px-3 text-xs text-[#F87171] hover:bg-[#EF4444]/10">Suspend</button>
                  ) : (
                    <button type="button" onClick={() => setConfirm("active")} className="h-8 rounded-lg bg-[#54D045] px-3 text-xs font-semibold text-[#080E1B] hover:bg-[#62dd52]">{a.status === "pending" ? "Approve" : "Reactivate"}</button>
                  )}
                </div>
              )}

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Referral activity</h3>
                {data.referrals.length === 0 ? (
                  <div className="rounded-xl border border-[#253247] bg-[#111B2B]"><EmptyState icon={Users} title="No referrals yet" text="Nobody has signed up with this affiliate's link." /></div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[#253247]">
                    <table className="w-full min-w-[560px] text-xs">
                      <thead className="bg-[#111B2B] text-left text-[11px] text-[#64748B]">
                        <tr>{["User", "Plan", "Signed up", "Status", "Revenue", "Commission"].map((h) => <th key={h} className={cn("px-3 py-2 font-medium", (h === "Revenue" || h === "Commission") && "text-right")}>{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {data.referrals.map((r) => (
                          <tr key={r.id} className="border-t border-[#253247]/70">
                            <td className="max-w-[160px] truncate px-3 py-2 text-[#F3F6FA]" title={r.email ?? ""}>{r.email ?? "Deleted user"}</td>
                            <td className="px-3 py-2 text-[#CBD5E1]">{r.plan ? PLAN_LABEL[r.plan] ?? r.plan : "—"}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#94A3B8]">{fmtDate(r.signed_up_at)}</td>
                            <td className="px-3 py-2">{r.converted_at ? <span className="text-[#86EFAC]">Paid</span> : <span className="text-[#94A3B8]">Signed up</span>}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#CBD5E1]">{paiseToInr(r.revenuePaise)}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#86EFAC]">{paiseToInr(r.commissionPaise)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {data.activity.length > 0 && (
                <section>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Admin activity</h3>
                  <ol className="space-y-2">
                    {data.activity.map((e, i) => (
                      <li key={i} className="flex gap-2 text-xs">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#5865F2]" />
                        <span className="text-[#CBD5E1]">{ACTION_LABEL[e.action] ?? e.action}<span className="text-[#64748B]"> · {e.actor_email ?? "admin"} · {fmtDateTime(e.created_at)}</span></span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          )}
        </div>
      </aside>

      {edit && a && <EditAffiliateDialog affiliate={a} tierRate={tierRate} focusRate={edit === "rate"} onClose={() => setEdit(null)} onDone={changed} />}
      {confirm && (
        <ConfirmDialog
          title={confirm === "suspended" ? "Suspend this affiliate?" : a?.status === "pending" ? "Approve this affiliate?" : "Reactivate this affiliate?"}
          body={confirm === "suspended"
            ? "Their referral link stops tracking new sign-ups and they can't request payouts. Commissions already earned are kept."
            : "Their referral link starts tracking sign-ups again and they can request payouts."}
          confirmLabel={confirm === "suspended" ? "Suspend" : a?.status === "pending" ? "Approve" : "Reactivate"}
          danger={confirm === "suspended"} busy={busy}
          onConfirm={() => void setStatus(confirm)} onCancel={() => setConfirm(null)} />
      )}
    </div>
  );
}
