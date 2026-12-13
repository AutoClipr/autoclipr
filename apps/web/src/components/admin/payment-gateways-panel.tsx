"use client";

/**
 * Admin → Feature Management → Payment Gateways. Each gateway's availability,
 * regions, currencies, priority and health, plus the default routing. All of
 * it is stored and enforced by the API (Super Admin only, audit-logged);
 * nothing about gateway availability is decided here.
 */

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, CreditCard, Loader2, PlugZap, Route, Settings2, Webhook, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ConfirmDialog, adminApi } from "./coupon-ui";
import { Skeleton } from "./ui";

type ProviderId = "dodo" | "razorpay";
type PaymentType = "subscription" | "one_time";
type Routing = "auto" | ProviderId;
type Gateway = {
  provider: ProviderId;
  displayName: string;
  enabled: boolean;
  checkoutEnabled: boolean;
  priority: number;
  supportedCurrencies: string[];
  supportedCountries: string[];
  paymentTypes: PaymentType[];
  refundsEnabled: boolean;
  lastSuccessAt: string | null;
  lastWebhookAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  updatedAt: string | null;
  updatedByEmail: string | null;
  configured: boolean;
  capabilities: { oneTimePayments: boolean; subscriptions: boolean; refunds: boolean; webhooks: boolean };
  lastTransactionAt: string | null;
  status: "active" | "disabled" | "not_configured" | "checkout_off" | "error";
};
type Overview = { gateways: Gateway[]; routing: Routing; degraded: boolean };
type Patch = Partial<Pick<Gateway, "enabled" | "checkoutEnabled" | "priority" | "supportedCurrencies" | "supportedCountries" | "paymentTypes" | "refundsEnabled">>;

const card = "rounded-xl border border-[#263449] bg-[#141F30]";
const STATUS: Record<Gateway["status"], { label: string; cls: string }> = {
  active: { label: "Active", cls: "border-[#54D045]/30 bg-[#54D045]/10 text-[#8fe383]" },
  checkout_off: { label: "Checkout off", cls: "border-amber-400/30 bg-amber-500/10 text-amber-200" },
  not_configured: { label: "Keys missing", cls: "border-amber-400/30 bg-amber-500/10 text-amber-200" },
  disabled: { label: "Disabled", cls: "border-[#334155] bg-white/[0.03] text-[#94A3B8]" },
  error: { label: "Error", cls: "border-red-400/30 bg-red-500/10 text-red-200" },
};
const TYPE_LABEL: Record<PaymentType, string> = { subscription: "Subscriptions", one_time: "One-time" };
const ROUTING: { id: Routing; label: string; help: string }[] = [
  { id: "auto", label: "Auto", help: "Offer every eligible gateway, highest priority first; buyers choose when there is more than one." },
  { id: "dodo", label: "Dodo Payments", help: "Send every eligible buyer to Dodo. Falls back to auto where Dodo can't take the payment." },
  { id: "razorpay", label: "Razorpay", help: "Send every eligible buyer to Razorpay. Falls back to auto where Razorpay can't take the payment." },
];

function when(iso: string | null) {
  if (!iso) return "Never";
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function Toggle({ checked, disabled, onChange, label }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50", checked ? "bg-[#54D045]" : "bg-[#334155]")}
    >
      <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-[22px]" : "translate-x-0.5")} />
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0 text-[#64748B]">{label}</span>
      <span className="min-w-0 text-right text-[#CBD5E1]">{children}</span>
    </div>
  );
}

export function PaymentGatewaysPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Gateway | null>(null);
  const [confirm, setConfirm] = useState<{ g: Gateway; patch: Patch; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi<Overview>("/api/v1/admin/payment-gateways"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function save(g: Gateway, patch: Patch) {
    setBusy(g.provider);
    try {
      setData(await adminApi<Overview>(`/api/v1/admin/payment-gateways/${g.provider}`, { method: "PATCH", body: JSON.stringify(patch) }));
      toast.success(`${g.displayName} updated`);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  /** Turning a gateway off is confirmed, since it removes it from new checkouts. */
  function change(g: Gateway, patch: Patch) {
    const turningOff = patch.enabled === false || patch.checkoutEnabled === false;
    if (turningOff) {
      setConfirm({
        g,
        patch,
        text: `${g.displayName} will no longer be offered at checkout. Payments already taken keep working: webhooks, refunds, history and existing plans are unaffected.`,
      });
      return;
    }
    save(g, patch);
  }

  async function setRouting(routing: Routing) {
    setBusy("routing");
    try {
      await adminApi(`/api/v1/admin/payment-gateways/routing`, { method: "PATCH", body: JSON.stringify({ routing }) });
      setData((d) => (d ? { ...d, routing } : d));
      toast.success("Default routing updated");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function test(g: Gateway) {
    setBusy(`test:${g.provider}`);
    try {
      const r = await adminApi<{ ok: boolean; message: string }>(`/api/v1/admin/payment-gateways/${g.provider}/test`, { method: "POST" });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="pg-title" className="space-y-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="pg-title" className="flex items-center gap-2 text-lg font-semibold text-[#F8FAFC]">
            <CreditCard className="h-4 w-4 text-[#54D045]" /> Payment Gateways
          </h2>
          <p className="text-xs text-[#94A3B8]">Which gateways buyers can use. Disabling one only hides it from new checkouts.</p>
        </div>
      </div>

      {data?.degraded && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Gateway settings can&apos;t be read. If migration 054 hasn&apos;t been run, Dodo-only defaults are in use and changes can&apos;t be saved yet.
        </div>
      )}
      {error && !data && (
        <div className={cn(card, "flex items-center justify-between gap-3 px-4 py-3 text-sm text-[#CBD5E1]")}>
          <span className="flex items-center gap-2"><XCircle className="h-4 w-4 text-[#F87171]" /> {error}</span>
          <button onClick={load} className="h-8 rounded-lg border border-[#263449] px-3 text-xs hover:bg-[#172235]">Retry</button>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {!data
          ? !error && [0, 1].map((i) => <Skeleton key={i} className="h-[340px]" />)
          : data.gateways.map((g) => (
              <article key={g.provider} className={cn(card, "flex flex-col p-4 sm:p-5")}>
                <header className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-[#F8FAFC]">{g.displayName}</h3>
                    <span className={cn("mt-1 inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium", STATUS[g.status].cls)}>{STATUS[g.status].label}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#94A3B8]">Enabled</span>
                    <Toggle label={`Enable ${g.displayName}`} checked={g.enabled} disabled={busy === g.provider || data.degraded} onChange={(v) => change(g, { enabled: v })} />
                  </div>
                </header>

                <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#263449] bg-[#0F1826] px-3 py-2">
                  <span className="text-xs text-[#CBD5E1]">Available at checkout</span>
                  <Toggle label={`${g.displayName} checkout availability`} checked={g.checkoutEnabled} disabled={busy === g.provider || data.degraded || !g.enabled} onChange={(v) => change(g, { checkoutEnabled: v })} />
                </div>

                <div className="mt-3 divide-y divide-[#1E2A3D]">
                  <Row label="Currencies">{g.supportedCurrencies.join(", ") || "—"}</Row>
                  <Row label="Regions">{g.supportedCountries.length ? g.supportedCountries.join(", ") : "All countries"}</Row>
                  <Row label="Payment types">{g.paymentTypes.map((t) => TYPE_LABEL[t]).join(", ") || "—"}</Row>
                  <Row label="Priority">{g.priority} <span className="text-[#64748B]">(lower first)</span></Row>
                  <Row label="Refunds">{g.capabilities.refunds ? (g.refundsEnabled ? "Enabled" : "Off") : "From the gateway's dashboard"}</Row>
                  <Row label="Server keys">{g.configured ? <span className="text-[#8fe383]">Configured</span> : <span className="text-amber-200">Missing in env</span>}</Row>
                  <Row label="Health">
                    {g.lastTestAt ? (
                      <span className={g.lastTestOk ? "text-[#8fe383]" : "text-red-200"}>{g.lastTestOk ? "Test passed" : "Test failed"} · {when(g.lastTestAt)}</span>
                    ) : (
                      "Not tested"
                    )}
                    {g.lastErrorAt && <span className="block text-[11px] text-red-200/80" title={g.lastError ?? ""}>Last error {when(g.lastErrorAt)}</span>}
                  </Row>
                  <Row label="Last transaction"><Activity className="mr-1 inline h-3 w-3 text-[#64748B]" />{when(g.lastTransactionAt)}</Row>
                  <Row label="Last webhook"><Webhook className="mr-1 inline h-3 w-3 text-[#64748B]" />{when(g.lastWebhookAt)}</Row>
                </div>

                <footer className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => test(g)} disabled={!!busy}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50 sm:flex-none">
                    {busy === `test:${g.provider}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Test connection
                  </button>
                  <button type="button" onClick={() => setEditing(g)} disabled={!!busy || data.degraded}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50 sm:flex-none">
                    <Settings2 className="h-4 w-4" /> Configure
                  </button>
                </footer>
                {g.updatedAt && <p className="mt-3 text-[11px] text-[#64748B]">Changed {when(g.updatedAt)}{g.updatedByEmail ? ` by ${g.updatedByEmail}` : ""}</p>}
              </article>
            ))}
      </div>

      {data && (
        <div className={cn(card, "p-4 sm:p-5")}>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]"><Route className="h-4 w-4 text-[#54D045]" /> Default Payment Routing</h3>
          <div role="radiogroup" aria-label="Default payment routing" className="mt-3 grid gap-2 sm:grid-cols-3">
            {ROUTING.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={data.routing === r.id} disabled={!!busy || data.degraded} onClick={() => data.routing !== r.id && setRouting(r.id)}
                className={cn("rounded-lg border p-3 text-left transition-colors disabled:opacity-60", data.routing === r.id ? "border-[#54D045] bg-[#54D045]/10" : "border-[#263449] hover:bg-[#172235]")}>
                <span className="flex items-center gap-1.5 text-sm font-medium text-[#F1F5F9]">
                  {data.routing === r.id && <CheckCircle2 className="h-3.5 w-3.5 text-[#54D045]" />} {r.label}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-[#94A3B8]">{r.help}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {editing && <ConfigureDialog g={editing} busy={busy === editing.provider} onCancel={() => setEditing(null)} onSave={async (p) => (await save(editing, p)) && setEditing(null)} />}
      {confirm && (
        <ConfirmDialog title={`Turn off ${confirm.g.displayName}?`} body={confirm.text} confirmLabel="Turn off" danger busy={busy === confirm.g.provider}
          onConfirm={() => save(confirm.g, confirm.patch)} onCancel={() => setConfirm(null)} />
      )}
    </section>
  );
}

function ConfigureDialog({ g, busy, onCancel, onSave }: { g: Gateway; busy: boolean; onCancel: () => void; onSave: (p: Patch) => void }) {
  const [currencies, setCurrencies] = useState(g.supportedCurrencies.join(", "));
  const [countries, setCountries] = useState(g.supportedCountries.join(", "));
  const [priority, setPriority] = useState(String(g.priority));
  const [types, setTypes] = useState<PaymentType[]>(g.paymentTypes);
  const [refunds, setRefunds] = useState(g.refundsEnabled);
  const split = (s: string) => s.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  const allowedTypes = (["subscription", "one_time"] as const).filter((t) => (t === "subscription" ? g.capabilities.subscriptions : g.capabilities.oneTimePayments));
  const input = "h-10 w-full rounded-lg border border-[#263449] bg-[#0D1523] px-3 text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={busy ? undefined : onCancel}>
      <div role="dialog" aria-modal="true" aria-labelledby="cfg-title" onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[#263448] bg-[#111B2B] p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h3 id="cfg-title" className="text-base font-semibold text-[#F5F7FA]">Configure {g.displayName}</h3>
          <button type="button" onClick={onCancel} aria-label="Close" className="rounded p-1 text-[#64748B] hover:text-white"><X className="h-4 w-4" /></button>
        </div>
        <p className="mt-1 text-xs text-[#94A3B8]">API keys are set as server environment variables, never here.</p>

        <div className="mt-4 space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-[#CBD5E1]">Currencies (ISO codes)</span>
            <input className={cn(input, "mt-1")} value={currencies} onChange={(e) => setCurrencies(e.target.value)} placeholder="INR" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-[#CBD5E1]">Regions (ISO country codes; empty = all countries)</span>
            <input className={cn(input, "mt-1")} value={countries} onChange={(e) => setCountries(e.target.value)} placeholder="IN" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-[#CBD5E1]">Priority (1 = offered first)</span>
            <input className={cn(input, "mt-1")} inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value.replace(/\D/g, ""))} />
          </label>
          <fieldset>
            <legend className="text-xs font-medium text-[#CBD5E1]">Payment types</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {allowedTypes.map((t) => (
                <label key={t} className="inline-flex items-center gap-2 rounded-lg border border-[#263449] px-3 py-2 text-sm text-[#CBD5E1]">
                  <input type="checkbox" checked={types.includes(t)} onChange={(e) => setTypes((cur) => (e.target.checked ? [...cur, t] : cur.filter((x) => x !== t)))} />
                  {TYPE_LABEL[t]}
                </label>
              ))}
            </div>
          </fieldset>
          {g.capabilities.refunds && (
            <label className="flex items-center justify-between gap-3 rounded-lg border border-[#263449] px-3 py-2">
              <span className="text-sm text-[#CBD5E1]">Allow refunds through AutoClipr</span>
              <input type="checkbox" checked={refunds} onChange={(e) => setRefunds(e.target.checked)} />
            </label>
          )}
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onCancel} disabled={busy} className="h-10 rounded-lg border border-[#263448] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50">Cancel</button>
          <button type="button" disabled={busy || !types.length}
            onClick={() => onSave({
              supportedCurrencies: split(currencies),
              supportedCountries: split(countries),
              priority: Number(priority) || g.priority,
              paymentTypes: types,
              ...(g.capabilities.refunds ? { refundsEnabled: refunds } : {}),
            })}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
          </button>
        </div>
      </div>
    </div>
  );
}
