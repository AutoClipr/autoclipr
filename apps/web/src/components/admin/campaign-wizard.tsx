"use client";

/** Four-step create / edit wizard for admin email campaigns. */

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Loader2, Mail, Repeat, Send, Users } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { adminApi } from "./coupon-ui";
import {
  AUDIENCE_OPTIONS, Audience, Campaign, EmailPreview, SendConfirmDialog, Sheet, browserTz, fmtWhen, newKey, tzShort, useRendered,
} from "./campaign-ui";

type Coupon = { id: string; code: string; label: string; visibility: string; expires_at: string | null };
type Form = {
  name: string; kind: "one_time" | "recurring"; subject: string; previewText: string; description: string;
  audience: Audience; headline: string; body: string; template: "announcement" | "offer"; couponId: string;
  ctaLabel: string; ctaPath: string; when: "now" | "later"; sendAt: string;
};

const STEPS = ["Campaign setup", "Audience", "Email content", "Schedule & review"];
const input = "h-10 w-full rounded-lg border border-[#263449] bg-[#0D1726] px-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none";
const label = "mb-1.5 block text-xs font-medium text-[#94A3B8]";

/** yyyy-MM-ddTHH:mm in the browser's timezone, for datetime-local inputs. */
const localInput = (d: Date) => {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
};

function initialForm(c?: Campaign | null, date?: string | null): Form {
  const def = new Date(Date.now() + 3600_000);
  def.setMinutes(0, 0, 0);
  if (date) {
    const d = new Date(`${date}T10:00:00`);
    if (d.getTime() > Date.now()) def.setTime(d.getTime());
  }
  return {
    name: c?.name ?? "",
    kind: c?.recurrence === "weekly" ? "recurring" : "one_time",
    subject: c?.subject ?? "",
    previewText: c?.preview_text ?? "",
    description: c?.description ?? "",
    audience: c?.audience ?? "free",
    headline: c?.headline ?? "",
    body: c?.body ?? "",
    template: c?.template ?? "announcement",
    couponId: c?.coupon_id ?? "",
    ctaLabel: c?.cta_label ?? "Upgrade now",
    ctaPath: c?.cta_path ?? "/pricing",
    when: "later",
    sendAt: localInput(c?.send_at && new Date(c.send_at).getTime() > Date.now() ? new Date(c.send_at) : def),
  };
}

export function CampaignWizard({ campaign, date, onClose, onSaved }: { campaign?: Campaign | null; date?: string | null; onClose: () => void; onSaved: (c: Campaign) => void }) {
  const editing = !!campaign;
  const [step, setStep] = useState(0);
  const [f, setF] = useState<Form>(() => initialForm(campaign, date));
  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [counts, setCounts] = useState<Partial<Record<Audience, number>>>({});
  const [busy, setBusy] = useState<null | "draft" | "schedule" | "now" | "test">(null);
  const [confirm, setConfirm] = useState(false);
  const [key] = useState(newKey);
  const tz = useMemo(browserTz, []);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    adminApi<Coupon[]>("/api/v1/admin/campaigns/eligible-coupons").then(setCoupons).catch(() => setCoupons([]));
    for (const a of AUDIENCE_OPTIONS) {
      adminApi<{ count: number }>(`/api/v1/admin/campaigns/audience-estimate?audience=${a.id}`)
        .then((r) => setCounts((c) => ({ ...c, [a.id]: r.count })))
        .catch(() => undefined);
    }
  }, []);

  const content = {
    subject: f.subject, previewText: f.previewText, headline: f.headline, body: f.body, template: f.template,
    couponId: f.template === "offer" && f.couponId ? f.couponId : null, ctaLabel: f.ctaLabel || null, ctaPath: f.ctaPath || null,
  };
  const preview = useRendered(step >= 2 ? content : null);
  const coupon = coupons?.find((c) => c.id === f.couponId) ?? null;
  const recipients = counts[f.audience] ?? null;

  const stepError = (s: number): string | null => {
    if (s === 0) {
      if (!f.name.trim()) return "Give the campaign a name.";
      if (!f.subject.trim()) return "Add an email subject.";
    }
    if (s === 2) {
      if (!f.body.trim()) return "Write the email body.";
      if (f.template === "offer" && !f.couponId) return "Pick the coupon this offer advertises.";
      if (f.ctaLabel.trim() && !/^\/(?!\/)/.test(f.ctaPath.trim())) return "The button link must be a path on AutoClipr, like /pricing.";
    }
    if (s === 3 && (f.when === "later" || f.kind === "recurring")) {
      const t = new Date(f.sendAt).getTime();
      if (Number.isNaN(t)) return "Choose when to send.";
      if (t < Date.now()) return "The send time is in the past.";
    }
    return null;
  };
  const err = stepError(step);

  const save = async (mode: "draft" | "schedule" | "now") => {
    setBusy(mode);
    try {
      const body = {
        name: f.name.trim(), description: f.description.trim() || null, ...content,
        audience: f.audience, recurrence: f.kind === "recurring" ? "weekly" : "none",
        mode, sendAt: mode === "schedule" ? new Date(f.sendAt).toISOString() : null, timezone: tz,
        ...(editing ? {} : { idempotencyKey: key }),
      };
      const saved = await adminApi<Campaign>(editing ? `/api/v1/admin/campaigns/${campaign!.id}` : "/api/v1/admin/campaigns", {
        method: editing ? "PATCH" : "POST", body: JSON.stringify(body),
      });
      toast.success(mode === "draft" ? "Draft saved." : mode === "now" ? "Campaign is sending. Progress shows in the table." : `Campaign scheduled for ${fmtWhen(saved.send_at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.`);
      onSaved(saved);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the campaign.");
      setBusy(null);
      setConfirm(false);
    }
  };

  const sendTest = async () => {
    setBusy("test");
    try {
      const r = await adminApi<{ sentTo: string }>("/api/v1/admin/campaigns/test-email", { method: "POST", body: JSON.stringify(content) });
      toast.success(`Test email sent to ${r.sentTo}.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the test email.");
    } finally {
      setBusy(null);
    }
  };

  const sendLater = f.kind === "recurring" || f.when === "later";

  return (
    <Sheet title={editing ? `Edit ${campaign!.name}` : "Create campaign"} onClose={() => !busy && onClose()} wide>
      {/* Stepper */}
      <ol className="flex gap-1 overflow-x-auto border-b border-[#263449] px-5 py-3">
        {STEPS.map((s, i) => (
          <li key={s} className="flex shrink-0 items-center gap-2">
            <button type="button" disabled={i > step && !!stepError(step)} onClick={() => i < step || !stepError(step) ? setStep(Math.min(i, step + 1)) : undefined}
              className={cn("flex items-center gap-2 rounded-lg px-2 py-1 text-xs", i === step ? "text-[#F8FAFC]" : "text-[#64748B]")} aria-current={i === step ? "step" : undefined}>
              <span className={cn("flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-semibold", i < step ? "border-[#54D045] bg-[#54D045] text-[#070D1A]" : i === step ? "border-[#54D045] text-[#54D045]" : "border-[#263449]")}>
                {i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              {s}
            </button>
            {i < STEPS.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-[#263449]" />}
          </li>
        ))}
      </ol>

      <div className="p-5">
        {step === 0 && (
          <div className="mx-auto max-w-xl space-y-4">
            <div><label className={label} htmlFor="c-name">Campaign name</label><input id="c-name" autoFocus value={f.name} maxLength={120} onChange={(e) => set("name", e.target.value)} placeholder="December launch announcement" className={input} /></div>
            <div>
              <span className={label}>Campaign type</span>
              <div className="grid grid-cols-2 gap-2">
                {([["one_time", "One-time", "Sent once, now or at a set time.", Send], ["recurring", "Recurring", "Sent every week at the same time.", Repeat]] as const).map(([k, l, h, Icon]) => (
                  <button key={k} type="button" aria-pressed={f.kind === k} onClick={() => set("kind", k)}
                    className={cn("rounded-xl border p-3 text-left", f.kind === k ? "border-[#54D045]/60 bg-[#54D045]/[0.06]" : "border-[#263449] hover:bg-[#172235]")}>
                    <Icon className="mb-2 h-4 w-4 text-[#54D045]" />
                    <p className="text-sm font-medium text-[#F8FAFC]">{l}</p>
                    <p className="text-xs text-[#94A3B8]">{h}</p>
                  </button>
                ))}
              </div>
            </div>
            <div><label className={label} htmlFor="c-subj">Email subject</label><input id="c-subj" value={f.subject} maxLength={150} onChange={(e) => set("subject", e.target.value)} placeholder="Your clips just got faster" className={input} /><p className="mt-1 text-[11px] text-[#64748B]">Use {"{{name}}"} for the recipient&apos;s first name.</p></div>
            <div><label className={label} htmlFor="c-pre">Preview text</label><input id="c-pre" value={f.previewText} maxLength={200} onChange={(e) => set("previewText", e.target.value)} placeholder="Shown next to the subject in most inboxes" className={input} /></div>
            <div><label className={label} htmlFor="c-desc">Description (internal)</label><textarea id="c-desc" value={f.description} maxLength={500} rows={2} onChange={(e) => set("description", e.target.value)} placeholder="What this campaign is for" className={cn(input, "h-auto py-2")} /></div>
          </div>
        )}

        {step === 1 && (
          <div className="mx-auto max-w-xl space-y-2">
            {AUDIENCE_OPTIONS.map((a) => (
              <button key={a.id} type="button" aria-pressed={f.audience === a.id} onClick={() => set("audience", a.id)}
                className={cn("flex w-full items-center gap-3 rounded-xl border p-3 text-left", f.audience === a.id ? "border-[#54D045]/60 bg-[#54D045]/[0.06]" : "border-[#263449] hover:bg-[#172235]")}>
                <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", f.audience === a.id ? "border-[#54D045]" : "border-[#64748B]")}>{f.audience === a.id && <span className="h-2 w-2 rounded-full bg-[#54D045]" />}</span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-[#F8FAFC]">{a.label}</span><span className="block text-xs text-[#94A3B8]">{a.help}</span></span>
                <span className="shrink-0 text-right text-xs tabular-nums text-[#CBD5E1]">{counts[a.id] == null ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#64748B]" /> : `${counts[a.id]!.toLocaleString("en-IN")} users`}</span>
              </button>
            ))}
            <p className="pt-2 text-xs text-[#64748B]">
              Counts include only users with an email address and email notifications on. Anyone who unsubscribed from the newsletter is removed at send time, so the final number can be a little lower.
              Custom audiences (by segment or list) aren&apos;t supported yet.
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {([["announcement", "Announcement", "Text and a button."], ["offer", "Offer", "Adds a coupon code block."]] as const).map(([k, l, h]) => (
                  <button key={k} type="button" aria-pressed={f.template === k} onClick={() => set("template", k)}
                    className={cn("rounded-xl border p-3 text-left", f.template === k ? "border-[#54D045]/60 bg-[#54D045]/[0.06]" : "border-[#263449] hover:bg-[#172235]")}>
                    <p className="text-sm font-medium text-[#F8FAFC]">{l}</p><p className="text-xs text-[#94A3B8]">{h}</p>
                  </button>
                ))}
              </div>
              <div><label className={label} htmlFor="c-subj2">Email subject</label><input id="c-subj2" value={f.subject} maxLength={150} onChange={(e) => set("subject", e.target.value)} className={input} /></div>
              <div><label className={label} htmlFor="c-pre2">Preview text</label><input id="c-pre2" value={f.previewText} maxLength={200} onChange={(e) => set("previewText", e.target.value)} className={input} /></div>
              <div><label className={label} htmlFor="c-head">Headline</label><input id="c-head" value={f.headline} maxLength={150} onChange={(e) => set("headline", e.target.value)} placeholder="Defaults to the subject" className={input} /></div>
              <div>
                <label className={label} htmlFor="c-body">Email body</label>
                <textarea id="c-body" value={f.body} maxLength={10000} rows={9} onChange={(e) => set("body", e.target.value)}
                  placeholder={"Hi {{name}},\n\nWrite your message. Leave a blank line between paragraphs."} className={cn(input, "h-auto py-2 leading-relaxed")} />
                <p className="mt-1 text-[11px] text-[#64748B]">Plain text. Blank lines start new paragraphs; {"{{name}}"} becomes the first name.</p>
              </div>
              {f.template === "offer" && (
                <div>
                  <label className={label} htmlFor="c-coupon">Coupon</label>
                  <select id="c-coupon" value={f.couponId} onChange={(e) => set("couponId", e.target.value)} className={input}>
                    <option value="">{coupons == null ? "Loading coupons…" : coupons.length ? "Choose a coupon" : "No active coupons"}</option>
                    {coupons?.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.label}{c.visibility === "private" ? " · private" : ""}{c.expires_at ? ` · until ${fmtWhen(c.expires_at)}` : ""}</option>)}
                  </select>
                  <p className="mt-1 text-[11px] text-[#64748B]">The coupon is checked again when the campaign sends. If it has expired by then, the campaign is skipped, not sent.</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <div><label className={label} htmlFor="c-ctal">Button text</label><input id="c-ctal" value={f.ctaLabel} maxLength={40} onChange={(e) => set("ctaLabel", e.target.value)} placeholder="Leave empty for no button" className={input} /></div>
                <div><label className={label} htmlFor="c-ctap">Button link</label><input id="c-ctap" value={f.ctaPath} maxLength={300} onChange={(e) => set("ctaPath", e.target.value)} placeholder="/pricing" className={input} /></div>
              </div>
              <p className="text-[11px] text-[#64748B]">Button clicks are tracked. Links to /pricing on an offer apply the coupon automatically.</p>
            </div>
            <EmailPreview rendered={preview.data} loading={preview.loading} error={preview.error} previewText={f.previewText} />
          </div>
        )}

        {step === 3 && (
          <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
            <div className="space-y-4">
              {f.kind === "recurring" ? (
                <div className="rounded-xl border border-[#263449] p-3">
                  <p className="flex items-center gap-2 text-sm font-medium text-[#F8FAFC]"><Repeat className="h-4 w-4 text-[#54D045]" /> Recurring every week</p>
                  <label className={cn(label, "mt-3")} htmlFor="c-at">First send</label>
                  <input id="c-at" type="datetime-local" value={f.sendAt} onChange={(e) => set("sendAt", e.target.value)} className={cn(input, "[color-scheme:dark]")} />
                  <p className="mt-1 text-[11px] text-[#64748B]">Each send books the next one for the same time a week later. Cancel any occurrence to stop the series.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {([["now", "Send immediately", "Starts within a minute of confirming."], ["later", "Schedule for later", "Pick a date and time."]] as const).map(([k, l, h]) => (
                    <button key={k} type="button" aria-pressed={f.when === k} onClick={() => set("when", k)}
                      className={cn("flex w-full items-start gap-3 rounded-xl border p-3 text-left", f.when === k ? "border-[#54D045]/60 bg-[#54D045]/[0.06]" : "border-[#263449] hover:bg-[#172235]")}>
                      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", f.when === k ? "border-[#54D045]" : "border-[#64748B]")}>{f.when === k && <span className="h-2 w-2 rounded-full bg-[#54D045]" />}</span>
                      <span><span className="block text-sm font-medium text-[#F8FAFC]">{l}</span><span className="block text-xs text-[#94A3B8]">{h}</span></span>
                    </button>
                  ))}
                  {f.when === "later" && <input type="datetime-local" aria-label="Send at" value={f.sendAt} onChange={(e) => set("sendAt", e.target.value)} className={cn(input, "[color-scheme:dark]")} />}
                </div>
              )}

              <dl className="divide-y divide-[#263449] rounded-xl border border-[#263449] bg-[#121B2B] text-sm">
                {[
                  ["Audience", AUDIENCE_OPTIONS.find((a) => a.id === f.audience)?.label],
                  ["Estimated recipients", recipients == null ? "Counting…" : recipients.toLocaleString("en-IN")],
                  ["Subject", f.subject || "—"],
                  ["Coupon", f.template === "offer" ? (coupon ? `${coupon.code} (${coupon.label})` : "—") : "None"],
                  ["Sends", sendLater ? `${fmtWhen(new Date(f.sendAt).toISOString(), { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })}${f.kind === "recurring" ? ", then weekly" : ""}` : "Immediately after confirmation"],
                  ["Timezone", `${tz} (${tzShort(tz)})`],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 px-3 py-2"><dt className="text-[#94A3B8]">{k}</dt><dd className="text-right text-[#F8FAFC]">{v}</dd></div>
                ))}
              </dl>
              <p className="text-[11px] text-[#64748B]">Sending respects the daily email limit. Large audiences continue the next day automatically; nobody gets the same campaign twice.</p>
              <button type="button" onClick={() => void sendTest()} disabled={!!busy || !f.subject.trim() || !f.body.trim()}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50">
                {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Send test email to me
              </button>
            </div>
            <EmailPreview rendered={preview.data} loading={preview.loading} error={preview.error} previewText={f.previewText} compact />
          </div>
        )}
      </div>

      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#263449] bg-[#0B1220] px-5 py-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void save("draft")} disabled={!!busy || !f.name.trim()} className="h-9 rounded-lg px-3 text-sm text-[#94A3B8] hover:text-[#F8FAFC] disabled:opacity-50">
            {busy === "draft" ? "Saving…" : "Save as Draft"}
          </button>
          {err && <span className="text-xs text-[#F87171]">{err}</span>}
        </div>
        <div className="flex gap-2">
          {step > 0 && <button type="button" onClick={() => setStep(step - 1)} disabled={!!busy} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235]"><ChevronLeft className="h-4 w-4" /> Back</button>}
          {step < 3 ? (
            <button type="button" onClick={() => setStep(step + 1)} disabled={!!err} className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52] disabled:opacity-50">
              Next <ChevronRight className="h-4 w-4" />
            </button>
          ) : sendLater ? (
            <button type="button" onClick={() => void save("schedule")} disabled={!!busy || !!err} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52] disabled:opacity-50">
              {busy === "schedule" && <Loader2 className="h-4 w-4 animate-spin" />} Schedule Campaign
            </button>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} disabled={!!busy || !!err} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52] disabled:opacity-50">
              <Users className="h-4 w-4" /> Send Campaign Now
            </button>
          )}
        </div>
      </div>

      {confirm && (
        <SendConfirmDialog name={f.name} subject={f.subject} recipients={recipients} coupon={f.template === "offer" ? coupon?.code ?? null : null}
          action={`Email ${AUDIENCE_OPTIONS.find((a) => a.id === f.audience)?.label.toLowerCase()} now`} busy={busy === "now"}
          onConfirm={() => void save("now")} onCancel={() => setConfirm(false)} />
      )}
    </Sheet>
  );
}
