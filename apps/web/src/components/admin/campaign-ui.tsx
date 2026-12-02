"use client";

/** Shared types and pieces for the admin email campaign pages. */

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Monitor, Smartphone, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { adminApi } from "./coupon-ui";

export type CampaignStatus = "draft" | "scheduled" | "running" | "completed" | "skipped" | "failed" | "cancelled";
export type Audience = "free" | "all" | "creator" | "pro" | "business";
export type Stats = { recipients: number; sent: number; delivered: number; opened: number; clicked: number; failed: number };

export type Campaign = {
  id: string;
  name: string;
  type: string;
  kind: "automated" | "one_time" | "recurring";
  status: CampaignStatus;
  scheduled_for: string;
  send_at: string | null;
  timezone: string | null;
  skip_reason: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  cancelled_at: string | null;
  description: string | null;
  subject: string | null;
  preview_text: string | null;
  headline: string | null;
  body: string | null;
  template: "announcement" | "offer" | null;
  coupon_id: string | null;
  cta_label: string | null;
  cta_path: string | null;
  audience: Audience | null;
  audience_label: string;
  recurrence: "none" | "weekly";
  last_error: string | null;
};
export type CampaignListRow = Campaign & { coupon: string | null; stats: Stats };

export const AUDIENCE_OPTIONS: { id: Audience; label: string; help: string }[] = [
  { id: "free", label: "Free plan users", help: "Everyone on the free (Starter) plan. Same audience as the weekend offer." },
  { id: "all", label: "All eligible users", help: "Every user with email notifications on, on any plan." },
  { id: "creator", label: "Creator plan users", help: "Users currently subscribed to Creator." },
  { id: "pro", label: "Pro plan users", help: "Users currently subscribed to Pro." },
  { id: "business", label: "Business plan users", help: "Users currently subscribed to Business." },
];

export const KIND_LABEL: Record<Campaign["kind"], string> = { automated: "Automated", one_time: "One-time", recurring: "Recurring" };

const STATUS: Record<CampaignStatus, { label: string; cls: string; dot: string; color: string }> = {
  draft: { label: "Draft", cls: "bg-white/[0.06] text-[#94A3B8]", dot: "bg-[#94A3B8]", color: "#94A3B8" },
  scheduled: { label: "Scheduled", cls: "bg-[#3B82F6]/15 text-[#93C5FD]", dot: "bg-[#3B82F6]", color: "#3B82F6" },
  running: { label: "Running", cls: "bg-[#54D045]/12 text-[#8fe383]", dot: "bg-[#54D045]", color: "#54D045" },
  completed: { label: "Completed", cls: "bg-[#22C55E]/10 text-[#86EFAC]", dot: "bg-[#22C55E]", color: "#22C55E" },
  skipped: { label: "Skipped", cls: "bg-[#F59E0B]/12 text-[#FBBF24]", dot: "bg-[#F59E0B]", color: "#F59E0B" },
  failed: { label: "Failed", cls: "bg-[#EF4444]/10 text-[#F87171]", dot: "bg-[#EF4444]", color: "#EF4444" },
  cancelled: { label: "Cancelled", cls: "bg-white/[0.05] text-[#64748B]", dot: "bg-[#64748B]", color: "#64748B" },
};
export const statusColor = (s: string) => STATUS[s as CampaignStatus]?.color ?? "#94A3B8";
export const statusLabel = (s: string) => STATUS[s as CampaignStatus]?.label ?? s;

export function CampaignStatusBadge({ status, reason }: { status: string; reason?: string | null }) {
  const s = STATUS[status as CampaignStatus] ?? STATUS.draft;
  return (
    <span title={reason ?? undefined} className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", s.cls)}>
      {status === "skipped" ? <AlertTriangle className="h-3 w-3" /> : <span className={cn("h-1.5 w-1.5 rounded-full", s.dot)} />}
      {s.label}
    </span>
  );
}

export const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
export const tzShort = (tz = browserTz()) => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
};
export const fmtWhen = (iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-IN", opts);
};
export const fmtTime = (iso: string | null | undefined) => fmtWhen(iso, { hour: "numeric", minute: "2-digit" });
/** When the campaign goes (or went) out. Automated waves run at 09:00 UTC. */
export const whenOf = (c: Pick<Campaign, "send_at" | "scheduled_for">) => c.send_at ?? `${c.scheduled_for}T09:00:00.000Z`;
export const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 1000) / 10}%` : "—");

export const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16));

/* ── Email preview (server-rendered, sandboxed) ────────────────────── */

export type RenderInput = Record<string, unknown> & { campaignId?: string };
export type Rendered = { subject: string | null; html: string | null; note: string | null };

export function useRendered(input: RenderInput | null, delay = 400) {
  const [data, setData] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const key = input ? JSON.stringify(input) : "";
  const seq = useRef(0);
  useEffect(() => {
    if (!key) return;
    const id = ++seq.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await adminApi<Rendered>("/api/v1/admin/campaigns/render", { method: "POST", body: key });
        if (id === seq.current) { setData(r); setError(null); }
      } catch (e) {
        if (id === seq.current) setError(e instanceof Error ? e.message : "Couldn't render the preview.");
      } finally {
        if (id === seq.current) setLoading(false);
      }
    }, delay);
    return () => clearTimeout(t);
  }, [key, delay]);
  return { data, error, loading };
}

export function EmailPreview({ rendered, loading, error, previewText, compact }: { rendered: Rendered | null; loading?: boolean; error?: string | null; previewText?: string | null; compact?: boolean }) {
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-[#F8FAFC]">{rendered?.subject ?? "—"}</p>
          {previewText && <p className="truncate text-xs text-[#64748B]">{previewText}</p>}
        </div>
        <div className="inline-flex shrink-0 rounded-lg border border-[#263449] p-0.5" role="radiogroup" aria-label="Preview size">
          {([["desktop", Monitor], ["mobile", Smartphone]] as const).map(([d, Icon]) => (
            <button key={d} type="button" role="radio" aria-checked={device === d} aria-label={d === "desktop" ? "Desktop preview" : "Mobile preview"} onClick={() => setDevice(d)}
              className={cn("flex h-7 w-8 items-center justify-center rounded-md", device === d ? "bg-[#172235] text-[#F8FAFC]" : "text-[#64748B] hover:text-[#F8FAFC]")}>
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      </div>
      <div className={cn("relative flex flex-1 justify-center overflow-hidden rounded-xl border border-[#263449] bg-[#e5e7eb]", compact ? "min-h-[360px]" : "min-h-[460px]")}>
        {loading && <span className="absolute right-2 top-2 z-10 rounded-full bg-black/50 p-1"><Loader2 className="h-3.5 w-3.5 animate-spin text-white" /></span>}
        {error ? (
          <p className="m-auto p-6 text-center text-sm text-[#b91c1c]">{error}</p>
        ) : rendered?.html ? (
          <iframe title="Email preview" sandbox="" srcDoc={rendered.html}
            className={cn("h-full border-0 bg-white transition-[width]", device === "mobile" ? "w-[375px] max-w-full" : "w-full")} />
        ) : (
          <p className="m-auto p-6 text-center text-sm text-[#475569]">{rendered?.note ?? (loading ? "Rendering…" : "Nothing to preview yet.")}</p>
        )}
      </div>
      {rendered?.note && rendered.html && <p className="mt-2 text-[11px] text-[#64748B]">{rendered.note}</p>}
    </div>
  );
}

/* ── Send confirmation ─────────────────────────────────────────────── */

export function SendConfirmDialog({ name, subject, recipients, coupon, action, busy, onConfirm, onCancel }: {
  name: string; subject: string | null; recipients: number | null; coupon: string | null; action: string; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => !busy && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="send-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-[#263449] bg-[#121B2B] p-5 shadow-2xl">
        <h3 id="send-title" className="text-base font-semibold text-[#F8FAFC]">Send Campaign Now?</h3>
        <dl className="mt-4 space-y-2 text-sm">
          {[["Campaign", name], ["Subject", subject ?? "—"], ["Estimated recipients", recipients == null ? "Counting…" : recipients.toLocaleString("en-IN")], ["Coupon", coupon ?? "None"], ["Action", action]].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4"><dt className="shrink-0 text-[#94A3B8]">{k}</dt><dd className="text-right text-[#F8FAFC]">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-4 flex gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-3 text-xs text-[#FBBF24]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          This campaign will send an email to real users. This action cannot be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy} autoFocus className="h-9 rounded-lg border border-[#263449] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={busy} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070D1A] hover:bg-[#62dd52] disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} {busy ? "Sending…" : "Confirm and Send"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-0 backdrop-blur-sm sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={cn("flex max-h-full w-full flex-col overflow-hidden border border-[#263449] bg-[#0B1220] shadow-2xl sm:max-h-[92vh] sm:rounded-2xl", wide ? "sm:max-w-5xl" : "sm:max-w-2xl")}>
        <div className="flex items-center justify-between border-b border-[#263449] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-[#64748B] hover:bg-white/[0.06] hover:text-[#F8FAFC]"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
