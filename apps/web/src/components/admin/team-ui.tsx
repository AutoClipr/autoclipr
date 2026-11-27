"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PERMISSION_LABELS, ROLE_BLURB, ROLE_COLOR, type Role, type Status, type TeamOverview } from "./team-api";

const STATUS_STYLE: Record<Status | "expired", { label: string; cls: string }> = {
  active: { label: "Active", cls: "bg-[#54D045]/10 text-[#8fe383] ring-[#54D045]/25" },
  invited: { label: "Invited", cls: "bg-[#38BDF8]/10 text-[#7dd3fc] ring-[#38BDF8]/25" },
  expired: { label: "Invite expired", cls: "bg-[#94A3B8]/10 text-[#CBD5E1] ring-[#94A3B8]/25" },
  suspended: { label: "Suspended", cls: "bg-[#F59E0B]/10 text-[#FBBF24] ring-[#F59E0B]/25" },
  revoked: { label: "Revoked", cls: "bg-[#F87171]/10 text-[#FCA5A5] ring-[#F87171]/25" },
};

export function StatusBadge({ status, expired }: { status: Status; expired?: boolean }) {
  const s = STATUS_STYLE[expired && status === "invited" ? "expired" : status];
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1", s.cls)}>{s.label}</span>;
}

export function RoleBadge({ role, label, owner }: { role: Role; label: string; owner?: boolean }) {
  const c = ROLE_COLOR[role];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${c}1a`, color: c }}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />{label}
      </span>
      {owner && <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#CBD5E1]">Owner</span>}
    </span>
  );
}

export function AdminAvatar({ name, email, url, size = 36 }: { name: string | null; email: string; url?: string | null; size?: number }) {
  const text = (name || email.split("@")[0]).split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" width={size} height={size} referrerPolicy="no-referrer" className="shrink-0 rounded-full object-cover ring-1 ring-[#263449]" style={{ width: size, height: size }} />;
  }
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-[#1A2739] text-[11px] font-bold text-[#CBD5E1] ring-1 ring-[#263449]" style={{ width: size, height: size }}>
      {text || "?"}
    </span>
  );
}

/** Modal shell used by invite / edit / confirm dialogs. */
export function Modal({ title, onClose, children, width = "max-w-lg" }: { title: string; onClose: () => void; children: React.ReactNode; width?: string }) {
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
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={cn("max-h-[92vh] w-full overflow-y-auto rounded-t-2xl border border-[#263449] bg-[#141F30] shadow-[0_40px_100px_-30px_rgba(0,0,0,0.9)] sm:rounded-2xl", width)}>
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#263449] bg-[#141F30] px-5 py-4">
          <h2 className="text-base font-semibold text-[#F8FAFC]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F8FAFC]"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmAction({ title, text, confirm, danger, busy, onConfirm, onClose }: {
  title: string; text: string; confirm: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose} width="max-w-md">
      <div className="flex gap-3">
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full", danger ? "bg-[#F87171]/10 text-[#F87171]" : "bg-[#F59E0B]/10 text-[#F59E0B]")}><AlertTriangle className="h-4 w-4" /></span>
        <p className="text-sm leading-relaxed text-[#CBD5E1]">{text}</p>
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-lg border border-[#263449] px-4 text-sm font-medium text-[#CBD5E1] hover:bg-white/[0.04]">Cancel</button>
        <button type="button" onClick={onConfirm} disabled={busy}
          className={cn("inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:opacity-60", danger ? "bg-[#EF4444] text-white hover:bg-[#F87171]" : "bg-[#54D045] text-[#0B1120] hover:bg-[#62dc52]")}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}{confirm}
        </button>
      </div>
    </Modal>
  );
}

/** Role cards + optional extra permissions. Role permissions are shown as included. */
export function RolePermissionPicker({ roles, grantable, role, extras, onRole, onExtras }: {
  roles: TeamOverview["roles"]; grantable: string[]; role: Role; extras: string[];
  onRole: (r: Role) => void; onExtras: (p: string[]) => void;
}) {
  const included = roles.find((r) => r.id === role)?.permissions ?? [];
  const optional = grantable.filter((p) => !included.includes(p));
  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Role" className="grid gap-2 sm:grid-cols-2">
        {roles.map((r) => (
          <button key={r.id} type="button" role="radio" aria-checked={role === r.id} onClick={() => onRole(r.id)}
            className={cn("rounded-xl border p-3 text-left transition-colors", role === r.id ? "border-[#54D045]/60 bg-[#54D045]/[0.06]" : "border-[#263449] hover:border-[#35445a]")}>
            <span className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[#F8FAFC]">{r.label}</span>
              {role === r.id && <Check className="h-4 w-4 text-[#54D045]" />}
            </span>
            <span className="mt-1 block text-[11px] leading-snug text-[#94A3B8]">{ROLE_BLURB[r.id]}</span>
          </button>
        ))}
      </div>
      {optional.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-[#CBD5E1]">Extra permissions <span className="font-normal text-[#64748B]">(optional)</span></p>
          <p className="mt-0.5 text-[11px] text-[#64748B]">Grant on top of the role. Admin management and security stay Super Admin only.</p>
          <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
            {optional.map((p) => {
              const on = extras.includes(p);
              return (
                <label key={p} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs", on ? "border-[#54D045]/40 bg-[#54D045]/[0.05] text-[#F8FAFC]" : "border-[#263449] text-[#CBD5E1] hover:border-[#35445a]")}>
                  <input type="checkbox" checked={on} onChange={() => onExtras(on ? extras.filter((x) => x !== p) : [...extras, p])} className="accent-[#54D045]" />
                  {PERMISSION_LABELS[p] ?? p}
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  return { busy, run: async (key: string, fn: () => Promise<void>) => { setBusy(key); try { await fn(); } finally { setBusy(null); } } };
}
