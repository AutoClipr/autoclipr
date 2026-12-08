"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ChevronDown, Download, LayoutGrid, List, Loader2, Minus, RotateCw, Search, SearchX, Send, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { Clip } from "@/lib/api";
import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { downloadFile, sanitizeFilename, sleep } from "@/lib/download";
import { ClipCard, ClipCardSkeleton, clipScore } from "@/components/dashboard/clip-card";
import { ClipPlayerModal } from "@/components/dashboard/clip-player-modal";
import { ClipDetailsDrawer } from "@/components/dashboard/clip-details-drawer";
import { PostClipModal } from "@/components/dashboard/post-clip-modal";
import { useConfirm } from "@/hooks/use-confirm";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 24;
const VIEW_KEY = "autoclipr_clips_view";

export type ClipSort = "newest" | "oldest" | "score_desc" | "score_asc" | "duration_asc" | "duration_desc";
export type ClipStatusFilter = "all" | "ready" | "drafts" | "published" | "scheduled" | "failed" | "processing";
export type ClipStats = Partial<Record<Exclude<ClipStatusFilter, "all"> | "total", number>>;

const SORTS: { value: ClipSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "score_desc", label: "Viral score: highest first" },
  { value: "score_asc", label: "Viral score: lowest first" },
  { value: "duration_asc", label: "Duration: shortest first" },
  { value: "duration_desc", label: "Duration: longest first" },
];

const STATUSES: { value: ClipStatusFilter; label: string; stat: keyof ClipStats }[] = [
  { value: "all", label: "All clips", stat: "total" },
  { value: "ready", label: "Ready", stat: "ready" },
  { value: "drafts", label: "Drafts", stat: "drafts" },
  { value: "published", label: "Published", stat: "published" },
  { value: "scheduled", label: "Scheduled", stat: "scheduled" },
  { value: "processing", label: "Processing", stat: "processing" },
  { value: "failed", label: "Failed", stat: "failed" },
];

type ClipsListProps = {
  clips: Clip[];
  /** Total clips on the server (for pagination). */
  total?: number;
  /** Album view: only this video's clips (also used when loading more). */
  videoId?: string;
  /** Sort the server used for `clips`. */
  initialSort?: ClipSort;
  /** Counts per status; shows the status filter chips when given. */
  stats?: ClipStats | null;
};

function listUrl(page: number, videoId: string | undefined, q: string, status: ClipStatusFilter, sort: ClipSort) {
  const p = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE), sort });
  if (videoId) p.set("video_id", videoId);
  if (q) p.set("q", q);
  if (status !== "all") p.set("status", status);
  return `/api/v1/clips?${p}`;
}

export function ClipsList({ clips: initialClips, total: initialTotal, videoId, initialSort = "newest", stats: initialStats }: ClipsListProps) {
  const router = useRouter();
  const { confirm, dialog } = useConfirm();
  const [clips, setClips] = useState(initialClips);
  const [total, setTotal] = useState(initialTotal ?? initialClips.length);
  const [stats, setStats] = useState<ClipStats | null>(initialStats ?? null);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [sort, setSort] = useState<ClipSort>(initialSort);
  const [status, setStatus] = useState<ClipStatusFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [postClip, setPostClip] = useState<Clip | null>(null);
  const [detailsClip, setDetailsClip] = useState<Clip | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const requestId = useRef(0);

  const isDefaultQuery = !search && status === "all" && sort === initialSort;

  // Remembered view.
  useEffect(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === "grid" || v === "list") setView(v);
    } catch {}
  }, []);
  function changeView(v: "grid" | "list") {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  }

  // Debounced search.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Server-rendered data (also after router.refresh) applies only to the default query.
  useEffect(() => {
    if (!isDefaultQuery) return;
    setClips(initialClips);
    setTotal(initialTotal ?? initialClips.length);
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialClips, initialTotal]);
  useEffect(() => {
    if (initialStats) setStats(initialStats);
  }, [initialStats]);

  const fetchPage = useCallback(
    async (nextPage: number) => {
      const token = await getAccessToken();
      if (!token) return null;
      return apiFetch<Clip[]>(listUrl(nextPage, videoId, search, status, sort), { token });
    },
    [videoId, search, status, sort],
  );

  // Refetch from page 1 whenever search, status or sort change.
  const firstRun = useRef(true);
  const reload = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetchPage(1);
      if (id !== requestId.current) return;
      if (!res?.success || !res.data) {
        setLoadError(true);
        return;
      }
      setClips(res.data);
      setTotal(res.meta?.total ?? res.data.length);
      setPage(1);
    } catch {
      if (id === requestId.current) setLoadError(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setSelected(new Set());
    void reload();
  }, [reload]);

  const refreshStats = useCallback(async () => {
    if (!initialStats) return;
    const token = await getAccessToken();
    if (!token) return;
    const res = await apiFetch<ClipStats>("/api/v1/clips/stats", { token });
    if (res.success && res.data) setStats(res.data);
  }, [initialStats]);

  // Auto-refresh while any publication is pending so status syncs after posting.
  const hasPending = clips.some((c) => c.publications?.some((p) => p.status === "pending" || p.status === "processing"));
  useEffect(() => {
    if (!hasPending) return;
    const t = setInterval(() => (isDefaultQuery ? router.refresh() : void reload()), 5_000);
    return () => clearInterval(t);
  }, [hasPending, isDefaultQuery, reload, router]);

  const downloadableIds = useMemo(
    () => new Set(clips.filter((c) => c.status === "completed" && c.download_url).map((c) => c.id)),
    [clips],
  );

  // The player walks the visible clips that can play.
  const playable = useMemo(() => clips.filter((c) => c.status === "completed" && c.download_url), [clips]);
  const playerIndex = playerId ? playable.findIndex((c) => c.id === playerId) : -1;
  const openPlayer = useCallback((id: string) => setPlayerId(id), []);
  const openPost = useCallback((clip: Clip) => setPostClip(clip), []);
  const openDetails = useCallback((clip: Clip) => setDetailsClip(clip), []);

  async function downloadOne(clip: Clip) {
    if (!clip.download_url) return;
    setDownloadingId(clip.id);
    try {
      await downloadFile(clip.download_url, `${sanitizeFilename(clip.title)}.mp4`);
    } catch {
      toast.error("Download failed. Please try again.");
    } finally {
      setDownloadingId(null);
    }
  }

  // Top pick: the best-scoring ready clip loaded (only meaningful when sorted by score or unfiltered).
  const topPickId = useMemo(() => {
    let best: Clip | null = null;
    for (const c of clips) {
      if (c.status !== "completed") continue;
      const s = clipScore(c);
      if (s == null || s < 75) continue;
      if (!best || s > (clipScore(best) ?? -1)) best = c;
    }
    return best?.id ?? null;
  }, [clips]);

  const visibleIds = clips.map((c) => c.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const someSelected = selected.size > 0;
  const selectedDownloadable = [...selected].filter((id) => downloadableIds.has(id)).length;
  const singlePublishable = selected.size === 1 ? clips.find((c) => selected.has(c.id) && c.status === "completed") ?? null : null;
  const busy = bulkLoading || deleteLoading;

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(visibleIds));
  }

  const toggleOne = useCallback((clipId: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(clipId);
      else next.delete(clipId);
      return next;
    });
  }, []);

  const removeFromList = useCallback((ids: string[]) => {
    const idSet = new Set(ids);
    setClips((prev) => prev.filter((c) => !idSet.has(c.id)));
    setTotal((t) => Math.max(0, t - ids.length));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  const hasMore = clips.length < total;

  const loadMore = useCallback(async () => {
    if (loadingMore || loading) return;
    setLoadingMore(true);
    const id = requestId.current;
    try {
      const next = page + 1;
      const res = await fetchPage(next);
      if (id !== requestId.current) return;
      if (!res?.success || !res.data) {
        toast.error("Couldn't load more clips. Please try again.");
        return;
      }
      setClips((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...res.data!.filter((c) => !seen.has(c.id))];
      });
      if (res.meta?.total != null) setTotal(res.meta.total);
      setPage(next);
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage, loading, loadingMore, page]);

  // Infinite scroll: load the next page as the end of the grid comes into view.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && void loadMore(), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore]);

  async function bulkDownload() {
    const ids = [...selected].filter((id) => downloadableIds.has(id));
    if (!ids.length) return;

    setBulkLoading(true);
    const toastId = toast.loading(`Preparing ${ids.length} clip${ids.length === 1 ? "" : "s"}…`);
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await apiFetch<{ items: Array<{ id: string; title: string; download_url?: string | null }> }>("/api/v1/clips/bulk-download", {
        method: "POST",
        token,
        body: JSON.stringify({ clip_ids: ids }),
      });
      if (!res.success || !res.data?.items?.length) {
        toast.error(res.error?.message ?? "Download failed.", { id: toastId });
        return;
      }
      for (const item of res.data.items) {
        if (!item.download_url) continue;
        await downloadFile(item.download_url, `${sanitizeFilename(item.title)}.mp4`);
        await sleep(400);
      }
      toast.success(`Downloaded ${res.data.items.length} clip${res.data.items.length === 1 ? "" : "s"}`, { id: toastId });
    } finally {
      setBulkLoading(false);
    }
  }

  async function bulkDelete() {
    const ids = [...selected];
    if (!ids.length) return;
    const ok = await confirm({
      title: `Delete ${ids.length} clip${ids.length === 1 ? "" : "s"}?`,
      description: "This cannot be undone.",
      confirmLabel: "Delete",
    });
    if (!ok) return;

    setDeleteLoading(true);
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await apiFetch<{ deleted_ids: string[] }>("/api/v1/clips/bulk-delete", {
        method: "POST",
        token,
        body: JSON.stringify({ clip_ids: ids }),
      });
      if (!res.success || !res.data?.deleted_ids?.length) {
        toast.error(res.error?.message ?? "Failed to delete clips.");
        return;
      }
      removeFromList(res.data.deleted_ids);
      toast.success(`Deleted ${res.data.deleted_ids.length} clip${res.data.deleted_ids.length === 1 ? "" : "s"}`);
      void refreshStats();
      router.refresh();
    } finally {
      setDeleteLoading(false);
    }
  }

  const deleteOne = useCallback(
    async (clipId: string) => {
      const ok = await confirm({
        title: "Delete clip?",
        description: "This clip will be permanently deleted. This cannot be undone.",
        confirmLabel: "Delete",
      });
      if (!ok) return;
      const token = await getAccessToken();
      if (!token) return;
      const res = await apiFetch<{ deleted: boolean; id: string }>(`/api/v1/clips/${clipId}`, { method: "DELETE", token });
      if (!res.success) {
        toast.error(res.error?.message ?? "Failed to delete clip.");
        return;
      }
      removeFromList([clipId]);
      setDetailsClip((d) => (d?.id === clipId ? null : d));
      toast.success("Clip deleted");
      void refreshStats();
      router.refresh();
    },
    [confirm, refreshStats, removeFromList, router],
  );

  function clearFilters() {
    setSearchInput("");
    setSearch("");
    setStatus("all");
  }

  const filtered = !!search || status !== "all";
  const gridClass =
    view === "grid"
      ? "mx-auto grid w-full max-w-[17rem] grid-cols-1 gap-4 min-[480px]:max-w-none min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 xl:gap-5"
      : "grid gap-3 lg:grid-cols-2";

  return (
    <>
      {dialog}
      <div className="space-y-4">
        {/* Toolbar */}
        <div className="sticky top-2 z-20 space-y-2 rounded-xl border border-[#253247] bg-[#0B1220]/90 p-2 backdrop-blur-xl">
          {someSelected ? (
            <div className="flex min-h-9 flex-wrap items-center gap-2" role="toolbar" aria-label="Bulk actions">
              <SelectAll all={allSelected} some={someSelected} onClick={toggleAll} />
              <span className="px-1 text-xs font-semibold text-[#a6ec9c]">
                {selected.size} clip{selected.size === 1 ? "" : "s"} selected
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => singlePublishable && setPostClip(singlePublishable)}
                  disabled={!singlePublishable || busy}
                  title={singlePublishable ? "Publish this clip" : "Select one ready clip to publish"}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-3 text-xs font-semibold text-[#050914] hover:bg-[#62dc53] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" /> Publish
                </button>
                <button
                  type="button"
                  onClick={bulkDownload}
                  disabled={selectedDownloadable === 0 || busy}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253247] px-3 text-xs font-semibold text-[#F4F7FB] hover:bg-white/[0.05] disabled:opacity-40"
                >
                  {bulkLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  Download{selectedDownloadable ? ` (${selectedDownloadable})` : ""}
                </button>
                <button
                  type="button"
                  onClick={bulkDelete}
                  disabled={busy}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#F87171]/35 px-3 text-xs font-semibold text-[#F87171] hover:bg-[#F87171]/10 disabled:opacity-40"
                >
                  {deleteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#F4F7FB]"
                >
                  <X className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <SelectAll all={allSelected} some={false} onClick={toggleAll} disabled={!clips.length} />
              {/* Phones: search gets its own full-width row above select-all, sort and view. */}
              <label className="relative order-first flex h-9 min-w-0 basis-full items-center sm:order-none sm:flex-1 sm:basis-auto sm:max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-[#64748B]" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search title, video or transcript…"
                  aria-label="Search clips"
                  className="h-full w-full rounded-lg border border-[#253247] bg-[#101A29] pl-8 pr-8 text-xs text-[#F4F7FB] outline-none placeholder:text-[#64748B] focus:border-[#54D045]/50"
                />
                {loading && search && <Loader2 className="absolute right-2.5 h-3.5 w-3.5 animate-spin text-[#64748B]" />}
              </label>
              <div className="ml-auto flex items-center gap-2">
                <SortSelect value={sort} onChange={setSort} />
                <div className="inline-flex h-9 rounded-lg border border-[#253247] bg-[#101A29] p-0.5" role="radiogroup" aria-label="View">
                  {([["grid", LayoutGrid], ["list", List]] as const).map(([v, Icon]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={view === v}
                      aria-label={`${v} view`}
                      title={v === "grid" ? "Grid view" : "List view"}
                      onClick={() => changeView(v)}
                      className={cn("flex w-8 items-center justify-center rounded-md transition-colors", view === v ? "bg-[#253247] text-white" : "text-[#94A3B8] hover:text-white")}
                    >
                      <Icon className="h-4 w-4" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {stats && (
            <div className="-mx-2 flex gap-1.5 overflow-x-auto px-2 pb-0.5 [scrollbar-width:none]" role="tablist" aria-label="Filter by status">
              {STATUSES.filter((s) => s.value === "all" || s.value === status || (stats[s.stat] ?? 0) > 0 || s.value === "ready" || s.value === "published").map((s) => {
                const active = status === s.value;
                const n = stats[s.stat];
                return (
                  <button
                    key={s.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setStatus(s.value)}
                    className={cn(
                      "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                      active
                        ? "border-[#54D045]/50 bg-[#54D045]/15 text-[#a6ec9c]"
                        : "border-[#253247] bg-[#101A29] text-[#94A3B8] hover:text-[#F4F7FB]",
                    )}
                  >
                    {s.label}
                    {n != null && <span className={cn("tabular-nums", active ? "text-[#a6ec9c]" : "text-[#64748B]")}>{n}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Results */}
        {loadError ? (
          <div className="flex flex-col items-center rounded-xl border border-[#F87171]/25 bg-[#F87171]/[0.05] px-6 py-12 text-center">
            <p className="font-medium text-[#F4F7FB]">We couldn&apos;t load your clips</p>
            <p className="mt-1 text-sm text-[#94A3B8]">Check your connection and try again.</p>
            <button
              type="button"
              onClick={() => void reload()}
              className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253247] px-4 text-xs font-medium text-[#F4F7FB] hover:bg-white/[0.05]"
            >
              <RotateCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        ) : loading && !clips.length ? (
          <div className={gridClass}>
            {Array.from({ length: 8 }).map((_, i) => (
              <ClipCardSkeleton key={i} />
            ))}
          </div>
        ) : clips.length > 0 ? (
          <div className={cn(gridClass, loading && "pointer-events-none opacity-60 transition-opacity")} aria-busy={loading}>
            {clips.map((clip) => (
              <ClipCard
                key={clip.id}
                clip={clip}
                selectable
                selected={selected.has(clip.id)}
                onSelectChange={toggleOne}
                onDelete={deleteOne}
                topPick={clip.id === topPickId}
                onOpen={openPlayer}
                onPost={openPost}
                onDetails={openDetails}
                layout={view}
              />
            ))}
            {loadingMore && Array.from({ length: 4 }).map((_, i) => <ClipCardSkeleton key={`more-${i}`} />)}
          </div>
        ) : filtered ? (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-[#253247] px-6 py-14 text-center">
            <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-[#253247] bg-[#101A29]">
              <SearchX className="h-5 w-5 text-[#94A3B8]" />
            </span>
            <p className="font-medium text-[#F4F7FB]">No clips found</p>
            <p className="mt-1 text-sm text-[#94A3B8]">Try a different search or filter.</p>
            <button
              type="button"
              onClick={clearFilters}
              className="mt-5 h-9 rounded-lg border border-[#253247] px-4 text-xs font-medium text-[#F4F7FB] hover:bg-white/[0.05]"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-[#253247] px-6 py-16 text-center">
            <p className="text-lg font-semibold text-[#F4F7FB]">Your clips will appear here</p>
            <p className="mt-2 max-w-sm text-sm text-[#94A3B8]">Turn a long video into engaging short-form content with AI.</p>
            <Link href="/upload" className="mt-6 inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-5 text-sm font-semibold text-[#050914] hover:bg-[#62dc53]">
              <Sparkles className="h-4 w-4" /> Create your first clips
            </Link>
          </div>
        )}

        {hasMore && !loadError && clips.length > 0 && (
          <div ref={sentinel} className="flex justify-center pt-2">
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#253247] bg-[#101A29] px-5 text-sm font-medium text-[#F4F7FB] transition-colors hover:border-[#35445a] disabled:opacity-60"
            >
              {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
              {loadingMore ? "Loading…" : `Load more (${total - clips.length} left)`}
            </button>
          </div>
        )}
      </div>

      {playerIndex >= 0 && (
        <ClipPlayerModal
          clips={playable}
          index={playerIndex}
          onIndexChange={(i) => setPlayerId(playable[i]?.id ?? null)}
          onClose={() => setPlayerId(null)}
          onPost={(clip) => {
            setPlayerId(null);
            setPostClip(clip);
          }}
          onDownload={(clip) => void downloadOne(clip)}
          downloadingId={downloadingId}
        />
      )}
      <ClipDetailsDrawer
        clip={detailsClip}
        onClose={() => setDetailsClip(null)}
        onPublish={(clip) => {
          setDetailsClip(null);
          setPostClip(clip);
        }}
        onPreview={(id) => {
          setDetailsClip(null);
          setPlayerId(id);
        }}
      />
      {postClip && <PostClipModal clip={postClip} open onClose={() => setPostClip(null)} />}
    </>
  );
}

function SelectAll({ all, some, onClick, disabled }: { all: boolean; some: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={all ? "Deselect all" : "Select all visible clips"}
      title={all ? "Deselect all" : "Select all"}
      className="inline-flex h-9 items-center gap-2 rounded-lg px-2 text-xs font-medium text-[#94A3B8] transition-colors hover:bg-white/[0.05] hover:text-white disabled:opacity-40"
    >
      <span className={cn("flex h-4 w-4 items-center justify-center rounded border", all || some ? "border-[#54D045] bg-[#54D045] text-[#050914]" : "border-[#475569]")}>
        {all ? <Check className="h-3 w-3" strokeWidth={3} /> : some ? <Minus className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
      <span className="hidden sm:inline">{all ? "Deselect all" : "Select all"}</span>
    </button>
  );
}

function SortSelect({ value, onChange }: { value: ClipSort; onChange: (v: ClipSort) => void }) {
  return (
    <label className="relative inline-flex h-9 items-center rounded-lg border border-[#253247] bg-[#101A29] pl-3 pr-7 text-xs transition-colors focus-within:border-[#54D045]/50 hover:border-[#35445a]">
      <span className="mr-1.5 hidden text-[#94A3B8] md:inline">Sort:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as ClipSort)}
        aria-label="Sort clips"
        className="max-w-[9.5rem] cursor-pointer appearance-none truncate bg-transparent font-medium text-[#F4F7FB] outline-none sm:max-w-none"
      >
        {SORTS.map((o) => (
          <option key={o.value} value={o.value} className="bg-[#101A29]">
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-[#94A3B8]" />
    </label>
  );
}
