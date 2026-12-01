import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

export interface Clip {
  id: string;
  user_id: string;
  video_id: string;
  title: string;
  start_time_ms: number;
  end_time_ms: number;
  storage_path: string | null;
  thumbnail_url: string | null;
  subtitle_url: string | null;
  status: string;
  ai_score: number | null;
  viral_score: number | null;
  duration_seconds: number | null;
  caption_style: string | null;
  caption_language: string | null;
  platform_targets: string[] | null;
  export_quality: string | null;
  viral_metrics: Record<string, unknown> | null;
  aspect_ratio: string;
  created_at: Date;
  updated_at: Date;
}

const CLIP_COLUMNS =
  'id, user_id, video_id, title, start_time_ms, end_time_ms, storage_path, thumbnail_url, subtitle_url, status, ai_score, viral_score, duration_seconds, caption_style, caption_language, platform_targets, export_quality, viral_metrics, aspect_ratio, created_at, updated_at';

export const CLIP_STATUS_FILTERS = ['ready', 'processing', 'failed', 'published', 'scheduled', 'drafts'] as const;
export type ClipStatusFilter = (typeof CLIP_STATUS_FILTERS)[number];
export const CLIP_SORTS = ['newest', 'oldest', 'score_desc', 'score_asc', 'duration_asc', 'duration_desc'] as const;
export type ClipSort = (typeof CLIP_SORTS)[number];
export type ClipListOptions = { q?: string; status?: ClipStatusFilter; sort?: ClipSort };
export type ClipStats = {
  total: number;
  ready: number;
  processing: number;
  failed: number;
  published: number;
  scheduled: number;
  drafts: number;
};

const SORT_COLUMNS: Record<ClipSort, [string, boolean]> = {
  newest: ['created_at', false],
  oldest: ['created_at', true],
  score_desc: ['viral_score', false],
  score_asc: ['viral_score', true],
  duration_asc: ['duration_seconds', true],
  duration_desc: ['duration_seconds', false],
};

@Injectable()
export class ClipsRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  async listByUser(userId: string, limit: number, offset: number, videoId?: string, opts?: ClipListOptions) {
    let q = this.supabase
      .getClient()
      .from('clips')
      .select(CLIP_COLUMNS, { count: 'exact' })
      .eq('user_id', userId);
    if (videoId) q = q.eq('video_id', videoId);

    const status = opts?.status;
    if (status === 'ready') q = q.eq('status', 'completed');
    else if (status === 'processing') q = q.not('status', 'in', '(completed,failed)');
    else if (status === 'failed') q = q.eq('status', 'failed');
    else if (status === 'published' || status === 'scheduled' || status === 'drafts') {
      const ids = await this.clipIdsWithState(userId, status);
      if (!ids.length) return { items: [] as Clip[], total: 0 };
      q = q.in('id', ids);
    }

    const search = opts?.q?.trim().replace(/[%_,()*\\]/g, ' ').trim().slice(0, 100);
    if (search) {
      const videoIds = await this.videoIdsMatching(userId, search);
      q = videoIds.length
        ? q.or(`title.ilike.%${search}%,video_id.in.(${videoIds.join(',')})`)
        : q.ilike('title', `%${search}%`);
    }

    const [column, ascending] = SORT_COLUMNS[opts?.sort ?? 'newest'] ?? SORT_COLUMNS.newest;
    q = q.order(column, { ascending, nullsFirst: false });
    if (column !== 'created_at') q = q.order('created_at', { ascending: false });
    const { data, error, count } = await q.range(offset, offset + limit - 1);

    if (error) throw new Error(error.message);
    return { items: (data ?? []) as Clip[], total: count ?? 0 };
  }

  /** Clip ids that are published, scheduled or saved as a draft. */
  private async clipIdsWithState(userId: string, state: 'published' | 'scheduled' | 'drafts'): Promise<string[]> {
    const client = this.supabase.getClient();
    const { data, error } =
      state === 'published'
        ? await client.from('clip_publications').select('clip_id').eq('user_id', userId).eq('status', 'posted')
        : await client
            .from('scheduled_posts')
            .select('clip_id')
            .eq('user_id', userId)
            .eq('status', state === 'scheduled' ? 'scheduled' : 'draft')
            .not('clip_id', 'is', null);
    if (error) throw new Error(error.message);
    return [...new Set(((data ?? []) as Array<{ clip_id: string | null }>).map((r) => r.clip_id).filter((id): id is string => !!id))];
  }

  /** The caller's videos whose title or transcript excerpt mention the search. */
  private async videoIdsMatching(userId: string, search: string): Promise<string[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from('videos')
      .select('id')
      .eq('user_id', userId)
      .or(`title.ilike.%${search}%,analysis->>transcript_preview.ilike.%${search}%`)
      .limit(200);
    if (error) return [];
    return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
  }

  /** The caller's clips by state, for the status filter counts. */
  async statsByUser(userId: string): Promise<ClipStats> {
    const count = async (filter?: (q: any) => any) => {
      let q: any = this.supabase.getClient().from('clips').select('id', { count: 'exact', head: true }).eq('user_id', userId);
      if (filter) q = filter(q);
      const { count: c, error } = await q;
      if (error) throw new Error(error.message);
      return (c as number | null) ?? 0;
    };
    const [total, ready, failed, published, scheduled, drafts] = await Promise.all([
      count(),
      count((q) => q.eq('status', 'completed')),
      count((q) => q.eq('status', 'failed')),
      this.clipIdsWithState(userId, 'published').then((ids) => ids.length),
      this.clipIdsWithState(userId, 'scheduled').then((ids) => ids.length),
      this.clipIdsWithState(userId, 'drafts').then((ids) => ids.length),
    ]);
    return { total, ready, processing: Math.max(0, total - ready - failed), failed, published, scheduled, drafts };
  }

  /** Clip count per video for the given videos (only the caller's). */
  async countByVideoIds(userId: string, videoIds: string[]): Promise<Record<string, number>> {
    if (!videoIds.length) return {};
    const { data, error } = await this.supabase
      .getClient()
      .from('clips')
      .select('video_id')
      .eq('user_id', userId)
      .in('video_id', videoIds);
    if (error) throw new Error(error.message);
    const counts: Record<string, number> = {};
    for (const r of (data ?? []) as { video_id: string }[]) counts[r.video_id] = (counts[r.video_id] ?? 0) + 1;
    return counts;
  }

  async getById(id: string, userId: string): Promise<Clip | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from('clips')
      .select(CLIP_COLUMNS)
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return (data as Clip) ?? null;
  }

  async listByVideoId(videoId: string, userId: string): Promise<Clip[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from('clips')
      .select(CLIP_COLUMNS)
      .eq('video_id', videoId)
      .eq('user_id', userId);

    if (error) throw new Error(error.message);
    return (data ?? []) as Clip[];
  }

  async deleteById(id: string, userId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .getClient()
      .from('clips')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle();

    if (error) throw new Error(error.message);
    return !!data;
  }
}
