"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, Ban, Clock, KeyRound, LogOut, Mail, MoreHorizontal, RefreshCw, RotateCcw, Search, ShieldCheck, ShieldOff, UserCheck, UserPlus, Users, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { EmptyState, KpiCard, Panel, Skeleton } from "./ui";
import { adminApi, ago, fmtDate, type Role, type TeamOverview, type TeamRow } from "./team-api";
import { useAdminMe } from "./admin-context";
import { AdminAvatar, ConfirmAction, Modal, RoleBadge, RolePermissionPicker, StatusBadge } from "./team-ui";

type Pending = { row: TeamRow; kind: "suspend" | "reactivate" | "revoke" | "force-logout" | "resend" };

const CONFIRM: Record<Pending["kind"], { title: string; text: (r: TeamRow) => string; confirm: string; danger?: boolean; done: string }> = {
  suspend: { title: "Suspend admin?", text: (r) => `${r.email} loses admin access straight away and is signed out of the admin panel. You can reactivate them later.`, confirm: "Suspend", danger: true, done: "Admin suspended" },
  reactivate: { title: "Reactivate admin?", text: (r) => `${r.email} gets their ${r.roleLabel} access back.`, confirm: "Reactivate", done: "Admin reactivated" },
  revoke: { title: "Revoke access?", text: (r) => r.status === "invited" ? `The invitation to ${r.email} stops working.` : `${r.email} is removed from the admin team permanently. To bring them back, invite them again.`, confirm: "Revoke access", danger: true, done: "Access revoked" },
  "force-logout": { title: "Force logout?", text: (r) => `${r.email} is signed out on every device and has to sign in again.`, confirm: "Force logout", danger: true, done: "Signed out everywhere" },
  resend: { title: "Resend invitation?", text: (r) => `A new link is emailed to ${r.email}. The old link stops working and the new one lasts 24 hours.`, confirm: "Resend", done: "Invitation resent" },
};

export function TeamManager() {
  const [data, setData] = useState<TeamOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<Role | "all">("all");
  const [status, setStatus] = useState<"all" | "active" | "invited" | "suspended">("all");
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await adminApi<TeamOverview>("/admin/team"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the team.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.members ?? []).filter((m) =>
      (role === "all" || m.role === role) &&
      (status === "all" || m.status === status) &&
      (!s || `${m.full_name ?? ""} ${m.email}`.toLowerCase().includes(s)));
  }, [data, q, role, status]);

  async function act() {
    if (!pending?.row.id) return;
    setBusy(true);
    try {
      await adminApi(`/admin/team/${pending.row.id}/${pending.kind}`, { method: "POST" });
      toast.success(CONFIRM[pending.kind].done);
      setPending(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 pb-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Admin Team</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Invite administrators, set their roles and control their access.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void load()} aria-label="Refresh" className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#263449] bg-[#141F30] text-[#94A3B8] hover:text-[#F8FAFC]"><RefreshCw className="h-4 w-4" /></button>
          <button type="button" onClick={() => setInviting(true)} disabled={!data}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-50">
            <UserPlus className="h-4 w-4" /> Add admin
          </button>
        </div>
      </div>

      {data && !data.require2fa && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/[0.06] px-4 py-3 text-sm text-[#FDE68A]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
          <span className="flex-1">Two-factor authentication isn&apos;t required yet. Set up your own 2FA, then turn on the requirement for all admins.</span>
          <Link href="/admin/security" className="font-semibold text-[#FBBF24] hover:underline">Open Security</Link>
        </div>
      )}

      {error && !data ? (
        <Panel><EmptyState icon={AlertTriangle} title="Couldn't load the team" text={error} />
          <div className="pb-6 text-center"><button type="button" onClick={() => void load()} className="text-sm font-medium text-[#8fe383] hover:underline">Try again</button></div>
        </Panel>
      ) : !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
          <Skeleton className="h-96" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <KpiCard icon={Users} label="Total admins" value={String(data.counts.total)} sub="Including owners" />
            <KpiCard icon={UserCheck} label="Active" value={String(data.counts.active)} accent="#38BDF8" />
            <KpiCard icon={Mail} label="Pending invitations" value={String(data.counts.pending)} accent="#8B5CF6" sub="Unexpired" />
            <KpiCard icon={Ban} label="Suspended" value={String(data.counts.suspended)} accent="#F59E0B" />
          </div>

          <Panel>
            <div className="mb-4 flex flex-col gap-2 lg:flex-row lg:items-center">
              <div className="flex h-10 flex-1 items-center gap-2 rounded-lg border border-[#263449] bg-[#0F192A] px-3">
                <Search className="h-4 w-4 text-[#64748B]" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" aria-label="Search admins"
                  className="h-full flex-1 bg-transparent text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none" />
              </div>
              <div className="flex gap-2">
                <select value={role} onChange={(e) => setRole(e.target.value as Role | "all")} aria-label="Filter by role"
                  className="h-10 flex-1 rounded-lg border border-[#263449] bg-[#0F192A] px-3 text-sm text-[#F8FAFC] focus:outline-none lg:flex-none">
                  <option value="all">All roles</option>
                  {data.roles.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
                <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Filter by status"
                  className="h-10 flex-1 rounded-lg border border-[#263449] bg-[#0F192A] px-3 text-sm text-[#F8FAFC] focus:outline-none lg:flex-none">
                  <option value="all">All statuses</option>
                  <option value="active">Active</option>
                  <option value="invited">Invited</option>
                  <option value="suspended">Suspended</option>
                </select>
              </div>
            </div>

            {rows.length === 0 ? (
              <EmptyState icon={Users} title={q || role !== "all" || status !== "all" ? "No admins match these filters" : "No admins yet"} text="Invite someone with Add admin." />
            ) : (
              <div className="-mx-5 overflow-x-auto">
                <table className="w-full min-w-[860px] text-sm">
                  <thead>
                    <tr className="border-b border-[#263449] text-left text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                      <th className="px-5 pb-3">Admin</th><th className="pb-3 pr-4">Role</th><th className="pb-3 pr-4">Status</th>
                      <th className="pb-3 pr-4">2FA</th><th className="pb-3 pr-4">Last login</th><th className="pb-3 pr-4">Joined</th><th className="pb-3 pr-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((m) => (
                      <tr key={m.id ?? `owner-${m.email}`} className="border-b border-[#263449]/60 last:border-0 hover:bg-white/[0.02]">
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-3">
                            <AdminAvatar name={m.full_name} email={m.email} url={m.avatarUrl} />
                            <div className="min-w-0">
                              {m.id ? <Link href={`/admin/team/${m.id}`} className="block truncate font-medium text-[#F8FAFC] hover:text-[#8fe383]">{m.full_name ?? m.email.split("@")[0]}</Link>
                                : <span className="block truncate font-medium text-[#F8FAFC]">{m.full_name ?? m.email.split("@")[0]}</span>}
                              <span className="block truncate text-xs text-[#64748B]">{m.email}</span>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 pr-4"><RoleBadge role={m.role} label={m.roleLabel} owner={m.isOwner} /></td>
                        <td className="py-3 pr-4"><StatusBadge status={m.status} expired={m.expired} /></td>
                        <td className="py-3 pr-4">
                          {m.mfaEnabled == null ? <span className="text-xs text-[#64748B]">—</span>
                            : m.mfaEnabled ? <span className="inline-flex items-center gap-1 text-xs text-[#8fe383]"><ShieldCheck className="h-3.5 w-3.5" />On</span>
                            : <span className="inline-flex items-center gap-1 text-xs text-[#FBBF24]"><ShieldOff className="h-3.5 w-3.5" />Off</span>}
                        </td>
                        <td className="py-3 pr-4 text-xs text-[#94A3B8]" title={m.lastLoginAt ?? undefined}>{m.isOwner ? "—" : ago(m.lastLoginAt)}</td>
                        <td className="py-3 pr-4 text-xs text-[#94A3B8]">{m.isOwner ? "Owner" : fmtDate(m.createdAt)}</td>
                        <td className="py-3 pr-5 text-right">
                          {m.isOwner ? <span className="text-[11px] text-[#64748B]" title="Owners are managed with ADMIN_EMAILS">Protected</span>
                            : <RowMenu row={m} onPick={(kind) => setPending({ row: m, kind })} />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}

      {inviting && data && <InviteModal data={data} onClose={() => setInviting(false)} onDone={() => { setInviting(false); void load(); }} />}
      {pending && (
        <ConfirmAction title={CONFIRM[pending.kind].title} text={CONFIRM[pending.kind].text(pending.row)} confirm={CONFIRM[pending.kind].confirm}
          danger={CONFIRM[pending.kind].danger} busy={busy} onConfirm={() => void act()} onClose={() => !busy && setPending(null)} />
      )}
    </div>
  );
}

function RowMenu({ row, onPick }: { row: TeamRow; onPick: (k: Pending["kind"]) => void }) {
  const [pos, setPos] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const me = useAdminMe();
  const isSelf = !!me && me.email.toLowerCase() === row.email.toLowerCase();
  const open = pos !== null;

  // Rendered in a portal with fixed positioning so the table's scroll area can't clip it.
  function toggle() {
    if (open || !btn.current) return setPos(null);
    const r = btn.current.getBoundingClientRect();
    const menuHeight = 260;
    const right = Math.max(8, window.innerWidth - r.right);
    setPos(window.innerHeight - r.bottom < menuHeight + 12 ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 });
  }

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) setPos(null);
    };
    const close = () => setPos(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setPos(null);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const items: { key: string; label: string; icon: React.ElementType; danger?: boolean; on: () => void }[] = [
    { key: "view", label: "View details & audit", icon: Clock, on: () => router.push(`/admin/team/${row.id}`) },
  ];
  // You can't change your own access (the API refuses it too), so only offer "view" on your own row.
  if (!isSelf) {
    if (row.status === "invited") items.push({ key: "resend", label: "Resend invitation", icon: RotateCcw, on: () => onPick("resend") });
    if (row.status === "active") {
      items.push({ key: "role", label: "Edit role & permissions", icon: KeyRound, on: () => router.push(`/admin/team/${row.id}?edit=1`) });
      items.push({ key: "logout", label: "Force logout", icon: LogOut, danger: true, on: () => onPick("force-logout") });
      items.push({ key: "suspend", label: "Suspend", icon: Ban, danger: true, on: () => onPick("suspend") });
    }
    if (row.status === "suspended") items.push({ key: "reactivate", label: "Reactivate", icon: UserCheck, on: () => onPick("reactivate") });
    items.push({ key: "revoke", label: row.status === "invited" ? "Cancel invitation" : "Revoke access", icon: XCircle, danger: true, on: () => onPick("revoke") });
  }

  return (
    <>
      <button ref={btn} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Actions for ${row.email}`}
        className={cn("inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F8FAFC]", open && "bg-white/[0.05] text-[#F8FAFC]")}>
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && createPortal(
        <div ref={menu} role="menu" style={{ position: "fixed", right: pos.right, top: pos.top, bottom: pos.bottom }}
          className="z-[110] w-60 overflow-hidden rounded-xl border border-[#263449] bg-[#141F30] p-1 text-left shadow-[0_20px_50px_-15px_rgba(0,0,0,0.8)]">
          {items.map((it) => (
            <button key={it.key} type="button" role="menuitem" onClick={() => { setPos(null); it.on(); }}
              className={cn("flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm", it.danger ? "text-[#F87171] hover:bg-[#F87171]/10" : "text-[#F8FAFC] hover:bg-white/[0.05]")}>
              <it.icon className="h-4 w-4" />{it.label}
            </button>
          ))}
          {isSelf && <p className="px-3 pb-2 pt-1 text-[11px] text-[#64748B]">This is you. Another Super Admin has to change your access.</p>}
        </div>,
        document.body,
      )}
    </>
  );
}

function InviteModal({ data, onClose, onDone }: { data: TeamOverview; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("support");
  const [extras, setExtras] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return setErr("Enter a valid email address.");
    setBusy(true);
    setErr(null);
    try {
      await adminApi("/admin/team/invitations", { method: "POST", body: { email: email.trim(), fullName: name.trim() || undefined, role, extraPermissions: extras } });
      toast.success(`Invitation sent to ${email.trim()}`);
      onDone();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Couldn't send the invitation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Invite an admin" onClose={onClose} width="max-w-2xl">
      <form onSubmit={(e) => void submit(e)} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-semibold text-[#CBD5E1]">Email address</span>
            <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com"
              className="mt-1.5 h-10 w-full rounded-lg border border-[#263449] bg-[#0F192A] px-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none" />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-[#CBD5E1]">Full name <span className="font-normal text-[#64748B]">(optional)</span></span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Taken from their account if blank"
              className="mt-1.5 h-10 w-full rounded-lg border border-[#263449] bg-[#0F192A] px-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#54D045]/60 focus:outline-none" />
          </label>
        </div>
        <RolePermissionPicker roles={data.roles} grantable={data.grantable} role={role} extras={extras}
          onRole={(r) => { setRole(r); setExtras([]); }} onExtras={setExtras} />
        <p className="rounded-lg bg-[#0F192A] p-3 text-[11px] leading-relaxed text-[#64748B]">
          They get a single-use link that expires in 24 hours. They accept it by signing in (or signing up) with this exact email address.
        </p>
        {err && <p role="alert" className="text-sm text-[#F87171]">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-10 rounded-lg border border-[#263449] px-4 text-sm font-medium text-[#CBD5E1] hover:bg-white/[0.04]">Cancel</button>
          <button type="submit" disabled={busy || !valid} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-50">
            {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Send invitation
          </button>
        </div>
      </form>
    </Modal>
  );
}
