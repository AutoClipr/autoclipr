import { BadRequestException, NotFoundException } from '@nestjs/common';
import { contentAnalytics, processingState, VideoRow, ClipRow } from './content-analytics';
import { ContentAnalyticsService } from './content-analytics.service';
import { ContentAnalyticsController } from './content-analytics.controller';
import { createMockSupabaseClient, mockQueryBuilder, mockSupabaseAdminService } from '../../test-utils/supabase-mock';

const DAY = 86400000;
const NOW = Date.parse('2026-12-02T12:00:00Z');
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
const v = (id: string, d: number, over: Partial<VideoRow> = {}): VideoRow => ({
  id, user_id: 'u1', title: `V${id}`, thumbnail_url: null, duration_seconds: 120, file_size_bytes: 1000, status: 'ready', created_at: ago(d), updated_at: ago(d), ...over,
});
const c = (id: string, d: number, over: Partial<ClipRow> = {}): ClipRow => ({ id, user_id: 'u1', video_id: 'a', title: `C${id}`, status: 'ready', thumbnail_url: null, created_at: ago(d), ...over });
const people = new Map([['u1', { id: 'u1', email: 'a@x.com', full_name: 'Ann', avatar_url: null, subscription_tier: 'pro' }]]);

describe('youtube thumbnail fallback', () => {
  it('builds a thumbnail from YouTube URLs only', async () => {
    const { youtubeThumbnail, videoThumb } = await import('./content-analytics');
    expect(youtubeThumbnail('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(youtubeThumbnail('https://youtu.be/dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(youtubeThumbnail('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(youtubeThumbnail('https://vimeo.com/123')).toBeNull();
    expect(youtubeThumbnail(null)).toBeNull();
    expect(videoThumb({ thumbnail_url: 'own.jpg', source_url: 'https://youtu.be/dQw4w9WgXcQ' })).toBe('own.jpg');
    expect(videoThumb({ thumbnail_url: null, source_url: 'https://youtu.be/dQw4w9WgXcQ' })).toContain('i.ytimg.com');
  });
});

describe('processingState', () => {
  it.each([['uploading', 'queued'], ['importing', 'queued'], ['processing', 'processing'], ['ready', 'completed'], ['failed', 'failed'], ['weird', 'other']])('%s -> %s', (s, e) => expect(processingState(s)).toBe(e));
});

describe('contentAnalytics', () => {
  const data = {
    videos: [
      v('a', 0, { updated_at: new Date(NOW).toISOString() }),
      v('b', 3, { status: 'failed', duration_seconds: 60, updated_at: ago(2) }),
      v('c', 40, { user_id: 'u2', file_size_bytes: null }),
      v('d', 1, { status: 'processing' }),
    ],
    clips: [c('1', 0), c('2', 3), c('3', 40, { user_id: 'u2' })],
    jobs: [
      { video_id: 'a', job_type: 'url_pipeline', status: 'completed', started_at: ago(1), completed_at: new Date(NOW - DAY + 90_000).toISOString(), created_at: ago(1) },
      { video_id: 'b', job_type: 'url_pipeline', status: 'failed', started_at: ago(2), completed_at: ago(2), created_at: ago(2) },
    ],
    people,
  };

  it('computes period KPIs, comparisons and sparklines from real rows', () => {
    const r = contentAnalytics(data, { from: Math.floor(NOW / DAY) * DAY - 29 * DAY, to: NOW }, NOW, null);
    expect(r.kpis.videos).toMatchObject({ total: 4, inRange: 3, today: 1, changePct: 200 });
    expect(r.kpis.clips).toMatchObject({ total: 3, inRange: 2, today: 1, changePct: 100 });
    expect(r.kpis.videos.spark).toHaveLength(7);
    expect(r.kpis.storage).toMatchObject({ bytes: 3000, growthBytes: 3000 });
    expect(r.kpis.avgDuration.seconds).toBe(100);
    expect(r.kpis.clipsPerVideo.value).toBe(0.7);
    expect(r.series).toHaveLength(30);
    expect(r.summary).toMatchObject({ videos: 3, clips: 2, successRate: 50 });
    expect(r.summary.busiestDay?.total).toBe(2);
    expect(r.processing).toMatchObject({ queued: 0, processing: 1, completed: 2, failed: 1, jobs: { successRate: 50, avgSeconds: 90, count: 2 } });
    expect(r.storage).toMatchObject({ totalBytes: 3000, clipBytes: null, videosWithoutSize: 1, quotaBytes: null });
    expect(r.storage.series.at(-1)?.bytes).toBe(3000);
    expect(r.creators.find((x) => x.id === 'u1')).toMatchObject({ name: 'Ann', plan: 'pro', videos: 3, clips: 2, clipsInRange: 2 });
    expect(r.creators.find((x) => x.id === 'u2')).toMatchObject({ name: null, plan: 'starter' });
    expect(r.recent[0].type).toBe('video_uploaded');
    expect(r.recent.some((e) => e.type === 'processing_failed')).toBe(true);
    expect(r.recent.some((e) => e.type === 'clip_generated')).toBe(true);
  });

  it('all time has no comparison', () => {
    const r = contentAnalytics(data, { from: null, to: NOW }, NOW, 5e9);
    expect(r.range.all).toBe(true);
    expect(r.kpis.videos.changePct).toBeNull();
    expect(r.kpis.clipsPerVideo.changePct).toBeNull();
    expect(r.series.length).toBeGreaterThanOrEqual(41);
    expect(r.storage.quotaBytes).toBe(5e9);
  });

  it('handles no data', () => {
    const r = contentAnalytics({ videos: [], clips: [], jobs: [], people: new Map() }, { from: null, to: NOW }, NOW, null);
    expect(r.kpis.avgDuration.seconds).toBeNull();
    expect(r.kpis.clipsPerVideo.value).toBeNull();
    expect(r.summary.successRate).toBeNull();
    expect(r.summary.busiestDay).toBeNull();
    expect(r.processing.jobs).toBeNull();
    expect(r.processing.tracked).toBe(false);
  });
});

describe('ContentAnalyticsService', () => {
  let client: ReturnType<typeof createMockSupabaseClient>;
  const config = (quota?: string) => ({ get: jest.fn(() => quota) });
  beforeEach(() => { client = createMockSupabaseClient(); });
  const storage = { signedUrlFor: jest.fn(async (v: string | null) => (v ? `signed:${v}` : null)) };
  const svc = (quota?: string) => new ContentAnalyticsService(mockSupabaseAdminService(client) as never, config(quota) as never, storage as never);

  it('range', () => {
    expect(ContentAnalyticsService.range({ range: 'all' }, NOW)).toEqual({ from: null, to: NOW });
    expect(ContentAnalyticsService.range({ days: '7' }, NOW).from).toBe(Math.floor(NOW / DAY) * DAY - 6 * DAY);
    expect(ContentAnalyticsService.range({ days: 'x' }, NOW).from).toBe(Math.floor(NOW / DAY) * DAY - 29 * DAY);
    expect(ContentAnalyticsService.range({ from: '2026-11-01', to: '2026-11-02' }, NOW)).toEqual({ from: Date.parse('2026-11-01'), to: Date.parse('2026-11-02') + DAY - 1 });
    expect(() => ContentAnalyticsService.range({ from: '2026-11-05', to: '2026-11-01' }, NOW)).toThrow(BadRequestException);
  });

  it('quota from STORAGE_QUOTA_GB', () => {
    expect(svc('2').quotaBytes()).toBe(2e9);
    expect(svc(undefined).quotaBytes()).toBeNull();
    expect(svc('0').quotaBytes()).toBeNull();
  });

  it('loads, caches and refreshes on demand', async () => {
    client.from.mockImplementation((table: string) =>
      mockQueryBuilder({ data: table === 'videos' ? [v('a', 0)] : table === 'clips' ? [c('1', 0)] : table === 'profiles' ? [...people.values()] : [], error: null }));
    const s = svc();
    const r = await s.analytics({ days: '7' });
    expect(r.kpis.videos.total).toBe(1);
    expect(r.creators[0].email).toBe('a@x.com');
    const calls = client.from.mock.calls.length;
    await s.analytics({ days: '30' });
    expect(client.from.mock.calls.length).toBe(calls);
    await s.analytics({ fresh: '1' });
    expect(client.from.mock.calls.length).toBeGreaterThan(calls);
  });

  it('signs thumbnails with the right bucket and hides ones that fail to sign', async () => {
    client.from.mockImplementation((table: string) =>
      mockQueryBuilder({ data: table === 'videos' ? [v('a', 0, { thumbnail_url: 'u1/a.jpg' })] : table === 'clips' ? [c('1', 0, { thumbnail_url: 'u1/c.jpg' }), c('2', 1)] : [], error: null }));
    const s = svc();
    const r = await s.analytics({ days: '7' });
    expect(r.recent.find((e) => e.id === 'c-1')?.thumbnail).toBe('signed:u1/c.jpg');
    expect(r.recent.find((e) => e.id === 'c-2')?.thumbnail).toBe('signed:u1/a.jpg');
    expect(r.recent[0]).not.toHaveProperty('thumbBucket');
    expect(storage.signedUrlFor).toHaveBeenCalledWith('u1/c.jpg', 'clips');
    expect(storage.signedUrlFor).toHaveBeenCalledWith('u1/a.jpg', 'videos');
    storage.signedUrlFor.mockRejectedValueOnce(new Error('storage down'));
    const again = await s.analytics({ days: '7', fresh: '1' });
    expect(again.recent.some((e) => e.thumbnail === null)).toBe(true);
  });

  it('drops a failed load from the cache', async () => {
    client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'down' } as never }));
    const s = svc();
    await expect(s.analytics({})).rejects.toThrow('down');
    client.from.mockReturnValue(mockQueryBuilder({ data: [], error: null }));
    await expect(s.analytics({})).resolves.toBeTruthy();
  });

  it('people errors propagate', async () => {
    client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'p' } as never }));
    await expect(svc().people(['u1'])).rejects.toThrow('p');
    expect((await svc().people([])).size).toBe(0);
  });

  it('creator returns videos and clips', async () => {
    client.from.mockImplementation((table: string) =>
      mockQueryBuilder({ data: table === 'profiles' ? [...people.values()].map((p) => ({ ...p, id: '11111111-1111-4111-8111-111111111111' })) : [{ id: 'x' }], error: null }));
    const r = await svc().creator('11111111-1111-4111-8111-111111111111');
    expect(r.creator).toMatchObject({ name: 'Ann', plan: 'pro' });
    expect(r.videos).toEqual([{ id: 'x', thumbnail_url: null }]);
    await expect(svc().creator('bad')).rejects.toBeInstanceOf(NotFoundException);
    client.from.mockImplementation(() => mockQueryBuilder({ data: [], error: null }));
    await expect(svc().creator('11111111-1111-4111-8111-111111111111')).rejects.toBeInstanceOf(NotFoundException);
    client.from.mockImplementation((table: string) => mockQueryBuilder(table === 'videos' ? { data: null, error: { message: 'v' } as never } : { data: [], error: null }));
    await expect(svc().creator('11111111-1111-4111-8111-111111111111')).rejects.toThrow('v');
    client.from.mockImplementation((table: string) => mockQueryBuilder(table === 'clips' ? { data: null, error: { message: 'c' } as never } : { data: [], error: null }));
    await expect(svc().creator('11111111-1111-4111-8111-111111111111')).rejects.toThrow('c');
  });
});

describe('ContentAnalyticsController', () => {
  it('delegates', async () => {
    const service = { analytics: jest.fn().mockResolvedValue({ a: 1 }), creator: jest.fn().mockResolvedValue({ c: 1 }) };
    const ctl = new ContentAnalyticsController(service as never);
    expect((await ctl.analytics('7', undefined, undefined, undefined, '1')).data).toEqual({ a: 1 });
    expect(service.analytics).toHaveBeenCalledWith({ days: '7', range: undefined, from: undefined, to: undefined, fresh: '1' });
    expect((await ctl.creator('id')).data).toEqual({ c: 1 });
  });
});
