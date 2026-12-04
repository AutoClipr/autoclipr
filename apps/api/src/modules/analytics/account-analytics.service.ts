import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { PlatformsRepository, type PlatformConnection } from '../platforms/platforms.repository';
import { FACEBOOK_GRAPH } from '../platforms/platforms.service';
import type { PlatformId } from '../platforms/dto/platform.dto';

/** Platforms whose account statistics we can read. */
export const ANALYTICS_PLATFORMS = ['youtube', 'instagram', 'facebook'] as const;
export type AnalyticsPlatform = (typeof ANALYTICS_PLATFORMS)[number];
export const isAnalyticsPlatform = (p: string): p is AnalyticsPlatform =>
  (ANALYTICS_PLATFORMS as readonly string[]).includes(p);

/** Where a number came from: the platform's own account totals, or posts AutoClipr published. */
export type MetricSource = 'account' | 'autoclipr';
/**
 * ok: a real value (0 included). unavailable: the account hides it.
 * permission: the granted scopes don't cover it. unsupported: the platform has no API for it.
 * syncing: no sync has finished yet. reconnect: no data and the connection needs re-authorizing.
 */
export type MetricStatus = 'ok' | 'unavailable' | 'permission' | 'unsupported' | 'syncing' | 'reconnect';
export type Metric = {
  value: number | null;
  available: boolean;
  status: MetricStatus;
  source: MetricSource | null;
  note?: string;
  /** % change over the last 30 days, from stored snapshots; null without enough history. */
  growth?: number | null;
};
export type Health = 'healthy' | 'needs_reconnect' | 'sync_failed' | 'never_synced';

type Snapshot = {
  platform: string;
  account_id: string | null;
  followers: number | null;
  published_videos: number | null;
  lifetime_views: number | null;
  account_posts: number | null;
  autoclipr_published: number | null;
  autoclipr_views: number | null;
  details: { sources?: Record<string, MetricSource>; notes?: Record<string, string>; statuses?: Record<string, MetricStatus>; username?: string; account_type?: string };
  sync_status: string;
  captured_at: string;
};

type Fetched = Omit<Snapshot, 'platform' | 'account_id' | 'captured_at' | 'sync_status'>;

class ReconnectError extends Error {}

/** A snapshot younger than this is served without calling the platform. */
const STALE_MS = 6 * 60 * 60 * 1000;
/** Manual refreshes inside this window reuse the last result (quota protection). */
const MIN_SYNC_GAP_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const UNAVAILABLE = 'Not available through this platform\'s API';

/**
 * Account-level analytics (followers, published videos, views) for connected
 * social accounts. Reuses the stored OAuth tokens; nothing token-related ever
 * leaves the API. Each sync is stored as a snapshot: the newest is the cache,
 * the rest feed the growth charts. A sync failure keeps the last good numbers
 * and is reported as the connection's health.
 */
@Injectable()
export class AccountAnalyticsService {
  private readonly logger = new Logger(AccountAnalyticsService.name);
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly platformsRepo: PlatformsRepository,
    private readonly config: ConfigService,
  ) {}

  private db() {
    return this.supabase.getClient();
  }

  /** Analytics for every connected account; syncs ones never synced or stale. */
  async getAll(userId: string) {
    const rows = (await this.platformsRepo.listByUser(userId)).filter((r) => isAnalyticsPlatform(r.platform));
    const latest = await this.latestSnapshots(userId);
    // A recent failure isn't retried on every page view; Refresh still can.
    const stale = rows.filter((r) => {
      const err = this.lastError(r);
      const failedRecently = err && Date.now() - Date.parse(err.at) < 15 * 60_000;
      return this.canSync(r) && !failedRecently && this.isStale(latest.get(r.platform));
    });
    if (stale.length) {
      await Promise.all(stale.map((r) => this.syncOne(userId, r.platform as AnalyticsPlatform)));
      return this.build(userId);
    }
    return this.build(userId, rows, latest);
  }

  async getOne(userId: string, platform: string) {
    const all = await this.getAll(userId);
    const account = all.accounts.find((a) => a.platform === platform);
    if (!account) throw new NotFoundException(`${platform} is not connected`);
    return account;
  }

  /** Fetch fresh numbers now (one platform, or all when platform is omitted). */
  async sync(userId: string, platform?: string) {
    const rows = (await this.platformsRepo.listByUser(userId)).filter((r) => isAnalyticsPlatform(r.platform));
    const targets = platform ? rows.filter((r) => r.platform === platform) : rows;
    if (platform && !targets.length) throw new NotFoundException(`${platform} is not connected`);
    const latest = await this.latestSnapshots(userId);
    await Promise.all(
      targets
        .filter((r) => this.canSync(r))
        .filter((r) => {
          const last = latest.get(r.platform);
          return !last || Date.now() - Date.parse(last.captured_at) >= MIN_SYNC_GAP_MS || this.lastError(r) !== null;
        })
        .map((r) => this.syncOne(userId, r.platform as AnalyticsPlatform)),
    );
    return this.build(userId);
  }

  /** Daily series per platform for the growth charts (last snapshot of each day). */
  async history(userId: string, range: '7d' | '30d' | '90d' | 'all') {
    const days = { '7d': 7, '30d': 30, '90d': 90, all: null }[range] ?? 30;
    let q = this.db()
      .from('social_account_snapshots')
      .select('platform, followers, published_videos, lifetime_views, autoclipr_published, autoclipr_views, captured_at')
      .eq('user_id', userId)
      .order('captured_at', { ascending: true })
      .limit(5000);
    if (days) q = q.gte('captured_at', new Date(Date.now() - days * 86_400_000).toISOString());
    const { data, error } = await q;
    if (error) throw new Error(error.message);

    const byPlatform: Record<string, Map<string, Record<string, unknown>>> = {};
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const p = String(row.platform);
      const day = String(row.captured_at).slice(0, 10);
      (byPlatform[p] ??= new Map()).set(day, row); // ascending order: the day's last wins
    }
    const series = Object.fromEntries(
      Object.entries(byPlatform).map(([p, days]) => [
        p,
        [...days.entries()].map(([date, r]) => ({
          date,
          followers: (r.followers as number | null) ?? null,
          views: ((r.lifetime_views ?? r.autoclipr_views) as number | null) ?? null,
          published: ((r.published_videos ?? r.autoclipr_published) as number | null) ?? null,
        })),
      ]),
    );
    // A trend needs at least two days of data.
    const available = Object.values(series).some((s) => s.length >= 2);
    return { range, available, series };
  }

  /** Periodic background sync so numbers stay fresh without a page visit. */
  @Cron(CronExpression.EVERY_6_HOURS, { name: 'social-account-analytics-sync' })
  async syncAllAccounts() {
    const { data, error } = await this.db()
      .from('platform_connections')
      .select('user_id, platform, auth_status, access_token')
      .in('platform', ANALYTICS_PLATFORMS as unknown as string[])
      .eq('auth_status', 'authorized')
      .not('access_token', 'is', null)
      .limit(5000);
    if (error) {
      if (!/does not exist|PGRST205/.test(error.message)) this.logger.warn(`Account analytics cron: ${error.message}`);
      return;
    }
    let synced = 0;
    for (const row of (data ?? []) as { user_id: string; platform: AnalyticsPlatform }[]) {
      try {
        const latest = await this.latestSnapshots(row.user_id);
        // Another instance (or a page visit) refreshed it recently.
        const last = latest.get(row.platform);
        if (last && Date.now() - Date.parse(last.captured_at) < STALE_MS - 30 * 60_000) continue;
        await this.syncOne(row.user_id, row.platform);
        synced++;
      } catch (err) {
        this.logger.warn(`Account analytics cron failed for ${row.platform}: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (synced) this.logger.log(`Account analytics cron synced ${synced} account(s)`);
  }

  // ── internals ──────────────────────────────────────────────

  private canSync(row: { auth_status: string; has_tokens: boolean }) {
    return row.auth_status === 'authorized' && row.has_tokens;
  }

  private isStale(s?: Snapshot) {
    return !s || Date.now() - Date.parse(s.captured_at) > STALE_MS;
  }

  private lastError(row: { metadata?: Record<string, unknown> }): { kind: string; message: string; at: string } | null {
    const e = row.metadata?.analytics_error as { kind?: string; message?: string; at?: string } | undefined;
    return e?.kind ? { kind: e.kind, message: e.message ?? '', at: e.at ?? '' } : null;
  }

  private async latestSnapshots(userId: string): Promise<Map<string, Snapshot>> {
    const { data, error } = await this.db()
      .from('social_account_snapshots')
      .select('*')
      .eq('user_id', userId)
      .order('captured_at', { ascending: false })
      .limit(60);
    if (error) {
      if (/does not exist|PGRST205|42P01/.test(error.message + (error as { code?: string }).code)) return new Map();
      throw new Error(error.message);
    }
    const map = new Map<string, Snapshot>();
    for (const s of (data ?? []) as Snapshot[]) if (!map.has(s.platform)) map.set(s.platform, s);
    return map;
  }

  /** Oldest snapshot per platform within the last 30 days: the base for growth %. */
  private async baselineSnapshots(userId: string): Promise<Map<string, Snapshot>> {
    const { data, error } = await this.db()
      .from('social_account_snapshots')
      .select('*')
      .eq('user_id', userId)
      .gte('captured_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
      .order('captured_at', { ascending: true })
      .limit(500);
    const map = new Map<string, Snapshot>();
    if (error) return map; // growth is optional
    for (const s of (data ?? []) as Snapshot[]) if (!map.has(s.platform)) map.set(s.platform, s);
    return map;
  }

  /** One sync per user+platform at a time; concurrent callers share it. */
  private syncOne(userId: string, platform: AnalyticsPlatform): Promise<void> {
    const key = `${userId}:${platform}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.doSync(userId, platform).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async doSync(userId: string, platform: AnalyticsPlatform) {
    const conn = await this.platformsRepo.getByPlatform(userId, platform);
    if (!conn?.access_token) return;
    try {
      const own = await this.autocliprTotals(userId, platform);
      const fetched =
        platform === 'youtube'
          ? await this.fetchYoutube(userId, conn, own)
          : platform === 'instagram'
            ? await this.fetchInstagram(conn, own)
            : await this.fetchFacebook(conn, own);
      const missing = [fetched.followers, fetched.published_videos, fetched.lifetime_views].some((v) => v === null);
      const { error } = await this.db().from('social_account_snapshots').insert({
        user_id: userId,
        platform,
        account_id: conn.account_id,
        ...fetched,
        sync_status: missing ? 'partial' : 'ok',
      });
      if (error) throw new Error(error.message);
      await this.platformsRepo.mergeMetadata(userId, platform, conn.metadata ?? {}, {
        analytics_error: null,
        analytics_synced_at: new Date().toISOString(),
      });
    } catch (err) {
      const kind = err instanceof ReconnectError ? 'reconnect' : 'error';
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Account analytics sync failed (${platform}, ${kind}): ${message.slice(0, 300)}`);
      await this.platformsRepo
        .mergeMetadata(userId, platform, conn.metadata ?? {}, {
          analytics_error: { kind, message: message.slice(0, 300), at: new Date().toISOString() },
        })
        .catch(() => undefined);
    }
  }

  /** Posts AutoClipr published to this platform, and their views (clip publishing + scheduler). */
  private async autocliprTotals(userId: string, platform: AnalyticsPlatform) {
    const [pubs, sched] = await Promise.all([
      this.db().from('clip_publications').select('view_count').eq('user_id', userId).eq('platform', platform).eq('status', 'posted').limit(10000),
      this.db().from('scheduled_post_targets').select('view_count').eq('user_id', userId).eq('platform', platform).eq('status', 'published').limit(10000),
    ]);
    if (pubs.error) throw new Error(pubs.error.message);
    const rows = [...(pubs.data ?? []), ...(sched.error ? [] : sched.data ?? [])] as { view_count: number | null }[];
    return { count: rows.length, views: rows.reduce((n, r) => n + Number(r.view_count ?? 0), 0) };
  }

  private async fetchYoutube(userId: string, conn: PlatformConnection, own: { count: number; views: number }): Promise<Fetched> {
    const call = (token: string) =>
      fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: FETCH_TIMEOUT_MS,
      });
    const expired = conn.token_expires_at ? Date.parse(conn.token_expires_at) < Date.now() + 60_000 : false;
    let token = conn.access_token!;
    if (expired && conn.refresh_token) token = await this.refreshGoogle(userId, conn.refresh_token);
    let res = await call(token);
    if (res.status === 401 && conn.refresh_token) {
      token = await this.refreshGoogle(userId, conn.refresh_token);
      res = await call(token);
    }
    if (res.status === 401 || res.status === 403) throw new ReconnectError(`YouTube refused (${res.status}): ${(await res.text()).slice(0, 200)}`);
    if (!res.ok) throw new Error(`YouTube channels failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as {
      items?: { snippet?: { customUrl?: string }; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; viewCount?: string; videoCount?: string } }[];
    };
    const ch = body.items?.[0];
    if (!ch) throw new ReconnectError('No YouTube channel on this account');
    const st = ch.statistics ?? {};
    const notes: Record<string, string> = {
      published_videos: "All public videos on the channel. YouTube's API doesn't count Shorts separately.",
    };
    const statuses: Record<string, MetricStatus> = {};
    if (st.hiddenSubscriberCount) {
      notes.followers = 'This channel hides its subscriber count.';
      statuses.followers = 'unavailable';
    }
    return {
      followers: st.hiddenSubscriberCount || st.subscriberCount == null ? null : Number(st.subscriberCount),
      published_videos: st.videoCount == null ? null : Number(st.videoCount),
      lifetime_views: st.viewCount == null ? null : Number(st.viewCount),
      account_posts: null,
      autoclipr_published: own.count,
      autoclipr_views: own.views,
      details: {
        sources: { followers: 'account', published_videos: 'account', lifetime_views: 'account' },
        notes,
        statuses,
        username: ch.snippet?.customUrl ?? undefined,
        account_type: 'Channel',
      },
    };
  }

  private async fetchInstagram(conn: PlatformConnection, own: { count: number; views: number }): Promise<Fetched> {
    const res = await fetchWithTimeout(
      `https://graph.instagram.com/v21.0/me?fields=username,account_type,followers_count,media_count&access_token=${encodeURIComponent(conn.access_token!)}`,
      { timeoutMs: FETCH_TIMEOUT_MS },
    );
    if (!res.ok) await this.metaFailure('Instagram', res);
    const me = (await res.json()) as { username?: string; account_type?: string; followers_count?: number; media_count?: number };
    const notes: Record<string, string> = {
      published_videos: 'Reels published through AutoClipr.',
      lifetime_views: "Instagram doesn't expose lifetime account views. This is the total for Reels published through AutoClipr.",
    };
    const statuses: Record<string, MetricStatus> = {};
    if (me.followers_count == null) {
      notes.followers = 'Instagram returns follower counts only for Business and Creator accounts with the basic permission.';
      statuses.followers = 'permission';
    }
    return {
      followers: me.followers_count ?? null,
      published_videos: own.count,
      lifetime_views: own.views,
      account_posts: me.media_count ?? null,
      autoclipr_published: own.count,
      autoclipr_views: own.views,
      details: {
        sources: { followers: 'account', published_videos: 'autoclipr', lifetime_views: 'autoclipr' },
        notes,
        statuses,
        username: me.username ? `@${me.username}` : undefined,
        account_type: me.account_type ? titleCase(me.account_type) : undefined,
      },
    };
  }

  private async fetchFacebook(conn: PlatformConnection, own: { count: number; views: number }): Promise<Fetched> {
    if (!conn.account_id) throw new ReconnectError('No Facebook Page id stored');
    const res = await fetchWithTimeout(
      `${FACEBOOK_GRAPH}/${conn.account_id}?fields=name,followers_count,fan_count,category&access_token=${encodeURIComponent(conn.access_token!)}`,
      { timeoutMs: FETCH_TIMEOUT_MS },
    );
    if (!res.ok) await this.metaFailure('Facebook', res);
    const page = (await res.json()) as { followers_count?: number; fan_count?: number; category?: string };
    const followers = page.followers_count ?? page.fan_count ?? null;
    const notes: Record<string, string> = {
      published_videos: 'Reels published through AutoClipr.',
      lifetime_views: "Facebook doesn't expose lifetime Page Reel views. This is the total for Reels published through AutoClipr.",
    };
    const statuses: Record<string, MetricStatus> = {};
    if (followers === null) {
      notes.followers = 'Facebook did not return a follower count for this Page. Reconnecting with Page permissions may fix it.';
      statuses.followers = 'permission';
    }
    return {
      followers,
      published_videos: own.count,
      lifetime_views: own.views,
      account_posts: null,
      autoclipr_published: own.count,
      autoclipr_views: own.views,
      details: {
        sources: { followers: 'account', published_videos: 'autoclipr', lifetime_views: 'autoclipr' },
        notes,
        statuses,
        account_type: page.category ? `Page · ${page.category}` : 'Page',
      },
    };
  }

  /** Meta reports expired/revoked tokens as OAuthException (code 190) or a 401/403. */
  private async metaFailure(name: string, res: Response): Promise<never> {
    const text = (await res.text()).slice(0, 300);
    if (res.status === 401 || res.status === 403 || /"code":\s*190|OAuthException/.test(text)) {
      throw new ReconnectError(`${name} token rejected (${res.status}): ${text}`);
    }
    throw new Error(`${name} account request failed (${res.status}): ${text}`);
  }

  private async refreshGoogle(userId: string, refreshToken: string): Promise<string> {
    const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.get<string>('googleClientId') ?? '',
        client_secret: this.config.get<string>('googleClientSecret') ?? '',
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if (!res.ok) throw new ReconnectError(`Google token refresh failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new ReconnectError('Google token refresh returned no token');
    const expiresAt = data.expires_in != null ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null;
    await this.platformsRepo.updateAccessToken(userId, 'youtube', data.access_token, expiresAt);
    return data.access_token;
  }

  private async build(
    userId: string,
    rowsIn?: Awaited<ReturnType<PlatformsRepository['listByUser']>>,
    latestIn?: Map<string, Snapshot>,
  ) {
    const rows = rowsIn ?? (await this.platformsRepo.listByUser(userId)).filter((r) => isAnalyticsPlatform(r.platform));
    const latest = latestIn ?? (await this.latestSnapshots(userId));
    const baseline = await this.baselineSnapshots(userId);

    const accounts = rows.map((row) => {
      const s = latest.get(row.platform);
      const err = this.lastError(row);
      const health: Health = !this.canSync(row) || err?.kind === 'reconnect'
        ? 'needs_reconnect'
        : err
          ? 'sync_failed'
          : s
            ? 'healthy'
            : 'never_synced';
      const metric = (key: 'followers' | 'published_videos' | 'lifetime_views'): Metric => {
        const value = s ? s[key] : null;
        const source = s?.details?.sources?.[key] ?? null;
        const available = value !== null && value !== undefined;
        const status: MetricStatus = available
          ? 'ok'
          : !s
            ? health === 'needs_reconnect' ? 'reconnect' : 'syncing'
            : s.details?.statuses?.[key] ?? 'unsupported';
        const note = s?.details?.notes?.[key] ?? (s && !available ? UNAVAILABLE : undefined);
        const num = available ? Number(value) : null;
        const base = baseline.get(row.platform);
        const baseVal = base ? base[key] : null;
        const growth =
          num !== null && base && baseVal != null && Number(baseVal) > 0 && (base.details?.sources?.[key] ?? null) === source &&
          Date.parse(s!.captured_at) - Date.parse(base.captured_at) >= 86_400_000
            ? Math.round(((num - Number(baseVal)) / Number(baseVal)) * 1000) / 10
            : null;
        return { value: num, available, status, source, note, growth };
      };
      const published = metric('published_videos');
      const views = metric('lifetime_views');
      const average: Metric =
        published.available && views.available && published.value! > 0 && published.source === views.source
          ? { value: Math.round(views.value! / published.value!), available: true, status: 'ok', source: views.source }
          : {
              value: null,
              available: false,
              status: !s ? (health === 'needs_reconnect' ? 'reconnect' : 'syncing') : published.available && published.value === 0 ? 'ok' : 'unsupported',
              source: null,
              note: s ? (published.available && published.value === 0 ? 'Nothing published yet.' : UNAVAILABLE) : undefined,
            };
      return {
        platform: row.platform as PlatformId,
        accountId: row.account_id,
        accountName: row.account_name,
        username: s?.details?.username ?? null,
        accountType: s?.details?.account_type ?? null,
        connectionStatus: this.canSync(row) ? 'connected' : 'reconnect',
        health,
        healthMessage: err?.message ? friendlyError(err.kind) : null,
        analytics: {
          followers: metric('followers'),
          publishedVideos: published,
          lifetimeViews: views,
          averageViews: average,
          accountPosts: s?.account_posts != null ? Number(s.account_posts) : null,
          publishedViaAutoclipr: s?.autoclipr_published != null ? Number(s.autoclipr_published) : null,
        },
        lastSyncedAt: s?.captured_at ?? null,
        lastErrorAt: err?.at ?? null,
      };
    });

    // One connection per platform per user, but dedupe by account anyway.
    const seen = new Set<string>();
    const unique = accounts.filter((a) => {
      const k = `${a.platform}:${a.accountId ?? a.platform}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const sum = (pick: (a: (typeof accounts)[number]) => Metric) => {
      const avail = unique.map(pick).filter((m) => m.available);
      return { value: avail.length ? avail.reduce((n, m) => n + m.value!, 0) : null, accounts: avail.length };
    };

    return {
      summary: {
        totalFollowers: sum((a) => a.analytics.followers),
        totalPublished: sum((a) => a.analytics.publishedVideos),
        lifetimeViews: sum((a) => a.analytics.lifetimeViews),
        connectedPlatforms: unique.filter((a) => a.connectionStatus === 'connected').length,
        totalAccounts: unique.length,
        healthy: unique.filter((a) => a.health === 'healthy').length,
        needsAttention: unique.filter((a) => a.health === 'needs_reconnect' || a.health === 'sync_failed').length,
        lastSyncedAt: unique.map((a) => a.lastSyncedAt).filter((d): d is string => !!d).sort().pop() ?? null,
      },
      accounts,
    };
  }
}

function titleCase(s: string) {
  return s.toLowerCase().replace(/(^|_)(\w)/g, (_m, sep: string, c: string) => (sep ? ' ' : '') + c.toUpperCase());
}

function friendlyError(kind: string) {
  return kind === 'reconnect'
    ? 'Access was revoked or expired. Reconnect to resume syncing.'
    : 'The last sync failed. Showing the most recent numbers we have.';
}
