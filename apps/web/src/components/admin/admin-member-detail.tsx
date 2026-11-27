"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle, ArrowLeft, Ban, Check, ClipboardList, KeyRound, Laptop, LogOut, RotateCcw, ShieldCheck, ShieldOff, UserCheck, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Panel, SectionLabel, Skeleton } from "./ui";
import {
  ACTION_LABELS, PERMISSION_LABELS, adminApi, ago, fmtDateTime, type AuditEntry, type Role, type Status, type TeamOverview,
} from "./team-api";
import { useAdminMe } from "./admin-context";
import { AdminAvatar, ConfirmAction, Modal, RoleBadge, RolePermissionPicker, StatusBadge } from "./team-ui";

type Detail = {
  id: string; email: string; full_name: string | null; role: Role; roleLabel: string; status: Status; expired: boolean;
  lastLoginAt: string | null; createdAt: string | null; mfaEnabled: boolean | null; avatarUrl: string | null;
  extraPermissions: string[]; permissions: string[]; invitedByEmail: string | null; acceptedAt: string | null;
  lastActiveAt: string | null; inviteExpiresAt: string | null; sessionsRevokedAt: string | null;
  sessions: { id: string; created_at: string | null; updated_at: string | null; aal: string | null; user_agent: string | null; ip: string | null }[];
  activity: AuditEntry[];
};
type Kind = "suspend" | "reactivate" | "revoke" | "force-logout" | "resend";

const CONFIRM: Record<Kind, { title: string; text: string; confirm: string; danger?: boolean; done: string }> = {
  suspend: { title: "Suspend admin?", text: "They lose admin access straight away and are signed out of the admin panel.", confirm: "Suspend", danger: true, done: "Admin suspended" },
  reactivate: { title: "Reactivate admin?", text: "Their role and permissions apply again.", confirm: "Reactivate", done: "Admin reactivated" },
  revoke: { title: "Revoke access?", text: "This removes them from the admin team. To bring them back, invite them again.", confirm: "Revoke access", danger: true, done: "Access revoked" },
  "force-logout": { title: "Force logout?", text: "They're signed out on every device and must sign in again.", confirm: "Force logout", danger: true, done: "Signed out everywhere" },
  resend: { title: "Resend invitation?", text: "A new 24-hour link is emailed and the old one stops working.", confirm: "Resend", done: "Invitation resent" },
};

const browser = (ua: string | null) => {
  if (!ua) return "Unknown device";
  const b = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
};

export function AdminMemberDetail({ id }: { id: string }) {
  const params = useSearchParams();
  const me = useAdminMe();
  const [d, setD] = useState<Detail | null>(null);
  const [team, setTeam] = useState<TeamOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(params.get("edit") === "1");

  const load = useCallback(async () => {
    setError(null);
    try {
      const [detail, overview] = await Promise.all([adminApi<Detail>(`/admin/team/${id}`), adminApi<TeamOverview>("/admin/team")]);
      setD(detail);
      setTeam(overview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load this admin.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act() {
    if (!pending) return;
    setBusy(true);
    try {
      await adminApi(`/admin/team/${id}/${pending}`, { method: "POST" });
      toast.success(CONFIRM[pending].done);
      setPending(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  if (error && !d) {
    return (
      <div className="mx-auto max-w-5xl">
        <Back />
        <Panel className="mt-4"><EmptyState icon={AlertTriangle} title="Couldn't load this admin" text={error} /></Panel>
      </div>
    );
  }
  if (!d || !team) {
    return (
      <div className="mx-auto max-w-5xl space-y-4"><Back /><Skeleton className="h-40" /><div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-72" /><Skeleton className="h-72" /></div></div>
    );
  }

  const isSelf = !!me && me.email.toLowerCase() === d.email.toLowerCase();
  const actions: { kind: Kind | "edit"; label: string; icon: React.ElementType; danger?: boolean }[] = [];
  if (isSelf) { /* your own access is changed by another Super Admin */ }
  else if (d.status === "invited") actions.push({ kind: "resend", label: "Resend invitation", icon: RotateCcw });
  if (!isSelf && d.status === "active") {
    actions.push({ kind: "edit", label: "Edit role", icon: KeyRound });
    actions.push({ kind: "force-logout", label: "Force logout", icon: LogOut, danger: true });
    actions.push({ kind: "suspend", label: "Suspend", icon: Ban, danger: true });
  }
  if (!isSelf && d.status === "suspended") actions.push({ kind: "reactivate", label: "Reactivate", icon: UserCheck });
  if (!isSelf && d.status !== "revoked") actions.push({ kind: "revoke", label: d.status === "invited" ? "Cancel invitation" : "Revoke access", icon: XCircle, danger: true });

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      <Back />

      <Panel>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <AdminAvatar name={d.full_name} email={d.email} url={d.avatarUrl} size={56} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold text-[#F8FAFC]">{d.full_name ?? d.email.split("@")[0]}</h1>
            <p className="truncate text-sm text-[#94A3B8]">{d.email}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2"><RoleBadge role={d.role} label={d.roleLabel} /><StatusBadge status={d.status} expired={d.expired} /></div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isSelf && <span className="text-xs text-[#64748B]">This is you. Another Super Admin has to change your access.</span>}
            {actions.map((a) => (
              <button key={a.kind} type="button" onClick={() => (a.kind === "edit" ? setEditing(true) : setPending(a.kind))}
                className={a.danger ? "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#F87171]/30 px-3 text-xs font-medium text-[#F87171] hover:bg-[#F87171]/10"
                  : "inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263449] px-3 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.04]"}>
                <a.icon className="h-3.5 w-3.5" />{a.label}
              </button>
            ))}
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Account">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm">
            <Fact label="Last login" value={d.status === "invited" ? "Not yet" : ago(d.lastLoginAt)} title={d.lastLoginAt ?? undefined} />
            <Fact label="Last admin activity" value={ago(d.lastActiveAt)} />
            <Fact label="Joined" value={fmtDateTime(d.acceptedAt)} />
            <Fact label="Invited by" value={d.invitedByEmail ?? "—"} />
            {d.status === "invited" && <Fact label="Invitation expires" value={fmtDateTime(d.inviteExpiresAt)} />}
            <div>
              <dt className="text-[11px] text-[#64748B]">Two-factor authentication</dt>
              <dd className="mt-1">
                {d.mfaEnabled == null ? <span className="text-[#94A3B8]">—</span>
                  : d.mfaEnabled ? <span className="inline-flex items-center gap-1 text-[#8fe383]"><ShieldCheck className="h-4 w-4" />Enabled</span>
                  : <span className="inline-flex items-center gap-1 text-[#FBBF24]"><ShieldOff className="h-4 w-4" />Not set up</span>}
              </dd>
            </div>
          </dl>
        </Panel>

        <Panel title="Role & permissions" subtitle={`${d.permissions.length} permissions`}>
          <ul className="flex flex-wrap gap-1.5">
            {d.permissions.map((p) => (
              <li key={p} className={d.extraPermissions.includes(p) ? "rounded-md bg-[#54D045]/10 px-2 py-1 text-[11px] text-[#8fe383] ring-1 ring-[#54D045]/25" : "rounded-md bg-[#1A2739] px-2 py-1 text-[11px] text-[#CBD5E1]"}
                title={d.extraPermissions.includes(p) ? "Granted on top of the role" : "Included with the role"}>
                {PERMISSION_LABELS[p] ?? p}
              </li>
            ))}
          </ul>
          {d.extraPermissions.length > 0 && <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#64748B]"><Check className="h-3 w-3 text-[#54D045]" />Green = extra grant</p>}
        </Panel>
      </div>

      <Panel title="Sessions" subtitle="Where this admin is signed in" action={d.sessions.length > 0 && d.status === "active" && !isSelf ? (
        <button type="button" onClick={() => setPending("force-logout")} className="text-xs font-medium text-[#F87171] hover:underline">Sign out everywhere</button>) : undefined}>
        {d.sessions.length === 0 ? <EmptyState icon={Laptop} title="No active sessions" /> : (
          <ul className="divide-y divide-[#263449]">
            {d.sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <Laptop className="h-4 w-4 text-[#64748B]" />
                <span className="flex-1 text-[#F8FAFC]">{browser(s.user_agent)}</span>
                {s.aal === "aal2" && <span className="rounded bg-[#54D045]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#8fe383]">2FA</span>}
                <span className="text-xs text-[#64748B]">{s.ip ?? "IP unknown"}</span>
                <span className="text-xs text-[#94A3B8]">active {ago(s.updated_at ?? s.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <section>
        <SectionLabel>Audit history</SectionLabel>
        <Panel>
          {d.activity.length === 0 ? <EmptyState icon={ClipboardList} title="No recorded actions yet" /> : <AuditList entries={d.activity} />}
          <p className="mt-4 text-[11px] text-[#64748B]">The audit log is append-only. Entries can&apos;t be edited or deleted.</p>
        </Panel>
      </section>

      {editing && <EditRole d={d} team={team} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); }} />}
      {pending && <ConfirmAction {...CONFIRM[pending]} busy={busy} onConfirm={() => void act()} onClose={() => !busy && setPending(null)} />}
    </div>
  );
}

export function AuditList({ entries }: { entries: AuditEntry[] }) {
  return (
    <ol className="space-y-3">
      {entries.map((e) => {
        const prevRole = e.previous?.role as string | undefined;
        const nextRole = e.next?.role as string | undefined;
        const prevStatus = e.previous?.status as string | undefined;
        const nextStatus = e.next?.status as string | undefined;
        const change = prevRole && nextRole && prevRole !== nextRole ? `${prevRole} → ${nextRole}`
          : prevStatus && nextStatus && prevStatus !== nextStatus ? `${prevStatus} → ${nextStatus}`
          : e.action === "security.require_2fa_changed" ? `require 2FA: ${String(e.next?.require2fa)}` : null;
        return (
          <li key={e.id} className="flex gap-3 text-sm">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#54D045]" />
            <div className="min-w-0 flex-1">
              <p className="text-[#F8FAFC]">
                <span className="font-medium">{ACTION_LABELS[e.action] ?? e.action}</span>
                {e.target_email && <span className="text-[#94A3B8]"> · {e.target_email}</span>}
                {change && <span className="ml-1 font-mono text-[11px] text-[#94A3B8]">({change.replace(/_/g, " ")})</span>}
              </p>
              <p className="mt-0.5 text-[11px] text-[#64748B]">
                by {e.actor_email ?? "system"} · {fmtDateTime(e.created_at)}{e.ip ? ` · ${e.ip}` : ""}{e.request_id ? ` · req ${e.request_id.slice(0, 8)}` : ""}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function EditRole({ d, team, onClose, onSaved }: { d: Detail; team: TeamOverview; onClose: () => void; onSaved: () => void }) {
  const [role, setRole] = useState<Role>(d.role);
  const [extras, setExtras] = useState<string[]>(d.extraPermissions);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await adminApi(`/admin/team/${d.id}/role`, { method: "PATCH", body: { role, extraPermissions: extras } });
      toast.success("Role updated");
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't update the role.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Edit role · ${d.email}`} onClose={onClose} width="max-w-2xl">
      <RolePermissionPicker roles={team.roles} grantable={team.grantable} role={role} extras={extras}
        onRole={(r) => { setRole(r); setExtras((x) => x.filter((p) => !team.roles.find((t) => t.id === r)?.permissions.includes(p))); }} onExtras={setExtras} />
      {err && <p role="alert" className="mt-4 text-sm text-[#F87171]">{err}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-lg border border-[#263449] px-4 text-sm font-medium text-[#CBD5E1] hover:bg-white/[0.04]">Cancel</button>
        <button type="button" onClick={() => void save()} disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-50">
          Save changes
        </button>
      </div>
    </Modal>
  );
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div>
      <dt className="text-[11px] text-[#64748B]">{label}</dt>
      <dd className="mt-1 truncate text-[#F8FAFC]" title={title}>{value}</dd>
    </div>
  );
}

function Back() {
  return <Link href="/admin/team" className="inline-flex items-center gap-1.5 text-sm text-[#94A3B8] hover:text-[#F8FAFC]"><ArrowLeft className="h-4 w-4" />Admin Team</Link>;
}
