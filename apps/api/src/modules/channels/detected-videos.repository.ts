import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

export type DetectedStatus = 'new' | 'processing' | 'generated' | 'failed' | 'unavailable';
export const DETECTED_STATUSES: DetectedStatus[] = ['new', 'processing', 'generated', 'failed', 'unavailable'];

export interface DetectedVideoRow {
  id: string;
  user_id: string;
  channel_id: string;
  youtube_video_id: string;
  title: string | null;
  description: string | null;
  thumbnail_url: string | null;
  video_url: string;
  duration_seconds: number | null;
  view_count: number | null;
  published_at: string | null;
  detected_at: string;
  availability: string;
  video_id: string | null;
  generation_started_at: string | null;
  created_at: string;
}

export interface DetectedVideoUpsert {
  user_id: string;
  channel_id: string;
  youtube_video_id: string;
  title: string | null;
  description: string | null;
  thumbnail_url: string | null;
  video_url: string;
  published_at: string | null;
  duration_seconds?: number | null;
  view_count?: number | null;
  availability?: string;
}

const COLUMNS =
  'id, user_id, channel_id, youtube_video_id, title, description, thumbnail_url, video_url, duration_seconds, view_count, published_at, detected_at, availability, video_id, generation_started_at, created_at';

/** Maps the linked generation's videos.status onto a detected-video status. */
export function deriveStatus(row: Pick<DetectedVideoRow, 'availability' | 'video_id'>, videoStatus?: string | null): DetectedStatus {
  if (row.video_id && videoStatus) {
    if (videoStatus === 'ready') return 'generated';
    if (videoStatus === 'failed') return 'failed';
    return 'processing';
  }
  if (row.availability !== 'available') return 'unavailable';
  return 'new';
}

@Injectable()
export class DetectedVideosRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  /** Idempotent on (user_id, youtube_video_id): re-detections refresh metadata, never the link or detected_at. */
  async upsertMany(rows: DetectedVideoUpsert[]): Promise<number> {
    if (!rows.length) return 0;
    const { data: existing, error: readErr } = await this.db
      .from('detected_videos')
      .select('youtube_video_id')
      .eq('user_id', rows[0].user_id)
      .in('youtube_video_id', rows.map((r) => r.youtube_video_id));
    if (readErr) throw new Error(readErr.message);
    const known = new Set((existing ?? []).map((r: { youtube_video_id: string }) => r.youtube_video_id));

    const { error } = await this.db
      .from('detected_videos')
      .upsert(rows, { onConflict: 'user_id,youtube_video_id' });
    if (error) throw new Error(error.message);
    return rows.filter((r) => !known.has(r.youtube_video_id)).length;
  }

  async markUnavailable(userId: string, youtubeIds: string[]): Promise<void> {
    if (!youtubeIds.length) return;
    const { error } = await this.db
      .from('detected_videos')
      .update({ availability: 'unavailable' })
      .eq('user_id', userId)
      .in('youtube_video_id', youtubeIds);
    if (error) throw new Error(error.message);
  }

  async listByUser(userId: string): Promise<DetectedVideoRow[]> {
    const { data, error } = await this.db
      .from('detected_videos')
      .select(COLUMNS)
      .eq('user_id', userId)
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(1000);
    if (error) throw new Error(error.message);
    return (data ?? []) as DetectedVideoRow[];
  }

  async findOwned(userId: string, id: string): Promise<DetectedVideoRow | null> {
    const { data, error } = await this.db
      .from('detected_videos')
      .select(COLUMNS)
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as DetectedVideoRow | null) ?? null;
  }

  async linkGeneration(userId: string, id: string, videoId: string): Promise<void> {
    const { error } = await this.db
      .from('detected_videos')
      .update({ video_id: videoId, generation_started_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw new Error(error.message);
  }

  /** videos.status for the given ids. */
  async videoStatuses(videoIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!videoIds.length) return map;
    const { data, error } = await this.db.from('videos').select('id, status').in('id', videoIds);
    if (error) throw new Error(error.message);
    for (const v of (data ?? []) as Array<{ id: string; status: string }>) map.set(v.id, v.status);
    return map;
  }

  /** Clip counts per video id. */
  async clipCounts(videoIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!videoIds.length) return map;
    const { data, error } = await this.db.from('clips').select('video_id').in('video_id', videoIds);
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as Array<{ video_id: string }>) map.set(c.video_id, (map.get(c.video_id) ?? 0) + 1);
    return map;
  }

  /** YouTube ids from `ids` that have no stored duration yet (unknown rows included). */
  async missingDurations(userId: string, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const { data, error } = await this.db
      .from('detected_videos')
      .select('youtube_video_id, duration_seconds')
      .eq('user_id', userId)
      .in('youtube_video_id', ids);
    if (error) throw new Error(error.message);
    const known = new Set(
      ((data ?? []) as Array<{ youtube_video_id: string; duration_seconds: number | null }>)
        .filter((r) => r.duration_seconds != null)
        .map((r) => r.youtube_video_id),
    );
    return ids.filter((id) => !known.has(id));
  }

  async setDuration(userId: string, youtubeId: string, seconds: number): Promise<void> {
    const { error } = await this.db
      .from('detected_videos')
      .update({ duration_seconds: seconds })
      .eq('user_id', userId)
      .eq('youtube_video_id', youtubeId);
    if (error) throw new Error(error.message);
  }
}
