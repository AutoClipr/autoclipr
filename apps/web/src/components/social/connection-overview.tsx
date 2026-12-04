"use client";

import { Activity, AlertTriangle, CheckCircle2, Clock, Info, PlugZap } from "lucide-react";
import { cn } from "@/lib/utils";
import { timeAgo, type AnalyticsOverview } from "./social-analytics";

export type OverviewPlatform = {
  id: string;
  name: string;
  icon: React.ReactNode;
  tint: string;
  /** connected | needs_attention | syncing | not_connected | unavailable */
  status: "connected" | "needs_attention" | "syncing" | "not_connected" | "unavailable";
};

const STATUS: Record<OverviewPlatform["status"], { label: string; className: string }> = {
  connected: { label: "Healthy", className: "text-[#8fe383]" },
  needs_attention: { label: "Needs attention", className: "text-amber-200" },
  syncing: { label: "Syncing", className: "text-[#9beef7]" },
  not_connected: { label: "Not connected", className: "text-[#94A3B8]" },
  unavailable: { label: "Unavailable", className: "text-[#94A3B8]/70" },
};

/**
 * Connection Overview. The health score is healthy ÷ connected accounts,
 * computed from real statuses; with nothing connected there is no score.
 */
export function ConnectionOverview({
  platforms,
  analytics,
  loading,
}: {
  platforms: OverviewPlatform[];
  analytics: AnalyticsOverview | null;
  loading: boolean;
}) {
  const connected = platforms.filter((p) => p.status === "connected" || p.status === "needs_attention" || p.status === "syncing");
  const healthy = platforms.filter((p) => p.status === "connected").length;
  const attention = platforms.filter((p) => p.status === "needs_attention").length;
  const score = connected.length ? Math.round((healthy / connected.length) * 100) : null;
  const lastSync = analytics?.summary.lastSyncedAt ?? null;

  return (
    <aside className="rounded-[20px] border border-[#253244] bg-[#101824] p-5 lg:sticky lg:top-6" aria-label="Connection overview">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
        <Activity className="h-4 w-4 text-[#54D045]" /> Connection overview
      </h2>

      <div className="mt-5">
        <div className="flex items-baseline justify-between">
          <span className="text-3xl font-bold tabular-nums text-[#F8FAFC]">{loading ? "…" : score == null ? "–" : `${score}%`}</span>
          <span className="text-xs text-[#94A3B8]">connection health</span>
        </div>
        <div
          className="mt-3 flex h-2 overflow-hidden rounded-full bg-[#0B1220]"
          role="img"
          aria-label={`${healthy} healthy, ${attention} need attention, of ${connected.length} connected`}
        >
          {connected.length > 0 && (
            <>
              <div className="h-full bg-[#54D045] transition-[width] duration-500" style={{ width: `${(healthy / connected.length) * 100}%` }} />
              <div className="h-full bg-amber-400 transition-[width] duration-500" style={{ width: `${(attention / connected.length) * 100}%` }} />
              <div className="h-full bg-[#35D6E8]/60 transition-[width] duration-500" style={{ width: `${((connected.length - healthy - attention) / connected.length) * 100}%` }} />
            </>
          )}
        </div>
        <p className="mt-2 text-[11px] text-[#94A3B8]/80">
          {connected.length ? "Share of connected accounts syncing without problems." : "Connect an account to see its health."}
        </p>
      </div>

      <dl className="mt-5 grid grid-cols-3 gap-2 text-center">
        <Tile icon={<PlugZap className="h-3.5 w-3.5" />} label="Connected" value={connected.length} />
        <Tile icon={<CheckCircle2 className="h-3.5 w-3.5 text-[#54D045]" />} label="Healthy" value={healthy} />
        <Tile icon={<AlertTriangle className={cn("h-3.5 w-3.5", attention ? "text-amber-300" : "")} />} label="Attention" value={attention} />
      </dl>

      <div className="mt-4 flex items-center justify-between rounded-xl border border-[#1f2a3a] bg-[#0B1220] px-3 py-2 text-xs">
        <span className="flex items-center gap-1.5 text-[#94A3B8]">
          <Clock className="h-3.5 w-3.5" /> Last sync
        </span>
        <span className="font-medium text-[#F8FAFC]">{lastSync ? timeAgo(lastSync) : "–"}</span>
      </div>

      <ul className="mt-4 space-y-1.5">
        {platforms.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-2 rounded-xl px-1 py-1 text-xs">
            <span className="flex min-w-0 items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[#253244] [&_svg]:h-3.5 [&_svg]:w-3.5" style={{ background: p.tint }}>
                {p.icon}
              </span>
              <span className="truncate text-[#cbd5e1]">{p.name}</span>
            </span>
            <span className={cn("shrink-0", STATUS[p.status].className)}>{STATUS[p.status].label}</span>
          </li>
        ))}
      </ul>

      <div className="mt-5 flex items-start gap-2 rounded-xl border border-[#253244] bg-[#0B1220] p-3 text-[11px] leading-relaxed text-[#94A3B8]">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#35D6E8]" />
        <span>
          Use <span className="font-medium text-[#F8FAFC]">business or creator accounts</span> for full analytics.
        </span>
      </div>
    </aside>
  );
}

function Tile({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-xl border border-[#1f2a3a] bg-[#0B1220] px-2 py-2.5">
      <dd className="text-lg font-bold tabular-nums text-[#F8FAFC]">{value}</dd>
      <dt className="mt-0.5 flex items-center justify-center gap-1 text-[10px] text-[#94A3B8]">
        {icon}
        {label}
      </dt>
    </div>
  );
}
