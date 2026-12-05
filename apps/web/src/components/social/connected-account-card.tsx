"use client";

/**
 * Analytics card for a connected YouTube / Instagram / Facebook account.
 * Every value comes from /social-accounts/analytics. A metric without data
 * shows why (hidden, permission, unsupported, syncing), never a made-up 0.
 */

import { useId, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Unplug,
  Users,
} from "lucide-react";
import { AccountAvatar } from "@/components/platform-logo";
import { cn } from "@/lib/utils";
import { compact, timeAgo, type AccountAnalytics, type Metric, type MetricStatus } from "./social-analytics";

const LABELS: Record<string, { followers: string; published: string; views: string; unit: string }> = {
  youtube: { followers: "Subscribers", published: "Total videos", views: "Lifetime views", unit: "video" },
  instagram: { followers: "Followers", published: "Published Reels", views: "Reel views", unit: "Reel" },
  facebook: { followers: "Followers", published: "Published Reels", views: "Reel views", unit: "Reel" },
};

const TIPS: Record<string, { followers: string; published: string; views: string }> = {
  youtube: {
    followers: "Current channel subscribers, from the YouTube Data API.",
    published: "All public videos on the channel. YouTube doesn't report Shorts separately.",
    views: "Total views across the whole channel, from the YouTube Data API.",
  },
  instagram: {
    followers: "Current followers of the Instagram professional account.",
    published: "Reels published to this account through AutoClipr.",
    views: "Views on Reels published through AutoClipr. Instagram doesn't expose lifetime account views.",
  },
  facebook: {
    followers: "Current followers of the Facebook Page.",
    published: "Reels published to this Page through AutoClipr.",
    views: "Views on Reels published through AutoClipr. Facebook doesn't expose lifetime Page Reel views.",
  },
};

const STATUS_TEXT: Record<Exclude<MetricStatus, "ok">, string> = {
  unavailable: "Hidden",
  permission: "No permission",
  unsupported: "Not available",
  syncing: "Syncing…",
  reconnect: "Reconnect",
};

const HEALTH: Record<AccountAnalytics["health"], { label: string; dot: string; text: string }> = {
  healthy: { label: "Healthy", dot: "bg-[#54D045]", text: "text-[#8fe383]" },
  never_synced: { label: "Syncing", dot: "bg-[#35D6E8]", text: "text-[#9beef7]" },
  sync_failed: { label: "Sync failed", dot: "bg-amber-400", text: "text-amber-200" },
  needs_reconnect: { label: "Needs reconnect", dot: "bg-rose-400", text: "text-rose-200" },
};

function manageUrl(a: AccountAnalytics) {
  if (a.platform === "youtube") return "https://studio.youtube.com";
  if (a.platform === "instagram") return a.username ? `https://www.instagram.com/${a.username.replace(/^@/, "")}/` : "https://www.instagram.com";
  if (a.platform === "facebook") return a.accountId ? `https://www.facebook.com/${a.accountId}` : "https://www.facebook.com";
  return null;
}

/** Hover / focus tooltip, keyboard reachable. */
function Tip({ text, children }: { text: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <span className="group/tip relative inline-flex">
      <button type="button" aria-describedby={id} className="rounded text-[#94A3B8]/70 hover:text-[#F8FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#54D045]">
        {children}
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full right-0 z-50 mb-2 w-60 rounded-lg border border-[#253244] bg-[#0B1220] px-3 py-2 text-[11px] font-normal normal-case leading-relaxed tracking-normal text-[#cbd5e1] opacity-0 shadow-xl shadow-black/60 transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

/** Brand accent per platform, used for the hero metric. */
const ACCENT: Record<string, string> = { youtube: "#FF3B3B", instagram: "#E1306C", facebook: "#1877F2" };

function MetricCard({
  icon: Icon,
  label,
  tip,
  metric,
  accent,
  lastSyncedAt,
  platformName,
}: {
  platformName: string;
  icon: typeof Users;
  label: string;
  tip: string;
  metric: Metric;
  accent: string;
  lastSyncedAt: string | null;
}) {
  const status: MetricStatus = metric.status ?? (metric.available ? "ok" : "unsupported");
  const fullTip = metric.note && metric.note !== tip ? `${tip} ${metric.note}` : tip;
  const g = metric.growth;
  return (
    <div
      className="group/metric relative isolate flex min-w-0 flex-col rounded-2xl border border-[#1f2a3a] bg-[#0B1220] p-4 transition-colors duration-300 hover:border-[color:var(--accent-border)]"
      style={{ ["--accent-border" as string]: `${accent}55` }}
    >
      {/* Brand wash + accent rail */}
      <div
        className="pointer-events-none absolute inset-0 -z-10 rounded-2xl opacity-70 transition-opacity duration-300 group-hover/metric:opacity-100"
        style={{ background: `radial-gradient(120% 140% at 100% 0%, ${accent}26, transparent 55%)` }}
        aria-hidden
      />
      <span className="absolute inset-y-4 left-0 w-[3px] rounded-r-full" style={{ background: accent }} aria-hidden />

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#94A3B8]">{label}</span>
        <Tip text={fullTip}>
          <Info className="h-3.5 w-3.5" aria-label={`About ${label}`} />
        </Tip>
      </div>

      <div className="mt-2 flex items-end justify-between gap-3">
        {status === "ok" && metric.value != null ? (
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <span className="text-4xl font-bold tabular-nums tracking-tight text-[#F8FAFC]" title={metric.value.toLocaleString()}>
                {compact(metric.value)}
              </span>
              {g != null && (
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                    g >= 0 ? "bg-[#54D045]/12 text-[#8fe383]" : "bg-rose-500/12 text-rose-300",
                  )}
                  title="Change over the last 30 days"
                >
                  {g >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                  {g > 0 ? "+" : ""}
                  {g}%
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-[11px] text-[#94A3B8]">
              {metric.value.toLocaleString()} {label.toLowerCase()}
              {g == null && " · growth shows after 24h of tracking"}
              {g != null && " · last 30 days"}
            </p>
          </div>
        ) : status === "syncing" ? (
          <div className="space-y-2" aria-label="Syncing">
            <span className="block h-9 w-24 animate-pulse rounded-lg bg-[#1a2433]" />
            <span className="block h-3 w-32 animate-pulse rounded bg-[#1a2433]" />
          </div>
        ) : (
          <div>
            <span
              className={cn(
                "inline-flex rounded-full border px-2.5 py-1 text-xs font-medium",
                status === "permission" || status === "reconnect"
                  ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                  : "border-[#253244] text-[#94A3B8]",
              )}
            >
              {STATUS_TEXT[status as Exclude<MetricStatus, "ok">]}
            </span>
            {metric.note && <p className="mt-1.5 max-w-[16rem] text-[11px] leading-snug text-[#94A3B8]">{metric.note}</p>}
          </div>
        )}
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-transform duration-300 group-hover/metric:scale-105"
          style={{ borderColor: `${accent}40`, background: `${accent}1a`, color: accent }}
          aria-hidden
        >
          <Icon className="h-5 w-5" />
        </span>
      </div>

      {lastSyncedAt && status === "ok" && (
        <div className="mt-3 flex items-center gap-1.5 border-t border-[#1f2a3a] pt-2.5 text-[10px] text-[#94A3B8]/80">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: accent }} />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full" style={{ background: accent }} />
          </span>
          From {platformName} · updated {timeAgo(lastSyncedAt)}
        </div>
      )}
    </div>
  );
}

export function ConnectedAccountCardSkeleton() {
  return (
    <div className="rounded-[20px] border border-[#253244] bg-[#101824] p-5" aria-busy="true" aria-label="Loading account">
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 animate-pulse rounded-2xl bg-[#0B1220]" />
        <div className="flex-1 space-y-2">
          <div className="h-3.5 w-28 animate-pulse rounded bg-[#0B1220]" />
          <div className="h-3 w-40 animate-pulse rounded bg-[#0B1220]" />
        </div>
      </div>
      <div className="mt-5 h-[88px] animate-pulse rounded-2xl bg-[#0B1220]" />
      <div className="mt-4 h-20 animate-pulse rounded-xl bg-[#0B1220]" />
    </div>
  );
}

export function ConnectedAccountCard({
  name,
  icon,
  tint,
  account,
  avatarUrl,
  syncing,
  disabled,
  onRefresh,
  onDisconnect,
  onReconnect,
}: {
  name: string;
  icon: React.ReactNode;
  tint: string;
  account: AccountAnalytics;
  avatarUrl: string | null;
  syncing: boolean;
  disabled: boolean;
  onRefresh: () => Promise<boolean>;
  onDisconnect: () => void;
  onReconnect: () => void;
}) {
  const [feedback, setFeedback] = useState<{ ok: boolean; at: number } | null>(null);
  const a = account.analytics;
  const l = LABELS[account.platform] ?? LABELS.youtube;
  const tips = TIPS[account.platform] ?? TIPS.youtube;
  const health = HEALTH[account.health];
  const manage = manageUrl(account);
  const reconnect = account.health === "needs_reconnect";

  const refresh = async () => {
    const ok = await onRefresh();
    setFeedback({ ok, at: Date.now() });
    window.setTimeout(() => setFeedback((f) => (f && Date.now() - f.at >= 3900 ? null : f)), 4000);
  };

  return (
    <article
      className={cn(
        "flex flex-col rounded-[20px] border bg-[#101824] p-5 shadow-[0_8px_30px_-18px_rgba(0,0,0,0.8)] transition-[border-color,transform] duration-200 hover:-translate-y-0.5",
        reconnect ? "border-rose-400/30" : account.health === "sync_failed" ? "border-amber-400/25" : "border-[#253244] hover:border-[#33445c]",
      )}
      aria-label={`${name} account`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[#253244]" style={{ background: tint }}>
            {icon}
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[#F8FAFC]">{name}</h3>
            <span className={cn("mt-0.5 inline-flex items-center gap-1.5 text-[11px]", health.text)}>
              <span className={cn("h-1.5 w-1.5 rounded-full", health.dot)} aria-hidden />
              {health.label}
            </span>
          </div>
        </div>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold",
            reconnect ? "border-rose-400/35 bg-rose-500/10 text-rose-200" : "border-[#54D045]/35 bg-[#54D045]/10 text-[#8fe383]",
          )}
        >
          {reconnect ? <AlertTriangle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
          {reconnect ? "Reconnect" : "Connected"}
        </span>
      </div>

      {/* Account */}
      <div className="mt-4 flex items-center gap-3 rounded-2xl border border-[#1f2a3a] bg-[#0B1220] px-3 py-2.5">
        {avatarUrl ? (
          <AccountAvatar src={avatarUrl} className="h-9 w-9" fallback={<InitialAvatar name={account.accountName} />} />
        ) : (
          <InitialAvatar name={account.accountName} />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-[#F8FAFC]">{account.accountName ?? name}</p>
          <p className="truncate text-[11px] text-[#94A3B8]">
            {[account.username, account.accountType].filter(Boolean).join(" · ") || "Account details appear after the first sync"}
          </p>
        </div>
      </div>

      {account.healthMessage && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-[11px] text-amber-100/90">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {account.healthMessage}
        </p>
      )}

      {/* Metrics */}
      <div className="mt-4">
        <MetricCard icon={Users} label={l.followers} tip={tips.followers} metric={a.followers} accent={ACCENT[account.platform] ?? "#54D045"} lastSyncedAt={account.lastSyncedAt} platformName={name} />
      </div>

      {/* Stats */}
      <dl className="mt-4 divide-y divide-[#1f2a3a] rounded-2xl border border-[#1f2a3a] text-xs">
        <Stat label="Published via AutoClipr" value={a.publishedViaAutoclipr != null ? compact(a.publishedViaAutoclipr) : null} empty="Syncing…" />
        <Stat
          label="All content on account"
          value={account.platform === "youtube" && a.publishedVideos.available ? compact(a.publishedVideos.value!) : a.accountPosts != null ? compact(a.accountPosts) : null}
          empty="Not available"
          hint={account.platform === "instagram" ? "Includes photos and carousels" : undefined}
        />
        <Stat label="Last successful sync" value={account.lastSyncedAt ? timeAgo(account.lastSyncedAt) : null} empty="Not yet" />
      </dl>

      {/* Actions */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#1f2a3a] pt-4">
        {reconnect ? (
          <ActionButton onClick={onReconnect} disabled={disabled} primary>
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect
          </ActionButton>
        ) : (
          <ActionButton onClick={refresh} disabled={disabled || syncing}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {syncing ? "Refreshing…" : "Refresh"}
          </ActionButton>
        )}
        <Link href={`/analytics?platform=${account.platform}`} className={actionClass()}>
          <BarChart3 className="h-3.5 w-3.5" /> View analytics
        </Link>
        {manage && (
          <a href={manage} target="_blank" rel="noopener noreferrer" className={actionClass()}>
            <ExternalLink className="h-3.5 w-3.5" /> Manage
          </a>
        )}
        <button
          type="button"
          onClick={onDisconnect}
          disabled={disabled}
          aria-label={`Disconnect ${name}`}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs text-[#94A3B8] transition-colors hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-50"
        >
          <Unplug className="h-3.5 w-3.5" /> Disconnect
        </button>
        {feedback && (
          <p role="status" className={cn("w-full text-[11px]", feedback.ok ? "text-[#8fe383]" : "text-rose-300")}>
            {feedback.ok ? "Statistics updated." : "Refresh failed. Showing the last synced numbers."}
          </p>
        )}
      </div>
    </article>
  );
}

function actionClass(primary = false) {
  return cn(
    "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#54D045]",
    primary
      ? "border-transparent bg-amber-400 text-[#070B12] hover:bg-amber-300"
      : "border-[#253244] text-[#cbd5e1] hover:border-[#54D045]/40 hover:text-[#F8FAFC]",
  );
}

function ActionButton({ onClick, disabled, primary, children }: { onClick: () => void; disabled?: boolean; primary?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={actionClass(primary)}>
      {children}
    </button>
  );
}

function Stat({ label, value, empty, hint }: { label: string; value: string | null; empty: string; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <dt className="text-[#94A3B8]">
        {label}
        {hint && <span className="ml-1 text-[10px] text-[#94A3B8]/60">({hint})</span>}
      </dt>
      <dd className={cn("text-right tabular-nums", value ? "font-medium text-[#F8FAFC]" : "text-[#94A3B8]/80")}>{value ?? empty}</dd>
    </div>
  );
}

function InitialAvatar({ name }: { name: string | null }) {
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#1a2433] text-sm font-semibold text-[#cbd5e1]">
      {(name ?? "?").trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
