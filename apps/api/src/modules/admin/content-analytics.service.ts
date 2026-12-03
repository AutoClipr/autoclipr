import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { StorageService } from '../storage/storage.service';
import { ClipRow, DAY_MS, JobRow, Person, VideoRow, contentAnalytics, videoThumb } from './content-analytics';

const PAGE = 1000;
const CACHE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin → Videos & Clips analytics. Reads with the service role; cached for a minute. */
@Injectable()
export class ContentAnalyticsService {
  private cache: { at: number; data: Promise<{ videos: VideoRow[]; clips: ClipRow[]; jobs: JobRow[]; people: Map<string, Person> }> } | null = null;

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
  ) {}

  private bucket(kind: 'videos' | 'clips') {
    return this.config.get<string>(`buckets.${kind}`) ?? kind;
  }

  /** Thumbnails are stored as storage paths; the browser needs signed URLs. */
  private async sign(value: string | null, kind: 'videos' | 'clips'): Promise<string | null> {
    try {
      return await this.storage.signedUrlFor(value, this.bucket(kind));
    } catch {
      return null;
    }
  }

  private get db() {
    return this.supabase.getClient();
  }

  private async pages<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data as T[] | null) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  async people(ids: string[]): Promise<Map<string, Person>> {
    const map = new Map<string, Person>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 200) {
      const { data, error } = await this.db.from('profiles').select('id, email, full_name, avatar_url, subscription_tier').in('id', unique.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const p of (data ?? []) as Person[]) map.set(p.id, p);
    }
    return map;
  }

  private async load() {
    const [videos, clips, jobs] = await Promise.all([
      this.pages<VideoRow>((f, t) => this.db.from('videos').select('id, user_id, title, thumbnail_url, source_url, duration_seconds, file_size_bytes, status, created_at, updated_at').order('created_at', { ascending: true }).range(f, t)),
      this.pages<ClipRow>((f, t) => this.db.from('clips').select('id, user_id, video_id, title, status, thumbnail_url, created_at').order('created_at', { ascending: true }).range(f, t)),
      this.pages<JobRow>((f, t) => this.db.from('processing_jobs').select('video_id, job_type, status, started_at, completed_at, created_at').order('created_at', { ascending: true }).range(f, t)),
    ]);
    const people = await this.people([...videos.map((v) => v.user_id), ...clips.map((c) => c.user_id)]);
    return { videos, clips, jobs, people };
  }

  private dataset(fresh: boolean) {
    if (fresh || !this.cache || Date.now() - this.cache.at > CACHE_MS) {
      const data = this.load();
      this.cache = { at: Date.now(), data };
      data.catch(() => { this.cache = null; });
    }
    return this.cache.data;
  }

  /** ?days=7|30|90, ?range=all, or ?from=&to= (yyyy-mm-dd). */
  static range(q: { days?: string; range?: string; from?: string; to?: string }, now: number) {
    if (q.range === 'all') return { from: null, to: now };
    if (q.from && q.to) {
      const from = Date.parse(q.from);
      const to = Date.parse(q.to) + DAY_MS - 1;
      if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new BadRequestException('Choose a valid date range.');
      return { from, to: Math.min(to, now) };
    }
    const days = [7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
    return { from: Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS, to: now };
  }

  /** Configured storage quota in bytes (STORAGE_QUOTA_GB), or null. */
  quotaBytes(): number | null {
    const gb = Number(this.config.get<string>('STORAGE_QUOTA_GB') ?? process.env.STORAGE_QUOTA_GB ?? '');
    return gb > 0 ? Math.round(gb * 1e9) : null;
  }

  async analytics(q: { days?: string; range?: string; from?: string; to?: string; fresh?: string }) {
    const now = Date.now();
    const range = ContentAnalyticsService.range(q, now);
    const out = contentAnalytics(await this.dataset(q.fresh === '1'), range, now, this.quotaBytes());
    const recent = await Promise.all(out.recent.map(async ({ thumbBucket, ...e }) => ({ ...e, thumbnail: await this.sign(e.thumbnail, thumbBucket) })));
    return { ...out, recent };
  }

  /** One creator's videos and clips, for the creator drawer. */
  async creator(userId: string) {
    if (!UUID.test(userId)) throw new NotFoundException('Creator not found.');
    const [people, videos, clips] = await Promise.all([
      this.people([userId]),
      this.db.from('videos').select('id, title, thumbnail_url, source_url, duration_seconds, file_size_bytes, status, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(200),
      this.db.from('clips').select('id, video_id, title, status, thumbnail_url, ai_score, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(200),
    ]);
    if (videos.error) throw new Error(videos.error.message);
    if (clips.error) throw new Error(clips.error.message);
    const p = people.get(userId);
    if (!p) throw new NotFoundException('Creator not found.');
    const signedVideos = await Promise.all((videos.data ?? []).map(async (v) => ({ ...v, thumbnail_url: await this.sign(videoThumb(v as { thumbnail_url: string | null; source_url?: string | null }), 'videos') })));
    const signedClips = await Promise.all((clips.data ?? []).map(async (c) => ({ ...c, thumbnail_url: await this.sign(c.thumbnail_url as string | null, 'clips') })));
    return { creator: { id: userId, name: p.full_name?.trim() || null, email: p.email, avatar_url: p.avatar_url, plan: p.subscription_tier ?? 'starter' }, videos: signedVideos, clips: signedClips };
  }
}
