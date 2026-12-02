/**
 * Admin RBAC: the single source of truth for roles and permissions.
 * The backend resolves an admin's permissions from their stored role (never
 * from anything the client sends) and checks them on every admin route.
 */

export const PERMISSIONS = [
  'dashboard.view',
  'analytics.view',
  'reports.export',
  'users.view',
  'users.manage',
  'users.support',
  'content.view',
  'content.manage',
  'subscriptions.view',
  'subscriptions.manage',
  'revenue.view',
  'invoices.manage',
  'refunds.manage',
  'coupons.manage',
  'campaigns.manage',
  'affiliates.view',
  'affiliates.manage',
  'notifications.send',
  'operations.view',
  'audit.view',
  'settings.manage',
  'team.manage',
  'security.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ADMIN_ROLES = ['super_admin', 'admin', 'support', 'analyst', 'finance'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ROLE_PERMISSIONS: Record<AdminRole, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  admin: [
    'dashboard.view', 'analytics.view', 'reports.export',
    'users.view', 'users.manage', 'users.support',
    'content.view', 'content.manage',
    'subscriptions.view', 'subscriptions.manage', 'revenue.view',
    'coupons.manage', 'campaigns.manage', 'affiliates.view', 'affiliates.manage',
    'notifications.send', 'operations.view', 'audit.view',
  ],
  support: ['users.view', 'users.support', 'content.view', 'notifications.send'],
  analyst: [
    'dashboard.view', 'analytics.view', 'reports.export',
    'revenue.view', 'subscriptions.view', 'content.view', 'affiliates.view',
  ],
  finance: [
    'dashboard.view', 'reports.export',
    'revenue.view', 'subscriptions.view', 'subscriptions.manage', 'invoices.manage',
  ],
};

/** Permissions that only come with the Super Admin role, never as an extra grant. */
export const ROLE_ONLY_PERMISSIONS: readonly Permission[] = ['team.manage', 'security.manage', 'settings.manage'];

/** Extras that may be granted on top of a role (e.g. refunds for Finance). */
export const GRANTABLE_PERMISSIONS: readonly Permission[] = PERMISSIONS.filter(
  (p) => !ROLE_ONLY_PERMISSIONS.includes(p),
);

export const isAdminRole = (v: unknown): v is AdminRole => typeof v === 'string' && (ADMIN_ROLES as readonly string[]).includes(v);
export const isPermission = (v: unknown): v is Permission => typeof v === 'string' && (PERMISSIONS as readonly string[]).includes(v);

/** Effective permissions = role permissions ∪ valid, grantable extras. */
export function permissionsFor(role: AdminRole, extras: readonly string[] = []): Permission[] {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  for (const e of extras) if (isPermission(e) && GRANTABLE_PERMISSIONS.includes(e)) set.add(e);
  return PERMISSIONS.filter((p) => set.has(p));
}

/** Owners: ADMIN_EMAILS. Always Super Admin and not editable from the UI. */
export function ownerEmails(env: string | undefined = process.env.ADMIN_EMAILS): string[] {
  return (env ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export interface AdminAccess {
  userId: string;
  email: string;
  role: AdminRole;
  permissions: Permission[];
  isOwner: boolean;
  /** admin_members.id; null for owners */
  memberId: string | null;
  aal: string | null;
}
