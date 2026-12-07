import { DetectedVideosRepository } from './detected-videos.repository';
import { ChannelsRepository } from './channels.repository';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { createSupabaseMock, ChainableMock } from '../../test-utils/supabase-mock';

const ok = (data: unknown) => ({ data, error: null });
const bad = { data: null, error: { message: 'boom' } };

describe('DetectedVideosRepository', () => {
  let chain: ChainableMock;
  let repo: DetectedVideosRepository;
  beforeEach(() => {
    chain = createSupabaseMock();
    repo = new DetectedVideosRepository({ getClient: () => chain } as unknown as SupabaseAdminService);
  });

  const up = { user_id: 'u1', channel_id: 'c', youtube_video_id: 'a', title: null, description: null, thumbnail_url: null, video_url: 'x', published_at: null };

  it('upsertMany counts only new ids and is a no-op for empty input', async () => {
    expect(await repo.upsertMany([])).toBe(0);
    chain.__setResult(ok([{ youtube_video_id: 'a' }]));
    expect(await repo.upsertMany([up, { ...up, youtube_video_id: 'b' }])).toBe(1);
    expect(chain.upsert).toHaveBeenCalledWith(expect.any(Array), { onConflict: 'user_id,youtube_video_id' });
    chain.__setResult(ok(null));
    expect(await repo.upsertMany([up])).toBe(1);
    chain.__setResult(bad);
    await expect(repo.upsertMany([up])).rejects.toThrow('boom');
  });

  it('markUnavailable', async () => {
    await repo.markUnavailable('u1', []);
    expect(chain.update).not.toHaveBeenCalled();
    chain.__setResult(ok(null));
    await repo.markUnavailable('u1', ['a']);
    expect(chain.update).toHaveBeenCalledWith({ availability: 'unavailable' });
    chain.__setResult(bad);
    await expect(repo.markUnavailable('u1', ['a'])).rejects.toThrow('boom');
  });

  it('listByUser / findOwned / linkGeneration', async () => {
    chain.__setResult(ok(null));
    expect(await repo.listByUser('u1')).toEqual([]);
    expect(await repo.findOwned('u1', 'd')).toBeNull();
    await repo.linkGeneration('u1', 'd', 'v');
    expect(chain.update).toHaveBeenCalledWith(expect.objectContaining({ video_id: 'v' }));
    chain.__setResult(ok([{ id: 'd' }]));
    expect(await repo.listByUser('u1')).toEqual([{ id: 'd' }]);
    chain.__setResult(bad);
    await expect(repo.listByUser('u1')).rejects.toThrow('boom');
    await expect(repo.findOwned('u1', 'd')).rejects.toThrow('boom');
    await expect(repo.linkGeneration('u1', 'd', 'v')).rejects.toThrow('boom');
  });

  it('missingDurations / setDuration', async () => {
    expect(await repo.missingDurations('u1', [])).toEqual([]);
    chain.__setResult(ok([{ youtube_video_id: 'a', duration_seconds: 10 }, { youtube_video_id: 'b', duration_seconds: null }]));
    expect(await repo.missingDurations('u1', ['a', 'b', 'c'])).toEqual(['b', 'c']);
    chain.__setResult(ok(null));
    expect(await repo.missingDurations('u1', ['a'])).toEqual(['a']);
    await repo.setDuration('u1', 'a', 5);
    expect(chain.update).toHaveBeenCalledWith({ duration_seconds: 5 });
    chain.__setResult(bad);
    await expect(repo.missingDurations('u1', ['a'])).rejects.toThrow('boom');
    await expect(repo.setDuration('u1', 'a', 5)).rejects.toThrow('boom');
  });

  it('videoStatuses / clipCounts', async () => {
    expect((await repo.videoStatuses([])).size).toBe(0);
    expect((await repo.clipCounts([])).size).toBe(0);
    chain.__setResult(ok([{ id: 'v', status: 'ready' }]));
    expect((await repo.videoStatuses(['v'])).get('v')).toBe('ready');
    chain.__setResult(ok([{ video_id: 'v' }, { video_id: 'v' }]));
    expect((await repo.clipCounts(['v'])).get('v')).toBe(2);
    chain.__setResult(ok(null));
    expect((await repo.videoStatuses(['v'])).size).toBe(0);
    expect((await repo.clipCounts(['v'])).size).toBe(0);
    chain.__setResult(bad);
    await expect(repo.videoStatuses(['v'])).rejects.toThrow('boom');
    await expect(repo.clipCounts(['v'])).rejects.toThrow('boom');
  });
});

describe('ChannelsRepository monitoring queries', () => {
  let chain: ChainableMock;
  let repo: ChannelsRepository;
  beforeEach(() => {
    chain = createSupabaseMock();
    repo = new ChannelsRepository({ getClient: () => chain } as unknown as SupabaseAdminService);
  });

  it('reads and updates channels', async () => {
    chain.__setResult(ok(null));
    expect(await repo.findOwned('c', 'u')).toBeNull();
    expect(await repo.findById('c')).toBeNull();
    expect(await repo.listDueForSync('t', 5)).toEqual([]);
    expect(await repo.listWebsubDue('t', 5)).toEqual([]);
    await repo.update('c', { sync_error: null });
    chain.__setResult(ok([{ id: 'c' }]));
    expect(await repo.listDueForSync('t', 5)).toEqual([{ id: 'c' }]);
    expect(await repo.listWebsubDue('t', 5)).toEqual([{ id: 'c' }]);
    chain.__setResult(ok({ id: 'c' }));
    expect(await repo.findOwned('c', 'u')).toEqual({ id: 'c' });
    expect(await repo.findById('c')).toEqual({ id: 'c' });
  });

  it('throws on errors', async () => {
    chain.__setResult(bad);
    await expect(repo.findOwned('c', 'u')).rejects.toThrow('boom');
    await expect(repo.findById('c')).rejects.toThrow('boom');
    await expect(repo.update('c', {})).rejects.toThrow('boom');
    await expect(repo.listDueForSync('t', 5)).rejects.toThrow('boom');
    await expect(repo.listWebsubDue('t', 5)).rejects.toThrow('boom');
  });
});

describe('ChannelsRepository.suggest', () => {
  let chain: ChainableMock;
  let repo: ChannelsRepository;
  beforeEach(() => {
    chain = createSupabaseMock();
    repo = new ChannelsRepository({ getClient: () => chain } as unknown as SupabaseAdminService);
  });

  it('maps creators to connectable channels and sanitises the term', async () => {
    expect(await repo.suggest('@%,()')).toEqual([]);
    chain.__setResult(ok([
      { channel_id: 'UC1', channel_handle: 'MrBeast', channel_name: 'MrBeast', avatar_url: 'a', subscriber_count: 5 },
      { channel_id: 'UC2', channel_handle: '@mkbhd', channel_name: 'MKBHD', avatar_url: null, subscriber_count: null },
      { channel_id: 'UC3', channel_handle: null, channel_name: 'NoHandle', avatar_url: null, subscriber_count: null },
    ]));
    const out = await repo.suggest('@mr,(x)');
    expect(chain.or).toHaveBeenCalledWith('channel_name.ilike.%mrx%,channel_handle.ilike.%mrx%');
    expect(out.map((o) => o.channel_url)).toEqual([
      'https://www.youtube.com/@MrBeast',
      'https://www.youtube.com/@mkbhd',
      'https://www.youtube.com/channel/UC3',
    ]);
    chain.__setResult(ok(null));
    expect(await repo.suggest('x')).toEqual([]);
    chain.__setResult(bad);
    await expect(repo.suggest('x')).rejects.toThrow('boom');
  });
});
