"use client";

import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";

/** Call an admin API route with the current session; throws the API's message on failure. */
export async function adminApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Please sign in again.");
  const res = await apiFetch<T>(`/api/v1${path}`, {
    token,
    skipGlobalLoader: true,
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.success) throw new Error(res.error?.message ?? "Something went wrong.");
  return res.data as T;
}

export type Role = "super_admin" | "admin" | "support" | "analyst" | "finance";
export type Status = "invited" | "active" | "suspended" | "revoked";

export type TeamRow = {
  id: string | null;
  email: string;
  full_name: string | null;
  role: Role;
  roleLabel: string;
  status: Status;
  isOwner: boolean;
  expired: boolean;
  lastLoginAt: string | null;
  createdAt: string | null;
  mfaEnabled: boolean | null;
  avatarUrl: string | null;
};

export type TeamOverview = {
  counts: { total: number; active: number; pending: number; suspended: number };
  members: TeamRow[];
  roles: { id: Role; label: string; permissions: string[] }[];
  grantable: string[];
  require2fa: boolean;
};

export type AuditEntry = {
  id: number;
  actor_email: string | null;
  target_email: string | null;
  action: string;
  previous: Record<string, unknown> | null;
  next: Record<string, unknown> | null;
  ip: string | null;
  request_id: string | null;
  created_at: string;
};

export const ROLE_COLOR: Record<Role, string> = {
  super_admin: "#54D045",
  admin: "#38BDF8",
  support: "#F59E0B",
  analyst: "#8B5CF6",
  finance: "#EC4899",
};

export const ROLE_BLURB: Record<Role, string> = {
  super_admin: "Full access, including admins, roles and security.",
  admin: "Users, content, subscriptions, coupons, campaigns and operations.",
  support: "View users, support actions and resend notifications. No financial access.",
  analyst: "Read-only analytics and business metrics, with report exports.",
  finance: "Revenue, subscriptions and invoices. Refunds only if granted.",
};

export const PERMISSION_LABELS: Record<string, string> = {
  "dashboard.view": "View dashboard",
  "analytics.view": "View analytics",
  "reports.export": "Export reports",
  "users.view": "View users",
  "users.manage": "Manage users",
  "users.support": "Support actions",
  "content.view": "View videos & clips",
  "content.manage": "Manage videos & clips",
  "subscriptions.view": "View subscriptions",
  "subscriptions.manage": "Manage subscriptions",
  "revenue.view": "View revenue",
  "invoices.manage": "Manage invoices",
  "refunds.manage": "Issue refunds",
  "coupons.manage": "Manage coupons",
  "campaigns.manage": "Manage campaigns",
  "affiliates.view": "View affiliates",
  "affiliates.manage": "Manage affiliates and payouts",
  "notifications.send": "Send notifications",
  "operations.view": "System & errors",
  "audit.view": "View audit logs",
  "settings.manage": "Platform settings",
  "team.manage": "Manage admins",
  "security.manage": "Security settings",
};

export const ACTION_LABELS: Record<string, string> = {
  "admin.invited": "Invited",
  "admin.seeded_super_admin": "Added as Super Admin (database)",
  "admin.invite_resent": "Invitation resent",
  "admin.invite_cancelled": "Invitation cancelled",
  "admin.invite_accepted": "Invitation accepted",
  "admin.role_changed": "Role or permissions changed",
  "admin.suspended": "Suspended",
  "admin.reactivated": "Reactivated",
  "admin.revoked": "Access revoked",
  "admin.force_logout": "Forced logout",
  "security.require_2fa_changed": "2FA requirement changed",
};

export const fmtDate = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
export const fmtDateTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const ago = (s: string | null | undefined) => {
  if (!s) return "Never";
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return fmtDate(s);
};
