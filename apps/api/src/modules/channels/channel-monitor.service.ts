import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { ChannelsRepository, YoutubeChannel } from './channels.repository';
import {
  DETECTED_STATUSES,
  DetectedStatus,
  DetectedVideoRow,
  DetectedVideoUpsert,
  DetectedVideosRepository,
  deriveStatus,
} from './detected-videos.repository';

const HUB_URL = 'https://pubsubhubbub.appspot.com/subscribe';
const WEBSUB_LEASE_SECONDS = 5 * 24 * 3600;
/** Polling fallback cadence for monitored channels. */
const POLL_INTERVAL_MS = 25 * 60 * 1000;
/** Manual refresh / push-triggered sync guard per channel. */
const MIN_SYNC_GAP_MS = 60 * 1000;
const CRON_BATCH = 40;
const YT_ID = /^UC[\w-]{22}$/;
const DURATION_SCRAPES_PER_SYNC = 15;

export type FeedEntry = {
  youtube_video_id: string;
  title: string | null;
  description: string | null;
  thumbnail_url: string | null;
  published_at: string | null;
  view_count: number | null;
};

type ApiVideo = {
  id: string;
  duration_seconds: number | null;
  view_count: number | null;
  upcoming: boolean;
};

export type DetectedVideoView = DetectedVideoRow & {
  status: DetectedStatus;
  clip_count: number;
  channel_name: string | null;
  channel_thumbnail_url: string | null;
  /** Best source quality on YouTube, e.g. "1080p". Only set on single-video reads. */
  max_quality?: string | null;
};

export type DetectedQuery = {
  status?: string;
  channel_id?: string;
  q?: string;
  sort?: string;
  page?: number;
  page_size?: number;
};

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeXml(m[1].trim()) : null;
}

/** Parses YouTube's public uploads Atom feed. */
export function parseUploadsFeed(xml: string): FeedEntry[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
  const out: FeedEntry[] = [];
  for (const e of entries) {
    const id = tag(e, 'yt:videoId');
    if (!id) continue;
    const thumb = e.match(/<media:thumbnail\s+url="([^"]+)"/)?.[1] ?? null;
    const views = e.match(/<media:statistics\s+views="(\d+)"/)?.[1];
    out.push({
      youtube_video_id: id,
      title: tag(e, 'title'),
      description: tag(e, 'media:description'),
      thumbnail_url: thumb ? decodeXml(thumb) : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      published_at: tag(e, 'published'),
      view_count: views != null ? Number(views) : null,
    });
  }
  return out;
}

/** ISO-8601 duration (PT1H2M3S) → seconds. */
export function parseIsoDuration(iso: string | undefined | null): number | null {
  if (!iso) return null;
  const m = iso.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  const [, d, h, min, s] = m.map((x) => Number(x ?? 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

/** "4.2M" / "1,234" / "12K" → number. */
export function parseCompactCount(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, '').trim().match(/^([\d.]+)\s*(thousand|million|billion|[KMB])?$/i);
  if (!m) return null;
  const unit = (m[2] ?? '').charAt(0).toUpperCase();
  const mult = unit === 'T' || unit === 'K' ? 1e3 : unit === 'M' ? 1e6 : unit === 'B' ? 1e9 : 1;
  const n = Math.round(Number(m[1]) * mult);
  return Number.isFinite(n) ? n : null;
}

/** UC… id straight from a /channel/ URL, if present. */
export function channelIdFromUrl(url: string): string | null {
  const m = url.match(/\/channel\/(UC[\w-]{22})/);
  return m ? m[1] : null;
}

export function handleFromUrl(url: string): string | null {
  const m = url.match(/\/@([^/?#]+)/);
  return m ? `@${decodeURIComponent(m[1])}` : null;
}

@Injectable()
export class ChannelMonitorService {
  private readonly logger = new Logger(ChannelMonitorService.name);
  private readonly inFlight = new Map<string, Promise<YoutubeChannel>>();

  constructor(
    private readonly channels: ChannelsRepository,
    private readonly detected: DetectedVideosRepository,
    private readonly config: ConfigService,
  ) {}

  private get apiKey(): string | undefined {
    return this.config.get<string>('youtube.apiKey') || this.config.get<string>('YOUTUBE_API_KEY') || undefined;
  }

  /** WebSub needs a callback YouTube's hub can reach: https and not localhost. */
  websubCallback(channelRowId: string): string | null {
    const base = (this.config.get<string>('apiPublicUrl') ?? '').replace(/\/$/, '');
    if (!/^https:\/\//.test(base) || /localhost|127\.0\.0\.1/.test(base)) return null;
    return `${base}/api/v1/channels/websub/${channelRowId}`;
  }

  // ─── Sync ────────────────────────────────────────────────────────────────

  /** Manual refresh of one channel the user owns. */
  async syncOwned(userId: string, channelId: string): Promise<YoutubeChannel> {
    const channel = await this.channels.findOwned(channelId, userId);
    if (!channel) throw new NotFoundException('Channel not found');
    if (channel.last_synced_at && Date.now() - Date.parse(channel.last_synced_at) < MIN_SYNC_GAP_MS) {
      throw new HttpException('This channel was just refreshed. Try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.sync(channel);
  }

  /** Refresh every channel the user owns (skips ones synced within the last minute). */
  async syncAllOwned(userId: string): Promise<{ synced: number }> {
    const list = await this.channels.listByUser(userId);
    let synced = 0;
    for (const ch of list) {
      if (ch.last_synced_at && Date.now() - Date.parse(ch.last_synced_at) < MIN_SYNC_GAP_MS) continue;
      await this.sync(ch).catch(() => undefined);
      synced++;
    }
    return { synced };
  }

  /** Deduped: concurrent callers for one channel share a single run. */
  sync(channel: YoutubeChannel): Promise<YoutubeChannel> {
    const running = this.inFlight.get(channel.id);
    if (running) return running;
    const run = this.runSync(channel).finally(() => this.inFlight.delete(channel.id));
    this.inFlight.set(channel.id, run);
    return run;
  }

  private async runSync(channel: YoutubeChannel): Promise<YoutubeChannel> {
    const now = new Date().toISOString();
    try {
      const meta = await this.resolveChannelMeta(channel);
      const ytId = meta.youtube_channel_id;
      if (!ytId) throw new Error('Could not resolve this YouTube channel');

      const entries = await this.fetchFeed(ytId);
      const details = await this.fetchVideoDetails(entries.map((e) => e.youtube_video_id));
      // No Data API: durations come from the watch page, once per video (needed for plan limits).
      const missing = details ? [] : await this.detected.missingDurations(channel.user_id, entries.map((e) => e.youtube_video_id));

      const rows: DetectedVideoUpsert[] = [];
      const gone: string[] = [];
      for (const e of entries) {
        const d = details?.get(e.youtube_video_id);
        if (details && !d) {
          gone.push(e.youtube_video_id); // in the feed but private/removed per the API
          continue;
        }
        if (d?.upcoming) continue; // scheduled premieres / upcoming lives
        rows.push({
          user_id: channel.user_id,
          channel_id: channel.id,
          youtube_video_id: e.youtube_video_id,
          title: e.title,
          description: e.description ? e.description.slice(0, 2000) : null,
          thumbnail_url: e.thumbnail_url,
          video_url: `https://www.youtube.com/watch?v=${e.youtube_video_id}`,
          published_at: e.published_at,
          view_count: d?.view_count ?? e.view_count,
          availability: 'available',
          ...(d ? { duration_seconds: d.duration_seconds } : {}),
        });
      }
      const added = await this.detected.upsertMany(rows);
      await this.detected.markUnavailable(channel.user_id, gone);
      for (const id of missing.slice(0, DURATION_SCRAPES_PER_SYNC)) {
        const secs = await this.scrapeDuration(id);
        if (secs != null) await this.detected.setDuration(channel.user_id, id, secs);
      }

      const patch = { ...meta, last_synced_at: now, sync_error: null };
      await this.channels.update(channel.id, patch);
      if (added) this.logger.log(`Channel ${channel.id}: ${added} new upload(s) detected`);

      if (channel.monitoring_enabled !== false && !channel.websub_expires_at) {
        void this.subscribe({ ...channel, ...patch }).catch(() => undefined);
      }
      return { ...channel, ...patch };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sync failed';
      this.logger.warn(`Channel ${channel.id} sync failed: ${message}`);
      await this.channels.update(channel.id, { last_synced_at: now, sync_error: message.slice(0, 300) }).catch(() => undefined);
      return { ...channel, last_synced_at: now, sync_error: message };
    }
  }

  /** Channel id + public metadata. Data API when a key is configured, else the channel page. */
  async resolveChannelMeta(channel: YoutubeChannel): Promise<{
    youtube_channel_id: string | null;
    channel_handle: string | null;
    subscriber_count?: number | null;
    video_count?: number | null;
    thumbnail_url?: string | null;
  }> {
    const handle = channel.channel_handle ?? handleFromUrl(channel.channel_url);
    let ytId = channel.youtube_channel_id ?? channelIdFromUrl(channel.channel_url);

    if (this.apiKey) {
      const params = new URLSearchParams({ part: 'snippet,statistics', key: this.apiKey });
      if (ytId) params.set('id', ytId);
      else if (handle) params.set('forHandle', handle);
      if (params.has('id') || params.has('forHandle')) {
        const res = await fetchWithTimeout(`https://www.googleapis.com/youtube/v3/channels?${params}`);
        if (res.ok) {
          const body = (await res.json()) as {
            items?: Array<{
              id: string;
              snippet?: { customUrl?: string; thumbnails?: Record<string, { url?: string }> };
              statistics?: { subscriberCount?: string; videoCount?: string; hiddenSubscriberCount?: boolean };
            }>;
          };
          const item = body.items?.[0];
          if (item) {
            const t = item.snippet?.thumbnails;
            return {
              youtube_channel_id: item.id,
              channel_handle: item.snippet?.customUrl ?? handle,
              subscriber_count: item.statistics?.hiddenSubscriberCount ? null : Number(item.statistics?.subscriberCount ?? 0),
              video_count: item.statistics?.videoCount != null ? Number(item.statistics.videoCount) : null,
              thumbnail_url: t?.medium?.url ?? t?.default?.url ?? channel.thumbnail_url,
            };
          }
        } else if (res.status === 403) {
          this.logger.warn('YouTube Data API quota/permission error; falling back to public page');
        }
      }
    }

    // No API key: read what the public channel page shows (counts are rounded, e.g. "4.2M").
    // Counts are best-effort once the id is known; without an id the page is required.
    const page = ytId
      ? await this.scrapeChannelPage(channel.channel_url).catch(() => ({
          youtube_channel_id: null,
          subscriber_count: null,
          video_count: null,
          thumbnail_url: null,
        }))
      : await this.scrapeChannelPage(channel.channel_url);
    return {
      youtube_channel_id: ytId ?? page.youtube_channel_id,
      channel_handle: handle,
      ...(page.subscriber_count != null ? { subscriber_count: page.subscriber_count } : {}),
      ...(page.video_count != null ? { video_count: page.video_count } : {}),
      ...(page.thumbnail_url ? { thumbnail_url: page.thumbnail_url } : {}),
    };
  }

  private async scrapeChannelPage(url: string): Promise<{
    youtube_channel_id: string | null;
    subscriber_count: number | null;
    video_count: number | null;
    thumbnail_url: string | null;
  }> {
    const res = await fetchWithTimeout(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (AutoClipr channel monitor)', Cookie: 'CONSENT=YES+1', 'Accept-Language': 'en' },
    });
    if (!res.ok) throw new Error(res.status === 404 ? 'Channel not found on YouTube' : `YouTube returned ${res.status}`);
    const html = await res.text();
    const m =
      html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ??
      html.match(/"externalId":"(UC[\w-]{22})"/) ??
      html.match(/"channelId":"(UC[\w-]{22})"/);
    // The channel header's own label, e.g. "6.71 million subscribers, 1.5K videos".
    // (Other "… subscribers" strings on the page belong to featured channels.)
    const header = html.match(/"accessibilityLabel":"([^"]*?subscribers?[^"]*)"/i)?.[1] ?? '';
    const subs = header.match(/([\d.,]+\s*(?:thousand|million|billion|[KMB])?)\s+subscribers?/i)?.[1];
    const videos = header.match(/([\d.,]+\s*(?:thousand|million|billion|[KMB])?)\s+videos?/i)?.[1];
    const avatar = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? null;
    return {
      youtube_channel_id: m ? m[1] : null,
      subscriber_count: parseCompactCount(subs),
      video_count: parseCompactCount(videos),
      thumbnail_url: avatar ? decodeXml(avatar) : null,
    };
  }

  private async fetchFeed(ytId: string): Promise<FeedEntry[]> {
    const res = await fetchWithTimeout(`https://www.youtube.com/feeds/videos.xml?channel_id=${ytId}`);
    if (res.status === 404) throw new Error('Channel feed not found (channel may be deleted or private)');
    if (!res.ok) throw new Error(`Uploads feed returned ${res.status}`);
    return parseUploadsFeed(await res.text());
  }

  /** Duration/views/availability via the Data API (1 quota unit per 50 videos). Null without a key or on error. */
  private async fetchVideoDetails(ids: string[]): Promise<Map<string, ApiVideo> | null> {
    if (!this.apiKey || !ids.length) return null;
    const params = new URLSearchParams({ part: 'snippet,contentDetails,statistics', id: ids.slice(0, 50).join(','), key: this.apiKey });
    try {
      const res = await fetchWithTimeout(`https://www.googleapis.com/youtube/v3/videos?${params}`);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        items?: Array<{
          id: string;
          snippet?: { liveBroadcastContent?: string };
          contentDetails?: { duration?: string };
          statistics?: { viewCount?: string };
        }>;
      };
      const map = new Map<string, ApiVideo>();
      for (const v of body.items ?? []) {
        map.set(v.id, {
          id: v.id,
          duration_seconds: parseIsoDuration(v.contentDetails?.duration),
          view_count: v.statistics?.viewCount != null ? Number(v.statistics.viewCount) : null,
          upcoming: v.snippet?.liveBroadcastContent === 'upcoming' || v.snippet?.liveBroadcastContent === 'live',
        });
      }
      return map;
    } catch {
      return null;
    }
  }

  // ─── Monitoring + WebSub ────────────────────────────────────────────────

  async setMonitoring(userId: string, channelId: string, enabled: boolean): Promise<YoutubeChannel> {
    const channel = await this.channels.findOwned(channelId, userId);
    if (!channel) throw new NotFoundException('Channel not found');
    await this.channels.update(channelId, { monitoring_enabled: enabled, ...(enabled ? {} : { websub_expires_at: null }) });
    const next = { ...channel, monitoring_enabled: enabled };
    if (enabled) void this.sync(next).catch(() => undefined);
    else void this.unsubscribe(next).catch(() => undefined);
    return { ...next, websub_expires_at: enabled ? channel.websub_expires_at : null };
  }

  /** Called on disconnect, before the row (and its detections) are removed. */
  async stopMonitoring(channel: YoutubeChannel): Promise<void> {
    await this.unsubscribe(channel).catch(() => undefined);
  }

  private async hubRequest(channel: YoutubeChannel, mode: 'subscribe' | 'unsubscribe'): Promise<void> {
    const callback = this.websubCallback(channel.id);
    if (!callback || !channel.youtube_channel_id) return;
    const res = await fetchWithTimeout(HUB_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        'hub.callback': callback,
        'hub.topic': `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel.youtube_channel_id}`,
        'hub.verify': 'async',
        'hub.mode': mode,
        'hub.lease_seconds': String(WEBSUB_LEASE_SECONDS),
      }).toString(),
    });
    if (!res.ok && res.status !== 202) throw new Error(`WebSub ${mode} failed (${res.status})`);
  }

  subscribe(channel: YoutubeChannel) {
    return this.hubRequest(channel, 'subscribe');
  }

  unsubscribe(channel: YoutubeChannel) {
    return this.hubRequest(channel, 'unsubscribe');
  }

  /** Hub verification (GET). Returns the challenge to echo, or null to refuse. */
  async verifyWebsub(channelRowId: string, q: Record<string, string | undefined>): Promise<string | null> {
    const challenge = q['hub.challenge'];
    const mode = q['hub.mode'];
    const topic = q['hub.topic'] ?? '';
    if (!challenge) return null;
    const channel = await this.channels.findById(channelRowId);
    if (mode === 'unsubscribe') return !channel || !channel.monitoring_enabled ? challenge : null;
    if (mode !== 'subscribe' || !channel?.monitoring_enabled || !channel.youtube_channel_id) return null;
    if (!topic.endsWith(`channel_id=${channel.youtube_channel_id}`)) return null;
    const lease = Number(q['hub.lease_seconds'] ?? WEBSUB_LEASE_SECONDS) || WEBSUB_LEASE_SECONDS;
    await this.channels.update(channel.id, { websub_expires_at: new Date(Date.now() + lease * 1000).toISOString() });
    return challenge;
  }

  /**
   * Push notification (POST). The body is not trusted: it only triggers a normal,
   * rate-limited sync that re-reads the channel's feed from YouTube itself.
   */
  async onWebsubNotify(channelRowId: string): Promise<void> {
    const channel = await this.channels.findById(channelRowId);
    if (!channel?.monitoring_enabled) return;
    if (channel.last_synced_at && Date.now() - Date.parse(channel.last_synced_at) < MIN_SYNC_GAP_MS) return;
    void this.sync(channel).catch(() => undefined);
  }

  // ─── Crons ──────────────────────────────────────────────────────────────

  /** Polling fallback: monitored channels not synced within POLL_INTERVAL_MS. */
  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'channel-monitor-poll' })
  async pollDueChannels(): Promise<number> {
    try {
      const before = new Date(Date.now() - POLL_INTERVAL_MS).toISOString();
      const due = await this.channels.listDueForSync(before, CRON_BATCH);
      for (const ch of due) await this.sync(ch);
      return due.length;
    } catch (err) {
      this.logger.warn(`Channel poll failed: ${err instanceof Error ? err.message : err}`);
      return 0;
    }
  }

  /** Renews WebSub leases that end within a day. */
  @Cron(CronExpression.EVERY_6_HOURS, { name: 'channel-websub-renew' })
  async renewWebsub(): Promise<number> {
    if (!this.websubCallback('x')) return 0;
    try {
      const before = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const due = await this.channels.listWebsubDue(before, 200);
      for (const ch of due) await this.subscribe(ch).catch(() => undefined);
      return due.length;
    } catch {
      return 0;
    }
  }

  // ─── Read models ────────────────────────────────────────────────────────

  private async views(userId: string): Promise<{ list: DetectedVideoView[]; channels: YoutubeChannel[] }> {
    const [rows, channels] = await Promise.all([this.detected.listByUser(userId), this.channels.listByUser(userId)]);
    const videoIds = rows.map((r) => r.video_id).filter((v): v is string => !!v);
    const [statuses, clips] = await Promise.all([this.detected.videoStatuses(videoIds), this.detected.clipCounts(videoIds)]);
    const byId = new Map(channels.map((c) => [c.id, c]));
    const list = rows.map((r) => {
      const ch = byId.get(r.channel_id);
      return {
        ...r,
        status: deriveStatus(r, r.video_id ? statuses.get(r.video_id) : null),
        clip_count: r.video_id ? clips.get(r.video_id) ?? 0 : 0,
        channel_name: ch?.channel_name ?? null,
        channel_thumbnail_url: ch?.thumbnail_url ?? null,
      };
    });
    return { list, channels };
  }

  async listDetected(userId: string, query: DetectedQuery) {
    const { list } = await this.views(userId);
    const counts: Record<string, number> = { all: list.length };
    for (const s of DETECTED_STATUSES) counts[s] = 0;
    for (const v of list) counts[v.status]++;

    const q = query.q?.trim().toLowerCase();
    let items = list.filter(
      (v) =>
        (!query.status || query.status === 'all' || v.status === query.status) &&
        (!query.channel_id || v.channel_id === query.channel_id) &&
        (!q || (v.title ?? '').toLowerCase().includes(q)),
    );
    const key = (v: DetectedVideoView) => Date.parse(v.published_at ?? v.detected_at) || 0;
    items = items.sort((a, b) => (query.sort === 'oldest' ? key(a) - key(b) : key(b) - key(a)));

    const pageSize = Math.min(Math.max(query.page_size ?? 12, 1), 48);
    const page = Math.max(query.page ?? 1, 1);
    return {
      items: items.slice((page - 1) * pageSize, page * pageSize),
      total: items.length,
      page,
      page_size: pageSize,
      counts,
    };
  }

  /** Video length from the public watch page ("lengthSeconds"). Null when it can't be read. */
  async scrapeDuration(youtubeId: string): Promise<number | null> {
    return (await this.scrapeWatchMeta(youtubeId)).duration_seconds;
  }

  /** Length and best available quality (e.g. "1080p") from the public watch page. */
  async scrapeWatchMeta(youtubeId: string): Promise<{ duration_seconds: number | null; max_quality: string | null }> {
    const none = { duration_seconds: null, max_quality: null };
    try {
      const res = await fetchWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (AutoClipr channel monitor)', Cookie: 'CONSENT=YES+1', 'Accept-Language': 'en' },
      });
      if (!res.ok) return none;
      const html = await res.text();
      const m = html.match(/"lengthSeconds":"(\d+)"/);
      const n = m ? Number(m[1]) : NaN;
      const heights = [...html.matchAll(/"qualityLabel":"(\d{3,4})p/g)].map((q) => Number(q[1]));
      return {
        duration_seconds: Number.isFinite(n) && n > 0 ? n : null,
        max_quality: heights.length ? `${Math.max(...heights)}p` : null,
      };
    } catch {
      return none;
    }
  }

  async getDetected(userId: string, id: string): Promise<DetectedVideoView> {
    const row = await this.detected.findOwned(userId, id);
    if (!row) throw new NotFoundException('Detected video not found');
    // Quality for the Create page, and backfill a missing length so it can be checked against the plan.
    let maxQuality: string | null = null;
    if (row.availability === 'available') {
      const meta = await this.scrapeWatchMeta(row.youtube_video_id);
      maxQuality = meta.max_quality;
      if (row.duration_seconds == null && meta.duration_seconds != null) {
        row.duration_seconds = meta.duration_seconds;
        await this.detected.setDuration(userId, row.youtube_video_id, meta.duration_seconds).catch(() => undefined);
      }
    }
    const [statuses, clips, channel] = await Promise.all([
      this.detected.videoStatuses(row.video_id ? [row.video_id] : []),
      this.detected.clipCounts(row.video_id ? [row.video_id] : []),
      this.channels.findOwned(row.channel_id, userId),
    ]);
    return {
      ...row,
      status: deriveStatus(row, row.video_id ? statuses.get(row.video_id) : null),
      clip_count: row.video_id ? clips.get(row.video_id) ?? 0 : 0,
      channel_name: channel?.channel_name ?? null,
      channel_thumbnail_url: channel?.thumbnail_url ?? null,
      max_quality: maxQuality,
    };
  }

  async overview(userId: string) {
    const { list, channels } = await this.views(userId);
    const lastSynced = channels
      .map((c) => c.last_synced_at)
      .filter((t): t is string => !!t)
      .sort()
      .pop() ?? null;
    return {
      connected_channels: channels.length,
      monitored_channels: channels.filter((c) => c.monitoring_enabled !== false).length,
      detected_videos: list.filter((v) => v.status !== 'unavailable').length,
      clips_generated: list.reduce((n, v) => n + v.clip_count, 0),
      awaiting_generation: list.filter((v) => v.status === 'new').length,
      processing: list.filter((v) => v.status === 'processing').length,
      push_enabled: !!this.websubCallback('x'),
      last_synced_at: lastSynced,
    };
  }

  /** For VideosService: ownership + double-start guard. */
  async assertCanGenerate(userId: string, detectedId: string): Promise<DetectedVideoRow> {
    const view = await this.getDetected(userId, detectedId);
    if (view.status === 'processing') {
      throw new HttpException('Clips are already being generated for this video.', HttpStatus.CONFLICT);
    }
    if (view.status === 'unavailable') {
      throw new HttpException('This video is no longer available on YouTube.', HttpStatus.GONE);
    }
    return view;
  }

  linkGeneration(userId: string, detectedId: string, videoId: string) {
    return this.detected.linkGeneration(userId, detectedId, videoId);
  }

  static isYoutubeChannelId(id: string): boolean {
    return YT_ID.test(id);
  }
}
