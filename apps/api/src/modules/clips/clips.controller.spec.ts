import { ClipsController } from './clips.controller';
import { ClipsService } from './clips.service';

describe('ClipsController', () => {
  let controller: ClipsController;
  let service: jest.Mocked<ClipsService>;
  let copy: { suggest: jest.Mock };
  const user = { sub: 'u1', email: 'u1@test.dev' };

  beforeEach(() => {
    service = {
      generate: jest.fn(),
      list: jest.fn(),
      bulkDelete: jest.fn(),
      bulkDownloadUrls: jest.fn(),
      publish: jest.fn(),
      getPublications: jest.fn(),
      get: jest.fn(),
      delete: jest.fn(),
      export: jest.fn(),
    } as unknown as jest.Mocked<ClipsService>;

    copy = { suggest: jest.fn().mockResolvedValue({ text: 'hi' }) };
    controller = new ClipsController(service, copy as never);
  });

  it('copySuggestions delegates to the copy service', async () => {
    await expect(controller.copySuggestions(user, 'c1', { platform: 'youtube', action: 'title' })).resolves.toEqual({ success: true, data: { text: 'hi' }, meta: undefined });
    expect(copy.suggest).toHaveBeenCalledWith('u1', 'c1', { platform: 'youtube', action: 'title' });
  });

  it('generate delegates to the service', async () => {
    service.generate.mockResolvedValue({ id: 'job1' } as never);
    const dto = { video_id: 'v1' };

    const result = await controller.generate(user, dto as never);

    expect(service.generate).toHaveBeenCalledWith('u1', dto);
    expect(result.data).toEqual({ id: 'job1' });
  });

  describe('stats', () => {
    it('returns the caller\'s clip totals', async () => {
      (service as any).stats = jest.fn().mockResolvedValue({ total: 3, ready: 2, processing: 1 });
      await expect(controller.stats(user)).resolves.toEqual({ success: true, data: { total: 3, ready: 2, processing: 1 }, meta: undefined });
      expect((service as any).stats).toHaveBeenCalledWith('u1');
    });
  });

  describe('list', () => {
    it('passes valid search, status and sort through and drops unknown values', async () => {
      service.list.mockResolvedValue({ items: [], total: 0 } as never);
      await controller.list(user, '1', '20', undefined, '  sunset ', 'published', 'score_asc');
      expect(service.list).toHaveBeenLastCalledWith('u1', 1, 20, undefined, { q: 'sunset', status: 'published', sort: 'score_asc' });
      await controller.list(user, '1', '20', undefined, '   ', 'bogus', 'nope');
      expect(service.list).toHaveBeenLastCalledWith('u1', 1, 20, undefined);
    });

    it('computes pagination meta', async () => {
      service.list.mockResolvedValue({ items: [{ id: 'c1' }], total: 20 } as never);

      const result = await controller.list(user, '2', '10');

      expect(service.list).toHaveBeenCalledWith('u1', 2, 10, undefined);
      expect(result.meta).toEqual({ page: 2, limit: 10, total: 20, has_more: false });
    });

    it('defaults page/limit when query params are absent', async () => {
      service.list.mockResolvedValue({ items: [], total: 0 } as never);

      await controller.list(user, undefined, undefined);

      expect(service.list).toHaveBeenCalledWith('u1', 1, 20, undefined);
    });

    it('filters to one album when video_id is a UUID, and ignores anything else', async () => {
      service.list.mockResolvedValue({ items: [], total: 0 } as never);
      const id = '11111111-2222-3333-4444-555555555555';
      await controller.list(user, '1', '20', id);
      expect(service.list).toHaveBeenLastCalledWith('u1', 1, 20, id);
      await controller.list(user, '1', '20', 'not-a-uuid');
      expect(service.list).toHaveBeenLastCalledWith('u1', 1, 20, undefined);
    });

    it('sets has_more = true when more pages remain', async () => {
      service.list.mockResolvedValue({ items: [], total: 100 } as never);

      const result = await controller.list(user, '1', '10');

      expect(result.meta?.has_more).toBe(true);
    });
  });

  it('bulkDelete delegates using dto.clip_ids', async () => {
    service.bulkDelete.mockResolvedValue({ deleted_ids: ['c1', 'c2'] });

    const result = await controller.bulkDelete(user, { clip_ids: ['c1', 'c2'] });

    expect(service.bulkDelete).toHaveBeenCalledWith('u1', ['c1', 'c2']);
    expect(result.data).toEqual({ deleted_ids: ['c1', 'c2'] });
  });

  it('bulkDownload wraps the service result under an "items" key', async () => {
    service.bulkDownloadUrls.mockResolvedValue([{ id: 'c1' } as never]);

    const result = await controller.bulkDownload(user, { clip_ids: ['c1'] });

    expect(service.bulkDownloadUrls).toHaveBeenCalledWith('u1', ['c1']);
    expect(result.data).toEqual({ items: [{ id: 'c1' }] });
  });

  it('publish delegates to the service with id, dto', async () => {
    service.publish.mockResolvedValue({ job: {}, publications: [] } as never);
    const dto = { platforms: ['youtube' as const] };

    const result = await controller.publish(user, 'c1', dto);

    expect(service.publish).toHaveBeenCalledWith('u1', 'c1', dto);
    expect(result.data).toEqual({ job: {}, publications: [] });
  });

  it('publications delegates to getPublications', async () => {
    service.getPublications.mockResolvedValue([{ id: 'p1' } as never]);

    const result = await controller.publications(user, 'c1');

    expect(service.getPublications).toHaveBeenCalledWith('u1', 'c1');
    expect(result.data).toEqual([{ id: 'p1' }]);
  });

  it('get delegates to service.get', async () => {
    service.get.mockResolvedValue({ id: 'c1' } as never);

    const result = await controller.get(user, 'c1');

    expect(service.get).toHaveBeenCalledWith('u1', 'c1');
    expect(result.data).toEqual({ id: 'c1' });
  });

  it('delete delegates to service.delete', async () => {
    service.delete.mockResolvedValue({ deleted: true, id: 'c1' });

    const result = await controller.delete(user, 'c1');

    expect(service.delete).toHaveBeenCalledWith('u1', 'c1');
    expect(result.data).toEqual({ deleted: true, id: 'c1' });
  });

  it('export delegates to service.export', async () => {
    service.export.mockResolvedValue({ id: 'job1' } as never);

    const result = await controller.export(user, 'c1');

    expect(service.export).toHaveBeenCalledWith('u1', 'c1');
    expect(result.data).toEqual({ id: 'job1' });
  });
});
