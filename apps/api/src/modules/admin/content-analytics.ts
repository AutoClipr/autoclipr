/**
 * Videos & clips analytics from real rows: videos, clips and processing_jobs.
 *
 * Limits of the data, surfaced to the UI rather than papered over:
 * - Deleted videos are gone from `videos`, so storage history is "videos that
 *   still exist, by upload date", not a true point-in-time storage history.
 * - Clips have no stored file size, so clip storage is reported as unknown.
 */

export const DAY_MS = 24 * 3600 * 1000;

/** YouTube's public thumbnail for a YouTube URL, or null. */
export function youtubeThumbnail(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(url);
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : null;
}

/** A video's stored thumbnail, or YouTube's own one when the import never produced it (e.g. it failed). */
export const videoThumb = (v: { thumbnail_url: string | null; source_url?: string | null }) => v.thumbnail_url ?? youtubeThumbnail(v.source_url);

export type VideoRow = {
  id: string; user_id: string; title: string; thumbnail_url: string | null; duration_seconds: number | null;
  file_size_bytes: number | null; status: string; created_at: string; updated_at: string | null; source_url?: string | null;
};
export type ClipRow = { id: string; user_id: string; video_id: string; title: string; status: string; thumbnail_url: string | null; created_at: string };
export type JobRow = { video_id: string | null; job_type: string; status: string; started_at: string | null; completed_at: string | null; created_at: string };
export type Person = { id: string; email: string | null; full_name: string | null; avatar_url: string | null; subscription_tier: string | null };

/** Video statuses grouped into the four processing states the page shows. */
export function processingState(status: string): 'queued' | 'processing' | 'completed' | 'failed' | 'other' {
  if (['uploading', 'importing', 'queued', 'pending', 'uploaded'].includes(status)) return 'queued';
  if (status === 'processing') return 'processing';
  if (['ready', 'completed', 'processed'].includes(status)) return 'completed';
  if (status === 'failed') return 'failed';
  return 'other';
}

export type Range = { from: number | null; to: number };

export function contentAnalytics(
  data: { videos: VideoRow[]; clips: ClipRow[]; jobs: JobRow[]; people: Map<string, Person> },
  range: Range,
  now: number,
  quotaBytes: number | null,
) {
  const { videos, clips, jobs, people } = data;
  const t = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN);
  const all = range.from == null;
  const from = all
    ? [...videos, ...clips].reduce((m, r) => Math.min(m, t(r.created_at) || m), now)
    : range.from!;
  const span = range.to - from;
  const prev = all ? null : { from: from - span - 1, to: from - 1 };
  const inR = (iso: string | null, a: number, b: number) => { const x = t(iso); return x >= a && x <= b; };

  const vCur = videos.filter((v) => inR(v.created_at, from, range.to));
  const cCur = clips.filter((c) => inR(c.created_at, from, range.to));
  const vPrev = prev ? videos.filter((v) => inR(v.created_at, prev.from, prev.to)) : null;
  const cPrev = prev ? clips.filter((c) => inR(c.created_at, prev.from, prev.to)) : null;
  const change = (c: number, p: number | null | undefined) => (p ? Math.round(((c - p) / p) * 1000) / 10 : null);
  const avgDur = (list: VideoRow[]) => {
    const d = list.map((v) => v.duration_seconds).filter((x): x is number => x != null && x > 0);
    return d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : null;
  };
  const perVideo = (c: number, v: number) => (v ? Math.round((c / v) * 10) / 10 : null);
  const bytes = (list: VideoRow[]) => list.reduce((s, v) => s + (v.file_size_bytes ?? 0), 0);

  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const spark = (rows: { created_at: string }[], fn?: (r: { created_at: string }[]) => number) =>
    Array.from({ length: 7 }, (_, i) => {
      const a = todayStart - (6 - i) * DAY_MS;
      const day = rows.filter((r) => inR(r.created_at, a, a + DAY_MS - 1));
      return fn ? fn(day) : day.length;
    });

  // Daily series over the range (the client re-buckets to weeks / months).
  const start = Math.floor(from / DAY_MS) * DAY_MS;
  const days = Math.max(1, Math.floor((range.to - start) / DAY_MS) + 1);
  const series = Array.from({ length: Math.min(days, 3660) }, (_, i) => ({ date: new Date(start + i * DAY_MS).toISOString().slice(0, 10), videos: 0, clips: 0, bytes: 0 }));
  const idx = (iso: string) => Math.floor((t(iso) - start) / DAY_MS);
  for (const v of vCur) { const s = series[idx(v.created_at)]; if (s) { s.videos++; s.bytes += v.file_size_bytes ?? 0; } }
  for (const c of cCur) { const s = series[idx(c.created_at)]; if (s) s.clips++; }
  const busiest = series.reduce<{ date: string; total: number } | null>((b, s) => (s.videos + s.clips > (b?.total ?? 0) ? { date: s.date, total: s.videos + s.clips } : b), null);

  // Storage: cumulative bytes of current videos by upload date, sampled per series day.
  const sorted = [...videos].sort((a, b) => a.created_at.localeCompare(b.created_at));
  let run = bytes(sorted.filter((v) => t(v.created_at) < start));
  const storageSeries = series.map((s) => { run += s.bytes; return { date: s.date, bytes: run }; });
  const totalBytes = bytes(videos);

  // Processing.
  const state = { queued: 0, processing: 0, completed: 0, failed: 0 };
  for (const v of videos) { const s = processingState(v.status); if (s !== 'other') state[s]++; }
  const jobsCur = jobs.filter((j) => inR(j.completed_at ?? j.created_at, from, range.to));
  const finished = jobsCur.filter((j) => j.status === 'completed' || j.status === 'failed');
  const durations = jobsCur
    .filter((j) => j.status === 'completed' && j.started_at && j.completed_at)
    .map((j) => (t(j.completed_at) - t(j.started_at)) / 1000)
    .filter((s) => s >= 0);
  const vFinished = vCur.filter((v) => ['completed', 'failed'].includes(processingState(v.status)));

  // Creators.
  const byUser = new Map<string, { videos: number; clips: number; clipsInRange: number; videosInRange: number; bytes: number; last: string }>();
  const touch = (uid: string) => byUser.get(uid) ?? { videos: 0, clips: 0, clipsInRange: 0, videosInRange: 0, bytes: 0, last: '' };
  for (const v of videos) {
    const u = touch(v.user_id);
    u.videos++; u.bytes += v.file_size_bytes ?? 0;
    if (inR(v.created_at, from, range.to)) u.videosInRange++;
    if (v.created_at > u.last) u.last = v.created_at;
    byUser.set(v.user_id, u);
  }
  for (const c of clips) {
    const u = touch(c.user_id);
    u.clips++;
    if (inR(c.created_at, from, range.to)) u.clipsInRange++;
    if (c.created_at > u.last) u.last = c.created_at;
    byUser.set(c.user_id, u);
  }
  const creators = [...byUser.entries()].map(([id, u]) => {
    const p = people.get(id);
    return { id, name: p?.full_name?.trim() || null, email: p?.email ?? null, avatar_url: p?.avatar_url ?? null, plan: p?.subscription_tier ?? 'starter', ...u, lastActivity: u.last || null };
  });

  // Recent activity feed.
  const vById = new Map(videos.map((v) => [v.id, v]));
  const who = (uid: string) => { const p = people.get(uid); return { id: uid, name: p?.full_name?.trim() || null, email: p?.email ?? null }; };
  const events = [
    ...videos.map((v) => ({ id: `v-${v.id}`, type: 'video_uploaded' as const, at: v.created_at, title: v.title, thumbnail: videoThumb(v), thumbBucket: 'videos' as const, status: v.status, creator: who(v.user_id), videoId: v.id })),
    ...videos.filter((v) => ['completed', 'failed'].includes(processingState(v.status)) && v.updated_at && v.updated_at !== v.created_at)
      .map((v) => ({ id: `p-${v.id}`, type: processingState(v.status) === 'failed' ? ('processing_failed' as const) : ('processing_completed' as const), at: v.updated_at!, title: v.title, thumbnail: videoThumb(v), thumbBucket: 'videos' as const, status: v.status, creator: who(v.user_id), videoId: v.id })),
    ...clips.map((c) => ({ id: `c-${c.id}`, type: 'clip_generated' as const, at: c.created_at, title: c.title, thumbnail: c.thumbnail_url ?? (vById.get(c.video_id) ? videoThumb(vById.get(c.video_id)!) : null), thumbBucket: c.thumbnail_url ? ('clips' as const) : ('videos' as const), status: c.status, creator: who(c.user_id), videoId: c.video_id })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);

  const daysInRange = Math.max(1, Math.round((range.to - from) / DAY_MS));

  return {
    generatedAt: new Date(now).toISOString(),
    range: { from: new Date(from).toISOString(), to: new Date(range.to).toISOString(), all },
    kpis: {
      videos: { total: videos.length, inRange: vCur.length, today: videos.filter((v) => t(v.created_at) >= todayStart).length, changePct: vPrev ? change(vCur.length, vPrev.length) : null, spark: spark(videos) },
      clips: { total: clips.length, inRange: cCur.length, today: clips.filter((c) => t(c.created_at) >= todayStart).length, changePct: cPrev ? change(cCur.length, cPrev.length) : null, spark: spark(clips) },
      storage: { bytes: totalBytes, growthBytes: bytes(vCur), spark: storageSeries.slice(-7).map((s) => s.bytes) },
      avgDuration: { seconds: avgDur(vCur.length ? vCur : videos), allTimeSeconds: avgDur(videos), changePct: vPrev ? change(avgDur(vCur) ?? 0, avgDur(vPrev)) : null, spark: spark(videos as never, (d) => avgDur(d as VideoRow[]) ?? 0) },
      clipsPerVideo: { value: perVideo(cCur.length, vCur.length), allTime: perVideo(clips.length, videos.length), changePct: vPrev && cPrev ? change(perVideo(cCur.length, vCur.length) ?? 0, perVideo(cPrev.length, vPrev.length)) : null },
    },
    series: series.map(({ bytes: _b, ...s }) => s),
    summary: {
      videos: vCur.length,
      clips: cCur.length,
      busiestDay: busiest,
      clipsPerDay: Math.round((cCur.length / daysInRange) * 10) / 10,
      successRate: vFinished.length ? Math.round((vFinished.filter((v) => processingState(v.status) === 'completed').length / vFinished.length) * 1000) / 10 : null,
    },
    storage: {
      totalBytes,
      sourceBytes: totalBytes,
      clipBytes: null as number | null,
      videosWithoutSize: videos.filter((v) => v.file_size_bytes == null).length,
      quotaBytes,
      growthBytes: bytes(vCur),
      series: storageSeries,
    },
    processing: {
      ...state,
      tracked: videos.length > 0,
      jobs: finished.length
        ? { successRate: Math.round((finished.filter((j) => j.status === 'completed').length / finished.length) * 1000) / 10, avgSeconds: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null, count: finished.length }
        : null,
    },
    creators,
    recent: events,
  };
}
