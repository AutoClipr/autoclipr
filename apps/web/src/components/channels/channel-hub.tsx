"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  ExternalLink,
  Eye,
  Film,
  Hourglass,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Users,
  X,
  Youtube,
} from "lucide-react";
import { getAccessToken } from "@/lib/auth-token";
import {
  apiFetch,
  type ChannelsOverview,
  type DetectedStatus,
  type DetectedVideo,
  type DetectedVideoPage,
  type YoutubeChannel,
} from "@/lib/api";
import { cn } from "@/lib/utils";

// ─── Formatting ──────────────────────────────────────────────────────────

export function compactNumber(n: number | null | undefined): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function formatDuration(sec: number | null | undefined): string | null {
  if (sec == null) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

// ─── Overview ────────────────────────────────────────────────────────────

export function useChannelsOverview(version: number) {
  const [data, setData] = useState<ChannelsOverview | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) return;
    const res = await apiFetch<ChannelsOverview>("/api/v1/channels/overview", { token, skipGlobalLoader: true });
    if (res.success && res.data) {
      setData(res.data);
      setError(false);
    } else setError(true);
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load, version]);
  return { data, error };
}

export function MonitoringPill({ overview }: { overview: ChannelsOverview | null }) {
  if (!overview) return null;
  const active = overview.monitored_channels > 0;
  return (
    <span
      title={
        active
          ? `${overview.push_enabled ? "Instant push updates + " : ""}automatic checks every ~25 minutes. Last check ${timeAgo(overview.last_synced_at)}.`
          : "No channel is being monitored."
      }
      className={cn(
        "inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-xs font-medium",
        active ? "border-[#54D045]/30 bg-[#54D045]/[0.07] text-[#8fe383]" : "border-[#253244] bg-[#0A111B] text-[#94A3B8]",
      )}
    >
      <span className="relative flex h-2 w-2">
        {active && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#54D045] opacity-60" />}
        <span className={cn("relative inline-flex h-2 w-2 rounded-full", active ? "bg-[#54D045]" : "bg-[#64748B]")} />
      </span>
      {active ? `Monitoring ${overview.monitored_channels} channel${overview.monitored_channels === 1 ? "" : "s"}` : "Monitoring paused"}
    </span>
  );
}

export function OverviewStats({ overview, error }: { overview: ChannelsOverview | null; error: boolean }) {
  const tiles = [
    { label: "Connected channels", value: overview?.connected_channels, icon: Youtube, tint: "text-[#FF4d4d] bg-[#FF0000]/10 border-[#FF0000]/20" },
    { label: "Detected videos", value: overview?.detected_videos, icon: Film, tint: "text-[#93c5fd] bg-[#3b82f6]/10 border-[#3b82f6]/20" },
    { label: "Clips generated", value: overview?.clips_generated, icon: Scissors, tint: "text-[#8fe383] bg-[#54D045]/10 border-[#54D045]/20" },
    { label: "Awaiting generation", value: overview?.awaiting_generation, icon: Hourglass, tint: "text-[#fcd34d] bg-[#f59e0b]/10 border-[#f59e0b]/20" },
  ];
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div
          key={t.label}
          className="group rounded-2xl border border-[#253244] bg-[#101824] p-4 transition-colors hover:border-[#35445a]"
        >
          <div className="flex items-center justify-between">
            <p className="text-xs text-[#94A3B8]">{t.label}</p>
            <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg border", t.tint)}>
              <t.icon className="h-4 w-4" />
            </span>
          </div>
          {overview ? (
            <p className="mt-2 text-2xl font-semibold tabular-nums text-[#F8FAFC]">{t.value?.toLocaleString() ?? 0}</p>
          ) : error ? (
            <p className="mt-2 text-sm text-[#64748B]">Unavailable</p>
          ) : (
            <div className="mt-3 h-6 w-14 animate-pulse rounded bg-[#131D2B]" />
          )}
        </div>
      ))}
    </div>
  );
}

// ─── Channel card ────────────────────────────────────────────────────────

function Avatar({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  return src && !broken ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={cn("shrink-0 rounded-full border border-[#253244] object-cover", className)}
    />
  ) : (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border border-[#FF0000]/20 bg-[#FF0000]/10 font-semibold text-[#FF8080]",
        className,
      )}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

export function ChannelCard({
  channel,
  onChanged,
  onRemove,
}: {
  channel: YoutubeChannel;
  onChanged: () => void;
  onRemove: (c: YoutubeChannel) => void;
}) {
  const [syncing, setSyncing] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const monitoring = channel.monitoring_enabled !== false;
  const handle = channel.channel_handle ?? channel.channel_url.match(/\/(@[^/?#]+)/)?.[1] ?? null;

  async function refresh() {
    setSyncing(true);
    setNote(null);
    const token = await getAccessToken();
    if (!token) return setSyncing(false);
    const res = await apiFetch(`/api/v1/channels/${channel.id}/sync`, { method: "POST", token, skipGlobalLoader: true });
    setSyncing(false);
    if (!res.success) setNote(res.error?.message ?? "Refresh failed");
    onChanged();
  }

  async function toggleMonitoring() {
    setToggling(true);
    const token = await getAccessToken();
    if (!token) return setToggling(false);
    const res = await apiFetch(`/api/v1/channels/${channel.id}/monitoring`, {
      method: "PATCH",
      token,
      skipGlobalLoader: true,
      body: JSON.stringify({ enabled: !monitoring }),
    });
    setToggling(false);
    if (!res.success) setNote(res.error?.message ?? "Could not update monitoring");
    onChanged();
  }

  return (
    <li className="group relative flex flex-col rounded-2xl border border-[#253244] bg-[#0B1220] p-4 transition-all hover:-translate-y-0.5 hover:border-[#35445a] hover:shadow-[0_12px_32px_-16px_rgba(0,0,0,0.8)]">
      <div className="flex items-start gap-3">
        <Avatar src={channel.thumbnail_url} name={channel.channel_name} className="h-12 w-12 text-base" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-[#F8FAFC]">{channel.channel_name}</p>
          {handle && <p className="truncate text-xs text-[#94A3B8]">{handle}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {channel.sync_error ? (
              <span title={channel.sync_error} className="inline-flex items-center gap-1 rounded-md border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#fcd34d]">
                <AlertTriangle className="h-3 w-3" /> Sync issue
              </span>
            ) : (
              <span className="rounded-md border border-[#22C55E]/30 bg-[#22C55E]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#86efac]">
                Connected
              </span>
            )}
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                monitoring ? "border-[#54D045]/30 bg-[#54D045]/10 text-[#8fe383]" : "border-[#253244] bg-[#131D2B] text-[#94A3B8]",
              )}
            >
              <Radio className="h-3 w-3" /> {monitoring ? "Monitoring" : "Paused"}
            </span>
          </div>
        </div>
        {/* Monitoring switch */}
        <button
          type="button"
          role="switch"
          aria-checked={monitoring}
          aria-label={`${monitoring ? "Pause" : "Resume"} monitoring for ${channel.channel_name}`}
          title={monitoring ? "Pause monitoring new uploads" : "Monitor new uploads"}
          disabled={toggling}
          onClick={toggleMonitoring}
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-50",
            monitoring ? "border-[#54D045]/50 bg-[#54D045]/80" : "border-[#253244] bg-[#131D2B]",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow transition-all",
              monitoring ? "left-[22px]" : "left-0.5",
            )}
            style={{ height: 18, width: 18 }}
          />
        </button>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-[#1c2738] bg-[#0A111B] p-3 text-center">
        <div>
          <dt className="flex items-center justify-center gap-1 text-[10px] uppercase tracking-wide text-[#64748B]">
            <Users className="h-3 w-3" /> Subs
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-[#F8FAFC]">{compactNumber(channel.subscriber_count)}</dd>
        </div>
        <div>
          <dt className="flex items-center justify-center gap-1 text-[10px] uppercase tracking-wide text-[#64748B]">
            <Film className="h-3 w-3" /> Videos
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-[#F8FAFC]">{compactNumber(channel.video_count)}</dd>
        </div>
        <div>
          <dt className="flex items-center justify-center gap-1 text-[10px] uppercase tracking-wide text-[#64748B]">
            <Clock className="h-3 w-3" /> Synced
          </dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#F8FAFC]" title={channel.last_synced_at ?? undefined}>
            {channel.last_synced_at ? timeAgo(channel.last_synced_at) : "pending"}
          </dd>
        </div>
      </dl>

      {note && <p className="mt-2 text-xs text-[#fca5a5]">{note}</p>}

      <div className="mt-3 flex items-center gap-1.5">
        <button
          type="button"
          onClick={refresh}
          disabled={syncing}
          className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#253244] text-xs font-medium text-[#cbd5e1] transition-colors hover:border-[#54D045]/40 hover:text-white disabled:opacity-60"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} /> {syncing ? "Refreshing…" : "Refresh"}
        </button>
        <a
          href={channel.channel_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#253244] text-xs font-medium text-[#cbd5e1] transition-colors hover:border-[#35445a] hover:text-white"
        >
          <Settings2 className="h-3.5 w-3.5" /> Manage
        </a>
        <button
          type="button"
          onClick={() => onRemove(channel)}
          aria-label={`Disconnect ${channel.channel_name}`}
          title="Disconnect"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#253244] text-[#94A3B8] transition-colors hover:border-[#EF4444]/40 hover:bg-[#EF4444]/10 hover:text-[#fca5a5]"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}

// ─── Detected videos ─────────────────────────────────────────────────────

const FILTERS: Array<{ id: "all" | DetectedStatus; label: string }> = [
  { id: "all", label: "All videos" },
  { id: "new", label: "New" },
  { id: "processing", label: "Processing" },
  { id: "generated", label: "Generated" },
  { id: "failed", label: "Failed" },
];

const STATUS_STYLE: Record<DetectedStatus, { label: string; cls: string }> = {
  new: { label: "Ready to generate", cls: "border-[#54D045]/30 bg-[#0A111B]/85 text-[#8fe383]" },
  processing: { label: "Processing", cls: "border-[#3b82f6]/40 bg-[#0A111B]/85 text-[#93c5fd]" },
  generated: { label: "Generated", cls: "border-[#a855f7]/40 bg-[#0A111B]/85 text-[#d8b4fe]" },
  failed: { label: "Failed", cls: "border-[#EF4444]/40 bg-[#0A111B]/85 text-[#fca5a5]" },
  unavailable: { label: "Unavailable", cls: "border-[#64748B]/40 bg-[#0A111B]/85 text-[#94A3B8]" },
};

const PAGE_SIZE = 12;

export function DetectedVideos({ channels, version }: { channels: YoutubeChannel[]; version: number }) {
  const router = useRouter();
  const [status, setStatus] = useState<"all" | DetectedStatus>("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [channelId, setChannelId] = useState("");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<DetectedVideoPage | null>(null);
  const [error, setError] = useState(false);
  const [previewing, setPreviewing] = useState<DetectedVideo | null>(null);
  const processingRef = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => setPage(1), [status, debouncedQ, channelId, sort]);

  const load = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) return;
    const params = new URLSearchParams({ status, sort, page: String(page), page_size: String(PAGE_SIZE) });
    if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
    if (channelId) params.set("channel_id", channelId);
    const res = await apiFetch<DetectedVideoPage>(`/api/v1/channels/videos?${params}`, { token, skipGlobalLoader: true });
    if (res.success && res.data) {
      setData(res.data);
      setError(false);
      processingRef.current = res.data.counts.processing > 0;
    } else setError(true);
  }, [status, sort, page, debouncedQ, channelId]);

  // Live updates: poll faster while something is processing; pause when the tab is hidden.
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") await load();
        tick();
      }, processingRef.current ? 8_000 : 30_000);
    };
    tick();
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, version]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const generate = (v: DetectedVideo) => router.push(`/create?detected=${v.id}`);

  return (
    <section className="mt-5 rounded-2xl border border-[#253244] bg-[#101824]">
      <div className="flex flex-col gap-3 border-b border-[#253244] px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#F8FAFC]">
              <Sparkles className="h-4 w-4 text-[#54D045]" /> Recently detected videos
            </h2>
            <p className="mt-0.5 text-sm text-[#94A3B8]">New uploads from your connected YouTube channels appear here automatically.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search videos"
                aria-label="Search detected videos by title"
                className="h-9 w-44 rounded-lg border border-[#253244] bg-[#0A111B] pl-8 pr-3 text-sm text-[#F8FAFC] outline-none placeholder:text-[#64748B] focus:border-[#54D045]/60"
              />
            </label>
            {channels.length > 1 && (
              <select
                value={channelId}
                onChange={(e) => setChannelId(e.target.value)}
                aria-label="Filter by channel"
                className="h-9 max-w-[11rem] rounded-lg border border-[#253244] bg-[#0A111B] px-3 text-sm text-[#F8FAFC] outline-none [color-scheme:dark]"
              >
                <option value="">All channels</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.channel_name}
                  </option>
                ))}
              </select>
            )}
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as "newest" | "oldest")}
              aria-label="Sort videos"
              className="h-9 rounded-lg border border-[#253244] bg-[#0A111B] px-3 text-sm text-[#F8FAFC] outline-none [color-scheme:dark]"
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
            </select>
          </div>
        </div>
        <div className="scrollbar-modern -mb-1 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Filter by status">
          {FILTERS.map((f) => {
            const active = status === f.id;
            const count = data?.counts[f.id];
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatus(f.id)}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors",
                  active
                    ? "border-[#54D045]/50 bg-[#54D045]/10 text-[#8fe383]"
                    : "border-[#253244] bg-[#0A111B] text-[#94A3B8] hover:text-white",
                )}
              >
                {f.label}
                {count != null && <span className="tabular-nums opacity-70">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-4">
        {!data && !error ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="overflow-hidden rounded-2xl border border-[#253244]">
                <div className="aspect-video animate-pulse bg-[#131D2B]" />
                <div className="space-y-2 p-4">
                  <div className="h-4 w-3/4 animate-pulse rounded bg-[#131D2B]" />
                  <div className="h-3 w-1/2 animate-pulse rounded bg-[#131D2B]" />
                </div>
              </div>
            ))}
          </div>
        ) : error && !data ? (
          <div className="py-10 text-center">
            <p className="text-sm text-[#F8FAFC]">We couldn&apos;t load detected videos.</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 h-9 rounded-lg border border-[#253244] px-4 text-sm text-[#F8FAFC] hover:bg-white/[0.04]"
            >
              Retry
            </button>
          </div>
        ) : data && data.items.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#54D045]/25 bg-[#54D045]/10">
              <Radio className="h-6 w-6 text-[#8fe383]" />
            </span>
            <p className="font-semibold text-[#F8FAFC]">
              {data.counts.all === 0 ? "No uploads detected yet" : "No videos match these filters"}
            </p>
            <p className="mt-1.5 max-w-sm text-sm text-[#94A3B8]">
              {data.counts.all === 0
                ? channels.length
                  ? "We're watching your channels. New uploads will show up here as soon as they're published."
                  : "Connect a YouTube channel above and its latest uploads will appear here."
                : "Try another status, channel or search."}
            </p>
          </div>
        ) : data ? (
          <>
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {data.items.map((v) => (
                <DetectedVideoCard key={v.id} video={v} onGenerate={generate} onPreview={setPreviewing} />
              ))}
            </ul>
            {totalPages > 1 && (
              <div className="mt-5 flex items-center justify-center gap-3 text-sm text-[#94A3B8]">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  aria-label="Previous page"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#253244] hover:text-white disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  aria-label="Next page"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#253244] hover:text-white disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>

      {previewing && <PreviewModal video={previewing} onClose={() => setPreviewing(null)} onGenerate={generate} />}
    </section>
  );
}

function DetectedVideoCard({
  video: v,
  onGenerate,
  onPreview,
}: {
  video: DetectedVideo;
  onGenerate: (v: DetectedVideo) => void;
  onPreview: (v: DetectedVideo) => void;
}) {
  const style = STATUS_STYLE[v.status];
  const duration = formatDuration(v.duration_seconds);
  const isNew = v.status === "new" && Date.now() - Date.parse(v.detected_at) < 48 * 3600 * 1000;
  return (
    <li className="group flex flex-col overflow-hidden rounded-2xl border border-[#253244] bg-[#0B1220] transition-all hover:-translate-y-0.5 hover:border-[#35445a] hover:shadow-[0_16px_40px_-20px_rgba(0,0,0,0.9)]">
      <button type="button" onClick={() => onPreview(v)} className="relative block aspect-video overflow-hidden bg-[#0A111B]" aria-label={`Preview ${v.title ?? "video"}`}>
        {v.thumbnail_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={v.thumbnail_url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className={cn("h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]", v.status === "unavailable" && "opacity-40 grayscale")}
          />
        ) : (
          <span className="flex h-full items-center justify-center text-[#64748B]">
            <Film className="h-8 w-8" />
          </span>
        )}
        <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
        <span className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          <span className="flex h-6 w-8 items-center justify-center rounded-md bg-[#FF0000]">
            <Play className="h-3 w-3 fill-white text-white" />
          </span>
          {isNew && <span className="rounded-md bg-[#54D045] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#070B12]">New</span>}
        </span>
        <span className={cn("absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium backdrop-blur", style.cls)}>
          {v.status === "processing" && <Loader2 className="h-3 w-3 animate-spin" />}
          {style.label}
        </span>
        {duration && (
          <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
            {duration}
          </span>
        )}
        <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 backdrop-blur">
            <Play className="h-5 w-5 fill-white text-white" />
          </span>
        </span>
      </button>

      <div className="flex flex-1 flex-col p-4">
        <p className="line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-5 text-[#F8FAFC]" title={v.title ?? undefined}>
          {v.title ?? "Untitled video"}
        </p>
        <div className="mt-2 flex items-center gap-2 text-xs text-[#94A3B8]">
          <Avatar src={v.channel_thumbnail_url} name={v.channel_name ?? "?"} className="h-5 w-5 text-[10px]" />
          <span className="truncate">{v.channel_name ?? "Removed channel"}</span>
          <span className="text-[#3b4a60]">•</span>
          <span className="shrink-0" title={v.published_at ?? undefined}>
            {timeAgo(v.published_at)}
          </span>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-[#1c2738] bg-[#0A111B] px-3 py-2 text-[11px]">
          <span className="flex items-center gap-1 text-[#94A3B8]" title="Views">
            <Eye className="h-3 w-3" /> <span className="text-[#F8FAFC]">{compactNumber(v.view_count)}</span>
          </span>
          <span className="flex items-center gap-1 text-[#94A3B8]" title="Duration">
            <Clock className="h-3 w-3" /> <span className="text-[#F8FAFC]">{duration ?? "—"}</span>
          </span>
          <span className="flex items-center gap-1 truncate text-[#94A3B8]" title={`Detected ${new Date(v.detected_at).toLocaleString()}`}>
            <Radio className="h-3 w-3 shrink-0" /> <span className="truncate text-[#F8FAFC]">{timeAgo(v.detected_at)}</span>
          </span>
        </div>

        <div className="mt-4 flex gap-2">
          <VideoAction video={v} onGenerate={onGenerate} />
          <button
            type="button"
            onClick={() => onPreview(v)}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#253244] px-3 text-xs font-medium text-[#cbd5e1] transition-colors hover:border-[#35445a] hover:text-white"
          >
            <Eye className="h-3.5 w-3.5" /> Preview
          </button>
        </div>
      </div>
    </li>
  );
}

function VideoAction({ video: v, onGenerate }: { video: DetectedVideo; onGenerate: (v: DetectedVideo) => void }) {
  const base = "inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors";
  if (v.status === "generated" && v.video_id)
    return (
      <Link href={`/clips?video=${v.video_id}`} className={cn(base, "border border-[#a855f7]/40 bg-[#a855f7]/10 text-[#e9d5ff] hover:bg-[#a855f7]/20")}>
        <Clapperboard className="h-3.5 w-3.5" /> View {v.clip_count ? `${v.clip_count} ` : ""}clips
      </Link>
    );
  if (v.status === "processing")
    return (
      <Link href="/clips" className={cn(base, "border border-[#3b82f6]/40 bg-[#3b82f6]/10 text-[#bfdbfe] hover:bg-[#3b82f6]/20")}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating…
      </Link>
    );
  if (v.status === "failed")
    return (
      <button type="button" onClick={() => onGenerate(v)} className={cn(base, "border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#fecaca] hover:bg-[#EF4444]/20")}>
        <RotateCcw className="h-3.5 w-3.5" /> Retry
      </button>
    );
  if (v.status === "unavailable")
    return (
      <span className={cn(base, "cursor-not-allowed border border-[#253244] text-[#64748B]")} title="Deleted, private or removed on YouTube">
        Unavailable
      </span>
    );
  return (
    <button type="button" onClick={() => onGenerate(v)} className={cn(base, "bg-[#54D045] text-[#070B12] hover:bg-[#62dc53]")}>
      <Scissors className="h-3.5 w-3.5" /> Generate clips
    </button>
  );
}

function PreviewModal({ video: v, onClose, onGenerate }: { video: DetectedVideo; onClose: () => void; onGenerate: (v: DetectedVideo) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label="Video preview">
      <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-[#253244] bg-[#101824] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="aspect-video bg-black">
          {v.status !== "unavailable" ? (
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${v.youtube_video_id}?autoplay=1&rel=0`}
              title={v.title ?? "YouTube video"}
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
              // The site sends COEP: credentialless (ffmpeg.wasm); YouTube doesn't opt in,
              // so the embed must load as a credentialless iframe or Chrome blocks it.
              {...{ credentialless: "true" }}
              className="h-full w-full"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-[#94A3B8]">This video is no longer available on YouTube.</div>
          )}
        </div>
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-[#F8FAFC]">{v.title ?? "Untitled video"}</p>
            <p className="text-xs text-[#94A3B8]">
              {v.channel_name ?? "—"} · {timeAgo(v.published_at)}
              {formatDuration(v.duration_seconds) ? ` · ${formatDuration(v.duration_seconds)}` : ""}
              {v.view_count != null ? ` · ${compactNumber(v.view_count)} views` : ""}
            </p>
          </div>
          <div className="flex gap-2">
            <a
              href={v.video_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-xs text-[#cbd5e1] hover:text-white"
            >
              <ExternalLink className="h-3.5 w-3.5" /> YouTube
            </a>
            {(v.status === "new" || v.status === "failed") && (
              <button
                type="button"
                onClick={() => onGenerate(v)}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-xs font-semibold text-[#070B12] hover:bg-[#62dc53]"
              >
                <Scissors className="h-3.5 w-3.5" /> {v.status === "failed" ? "Retry" : "Generate clips"}
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close preview" className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#253244] text-[#94A3B8] hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
