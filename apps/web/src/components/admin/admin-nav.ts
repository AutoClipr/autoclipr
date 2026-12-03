import {
  Activity, BarChart2, Bell, Bot, ClipboardList, CreditCard, DollarSign, Globe, LayoutDashboard, Link2,
  KeyRound, Mail, Settings, ShieldCheck, SlidersHorizontal, Ticket, Trophy, Users, Video, XCircle, type LucideIcon,
} from "lucide-react";

/** `perm`: permission needed to open the page (the API enforces the same). */
export type AdminNavItem = { href: string; icon: LucideIcon; label: string; keywords?: string; perm?: string };
export type AdminNavGroup = { label: string; items: AdminNavItem[] };

/** Admin navigation, grouped. Every admin route is listed once. */
export const ADMIN_NAV: AdminNavGroup[] = [
  {
    label: "Overview",
    items: [
      { href: "/admin", icon: LayoutDashboard, label: "Dashboard", keywords: "home executive kpi", perm: "dashboard.view" },
      { href: "/admin/analytics", icon: BarChart2, label: "Analytics", keywords: "charts trends", perm: "analytics.view" },
    ],
  },
  {
    label: "Business",
    items: [
      { href: "/admin/users", icon: Users, label: "Users", keywords: "customers signups accounts", perm: "users.view" },
      { href: "/admin/revenue", icon: DollarSign, label: "Revenue", keywords: "mrr arr transactions", perm: "revenue.view" },
      { href: "/admin/subscriptions", icon: CreditCard, label: "Subscriptions", keywords: "plans churn", perm: "subscriptions.view" },
      { href: "/admin/coupons", icon: Ticket, label: "Coupons", keywords: "discounts promo", perm: "coupons.manage" },
      { href: "/admin/affiliates", icon: Link2, label: "Affiliates", keywords: "referrals", perm: "affiliates.view" },
      { href: "/admin/campaigns", icon: Mail, label: "Campaigns", keywords: "email marketing", perm: "campaigns.manage" },
      { href: "/admin/countries", icon: Globe, label: "Countries", keywords: "geo regions", perm: "analytics.view" },
    ],
  },
  {
    label: "AI Intelligence",
    items: [
      { href: "/admin/ai-usage", icon: Bot, label: "AI Usage", keywords: "hooks captions credits", perm: "analytics.view" },
      { href: "/admin/videos", icon: Video, label: "Videos & Clips", keywords: "content storage", perm: "content.view" },
      { href: "/admin/top-creators", icon: Trophy, label: "Top Creators", keywords: "youtube channels", perm: "analytics.view" },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/admin/system", icon: Activity, label: "System Health", keywords: "queue jobs cpu memory", perm: "operations.view" },
      { href: "/admin/errors", icon: XCircle, label: "Errors", keywords: "failures logs", perm: "operations.view" },
      { href: "/admin/notifications", icon: Bell, label: "Notifications", keywords: "alerts", perm: "notifications.send" },
      { href: "/admin/audit-logs", icon: ClipboardList, label: "Audit Logs", keywords: "history actions", perm: "audit.view" },
    ],
  },
  {
    label: "Administration",
    items: [
      { href: "/admin/feature-management", icon: SlidersHorizontal, label: "Feature Management", keywords: "flags toggles url upload video sources", perm: "settings.manage" },
      { href: "/admin/settings", icon: Settings, label: "Settings", keywords: "config", perm: "settings.manage" },
      { href: "/admin/team", icon: ShieldCheck, label: "Admin Team", keywords: "roles permissions invite", perm: "team.manage" },
      { href: "/admin/security", icon: KeyRound, label: "Security", keywords: "2fa two-factor mfa authenticator" },
    ],
  },
];

export const isActivePath = (pathname: string, href: string) => pathname === href || (href !== "/admin" && pathname.startsWith(href));

/** Nav groups this admin may open. */
export function navFor(perms: string[]): AdminNavGroup[] {
  return ADMIN_NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || perms.includes(i.perm)) })).filter((g) => g.items.length);
}

/** The nav item that owns a path (longest match). */
export function navItemFor(pathname: string): AdminNavItem | undefined {
  return ADMIN_NAV.flatMap((g) => g.items)
    .filter((i) => isActivePath(pathname, i.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
