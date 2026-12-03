import { FacebookStatsService } from './facebook-stats.service';

const res = (ok: boolean, body: unknown) => ({ ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) });

describe('FacebookStatsService', () => {
  const original = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => { fetchMock = jest.fn(); global.fetch = fetchMock as never; });
  afterEach(() => { global.fetch = original; });
  const svc = new FacebookStatsService();

  it('returns nothing for no ids', async () => {
    expect(await svc.fetchReelStats('t', [])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads likes, comments and plays', async () => {
    fetchMock
      .mockResolvedValueOnce(res(true, { likes: { summary: { total_count: 7 } }, comments: { summary: { total_count: 2 } } }))
      .mockResolvedValueOnce(res(true, { data: [{ name: 'fb_reels_total_plays', values: [{ value: 140 }] }, { name: 'blue_reels_play_count', values: [{ value: 120 }] }] }));
    expect(await svc.fetchReelStats('tok', ['v1'])).toEqual([{ videoId: 'v1', viewCount: 120, likeCount: 7, commentCount: 2 }]);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/v1/video_insights?metric=blue_reels_play_count');
  });

  it('falls back to total plays, keeps likes when insights are denied, drops failures', async () => {
    fetchMock
      .mockResolvedValueOnce(res(true, {}))
      .mockResolvedValueOnce(res(true, { data: [{ name: 'fb_reels_total_plays', values: [{ value: 9 }] }] }));
    expect((await svc.fetchReelStats('t', ['a']))[0]).toEqual({ videoId: 'a', viewCount: 9, likeCount: 0, commentCount: 0 });

    fetchMock.mockResolvedValueOnce(res(true, { likes: { summary: { total_count: 1 } } })).mockResolvedValueOnce(res(false, { error: 'needs read_insights' }));
    expect((await svc.fetchReelStats('t', ['b']))[0]).toMatchObject({ viewCount: 0, likeCount: 1 });

    fetchMock.mockResolvedValueOnce(res(false, { error: 'gone' })).mockResolvedValueOnce(res(true, {}));
    expect(await svc.fetchReelStats('t', ['c'])).toEqual([]);

    fetchMock.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(res(true, {}));
    expect(await svc.fetchReelStats('t', ['d'])).toEqual([]);

    fetchMock.mockResolvedValueOnce(res(true, {})).mockResolvedValueOnce(res(true, {}));
    expect((await svc.fetchReelStats('t', ['e']))[0].viewCount).toBe(0);
  });
});
