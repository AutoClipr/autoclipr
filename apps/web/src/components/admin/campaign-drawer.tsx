"use client";

/** Campaign details drawer, preview modal, and the actions both share. */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Copy, Eye, Loader2, Pencil, Play, RotateCcw, Send, Ticket, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ConfirmDialog, adminApi } from "./coupon-ui";
import { Skeleton } from "./ui";
import {
  Campaign, CampaignStatusBadge, EmailPreview, KIND_LABEL, SendConfirmDialog, Sheet, Stats, fmtWhen, pct, tzShort, useRendered, whenOf,
} from "./campaign-ui";

export type Tracking = { delivery: boolean; opens: boolean; clicks: boolean };
type Details = {
  campaign: Campaign & { coupon: { id: string; code: string; label: string } | null };
  stats: Stats;
  couponCheck: { ok: boolean; message: string } | null;
  recommendation: string | null;
  timeline: { at: string; label: string; detail?: string; tone?: "ok" | "warn" | "bad" }[];
};

/** The coupon code on a list row (string) or a details campaign ({ code }). */
export const couponCode = (c: Campaign): string | null => {
  const v = (c as { coupon?: string | { code: string } | null }).coupon;
  return !v ? null : typeof v === "string" ? v : v.code;
};

export type ActionKind = "edit" | "duplicate" | "preview" | "cancel" | "retry" | "send" | "run";

/** Which actions a campaign allows right now. */
export function actionsFor(c: Pick<Campaign, "kind" | "status">): ActionKind[] {
  const out: ActionKind[] = ["preview"];
  if (c.kind === "automated") return [...out, "run"];
  if (c.status === "draft" || c.status === "scheduled") out.push("edit", "send");
  out.push("duplicate");
  if (c.status === "failed" || c.status === "skipped") out.push("retry");
  if (c.status === "draft" || c.status === "scheduled" || c.status === "running") out.push("cancel");
  return out;
}

export const ACTION_LABEL: Record<ActionKind, string> = {
  edit: "Edit campaign", duplicate: "Duplicate campaign", preview: "Preview email", cancel: "Cancel campaign",
  retry: "Retry campaign", send: "Send now", run: "Run now",
};
export const ACTION_ICON: Record<ActionKind, React.ElementType> = { edit: Pencil, duplicate: Copy, preview: Eye, cancel: XCircle, retry: RotateCcw, send: Send, run: Play };

/**
 * Runs campaign actions with their confirmations. Render `dialogs` once; call
 * `start(kind, campaign)` from menus, the drawer or the preview.
 */
export function useCampaignActions({ onChanged, onEdit, onPreview }: { onChanged: () => void; onEdit: (c: Campaign) => void; onPreview: (c: Campaign) => void }) {
  const [pending, setPending] = useState<{ kind: ActionKind; c: Campaign; recipients: number | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const call = useCallback(async (kind: ActionKind, c: Campaign) => {
    setBusy(true);
    try {
      if (kind === "duplicate") {
        const copy = await adminApi<Campaign>(`/api/v1/admin/campaigns/${c.id}/duplicate`, { method: "POST" });
        toast.success("Duplicated as a draft.");
        onChanged();
        onEdit(copy);
      } else if (kind === "run") {
        const r = await adminApi<{ sent: number; failed: number; skipReason?: string; capReached?: boolean; remaining?: number }>("/api/v1/admin/campaigns/weekend/run", { method: "POST" });
        if (r.skipReason) toast.warning(`Skipped: ${r.skipReason}.`);
        else if (r.capReached) toast.warning("Today's sending limit is already used. The wave continues tomorrow.");
        else toast.success(`Sent ${r.sent}${r.failed ? `, ${r.failed} failed` : ""}.${r.remaining ? ` ${r.remaining} left for the next days.` : ""}`);
        onChanged();
      } else {
        const path = kind === "send" ? "send-now" : kind;
        await adminApi(`/api/v1/admin/campaigns/${c.id}/${path}`, { method: "POST" });
        toast.success(kind === "send" ? "Campaign is sending." : kind === "cancel" ? "Campaign cancelled." : "Retry started.");
        onChanged();
      }
      setPending(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }, [onChanged, onEdit]);

  const start = useCallback((kind: ActionKind, c: Campaign) => {
    if (kind === "edit") return onEdit(c);
    if (kind === "preview") return onPreview(c);
    if (kind === "duplicate") return void call(kind, c);
    setPending({ kind, c, recipients: null });
    if (kind === "send" || kind === "run" || kind === "retry") {
      adminApi<{ count: number }>(`/api/v1/admin/campaigns/audience-estimate?audience=${c.audience ?? "free"}`)
        .then((r) => setPending((p) => (p && p.c.id === c.id ? { ...p, recipients: r.count } : p)))
        .catch(() => undefined);
    }
  }, [call, onEdit, onPreview]);

  const dialogs = pending && (
    pending.kind === "cancel" ? (
      <ConfirmDialog title={`Cancel ${pending.c.name}?`} danger busy={busy} confirmLabel="Cancel campaign"
        body={pending.c.status === "running" ? "Sending stops. People who already received it keep their email; nobody else gets it." : "It won't be sent. You can duplicate it later to send something similar."}
        onConfirm={() => void call("cancel", pending.c)} onCancel={() => setPending(null)} />
    ) : (
      <SendConfirmDialog name={pending.c.name} subject={pending.c.subject ?? (pending.kind === "run" ? "Weekend offer (from the featured coupon)" : null)}
        recipients={pending.recipients} coupon={couponCode(pending.c) ?? (pending.kind === "run" ? "Featured public coupon" : null)}
        action={pending.kind === "run" ? "Run the weekend offer now (within today's limit)" : pending.kind === "retry" ? "Retry: send to everyone not reached yet" : "Send now"}
        busy={busy} onConfirm={() => void call(pending.kind, pending.c)} onCancel={() => setPending(null)} />
    )
  );
  return { start, dialogs };
}

/* ── Preview modal ─────────────────────────────────────────────────── */

export function CampaignPreview({ campaign, onClose, onAction }: { campaign: Campaign; onClose: () => void; onAction: (k: ActionKind, c: Campaign) => void }) {
  const r = useRendered({ campaignId: campaign.id }, 0);
  const [count, setCount] = useState<number | null>(null);
  const [testing, setTesting] = useState(false);
  const allowed = actionsFor(campaign);
  useEffect(() => {
    adminApi<{ count: number }>(`/api/v1/admin/campaigns/audience-estimate?audience=${campaign.audience ?? "free"}`).then((x) => setCount(x.count)).catch(() => undefined);
  }, [campaign.audience]);
  const sendTest = async () => {
    setTesting(true);
    try {
      const x = await adminApi<{ sentTo: string }>("/api/v1/admin/campaigns/test-email", { method: "POST", body: JSON.stringify({ campaignId: campaign.id }) });
      toast.success(`Test email sent to ${x.sentTo}.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the test email.");
    } finally {
      setTesting(false);
    }
  };
  const coupon = couponCode(campaign);
  return (
    <Sheet title={`Preview · ${campaign.name}`} onClose={onClose} wide>
      <div className="grid gap-5 p-5 lg:grid-cols-[280px_1fr]">
        <dl className="space-y-3 text-sm">
          {[
            ["Campaign", campaign.name],
            ["Subject", r.data?.subject ?? campaign.subject ?? "—"],
            ["Preview text", campaign.preview_text || "—"],
            ["Coupon", coupon ?? (campaign.kind === "automated" ? "Featured public coupon at send time" : "None")],
            ["Audience", `${campaign.audience_label}${count != null ? ` · ${count.toLocaleString("en-IN")} users` : ""}`],
            ["Scheduled", `${fmtWhen(whenOf(campaign), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} ${tzShort()}`],
          ].map(([k, v]) => (
            <div key={k}><dt className="text-[11px] uppercase tracking-wide text-[#64748B]">{k}</dt><dd className="mt-0.5 break-words text-[#F8FAFC]">{v}</dd></div>
          ))}
        </dl>
        <EmailPreview rendered={r.data} loading={r.loading} error={r.error} previewText={campaign.preview_text} />
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-[#263449] px-5 py-3">
        <button type="button" onClick={onClose} className="h-9 rounded-lg border border-[#263449] px-4 text-sm text-[#CBD5E1] hover:bg-[#172235]">Close Preview</button>
        {allowed.includes("edit") && <button type="button" onClick={() => onAction("edit", campaign)} className="h-9 rounded-lg border border-[#263449] px-4 text-sm text-[#CBD5E1] hover:bg-[#172235]">Edit Campaign</button>}
        {campaign.kind !== "automated" && (
          <button type="button" onClick={() => void sendTest()} disabled={testing} className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#263449] px-4 text-sm text-[#CBD5E1] hover:bg-[#172235] disabled:opacity-50">
            {testing && <Loader2 className="h-4 w-4 animate-spin" />} Send Test Email
          </button>
        )}
        {(allowed.includes("send") || allowed.includes("run")) && (
          <button type="button" onClick={() => onAction(allowed.includes("send") ? "send" : "run", campaign)} className="h-9 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52]">Send Campaign</button>
        )}
      </div>
    </Sheet>
  );
}

/* ── Drawer ────────────────────────────────────────────────────────── */

export function CampaignDrawer({ id, tracking, refreshKey, onClose, onAction }: { id: string; tracking: Tracking | null; refreshKey: number; onClose: () => void; onAction: (k: ActionKind, c: Campaign) => void }) {
  const [d, setD] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setD(await adminApi<Details>(`/api/v1/admin/campaigns/${id}/details`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the campaign.");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const c = d?.campaign;
  const s = d?.stats;
  const r = useRendered(c ? { campaignId: c.id } : null, 0);
  const tracked = (on: boolean | undefined, n: number, base: number) => (on ? `${n.toLocaleString("en-IN")} (${pct(n, base)})` : "Not tracked");

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Campaign details" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-[#263449] bg-[#0D1726] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#263449] px-5 py-4">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">Campaign details</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F8FAFC]"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && <div className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 p-3 text-sm text-[#F87171]">{error} <button type="button" onClick={() => void load()} className="ml-2 underline">Retry</button></div>}
          {!d && !error && <div className="space-y-3"><Skeleton className="h-20" /><Skeleton className="h-28" /><Skeleton className="h-64" /></div>}
          {c && s && d && (
            <>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-semibold text-[#F8FAFC]">{c.name}</h3>
                  <CampaignStatusBadge status={c.status} reason={c.skip_reason} />
                  <span className="rounded-full border border-[#263449] px-2 py-0.5 text-[11px] text-[#94A3B8]">{KIND_LABEL[c.kind]}</span>
                </div>
                {c.description && <p className="mt-1 text-sm text-[#94A3B8]">{c.description}</p>}
              </div>

              {(c.status === "skipped" || c.status === "failed") && (
                <div className={cn("space-y-2 rounded-xl border p-4", c.status === "skipped" ? "border-[#F59E0B]/30 bg-[#F59E0B]/[0.07]" : "border-[#EF4444]/30 bg-[#EF4444]/[0.07]")}>
                  <p className={cn("flex items-center gap-2 text-sm font-semibold", c.status === "skipped" ? "text-[#FBBF24]" : "text-[#F87171]")}>
                    <AlertTriangle className="h-4 w-4" /> {c.status === "skipped" ? "Skipped — nothing was sent" : "Failed"}
                  </p>
                  <p className="text-sm text-[#F8FAFC]">{c.skip_reason ?? c.last_error ?? "No reason was recorded."}</p>
                  {d.recommendation && <p className="text-xs text-[#94A3B8]"><span className="font-medium text-[#CBD5E1]">Recommended:</span> {d.recommendation}</p>}
                  <Link href="/admin/coupons" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#54D045] hover:underline"><Ticket className="h-3.5 w-3.5" /> View eligible coupons</Link>
                </div>
              )}
              {d.couponCheck && (
                <p className={cn("flex gap-2 rounded-lg border p-3 text-xs", d.couponCheck.ok ? "border-[#22C55E]/25 bg-[#22C55E]/[0.06] text-[#86EFAC]" : "border-[#F59E0B]/30 bg-[#F59E0B]/[0.06] text-[#FBBF24]")}>
                  {d.couponCheck.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                  <span><span className="font-semibold">Coupon check (now):</span> {d.couponCheck.message}</span>
                </p>
              )}

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Overview</h4>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {[
                    ["Type", c.kind === "automated" ? "Automated weekend offer" : KIND_LABEL[c.kind]],
                    ["Audience", c.audience_label],
                    ["Created", fmtWhen(c.created_at)],
                    ["Scheduled", `${fmtWhen(whenOf(c), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} ${tzShort()}`],
                    ["Started", fmtWhen(c.started_at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })],
                    ["Completed", fmtWhen(c.completed_at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })],
                  ].map(([k, v]) => <div key={k}><dt className="text-[11px] text-[#64748B]">{k}</dt><dd className="text-[#F8FAFC]">{v}</dd></div>)}
                </dl>
              </section>

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Performance</h4>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {[
                    ["Recipients", s.recipients.toLocaleString("en-IN")],
                    ["Sent", s.sent.toLocaleString("en-IN")],
                    ["Delivered", tracked(tracking?.delivery, s.delivered, s.sent)],
                    ["Not sent (errors)", s.failed.toLocaleString("en-IN")],
                    ["Opens", tracked(tracking?.opens, s.opened, s.delivered || s.sent)],
                    ["Clicks", `${s.clicked.toLocaleString("en-IN")} (${pct(s.clicked, s.sent)})`],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-lg border border-[#263449] bg-[#121B2B] p-3">
                      <p className="text-[11px] text-[#94A3B8]">{k}</p>
                      <p className={cn("mt-1 text-sm font-semibold tabular-nums", v === "Not tracked" ? "text-[#64748B]" : "text-[#F8FAFC]")}>{v}</p>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-[#64748B]">Bounces aren&apos;t reported by the email provider integration yet, so they aren&apos;t shown.</p>
              </section>

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Email content</h4>
                <dl className="mb-3 space-y-1 text-sm">
                  <div className="flex gap-2"><dt className="w-24 shrink-0 text-[#64748B]">Subject</dt><dd className="text-[#F8FAFC]">{r.data?.subject ?? c.subject ?? "—"}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 shrink-0 text-[#64748B]">Preview text</dt><dd className="text-[#F8FAFC]">{c.preview_text || "—"}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 shrink-0 text-[#64748B]">Coupon</dt><dd className="text-[#F8FAFC]">{c.coupon ? `${c.coupon.code} (${c.coupon.label})` : c.kind === "automated" ? "Featured public coupon at send time" : "None"}</dd></div>
                </dl>
                <EmailPreview rendered={r.data} loading={r.loading} error={r.error} compact />
              </section>

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">Activity</h4>
                <ol className="space-y-2.5">
                  {d.timeline.map((e, i) => (
                    <li key={i} className="flex gap-2.5 text-xs">
                      <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", e.tone === "ok" ? "bg-[#22C55E]" : e.tone === "warn" ? "bg-[#F59E0B]" : e.tone === "bad" ? "bg-[#EF4444]" : "bg-[#3B82F6]")} />
                      <span>
                        <span className="text-[#F8FAFC]">{e.label}</span>
                        <span className="block text-[#64748B]">{fmtWhen(e.at, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })}{e.detail && ` · ${e.detail}`}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            </>
          )}
        </div>
        {c && (
          <div className="flex flex-wrap gap-2 border-t border-[#263449] px-5 py-3">
            {actionsFor(c).map((k) => {
              const Icon = ACTION_ICON[k];
              const primary = k === "send" || k === "run";
              return (
                <button key={k} type="button" onClick={() => onAction(k, c)}
                  className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs", primary ? "bg-[#54D045] font-semibold text-[#070D1A] hover:bg-[#62dd52]" : k === "cancel" ? "border border-[#EF4444]/40 text-[#F87171] hover:bg-[#EF4444]/10" : "border border-[#263449] text-[#CBD5E1] hover:bg-[#172235]")}>
                  <Icon className="h-3.5 w-3.5" /> {ACTION_LABEL[k]}
                </button>
              );
            })}
          </div>
        )}
      </aside>
    </div>
  );
}
