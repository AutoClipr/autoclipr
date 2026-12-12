import { Injectable } from '@nestjs/common';
import { PublicationsRepository, type PostedPublicationRow } from '../clips/publications.repository';
import { PlatformsRepository } from '../platforms/platforms.repository';
import { StorageService } from '../storage/storage.service';
import { YoutubeStatsService } from './youtube-stats.service';
import { InstagramStatsService, type InstagramAccountMedia } from './instagram-stats.service';
import { FacebookStatsService } from './facebook-stats.service';

const PLATFORM_LABELS: Record<string, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  facebook: 'Facebook',
  tiktok: 'TikTok',
};

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly publicationsRepo: PublicationsRepository,
    private readonly platformsRepo: PlatformsRepository,
    private readonly youtubeStats: YoutubeStatsService,
    private readonly instagramStats: InstagramStatsService,
    private readonly facebookStats: FacebookStatsService,
    private readonly storage: StorageService,
  ) {}

  async getOverview(userId: string, refresh = false) {
    if (refresh) {
      await this.refreshMetrics(userId);
    }

    const [platforms, publications, counts] = await Promise.all([
      this.platformsRepo.listByUser(userId),
      this.listAllPosted(userId, 100),
      this.countAll(userId),
    ]);

    const enrichedPublications: Array<Awaited<ReturnType<AnalyticsService['enrichPublication']>>> = await Promise.all(
      publications.map((pub) => this.enrichPublication(pub)),
    );

    // Instagram's own recent posts, so its row isn't empty when nothing was
    // published through AutoClipr. Posts AutoClipr published are not counted twice.
    const known = new Set(enrichedPublications.filter((p) => p.platform === 'instagram').map((p) => p.platform_post_id));
    for (const m of await this.instagramAccountMedia(userId, refresh)) {
      if (known.has(m.mediaId)) continue;
      enrichedPublications.push({
        id: `ig_${m.mediaId}`,
        clip_id: null,
        source: 'instagram',
        clip_title: m.caption.split('\n')[0].slice(0, 120) || 'Instagram post',
        platform: 'instagram',
        platform_label: PLATFORM_LABELS.instagram,
        platform_post_id: m.mediaId,
        platform_post_url: m.permalink,
        posted_at: m.timestamp,
        view_count: m.viewCount,
        like_count: m.likeCount,
        comment_count: m.commentCount,
        metrics_updated_at: new Date().toISOString(),
        metrics_supported: true,
        thumbnail_url: m.thumbnailUrl,
        preview_url: null,
      });
    }
    enrichedPublications.sort((a, b) => (Date.parse(b.posted_at ?? '') || 0) - (Date.parse(a.posted_at ?? '') || 0));

    const byPlatform: Record<
      string,
      { posted_count: number; total_views: number; total_likes: number }
    > = {};

    let totalViews = 0;
    let totalLikes = 0;

    for (const pub of enrichedPublications) {
      const key = pub.platform;
      if (!byPlatform[key]) {
        byPlatform[key] = { posted_count: 0, total_views: 0, total_likes: 0 };
      }
      byPlatform[key].posted_count += 1;
      byPlatform[key].total_views += pub.view_count ?? 0;
      byPlatform[key].total_likes += pub.like_count ?? 0;
      totalViews += pub.view_count ?? 0;
      totalLikes += pub.like_count ?? 0;
    }

    return {
      summary: {
        posted_count: counts.posted,
        failed_count: counts.failed,
        pending_count: counts.pending,
        total_views: totalViews,
        total_likes: totalLikes,
        connected_platforms_count: platforms.length,
      },
      connected_platforms: platforms.map((p) => ({
        platform: p.platform,
        platform_label: PLATFORM_LABELS[p.platform] ?? p.platform,
        account_name: p.account_name,
        auth_status: p.auth_status,
        can_post: p.auth_status === 'authorized' && p.has_tokens,
        metrics_supported: p.platform === 'youtube' || p.platform === 'instagram' || p.platform === 'facebook',
      })),
      by_platform: byPlatform,
      publications: enrichedPublications,
    };
  }

  /** Cached per user for 15 minutes (one insights call per post); refresh bypasses it. */
  private readonly igMediaCache = new Map<string, { at: number; items: InstagramAccountMedia[] }>();

  private async instagramAccountMedia(userId: string, refresh: boolean): Promise<InstagramAccountMedia[]> {
    const cached = this.igMediaCache.get(userId);
    if (!refresh && cached && Date.now() - cached.at < 15 * 60_000) return cached.items;
    try {
      const conn = await this.platformsRepo.getByPlatform(userId, 'instagram');
      if (!conn?.access_token || conn.auth_status !== 'authorized') return [];
      const items = await this.instagramStats.fetchAccountMedia(conn.access_token);
      this.igMediaCache.set(userId, { at: Date.now(), items });
      return items;
    } catch {
      return cached?.items ?? [];
    }
  }

  /**
   * Clip-section posts and Content Scheduler posts together, newest first.
   * A post that appears in both (same platform post id) is counted once.
   */
  private async listAllPosted(userId: string, limit: number): Promise<PostedPublicationRow[]> {
    const [direct, scheduled] = await Promise.all([
      this.publicationsRepo.listPostedByUser(userId, limit),
      this.publicationsRepo.listScheduledPostedByUser(userId, limit),
    ]);
    const seen = new Set(direct.map((p) => `${p.platform}:${p.platform_post_id}`).filter((k) => !k.endsWith(':null')));
    const merged = [
      ...direct.map((p) => ({ ...p, source: 'clip' as const })),
      ...scheduled.filter((p) => !p.platform_post_id || !seen.has(`${p.platform}:${p.platform_post_id}`)),
    ];
    return merged
      .sort((a, b) => Date.parse(b.posted_at ?? '') - Date.parse(a.posted_at ?? '') || 0)
      .slice(0, limit);
  }

  private async countAll(userId: string) {
    const [a, b] = await Promise.all([
      this.publicationsRepo.countByUser(userId),
      this.publicationsRepo.countScheduledByUser(userId),
    ]);
    return { posted: a.posted + b.posted, failed: a.failed + b.failed, pending: a.pending + b.pending };
  }

  async refreshMetrics(userId: string) {
    const publications = await this.listAllPosted(userId, 200);

    const [youtubeRefreshed, instagramRefreshed, facebookRefreshed] = await Promise.all([
      this.refreshYoutubeMetrics(userId, publications),
      this.refreshInstagramMetrics(userId, publications),
      this.refreshFacebookMetrics(userId, publications),
    ]);

    return { refreshed: youtubeRefreshed + instagramRefreshed + facebookRefreshed };
  }

  private async refreshYoutubeMetrics(
    userId: string,
    publications: PostedPublicationRow[],
  ): Promise<number> {
    const youtubeConn = await this.platformsRepo.getByPlatform(userId, 'youtube');
    if (!youtubeConn?.access_token) return 0;

    const youtubePosts = publications.filter(
      (p) => p.platform === 'youtube' && p.platform_post_id,
    );
    if (!youtubePosts.length) return 0;

    const videoIds = youtubePosts.map((p) => p.platform_post_id!).filter(Boolean);

    const stats = await this.youtubeStats.fetchVideoStats(
      youtubeConn.access_token,
      videoIds,
      youtubeConn.refresh_token,
      async (tokens) => {
        await this.platformsRepo.saveOAuthTokens(userId, 'youtube', {
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          token_expires_at: tokens.expires_at,
        });
      },
    );

    const statsMap = new Map(stats.map((s) => [s.videoId, s]));

    // Each row's update is independent, so write them together instead of
    // one round trip per post — this loop is why refreshing a busy account
    // crawled.
    const updates = youtubePosts
      .map((pub) => ({ pub, stat: statsMap.get(pub.platform_post_id!) }))
      .filter((entry) => entry.stat);

    await Promise.all(
      updates.map(({ pub, stat }) =>
        this.publicationsRepo.updateMetrics(
          pub.id,
          {
            view_count: stat!.viewCount,
            like_count: stat!.likeCount,
            comment_count: stat!.commentCount,
          },
          pub.source === 'scheduler' ? 'scheduler' : 'clip',
        ),
      ),
    );

    return updates.length;
  }

  private async refreshInstagramMetrics(
    userId: string,
    publications: PostedPublicationRow[],
  ): Promise<number> {
    const igConn = await this.platformsRepo.getByPlatform(userId, 'instagram');
    if (!igConn?.access_token) return 0;

    const igPosts = publications.filter(
      (p) => p.platform === 'instagram' && p.platform_post_id,
    );
    if (!igPosts.length) return 0;

    const mediaIds = igPosts.map((p) => p.platform_post_id!).filter(Boolean);
    const stats = await this.instagramStats.fetchMediaStats(igConn.access_token, mediaIds);
    const statsMap = new Map(stats.map((s) => [s.mediaId, s]));

    const updates = igPosts
      .map((pub) => ({ pub, stat: statsMap.get(pub.platform_post_id!) }))
      .filter((entry) => entry.stat);

    await Promise.all(
      updates.map(({ pub, stat }) =>
        this.publicationsRepo.updateMetrics(
          pub.id,
          {
            view_count: stat!.viewCount,
            like_count: stat!.likeCount,
            comment_count: stat!.commentCount,
          },
          pub.source === 'scheduler' ? 'scheduler' : 'clip',
        ),
      ),
    );

    return updates.length;
  }

  private async refreshFacebookMetrics(userId: string, publications: PostedPublicationRow[]): Promise<number> {
    const fbConn = await this.platformsRepo.getByPlatform(userId, 'facebook');
    if (!fbConn?.access_token) return 0;
    const fbPosts = publications.filter((p) => p.platform === 'facebook' && p.platform_post_id);
    if (!fbPosts.length) return 0;

    const stats = await this.facebookStats.fetchReelStats(fbConn.access_token, fbPosts.map((p) => p.platform_post_id!));
    const statsMap = new Map(stats.map((s) => [s.videoId, s]));
    const updates = fbPosts.map((pub) => ({ pub, stat: statsMap.get(pub.platform_post_id!) })).filter((e) => e.stat);
    await Promise.all(
      updates.map(({ pub, stat }) =>
        this.publicationsRepo.updateMetrics(
          pub.id,
          { view_count: stat!.viewCount, like_count: stat!.likeCount, comment_count: stat!.commentCount },
          pub.source === 'scheduler' ? 'scheduler' : 'clip',
        ),
      ),
    );
    return updates.length;
  }

  private async enrichPublication(pub: PostedPublicationRow) {
    const bucket = this.storage.clipsBucket();
    let thumbnail_url: string | null = null;
    let preview_url: string | null = null;
    try {
      // Stored thumbnail URLs point at the private bucket, so always sign a
      // fresh link: the stored thumbnail's object, else <media>_thumb.jpg.
      const candidates: string[] = [];
      const fromUrl = this.storage.parseObjectPathFromUrl(pub.clip_thumbnail_url ?? null, bucket);
      if (fromUrl) candidates.push(/\.mp4$/i.test(fromUrl) ? this.storage.clipThumbPath(fromUrl) : fromUrl);
      if (pub.clip_storage_path) candidates.push(this.storage.clipThumbPath(pub.clip_storage_path));
      for (const c of candidates) {
        if (await this.storage.objectExists(bucket, c)) {
          thumbnail_url = await this.storage.createSignedDownloadUrl(bucket, c);
          if (thumbnail_url) break;
        }
      }
      // A non-storage (external) thumbnail URL can be used as is.
      if (!thumbnail_url && !fromUrl && pub.clip_thumbnail_url && /^https?:\/\//.test(pub.clip_thumbnail_url)) {
        thumbnail_url = pub.clip_thumbnail_url;
      }
      // YouTube serves a public thumbnail for every video.
      if (!thumbnail_url && pub.platform === 'youtube' && pub.platform_post_id && /^[\w-]{6,20}$/.test(pub.platform_post_id)) {
        thumbnail_url = `https://i.ytimg.com/vi/${pub.platform_post_id}/hqdefault.jpg`;
      }
      // Uploaded scheduler media has no thumbnail: let the UI show a frame.
      if (!thumbnail_url && pub.source === 'scheduler' && pub.clip_storage_path) {
        preview_url = await this.storage.createSignedDownloadUrl(bucket, pub.clip_storage_path);
      }
    } catch {
      thumbnail_url = null;
    }

    return {
      id: pub.id,
      clip_id: pub.clip_id || null,
      source: (pub.source ?? 'clip') as 'clip' | 'scheduler' | 'instagram',
      clip_title: pub.clip_title,
      platform: pub.platform,
      platform_label: PLATFORM_LABELS[pub.platform] ?? pub.platform,
      platform_post_id: pub.platform_post_id,
      platform_post_url: pub.platform_post_url,
      posted_at: pub.posted_at,
      view_count: Number(pub.view_count ?? 0),
      like_count: Number(pub.like_count ?? 0),
      comment_count: Number(pub.comment_count ?? 0),
      metrics_updated_at: pub.metrics_updated_at,
      metrics_supported: pub.platform === 'youtube' || pub.platform === 'instagram' || pub.platform === 'facebook',
      thumbnail_url,
      preview_url,
    };
  }
}
