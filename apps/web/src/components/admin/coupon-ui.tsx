"use client";

/** Shared bits for the admin coupon list, wizard and detail pages. */

import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { cn } from "@/lib/utils";

export type CouponType = "percentage" | "free_trial" | "free_credits";
export type Coupon = {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  status: "draft" | "active" | "paused" | "expired" | "exhausted";
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  used_count: number;
  max_uses_per_user: number;
  applicable_plans: string[];
  visibility: "public" | "private";
  dodo_discount_id?: string | null;
  description: string | null;
  created_at: string;
  updated_at?: string;
};

export type DisplayStatus = "active" | "scheduled" | "draft" | "paused" | "expired" | "exhausted";

/** Active coupons that haven't started are "scheduled"; past their expiry, "expired". */
export function displayStatus(c: Pick<Coupon, "status" | "starts_at" | "expires_at">, now = Date.now()): DisplayStatus {
  if (c.status === "active") {
    if (c.expires_at && new Date(c.expires_at).getTime() <= now) return "expired";
    if (c.starts_at && new Date(c.starts_at).getTime() > now) return "scheduled";
  }
  return c.status;
}

const STATUS: Record<DisplayStatus, { label: string; cls: string; dot: string }> = {
  active: { label: "Active", cls: "bg-[#54D045]/12 text-[#8fe383]", dot: "bg-[#54D045]" },
  scheduled: { label: "Scheduled", cls: "bg-[#5865F2]/15 text-[#A5B4FC]", dot: "bg-[#5865F2]" },
  draft: { label: "Draft", cls: "bg-white/[0.06] text-[#94A3B8]", dot: "bg-[#94A3B8]" },
  paused: { label: "Paused", cls: "bg-[#F59E0B]/12 text-[#FBBF24]", dot: "bg-[#F59E0B]" },
  expired: { label: "Expired", cls: "bg-[#EF4444]/10 text-[#F87171]", dot: "bg-[#EF4444]" },
  exhausted: { label: "Used up", cls: "bg-[#EF4444]/10 text-[#F87171]", dot: "bg-[#EF4444]" },
};

export function CouponStatusBadge({ status }: { status: DisplayStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", s.cls)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}
export const statusLabel = (s: DisplayStatus) => STATUS[s].label;

export function describeCoupon(c: Pick<Coupon, "type" | "value">): string {
  if (c.type === "percentage") return `${c.value}% off`;
  if (c.type === "free_trial") return `${c.value} day${c.value === 1 ? "" : "s"} free`;
  return `+${c.value} credits`;
}
export const TYPE_LABEL: Record<CouponType, string> = { percentage: "Percentage", free_trial: "Free trial", free_credits: "Bonus credits" };
export const PLAN_LABEL: Record<string, string> = { creator: "Creator", pro: "Pro", business: "Business", starter: "Starter", unknown: "Unknown" };
export const plansText = (plans: string[]) => (plans.length ? plans.map((p) => PLAN_LABEL[p] ?? p).join(", ") : "All plans");

export const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
export const fmtDateTime = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};
export const paiseToInr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Authenticated admin API call; throws with the server's message. */
export async function adminApi<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(path, { ...init, token, skipGlobalLoader: true });
  if (!res.success) {
    const m = res.error?.message as unknown;
    throw new Error(Array.isArray(m) ? m.join(", ") : (m as string) ?? "Request failed.");
  }
  return res.data as T;
}

/** Confirmation dialog for destructive actions. */
export function ConfirmDialog({ title, body, confirmLabel, danger, busy, onConfirm, onCancel }: {
  title: string; body: string; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#263448] bg-[#111B2B] p-5 shadow-2xl">
        <h3 id="confirm-title" className="text-base font-semibold text-[#F5F7FA]">{title}</h3>
        <p className="mt-2 text-sm text-[#94A3B8]">{body}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy} autoFocus
            className="h-9 rounded-lg border border-[#263448] px-4 text-sm text-[#CBD5E1] hover:bg-white/[0.04] disabled:opacity-50">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={busy}
            className={cn("h-9 rounded-lg px-4 text-sm font-semibold disabled:opacity-50", danger ? "bg-[#EF4444] text-white hover:bg-[#dc2626]" : "bg-[#54D045] text-[#080E1B] hover:bg-[#62dd52]")}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
