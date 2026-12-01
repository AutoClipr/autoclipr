import { ClipsRepository } from './clips.repository';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { createSupabaseMock, ChainableMock } from '../../test-utils/supabase-mock';

describe('ClipsRepository', () => {
  let repo: ClipsRepository;
  let chain: ChainableMock;
  let supabase: { getClient: jest.Mock };

  beforeEach(() => {
    chain = createSupabaseMock();
    supabase = { getClient: jest.fn().mockReturnValue(chain) };
    repo = new ClipsRepository(supabase as unknown as SupabaseAdminService);
  });

  describe('statsByUser', () => {
    it('returns counts per state, de-duplicating clips across platforms', async () => {
      const results = [
        { data: null, error: null, count: 10 },
        { data: null, error: null, count: 7 },
        { data: null, error: null, count: 1 },
        { data: [{ clip_id: 'a' }, { clip_id: 'a' }, { clip_id: 'b' }], error: null },
        { data: [{ clip_id: 'c' }], error: null },
        { data: [{ clip_id: null }], error: null },
      ];
      let i = 0;
      (supabase.getClient as jest.Mock).mockImplementation(() => {
        const c = createSupabaseMock();
        c.__setResult(results[i++] as never);
        return c;
      });
      await expect(repo.statsByUser('u1')).resolves.toEqual({
        total: 10, ready: 7, processing: 2, failed: 1, published: 2, scheduled: 1, drafts: 0,
      });
    });

    it('treats a null count as zero and throws on error', async () => {
      chain.__setResult({ data: null, error: null, count: null } as never);
      await expect(repo.statsByUser('u1')).resolves.toEqual({
        total: 0, ready: 0, processing: 0, failed: 0, published: 0, scheduled: 0, drafts: 0,
      });
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.statsByUser('u1')).rejects.toThrow('boom');
    });
  });

  describe('countByVideoIds', () => {
    it('counts clips per video for the caller only', async () => {
      chain.__setResult({ data: [{ video_id: 'v1' }, { video_id: 'v1' }, { video_id: 'v2' }], error: null });
      await expect(repo.countByVideoIds('u1', ['v1', 'v2'])).resolves.toEqual({ v1: 2, v2: 1 });
      expect(chain.eq).toHaveBeenCalledWith('user_id', 'u1');
      expect(chain.in).toHaveBeenCalledWith('video_id', ['v1', 'v2']);
    });

    it('skips the query for no videos, handles null data, and throws on error', async () => {
      await expect(repo.countByVideoIds('u1', [])).resolves.toEqual({});
      chain.__setResult({ data: null, error: null });
      await expect(repo.countByVideoIds('u1', ['v1'])).resolves.toEqual({});
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.countByVideoIds('u1', ['v1'])).rejects.toThrow('boom');
    });

    it('filters listByUser to one video', async () => {
      chain.__setResult({ data: [], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0, 'v9');
      expect(chain.eq).toHaveBeenCalledWith('video_id', 'v9');
    });
  });

  describe('listByUser', () => {
    it('returns items and total on success', async () => {
      chain.__setResult({ data: [{ id: 'c1' }], error: null, count: 1 });
      const result = await repo.listByUser('u1', 20, 0);
      expect(chain.from).toHaveBeenCalledWith('clips');
      expect(chain.eq).toHaveBeenCalledWith('user_id', 'u1');
      expect(chain.range).toHaveBeenCalledWith(0, 19);
      expect(result).toEqual({ items: [{ id: 'c1' }], total: 1 });
    });

    it('defaults to empty items/total 0 when data/count are null', async () => {
      chain.__setResult({ data: null, error: null, count: null });
      const result = await repo.listByUser('u1', 20, 0);
      expect(result).toEqual({ items: [], total: 0 });
    });

    it('throws when supabase returns an error', async () => {
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.listByUser('u1', 20, 0)).rejects.toThrow('boom');
    });

    it('orders newest first by default', async () => {
      chain.__setResult({ data: [], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0);
      expect(chain.order).toHaveBeenCalledWith('created_at', { ascending: false, nullsFirst: false });
    });

    it.each([
      ['ready', 'eq', ['status', 'completed']],
      ['failed', 'eq', ['status', 'failed']],
      ['processing', 'not', ['status', 'in', '(completed,failed)']],
    ] as const)('filters status %s on the clip row', async (status, method, args) => {
      chain.__setResult({ data: [], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0, undefined, { status });
      expect((chain as any)[method]).toHaveBeenCalledWith(...args);
    });

    it('filters published clips by their posted publications', async () => {
      chain.__setResult({ data: [{ clip_id: 'c1' }, { clip_id: 'c1' }], error: null, count: 1 });
      await repo.listByUser('u1', 20, 0, undefined, { status: 'published' });
      expect(chain.from).toHaveBeenCalledWith('clip_publications');
      expect(chain.in).toHaveBeenCalledWith('id', ['c1']);
    });

    it.each([['scheduled', 'scheduled'], ['drafts', 'draft']] as const)('filters %s via scheduled posts', async (status, rowStatus) => {
      chain.__setResult({ data: [{ clip_id: 'c2' }], error: null, count: 1 });
      await repo.listByUser('u1', 20, 0, undefined, { status });
      expect(chain.from).toHaveBeenCalledWith('scheduled_posts');
      expect(chain.eq).toHaveBeenCalledWith('status', rowStatus);
    });

    it('returns nothing without querying clips when no clip has the state', async () => {
      chain.__setResult({ data: [], error: null });
      await expect(repo.listByUser('u1', 20, 0, undefined, { status: 'published' })).resolves.toEqual({ items: [], total: 0 });
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.listByUser('u1', 20, 0, undefined, { status: 'drafts' })).rejects.toThrow('boom');
    });

    it('searches clip titles and matching source videos, stripping filter syntax', async () => {
      chain.__setResult({ data: [{ id: 'v1' }], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0, undefined, { q: ' sun,(set)% ' });
      expect((chain as any).or).toHaveBeenCalledWith('title.ilike.%sun  set%,analysis->>transcript_preview.ilike.%sun  set%');
      expect((chain as any).or).toHaveBeenCalledWith('title.ilike.%sun  set%,video_id.in.(v1)');
    });

    it('searches titles only when no video matches or the video lookup fails', async () => {
      chain.__setResult({ data: [], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0, undefined, { q: 'sun' });
      expect((chain as any).ilike).toHaveBeenCalledWith('title', '%sun%');
      chain.__setResult({ data: null, error: { message: 'x' }, count: 0 } as never);
      await expect(repo.listByUser('u1', 20, 0, undefined, { q: 'sun' })).rejects.toThrow('x');
    });

    it('sorts by score with newest as the tie-breaker', async () => {
      chain.__setResult({ data: [], error: null, count: 0 });
      await repo.listByUser('u1', 20, 0, undefined, { sort: 'score_asc' });
      expect(chain.order).toHaveBeenCalledWith('viral_score', { ascending: true, nullsFirst: false });
      expect(chain.order).toHaveBeenCalledWith('created_at', { ascending: false });
    });
  });

  describe('getById', () => {
    it('returns the clip when found', async () => {
      const clip = { id: 'c1' };
      chain.__setResult({ data: clip, error: null });
      const result = await repo.getById('c1', 'u1');
      expect(result).toBe(clip);
    });

    it('returns null when not found', async () => {
      chain.__setResult({ data: null, error: null });
      const result = await repo.getById('c1', 'u1');
      expect(result).toBeNull();
    });

    it('throws when supabase returns an error', async () => {
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.getById('c1', 'u1')).rejects.toThrow('boom');
    });
  });

  describe('listByVideoId', () => {
    it('returns clips for the given video', async () => {
      chain.__setResult({ data: [{ id: 'c1' }, { id: 'c2' }], error: null });
      const result = await repo.listByVideoId('v1', 'u1');
      expect(chain.eq).toHaveBeenCalledWith('video_id', 'v1');
      expect(chain.eq).toHaveBeenCalledWith('user_id', 'u1');
      expect(result).toEqual([{ id: 'c1' }, { id: 'c2' }]);
    });

    it('defaults to an empty array when data is null', async () => {
      chain.__setResult({ data: null, error: null });
      const result = await repo.listByVideoId('v1', 'u1');
      expect(result).toEqual([]);
    });

    it('throws when supabase returns an error', async () => {
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.listByVideoId('v1', 'u1')).rejects.toThrow('boom');
    });
  });

  describe('deleteById', () => {
    it('returns true when a row was deleted', async () => {
      chain.__setResult({ data: { id: 'c1' }, error: null });
      const result = await repo.deleteById('c1', 'u1');
      expect(result).toBe(true);
    });

    it('returns false when no row matched', async () => {
      chain.__setResult({ data: null, error: null });
      const result = await repo.deleteById('c1', 'u1');
      expect(result).toBe(false);
    });

    it('throws when supabase returns an error', async () => {
      chain.__setResult({ data: null, error: { message: 'boom' } });
      await expect(repo.deleteById('c1', 'u1')).rejects.toThrow('boom');
    });
  });
});
