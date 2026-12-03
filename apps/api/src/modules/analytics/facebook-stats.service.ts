import { Injectable, Logger } from '@nestjs/common';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { FACEBOOK_GRAPH } from '../platforms/platforms.service';

export type FacebookReelStats = { videoId: string; viewCount: number; likeCount: number; commentCount: number };

/**
 * View, like and comment counts for Reels published to a Facebook Page.
 *
 * Likes and comments need pages_read_engagement. Plays come from the video's
 * insights, which need read_insights; without it views stay 0 and the reason
 * is logged, while likes and comments still update.
 */
@Injectable()
export class FacebookStatsService {
  private readonly logger = new Logger(FacebookStatsService.name);

  async fetchReelStats(pageToken: string, videoIds: string[]): Promise<FacebookReelStats[]> {
    if (!videoIds.length) return [];
    const results = await Promise.all(videoIds.map((id) => this.fetchOne(pageToken, id)));
    return results.filter((r): r is FacebookReelStats => r !== null);
  }

  private async fetchOne(token: string, videoId: string): Promise<FacebookReelStats | null> {
    try {
      const t = encodeURIComponent(token);
      const [objRes, insightsRes] = await Promise.all([
        fetchWithTimeout(`${FACEBOOK_GRAPH}/${videoId}?fields=likes.summary(true).limit(0),comments.summary(true).limit(0)&access_token=${t}`),
        // Reels report plays as blue_reels_play_count; fb_reels_total_plays includes replays.
        fetchWithTimeout(`${FACEBOOK_GRAPH}/${videoId}/video_insights?metric=blue_reels_play_count,fb_reels_total_plays&access_token=${t}`),
      ]);

      if (!objRes.ok) {
        this.logger.warn(`Facebook stats failed for ${videoId} (status ${objRes.status}): ${(await objRes.text()).slice(0, 300)}`);
        return null;
      }
      const obj = (await objRes.json()) as { likes?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } };

      let viewCount = 0;
      if (insightsRes.ok) {
        const ins = (await insightsRes.json()) as { data?: { name?: string; values?: { value?: number }[] }[] };
        const pick = (name: string) => ins.data?.find((d) => d.name === name)?.values?.[0]?.value;
        // Take the larger: blue_reels_play_count can lag at 0 while total plays already counts.
        viewCount = Math.max(pick('blue_reels_play_count') ?? 0, pick('fb_reels_total_plays') ?? 0);
        if (!ins.data?.length) {
          this.logger.warn(`Facebook insights empty for ${videoId}: ${JSON.stringify(ins).slice(0, 300)}`);
        }
      } else {
        this.logger.warn(`Facebook insights failed for ${videoId} (status ${insightsRes.status}): ${(await insightsRes.text()).slice(0, 300)}`);
      }

      return {
        videoId,
        viewCount,
        likeCount: obj.likes?.summary?.total_count ?? 0,
        commentCount: obj.comments?.summary?.total_count ?? 0,
      };
    } catch (err) {
      this.logger.warn(`Failed to fetch Facebook stats for ${videoId}: ${err}`);
      return null;
    }
  }
}
