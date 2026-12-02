"use client";

/**
 * Create coupon: Details → Eligibility & limits → Review. Sends exactly the
 * fields POST /admin/coupons accepts; percentage coupons are registered with
 * the payment provider by the API when created.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, ArrowRight, Check, CheckCircle2, Info, Loader2, Sparkles, Ticket } from "lucide-react";
import { cn } from "@/lib/utils";
import { COUPON_PLAN_OPTIONS } from "./plan-multi-select";
import { TYPE_LABEL, adminApi, describeCoupon, fmtDateTime, plansText, type Coupon, type CouponType } from "./coupon-ui";

type Form = {
  code: string;
  description: string;
  type: CouponType;
  value: string;
  plans: string[];
  maxUses: string;
  perUser: string;
  startsAt: string;
  expiresAt: string;
  visibility: "public" | "private";
};

const STEPS = ["Coupon details", "Eligibility & limits", "Review & publish"];
const CODE_RE = /^[A-Z0-9-]{3,16}$/;

const inputCls = "w-full rounded-xl border border-[#263448] bg-[#0D1726] px-3 py-2.5 text-sm text-[#F5F7FA] outline-none placeholder:text-[#4B5B72] focus:border-[#54D045]/60 focus:ring-2 focus:ring-[#54D045]/15";

function errorsFor(f: Form, step: number, now: number): Record<string, string> {
  const e: Record<string, string> = {};
  if (step >= 0) {
    if (!CODE_RE.test(f.code)) e.code = "3–16 characters: letters, numbers and dashes.";
    const v = Number(f.value);
    if (!f.value || !Number.isInteger(v) || v < 1) e.value = "Enter a whole number of at least 1.";
    else if (f.type === "percentage" && v > 100) e.value = "A percentage can be at most 100.";
    if (f.description.length > 200) e.description = "Keep the campaign name under 200 characters.";
  }
  if (step >= 1) {
    if (f.maxUses && (!Number.isInteger(Number(f.maxUses)) || Number(f.maxUses) < 1)) e.maxUses = "Use a whole number, or leave blank for unlimited.";
    const pu = Number(f.perUser);
    if (!Number.isInteger(pu) || pu < 1 || pu > 100) e.perUser = "Between 1 and 100.";
    const s = f.startsAt ? new Date(f.startsAt).getTime() : null;
    const x = f.expiresAt ? new Date(f.expiresAt).getTime() : null;
    if (x != null && x <= now) e.expiresAt = "The expiry is in the past.";
    if (s != null && x != null && x <= s) e.expiresAt = "The expiry must be after the start.";
  }
  return e;
}

export function CouponWizard() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [f, setF] = useState<Form>({ code: "", description: "", type: "percentage", value: "25", plans: [], maxUses: "", perUser: "1", startsAt: "", expiresAt: "", visibility: "public" });
  const [touched, setTouched] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState<null | "draft" | "active">(null);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<Form>) => setF((cur) => ({ ...cur, ...p }));

  const now = Date.now();
  const errs = useMemo(() => errorsFor(f, step, now), [f, step, now]);
  const allErrs = errorsFor(f, 1, now);
  const stepErrs = Object.keys(errs).length > 0;

  async function generate() {
    setGenerating(true);
    try {
      const prefix = f.description.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "AC";
      const out = await adminApi<{ codes: string[] }>("/api/v1/admin/coupons/generate-codes", { method: "POST", body: JSON.stringify({ count: 1, prefix }) });
      if (out.codes[0]) set({ code: out.codes[0] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't generate a code.");
    } finally {
      setGenerating(false);
    }
  }

  function next() {
    setTouched(true);
    if (stepErrs) return;
    setTouched(false);
    setStep((s) => Math.min(s + 1, 2));
  }

  async function submit(status: "draft" | "active") {
    if (Object.keys(allErrs).length) {
      setStep(allErrs.code || allErrs.value || allErrs.description ? 0 : 1);
      setTouched(true);
      return;
    }
    setSaving(status);
    setError(null);
    try {
      const created = await adminApi<Coupon>("/api/v1/admin/coupons", {
        method: "POST",
        body: JSON.stringify({
          code: f.code.trim().toUpperCase(),
          type: f.type,
          value: Number(f.value),
          status,
          max_uses_per_user: Number(f.perUser || 1),
          ...(f.maxUses ? { max_uses: Number(f.maxUses) } : {}),
          ...(f.startsAt ? { starts_at: new Date(f.startsAt).toISOString() } : {}),
          ...(f.expiresAt ? { expires_at: new Date(f.expiresAt).toISOString() } : {}),
          visibility: f.visibility,
          ...(f.plans.length ? { applicable_plans: f.plans } : {}),
          ...(f.description.trim() ? { description: f.description.trim() } : {}),
        }),
      });
      router.push(`/admin/coupons/${created.id}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create the coupon.");
    } finally {
      setSaving(null);
    }
  }

  const show = (k: string) => (touched && errs[k] ? errs[k] : null);
  const valueLabel = f.type === "percentage" ? "Discount (%)" : f.type === "free_trial" ? "Trial length (days)" : "Bonus credits";

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link href="/admin/coupons" className="inline-flex items-center gap-1.5 text-sm text-[#94A3B8] hover:text-[#F5F7FA]"><ArrowLeft className="h-4 w-4" /> All coupons</Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#F5F7FA]">Create coupon</h1>
        <p className="mt-1 text-sm text-[#94A3B8]">Set up the discount, who can use it, then review before publishing.</p>
      </div>

      <ol className="flex items-center gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <button type="button" onClick={() => i < step && setStep(i)} disabled={i > step}
              className={cn("flex items-center gap-2 rounded-full py-1 pl-1 pr-3 text-xs font-medium", i === step ? "bg-[#54D045]/10 text-[#8fe383]" : i < step ? "text-[#CBD5E1] hover:bg-white/[0.04]" : "text-[#64748B]")}
              aria-current={i === step ? "step" : undefined}>
              <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-[11px]", i === step ? "bg-[#54D045] text-[#080E1B]" : i < step ? "bg-[#54D045]/20 text-[#8fe383]" : "bg-[#111B2B] ring-1 ring-[#263448]")}>
                {i < step ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn(i !== step && "hidden sm:inline")}>{s}</span>
            </button>
            {i < STEPS.length - 1 && <span className={cn("h-px flex-1", i < step ? "bg-[#54D045]/40" : "bg-[#263448]")} />}
          </li>
        ))}
      </ol>

      <section className="rounded-2xl border border-[#263448] bg-[#111B2B] p-5 sm:p-6">
        {step === 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Coupon code" error={show("code")} hint="Customers type this at checkout. Can't be changed later.">
              <div className="flex gap-2">
                <input value={f.code} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/\s/g, "") })} maxLength={16} placeholder="CREATOR20"
                  className={cn(inputCls, "font-mono uppercase")} aria-invalid={!!show("code")} />
                <button type="button" onClick={() => void generate()} disabled={generating} title="Generate a unique code"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#263448] px-3 text-xs text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50">
                  {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Generate
                </button>
              </div>
            </Field>
            <Field label="Campaign name" error={show("description")} hint="Optional. Shown in the admin to group coupons.">
              <input value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder="Diwali creator campaign" className={inputCls} />
            </Field>
            <Field label="Discount type">
              <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#263448] bg-[#0D1726] p-1" role="radiogroup">
                {(["percentage", "free_trial", "free_credits"] as const).map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={f.type === t}
                    onClick={() => set({ type: t, value: t === "percentage" ? "25" : t === "free_trial" ? "7" : "50" })}
                    className={cn("rounded-lg px-2 py-1.5 text-xs font-medium", f.type === t ? "bg-[#172438] text-[#F5F7FA]" : "text-[#94A3B8] hover:text-[#F5F7FA]")}>
                    {TYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            </Field>
            <Field label={valueLabel} error={show("value")} hint={f.type === "percentage" ? "1–100. Charged in INR at checkout." : f.type === "free_trial" ? "Days before the first charge." : "Added to the account after payment."}>
              <input type="number" min={1} max={f.type === "percentage" ? 100 : undefined} value={f.value} onChange={(e) => set({ value: e.target.value })} className={inputCls} aria-invalid={!!show("value")} />
            </Field>
            <p className="flex items-start gap-2 rounded-xl border border-[#263448] bg-[#0D1726] px-3 py-2.5 text-[11px] text-[#94A3B8] sm:col-span-2">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Fixed-amount discounts, minimum purchase and discount caps aren&apos;t supported: discounts are enforced by the payment provider at checkout, which only takes percentages from us.
            </p>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <fieldset className="sm:col-span-2">
              <legend className="mb-1.5 text-xs font-medium text-[#CBD5E1]">Eligible plans</legend>
              <div className="flex flex-wrap gap-2">
                {COUPON_PLAN_OPTIONS.map((p) => {
                  const on = f.plans.includes(p.id);
                  return (
                    <button key={p.id} type="button" aria-pressed={on} onClick={() => set({ plans: on ? f.plans.filter((x) => x !== p.id) : [...f.plans, p.id] })}
                      className={cn("inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs", on ? "border-[#54D045]/60 bg-[#54D045]/10 text-[#8fe383]" : "border-[#263448] text-[#CBD5E1] hover:bg-white/[0.04]")}>
                      {on && <Check className="h-3 w-3" />}{p.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-[11px] text-[#64748B]">{f.plans.length ? `Only ${plansText(f.plans)}.` : "None selected = every paid plan."}</p>
            </fieldset>
            <Field label="Maximum total redemptions" error={show("maxUses")} hint="Blank for unlimited.">
              <input type="number" min={1} value={f.maxUses} onChange={(e) => set({ maxUses: e.target.value })} placeholder="Unlimited" className={inputCls} />
            </Field>
            <Field label="Uses per customer" error={show("perUser")}>
              <input type="number" min={1} max={100} value={f.perUser} onChange={(e) => set({ perUser: e.target.value })} className={inputCls} />
            </Field>
            <Field label="Start date" hint="Blank to start as soon as it's active.">
              <input type="datetime-local" value={f.startsAt} onChange={(e) => set({ startsAt: e.target.value })} className={cn(inputCls, "[color-scheme:dark]")} />
            </Field>
            <Field label="Expiry date" error={show("expiresAt")} hint="Blank for no expiry.">
              <input type="datetime-local" value={f.expiresAt} onChange={(e) => set({ expiresAt: e.target.value })} className={cn(inputCls, "[color-scheme:dark]")} />
            </Field>
            <Field label="Visibility" hint="Private codes are never shown in banners; share them directly.">
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-[#263448] bg-[#0D1726] p-1" role="radiogroup">
                {(["public", "private"] as const).map((v) => (
                  <button key={v} type="button" role="radio" aria-checked={f.visibility === v} onClick={() => set({ visibility: v })}
                    className={cn("rounded-lg px-2 py-1.5 text-xs font-medium capitalize", f.visibility === v ? "bg-[#172438] text-[#F5F7FA]" : "text-[#94A3B8]")}>
                    {v}
                  </button>
                ))}
              </div>
            </Field>
            <p className="flex items-start gap-2 rounded-xl border border-[#263448] bg-[#0D1726] px-3 py-2.5 text-[11px] text-[#94A3B8] sm:col-span-2">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              &ldquo;New customers only&rdquo; and country restrictions aren&apos;t enforced at checkout yet, so they aren&apos;t offered here.
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-5 md:grid-cols-[260px_minmax(0,1fr)]">
            {/* Preview */}
            <div className="relative overflow-hidden rounded-2xl border border-dashed border-[#54D045]/50 bg-gradient-to-br from-[#54D045]/10 to-transparent p-5">
              <Ticket className="h-5 w-5 text-[#54D045]" />
              <p className="mt-3 text-2xl font-semibold text-[#F5F7FA]">{describeCoupon({ type: f.type, value: Number(f.value) || 0 })}</p>
              <p className="mt-0.5 text-xs text-[#94A3B8]">{plansText(f.plans)}</p>
              <p className="mt-4 inline-block rounded-lg bg-[#080E1B] px-3 py-1.5 font-mono text-sm font-semibold tracking-wider text-[#F5F7FA]">{f.code || "CODE"}</p>
              {f.description && <p className="mt-3 text-xs text-[#94A3B8]">{f.description}</p>}
            </div>
            <div className="space-y-4">
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <Fact k="Type" v={TYPE_LABEL[f.type]} />
                <Fact k="Visibility" v={f.visibility === "public" ? "Public" : "Private"} />
                <Fact k="Total redemptions" v={f.maxUses ? f.maxUses : "Unlimited"} />
                <Fact k="Per customer" v={f.perUser} />
                <Fact k="Starts" v={f.startsAt ? fmtDateTime(new Date(f.startsAt).toISOString()) : "When activated"} />
                <Fact k="Expires" v={f.expiresAt ? fmtDateTime(new Date(f.expiresAt).toISOString()) : "Never"} />
              </dl>
              {Object.keys(allErrs).length ? (
                <ul className="space-y-1 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/[0.06] p-3 text-xs text-[#F87171]">
                  {Object.values(allErrs).map((m) => <li key={m} className="flex items-start gap-1.5"><AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />{m}</li>)}
                </ul>
              ) : (
                <p className="flex items-center gap-1.5 text-xs text-[#8fe383]"><CheckCircle2 className="h-3.5 w-3.5" /> Dates and values look good.</p>
              )}
              <div className="rounded-xl border border-[#263448] bg-[#0D1726] p-3 text-xs">
                <p className="font-medium text-[#F5F7FA]">Payment provider</p>
                <p className="mt-1 text-[#94A3B8]">
                  {f.type === "percentage"
                    ? "Registered with Dodo Payments when you create it. If Dodo refuses, the coupon isn't created, so a code never discounts here but charges full price at checkout."
                    : f.type === "free_trial"
                      ? "Not registered with Dodo: the trial is passed to checkout when the code is applied."
                      : "Not registered with Dodo: credits are added by AutoClipr after the payment succeeds."}
                </p>
              </div>
            </div>
          </div>
        )}

        {error && <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/[0.08] px-3 py-2 text-sm text-[#FCA5A5]"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
      </section>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button type="button" onClick={() => void submit("draft")} disabled={!!saving || !CODE_RE.test(f.code)}
          className="h-10 rounded-xl border border-[#263448] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-40">
          {saving === "draft" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : "Save as draft"}
        </button>
        <div className="flex gap-2">
          {step > 0 && (
            <button type="button" onClick={() => setStep(step - 1)} disabled={!!saving}
              className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#263448] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] sm:flex-none">
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
          )}
          {step < 2 ? (
            <button type="button" onClick={next} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] sm:flex-none">
              Continue <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button type="button" onClick={() => void submit("active")} disabled={!!saving || Object.keys(allErrs).length > 0}
              className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#54D045] px-5 text-sm font-semibold text-[#080E1B] hover:bg-[#62dd52] disabled:opacity-40 sm:flex-none">
              {saving === "active" && <Loader2 className="h-4 w-4 animate-spin" />} Create coupon
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-[11px] text-[#F87171]">{error}</span> : hint && <span className="mt-1 block text-[11px] text-[#64748B]">{hint}</span>}
    </label>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-lg border border-[#263448] bg-[#0D1726] px-3 py-2">
      <dt className="text-[10px] uppercase tracking-wide text-[#64748B]">{k}</dt>
      <dd className="mt-0.5 text-[#F5F7FA]">{v}</dd>
    </div>
  );
}
