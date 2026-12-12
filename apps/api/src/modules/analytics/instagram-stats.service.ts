import { Injectable, Logger } from '@nestjs/common';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';

export type InstagramMediaStats = {
  mediaId: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
};

export type InstagramAccountMedia = {
  mediaId: string;
  caption: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  timestamp: string | null;
  isReel: boolean;
  viewCount: number;
  likeCount: number;
  commentCount: number;
};

@Injectable()
export class InstagramStatsService {
  private readonly logger = new Logger(InstagramStatsService.name);

  /** Fetch view/like/comment counts for published Reels via the Instagram Graph API. */
  async fetchMediaStats(
    accessToken: string,
    mediaIds: string[],
  ): Promise<InstagramMediaStats[]> {
    if (!mediaIds.length) return [];

    const results = await Promise.all(
      mediaIds.map((id) => this.fetchOne(accessToken, id)),
    );

    return results.filter((r): r is InstagramMediaStats => r !== null);
  }

  /**
   * The account's own recent media (any post, not only ones AutoClipr published),
   * with views from insights. Needs instagram_business_basic + manage_insights.
   */
  async fetchAccountMedia(accessToken: string, limit = 25): Promise<InstagramAccountMedia[]> {
    const fields = 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count';
    const res = await fetchWithTimeout(
      `https://graph.instagram.com/v21.0/me/media?fields=${fields}&limit=${limit}&access_token=${encodeURIComponent(accessToken)}`,
    );
    if (!res.ok) {
      this.logger.warn(`Instagram media list failed (status ${res.status}): ${(await res.text()).slice(0, 300)}`);
      return [];
    }
    const body = (await res.json()) as {
      data?: Array<{
        id: string; caption?: string; media_type?: string; media_product_type?: string; permalink?: string;
        thumbnail_url?: string; media_url?: string; timestamp?: string; like_count?: number; comments_count?: number;
      }>;
    };
    const items = body.data ?? [];
    const views = await Promise.all(items.map((m) => this.fetchViews(accessToken, m.id)));
    return items.map((m, i) => ({
      mediaId: m.id,
      caption: m.caption ?? '',
      permalink: m.permalink ?? null,
      thumbnailUrl: m.thumbnail_url ?? (m.media_type === 'IMAGE' ? m.media_url ?? null : null),
      timestamp: m.timestamp ?? null,
      isReel: m.media_product_type === 'REELS',
      viewCount: views[i],
      likeCount: m.like_count ?? 0,
      commentCount: m.comments_count ?? 0,
    }));
  }

  private async fetchViews(accessToken: string, mediaId: string): Promise<number> {
    try {
      const res = await fetchWithTimeout(
        `https://graph.instagram.com/v21.0/${mediaId}/insights?metric=views&access_token=${encodeURIComponent(accessToken)}`,
      );
      if (!res.ok) return 0;
      const body = (await res.json()) as { data?: Array<{ values?: Array<{ value?: number }> }> };
      return body.data?.[0]?.values?.[0]?.value ?? 0;
    } catch {
      return 0;
    }
  }

  private async fetchOne(
    accessToken: string,
    mediaId: string,
  ): Promise<InstagramMediaStats | null> {
    try {
      // like_count / comments_count come from the media object itself (instagram_business_basic).
      // views (play count) requires instagram_business_manage_insights.
      // Meta deprecated the "plays" metric in favor of "views" — request both so this
      // keeps working regardless of which the account's API version returns.
      const [mediaRes, insightsRes] = await Promise.all([
        fetchWithTimeout(
          `https://graph.instagram.com/v21.0/${mediaId}?fields=like_count,comments_count&access_token=${accessToken}`,
        ),
        fetchWithTimeout(
          `https://graph.instagram.com/v21.0/${mediaId}/insights?metric=views&access_token=${accessToken}`,
        ),
      ]);

      const media = mediaRes.ok
        ? ((await mediaRes.json()) as { like_count?: number; comments_count?: number })
        : {};

      let viewCount = 0;
      if (insightsRes.ok) {
        const insights = (await insightsRes.json()) as {
          data?: Array<{ name?: string; values?: Array<{ value?: number }> }>;
        };
        viewCount = insights.data?.[0]?.values?.[0]?.value ?? 0;
      } else {
        const errBody = await insightsRes.text();
        this.logger.warn(
          `Instagram insights call failed for media ${mediaId} (status ${insightsRes.status}): ${errBody.slice(0, 300)}`,
        );
      }

      return {
        mediaId,
        viewCount,
        likeCount: media.like_count ?? 0,
        commentCount: media.comments_count ?? 0,
      };
    } catch (err) {
      this.logger.warn(`Failed to fetch Instagram stats for media ${mediaId}: ${err}`);
      return null;
    }
  }
}
