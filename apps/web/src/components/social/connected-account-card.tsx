"use client";

/**
 * Analytics card for a connected YouTube / Instagram / Facebook account.
 * Every value comes from /social-accounts/analytics. A metric without data
 * shows why (hidden, permission, unsupported, syncing), never a made-up 0.
 */

import { useId, useState } from "react";
import Link from "next/link";
import { Line, LineChart, ResponsiveContainer, Tooltip } from "recharts";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Eye,
  Film,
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
import { compact, timeAgo, type AccountAnalytics, type Metric, type MetricStatus, type Point } from "./social-analytics";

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
        className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 w-56 -translate-x-1/2 rounded-lg border border-[#253244] bg-[#0B1220] px-3 py-2 text-[11px] font-normal normal-case leading-relaxed tracking-normal text-[#cbd5e1] opacity-0 shadow-xl transition-opacity group-hover/tip:opacity-100 group-focus-within/tip:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

function MetricCard({ icon: Icon, label, tip, metric }: { icon: typeof Users; label: string; tip: string; metric: Metric }) {
  const status: MetricStatus = metric.status ?? (metric.available ? "ok" : "unsupported");
  const fullTip = metric.note && metric.note !== tip ? `${tip} ${metric.note}` : tip;
  const g = metric.growth;
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-[#1f2a3a] bg-[#0B1220] p-3 transition-colors hover:border-[#2c3b52]">
      <div className="flex items-center justify-between gap-1">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-[#94A3B8]">
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </span>
        <Tip text={fullTip}>
          <Info className="h-3 w-3" aria-label={`About ${label}`} />
        </Tip>
      </div>
      {status === "ok" && metric.value != null ? (
        <>
          <div className="mt-2 text-xl font-bold tabular-nums tracking-tight text-[#F8FAFC] sm:text-2xl" title={metric.value.toLocaleString()}>
            {compact(metric.value)}
          </div>
          {g != null && (
            <span
              className={cn(
                "mt-1 inline-flex w-fit items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                g >= 0 ? "bg-[#54D045]/10 text-[#8fe383]" : "bg-rose-500/10 text-rose-300",
              )}
              title="Change over the last 30 days"
            >
              {g >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
              {g > 0 ? "+" : ""}
              {g}%
            </span>
          )}
        </>
      ) : (
        <div className="mt-2">
          {status === "syncing" ? (
            <span className="inline-block h-6 w-14 animate-pulse rounded bg-[#1a2433]" aria-label="Syncing" />
          ) : (
            <span
              className={cn(
                "inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium",
                status === "permission" || status === "reconnect"
                  ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                  : "border-[#253244] text-[#94A3B8]",
              )}
            >
              {STATUS_TEXT[status as Exclude<MetricStatus, "ok">]}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function MiniChart({ title, data, dataKey, color }: { title: string; data: Point[]; dataKey: keyof Point; color: string }) {
  const points = data.filter((p) => p[dataKey] != null);
  const last = points.at(-1)?.[dataKey] as number | undefined;
  return (
    <div className="rounded-xl border border-[#1f2a3a] bg-[#0B1220] p-3">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-[#94A3B8]">{title}</span>
        {last != null && <span className="font-semibold tabular-nums text-[#F8FAFC]">{compact(last)}</span>}
      </div>
      {points.length >= 2 ? (
        <div className="mt-2 h-14">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 2, right: 2, left: 2, bottom: 2 }}>
              <Tooltip
                contentStyle={{ background: "#0B1220", border: "1px solid #253244", borderRadius: 10, fontSize: 11 }}
                labelStyle={{ color: "#94A3B8" }}
                formatter={(v) => (typeof v === "number" ? v.toLocaleString() : String(v ?? "–"))}
              />
              <Line type="monotone" dataKey={dataKey} name={title} stroke={color} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-[#94A3B8]/80">Not enough history yet.</p>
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
      <div className="mt-5 grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[88px] animate-pulse rounded-2xl bg-[#0B1220]" />
        ))}
      </div>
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
  history,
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
  /** Daily snapshots for this platform (may be empty). */
  history: Point[];
  syncing: boolean;
  disabled: boolean;
  onRefresh: () => Promise<boolean>;
  onDisconnect: () => void;
  onReconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; at: number } | null>(null);
  const a = account.analytics;
  const l = LABELS[account.platform] ?? LABELS.youtube;
  const tips = TIPS[account.platform] ?? TIPS.youtube;
  const health = HEALTH[account.health];
  const manage = manageUrl(account);
  const reconnect = account.health === "needs_reconnect";
  const panelId = useId();

  const refresh = async () => {
    const ok = await onRefresh();
    setFeedback({ ok, at: Date.now() });
    window.setTimeout(() => setFeedback((f) => (f && Date.now() - f.at >= 3900 ? null : f)), 4000);
  };

  const recent = history.length >= 2 ? { first: history[0], last: history.at(-1)! } : null;
  const delta = (k: keyof Point) => {
    if (!recent) return null;
    const x = recent.first[k], y = recent.last[k];
    return typeof x === "number" && typeof y === "number" ? y - x : null;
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
      <div className="mt-4 grid grid-cols-3 gap-2">
        <MetricCard icon={Users} label={l.followers} tip={tips.followers} metric={a.followers} />
        <MetricCard icon={Film} label={l.published} tip={tips.published} metric={a.publishedVideos} />
        <MetricCard icon={Eye} label={l.views} tip={tips.views} metric={a.lifetimeViews} />
      </div>

      {/* Stats */}
      <dl className="mt-4 divide-y divide-[#1f2a3a] rounded-2xl border border-[#1f2a3a] text-xs">
        <Stat label={`Avg views per ${l.unit}`} value={a.averageViews.available && a.averageViews.value != null ? compact(a.averageViews.value) : null} empty={a.averageViews.note ?? "Not available"} />
        <Stat label="Published via AutoClipr" value={a.publishedViaAutoclipr != null ? compact(a.publishedViaAutoclipr) : null} empty="Syncing…" />
        <Stat
          label="All content on account"
          value={account.platform === "youtube" && a.publishedVideos.available ? compact(a.publishedVideos.value!) : a.accountPosts != null ? compact(a.accountPosts) : null}
          empty="Not available"
          hint={account.platform === "instagram" ? "Includes photos and carousels" : undefined}
        />
        <Stat label="Last successful sync" value={account.lastSyncedAt ? timeAgo(account.lastSyncedAt) : null} empty="Not yet" />
      </dl>

      {/* Mini analytics */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="mt-3 flex items-center justify-between rounded-xl px-1 py-1.5 text-xs font-medium text-[#cbd5e1] hover:text-[#F8FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#54D045]"
      >
        <span className="flex items-center gap-1.5">
          <BarChart3 className="h-3.5 w-3.5 text-[#54D045]" /> Trends
        </span>
        <ChevronDown className={cn("h-4 w-4 transition-transform duration-200", open && "rotate-180")} />
      </button>
      <div id={panelId} className={cn("grid transition-[grid-template-rows] duration-300 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden">
          {history.length >= 2 ? (
            <div className="space-y-2 pb-1 pt-1">
              <div className="grid gap-2 sm:grid-cols-3">
                <MiniChart title={l.followers} data={history} dataKey="followers" color="#54D045" />
                <MiniChart title="Views" data={history} dataKey="views" color="#35D6E8" />
                <MiniChart title="Published" data={history} dataKey="published" color="#a78bfa" />
              </div>
              {recent && (
                <p className="rounded-xl border border-[#1f2a3a] bg-[#0B1220] px-3 py-2 text-[11px] text-[#94A3B8]">
                  Since {recent.first.date}:{" "}
                  {[
                    ["followers", l.followers.toLowerCase()],
                    ["views", "views"],
                    ["published", "published"],
                  ]
                    .map(([k, label]) => {
                      const d = delta(k as keyof Point);
                      return d == null ? null : `${d >= 0 ? "+" : ""}${compact(d)} ${label}`;
                    })
                    .filter(Boolean)
                    .join(" · ") || "no comparable data"}
                </p>
              )}
            </div>
          ) : (
            <p className="pb-1 pt-1 text-[11px] text-[#94A3B8]">
              Trends appear once there are at least two days of synced data. Nothing is estimated.
            </p>
          )}
        </div>
      </div>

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
