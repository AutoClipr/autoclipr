import { NotFoundException, BadRequestException } from '@nestjs/common';
import { mockQueryBuilder } from '../../test-utils/supabase-mock';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { AccountAnalyticsService } from './account-analytics.service';
import { SocialAccountsController } from './social-accounts.controller';

jest.mock('../../common/utils/fetch-with-timeout.util', () => ({ fetchWithTimeout: jest.fn() }));
const fetchMock = fetchWithTimeout as jest.Mock;

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function conn(platform: string, extra: Record<string, unknown> = {}) {
  return {
    platform,
    account_id: platform === 'facebook' ? 'page1' : `${platform}-acc`,
    account_name: `${platform} name`,
    auth_status: 'authorized',
    has_tokens: true,
    metadata: {},
    ...extra,
  };
}

function snap(platform: string, extra: Record<string, unknown> = {}) {
  return {
    platform,
    account_id: `${platform}-acc`,
    followers: 100,
    published_videos: 10,
    lifetime_views: 1000,
    account_posts: null,
    autoclipr_published: 4,
    autoclipr_views: 400,
    details: { sources: { followers: 'account', published_videos: 'account', lifetime_views: 'account' }, notes: {} },
    sync_status: 'ok',
    captured_at: ago(60_000 * 5),
    ...extra,
  };
}

function setup(opts: {
  rows?: ReturnType<typeof conn>[];
  snapshots?: unknown[] | { error: { message: string; code?: string } };
  pubs?: { view_count: number | null }[];
  sched?: unknown;
  insertError?: { message: string };
  cronRows?: unknown;
} = {}) {
  const inserts: unknown[] = [];
  let snapshots = opts.snapshots ?? [];
  const client = {
    from: jest.fn((table: string) => {
      if (table === 'social_account_snapshots') {
        const b = Array.isArray(snapshots)
          ? mockQueryBuilder({ data: snapshots, error: null })
          : mockQueryBuilder({ data: null, error: snapshots.error });
        b.insert = jest.fn((row: unknown) => {
          inserts.push(row);
          if (Array.isArray(snapshots) && !opts.insertError) snapshots = [{ ...(row as object), captured_at: new Date().toISOString() }, ...snapshots];
          return mockQueryBuilder({ data: null, error: opts.insertError ?? null });
        });
        return b;
      }
      if (table === 'clip_publications') return mockQueryBuilder({ data: opts.pubs ?? [{ view_count: 50 }, { view_count: null }], error: null });
      if (table === 'scheduled_post_targets') return mockQueryBuilder((opts.sched as never) ?? { data: [{ view_count: 25 }], error: null });
      if (table === 'platform_connections') return mockQueryBuilder((opts.cronRows as never) ?? { data: [], error: null });
      throw new Error(table);
    }),
  };
  const rows = opts.rows ?? [];
  const repo = {
    listByUser: jest.fn(async () => rows),
    getByPlatform: jest.fn(async (_u: string, p: string) => {
      const r = rows.find((x) => x.platform === p);
      return r ? { ...r, access_token: 'tok', refresh_token: p === 'youtube' ? 'rt' : null, token_expires_at: null } : null;
    }),
    mergeMetadata: jest.fn(async () => undefined),
    updateAccessToken: jest.fn(async () => undefined),
  };
  const config = { get: jest.fn(() => 'x') };
  const svc = new AccountAnalyticsService({ getClient: () => client } as never, repo as never, config as never);
  return { svc, repo, inserts, client };
}

const ytChannel = (stats: Record<string, unknown> = { subscriberCount: '1200', viewCount: '50000', videoCount: '40' }) =>
  json({ items: [{ snippet: { customUrl: '@chan' }, statistics: stats }] });

beforeEach(() => fetchMock.mockReset());

describe('AccountAnalyticsService', () => {
  it('serves fresh snapshots without calling platforms and builds the summary', async () => {
    const { svc } = setup({
      rows: [conn('youtube'), conn('instagram'), conn('tiktok')],
      snapshots: [
        snap('youtube'),
        snap('instagram', {
          followers: null,
          published_videos: 4,
          lifetime_views: 400,
          details: { sources: { published_videos: 'autoclipr', lifetime_views: 'autoclipr' }, notes: { followers: 'hidden' }, username: '@ig' },
        }),
        snap('youtube', { captured_at: ago(HOUR * 30) }),
      ],
    });
    const res = await svc.getAll('u1');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.accounts).toHaveLength(2);
    const yt = res.accounts.find((a) => a.platform === 'youtube')!;
    expect(yt.health).toBe('healthy');
    expect(yt.analytics.averageViews).toEqual({ value: 100, available: true, status: 'ok', source: 'account' });
    expect(res.summary).toMatchObject({ healthy: 2, needsAttention: 0 });
    expect(res.summary.lastSyncedAt).toBeTruthy();
    const ig = res.accounts.find((a) => a.platform === 'instagram')!;
    expect(ig.analytics.followers).toMatchObject({ value: null, available: false, note: 'hidden' });
    expect(ig.username).toBe('@ig');
    expect(res.summary.totalFollowers).toEqual({ value: 100, accounts: 1 });
    expect(res.summary.lifetimeViews).toEqual({ value: 1400, accounts: 2 });
    expect(res.summary.connectedPlatforms).toBe(2);
  });

  it('syncs YouTube when there is no snapshot, using channel statistics', async () => {
    fetchMock.mockResolvedValueOnce(ytChannel());
    const { svc, inserts, repo } = setup({ rows: [conn('youtube')] });
    const res = await svc.getAll('u1');
    expect(inserts[0]).toMatchObject({ platform: 'youtube', followers: 1200, published_videos: 40, lifetime_views: 50000, autoclipr_published: 3, autoclipr_views: 75, sync_status: 'ok' });
    expect(res.accounts[0].analytics.averageViews.value).toBe(1250);
    expect(res.accounts[0].username).toBe('@chan');
    expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'youtube', {}, expect.objectContaining({ analytics_error: null }));
  });

  it('marks a hidden subscriber count unavailable rather than zero', async () => {
    fetchMock.mockResolvedValueOnce(ytChannel({ hiddenSubscriberCount: true, viewCount: '10', videoCount: '0' }));
    const { svc, inserts } = setup({ rows: [conn('youtube')] });
    const res = await svc.getAll('u1');
    expect(inserts[0]).toMatchObject({ followers: null, sync_status: 'partial' });
    expect(res.accounts[0].analytics.followers.available).toBe(false);
    expect(res.accounts[0].analytics.averageViews.available).toBe(false);
  });

  it('refreshes an expired YouTube token first, and again on a 401', async () => {
    const { svc, repo } = setup({ rows: [conn('youtube')] });
    repo.getByPlatform.mockResolvedValueOnce({ ...conn('youtube'), access_token: 'old', refresh_token: 'rt', token_expires_at: ago(HOUR) } as never);
    fetchMock
      .mockResolvedValueOnce(json({ access_token: 'new1', expires_in: 3600 }))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ access_token: 'new2' }))
      .mockResolvedValueOnce(ytChannel());
    await svc.sync('u1', 'youtube');
    expect(repo.updateAccessToken).toHaveBeenCalledTimes(2);
    expect(repo.updateAccessToken).toHaveBeenLastCalledWith('u1', 'youtube', 'new2', null);
  });

  it.each([
    ['refresh refused', [json({}, 401), json({ error: 'invalid_grant' }, 400)], 'reconnect'],
    ['refresh without token', [json({}, 401), json({})], 'reconnect'],
    ['403', [json({}, 403)], 'reconnect'],
    ['no channel', [json({ items: [] })], 'reconnect'],
    ['server error', [json({}, 500)], 'error'],
  ])('records YouTube failure: %s', async (_n, responses, kind) => {
    responses.forEach((r) => fetchMock.mockResolvedValueOnce(r));
    const { svc, repo, inserts } = setup({ rows: [conn('youtube')] });
    const res = await svc.getAll('u1');
    expect(inserts).toHaveLength(0);
    expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'youtube', {}, { analytics_error: expect.objectContaining({ kind }) });
    expect(res.accounts[0].health).toBe('never_synced');
  });

  it('reports health from stored errors and connection state', async () => {
    const { svc } = setup({
      rows: [
        conn('youtube', { metadata: { analytics_error: { kind: 'reconnect', message: 'x', at: ago(1000) } } }),
        conn('instagram', { metadata: { analytics_error: { kind: 'error', message: 'x', at: ago(1000) } } }),
        conn('facebook', { auth_status: 'pending' }),
      ],
      snapshots: [snap('instagram')],
    });
    const res = await svc.getAll('u1');
    const h = Object.fromEntries(res.accounts.map((a) => [a.platform, [a.health, a.healthMessage]]));
    expect(h.youtube[0]).toBe('needs_reconnect');
    expect(h.youtube[1]).toMatch(/Reconnect/);
    expect(h.instagram).toEqual(['sync_failed', expect.stringMatching(/last sync failed/)]);
    expect(h.facebook[0]).toBe('needs_reconnect');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('syncs Instagram: followers from the account, reels and views from AutoClipr', async () => {
    fetchMock.mockResolvedValueOnce(json({ username: 'me', account_type: 'MEDIA_CREATOR', followers_count: 900, media_count: 70 }));
    const { svc, inserts } = setup({ rows: [conn('instagram')], sched: { data: null, error: { message: 'x' } } });
    const res = await svc.sync('u1');
    expect(inserts[0]).toMatchObject({ followers: 900, published_videos: 2, lifetime_views: 50, account_posts: 70 });
    const ig = res.accounts[0];
    expect(ig.username).toBe('@me');
    expect(ig.accountType).toBe('Media Creator');
    expect(ig.analytics.lifetimeViews.source).toBe('autoclipr');
    expect(ig.analytics.averageViews.value).toBe(25);
    expect(ig.analytics.accountPosts).toBe(70);
  });

  it('handles Instagram without followers or username', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    const { svc, inserts } = setup({ rows: [conn('instagram')] });
    await svc.sync('u1', 'instagram');
    expect(inserts[0]).toMatchObject({ followers: null, details: expect.objectContaining({ username: undefined }) });
  });

  it.each([
    [json({ error: { code: 190, type: 'OAuthException' } }, 400), 'reconnect'],
    [json({}, 401), 'reconnect'],
    [json({ error: { code: 1 } }, 500), 'error'],
  ])('classifies Meta failures', async (response, kind) => {
    fetchMock.mockResolvedValueOnce(response);
    const { svc, repo } = setup({ rows: [conn('instagram')] });
    await svc.sync('u1', 'instagram');
    expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'instagram', {}, { analytics_error: expect.objectContaining({ kind }) });
  });

  it('syncs a Facebook Page, falling back to fan_count', async () => {
    fetchMock.mockResolvedValueOnce(json({ fan_count: 77, category: 'Media' }));
    const { svc, inserts } = setup({ rows: [conn('facebook')] });
    const res = await svc.sync('u1', 'facebook');
    expect(inserts[0]).toMatchObject({ followers: 77, details: expect.objectContaining({ account_type: 'Page · Media' }) });
    expect(res.accounts[0].analytics.followers.value).toBe(77);
  });

  it('handles a Facebook Page with no follower data or no stored page id', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    const a = setup({ rows: [conn('facebook')] });
    await a.svc.sync('u1', 'facebook');
    expect(a.inserts[0]).toMatchObject({ followers: null, details: expect.objectContaining({ account_type: 'Page' }) });

    const b = setup({ rows: [conn('facebook', { account_id: null })] });
    await b.svc.sync('u1', 'facebook');
    expect(b.repo.mergeMetadata).toHaveBeenCalledWith('u1', 'facebook', {}, { analytics_error: expect.objectContaining({ kind: 'reconnect' }) });
  });

  it('records insert and publication query failures as sync errors', async () => {
    fetchMock.mockResolvedValue(json({ followers_count: 1 }));
    const a = setup({ rows: [conn('facebook')], insertError: { message: 'boom' } });
    await a.svc.sync('u1');
    expect(a.repo.mergeMetadata).toHaveBeenCalledWith('u1', 'facebook', {}, { analytics_error: expect.objectContaining({ message: 'boom' }) });

    const b = setup({ rows: [conn('facebook')] });
    b.client.from.mockImplementationOnce(() => mockQueryBuilder({ data: [], error: null })); // latest snapshots
    b.client.from.mockImplementationOnce(() => mockQueryBuilder({ data: null, error: { message: 'pubs' } }));
    await b.svc.sync('u1');
    expect(b.repo.mergeMetadata).toHaveBeenCalledWith('u1', 'facebook', {}, { analytics_error: expect.objectContaining({ message: 'pubs' }) });
  });

  it('survives a failure to store the error', async () => {
    fetchMock.mockRejectedValueOnce('down');
    const { svc, repo } = setup({ rows: [conn('instagram')] });
    repo.mergeMetadata.mockRejectedValueOnce(new Error('db'));
    await expect(svc.sync('u1')).resolves.toBeDefined();
  });

  it('skips syncs within the minimum gap and shares in-flight syncs', async () => {
    const fresh = setup({ rows: [conn('youtube')], snapshots: [snap('youtube', { captured_at: new Date().toISOString() })] });
    await fresh.svc.sync('u1');
    expect(fetchMock).not.toHaveBeenCalled();

    let release!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (release = r)));
    const s = setup({ rows: [conn('youtube')] });
    const one = s.svc.sync('u1');
    const two = s.svc.sync('u1', 'youtube');
    await new Promise((r) => setImmediate(r));
    release(ytChannel());
    await Promise.all([one, two]);
    expect(s.inserts).toHaveLength(1);
  });

  it('does not retry a recent failure on page view, but a stale one does', async () => {
    const recent = setup({ rows: [conn('youtube', { metadata: { analytics_error: { kind: 'error', at: ago(60_000) } } })] });
    await recent.svc.getAll('u1');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(ytChannel());
    const old = setup({ rows: [conn('youtube')], snapshots: [snap('youtube', { captured_at: ago(HOUR * 7) })] });
    await old.svc.getAll('u1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('skips connections without a token', async () => {
    const { svc, repo } = setup({ rows: [conn('youtube')] });
    repo.getByPlatform.mockResolvedValueOnce(null as never);
    await svc.sync('u1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws NotFound for an unconnected platform', async () => {
    const { svc } = setup({ rows: [] });
    await expect(svc.sync('u1', 'youtube')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.getOne('u1', 'youtube')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('labels each missing metric with why it is missing', async () => {
    const { svc } = setup({
      rows: [conn('youtube'), conn('instagram'), conn('facebook', { auth_status: 'pending' }), conn('tiktok')],
      snapshots: [
        snap('youtube', { followers: null, published_videos: 0, details: { sources: { published_videos: 'account', lifetime_views: 'account' }, statuses: { followers: 'unavailable' } } }),
        snap('instagram', { followers: null, lifetime_views: null, details: { statuses: { followers: 'permission' } } }),
      ],
    });
    const res = await svc.getAll('u1');
    const by = Object.fromEntries(res.accounts.map((a) => [a.platform, a.analytics]));
    expect(by.youtube.followers.status).toBe('unavailable');
    expect(by.youtube.publishedVideos).toMatchObject({ value: 0, status: 'ok' });
    expect(by.youtube.averageViews).toMatchObject({ status: 'ok', note: 'Nothing published yet.' });
    expect(by.instagram.followers.status).toBe('permission');
    expect(by.instagram.lifetimeViews.status).toBe('unsupported');
    expect(by.instagram.averageViews.status).toBe('unsupported');
    expect(by.facebook.followers.status).toBe('reconnect');
    expect(by.facebook.averageViews.status).toBe('reconnect');
  });

  it('shows syncing for an account with no snapshot yet', async () => {
    const { svc } = setup({ rows: [conn('youtube', { metadata: { analytics_error: { kind: 'error', at: ago(1000) } } })] });
    const a = (await svc.getAll('u1')).accounts[0].analytics;
    expect(a.followers.status).toBe('syncing');
    expect(a.averageViews.status).toBe('syncing');
  });

  it('computes 30-day growth from the oldest snapshot in range', async () => {
    const { svc, client } = setup({ rows: [conn('youtube')], snapshots: [snap('youtube')] });
    const base = snap('youtube', { followers: 80, lifetime_views: 0, captured_at: ago(HOUR * 24 * 10) });
    const latestB = mockQueryBuilder({ data: [snap('youtube')], error: null });
    client.from
      .mockImplementationOnce(() => latestB)
      .mockImplementationOnce(() => mockQueryBuilder({ data: [base, snap('youtube')], error: null }));
    const a = (await svc.getAll('u1')).accounts[0].analytics;
    expect(a.followers.growth).toBe(25);
    expect(a.lifetimeViews.growth).toBeNull();
  });

  it('skips growth when the baseline query fails', async () => {
    const { svc, client } = setup({ rows: [conn('youtube')], snapshots: [snap('youtube')] });
    client.from
      .mockImplementationOnce(() => mockQueryBuilder({ data: [snap('youtube')], error: null }))
      .mockImplementationOnce(() => mockQueryBuilder({ data: null, error: { message: 'x' } }));
    expect((await svc.getAll('u1')).accounts[0].analytics.followers.growth).toBeNull();
  });

  it('returns one account', async () => {
    const { svc } = setup({ rows: [conn('youtube')], snapshots: [snap('youtube')] });
    expect((await svc.getOne('u1', 'youtube')).platform).toBe('youtube');
  });

  it('treats a missing snapshot table as empty and rethrows other errors', async () => {
    const missing = setup({ rows: [conn('youtube', { auth_status: 'pending' })], snapshots: { error: { message: 'relation does not exist', code: '42P01' } } });
    expect((await missing.svc.getAll('u1')).accounts[0].lastSyncedAt).toBeNull();
    const broken = setup({ rows: [conn('youtube')], snapshots: { error: { message: 'nope' } } });
    await expect(broken.svc.getAll('u1')).rejects.toThrow('nope');
  });

  it('builds daily history, last snapshot of each day', async () => {
    const day1a = { platform: 'youtube', followers: 1, lifetime_views: 10, published_videos: 1, captured_at: '2026-12-01T01:00:00Z' };
    const day1b = { ...day1a, followers: 2, captured_at: '2026-12-01T20:00:00Z' };
    const day2 = { platform: 'youtube', followers: null, lifetime_views: null, autoclipr_views: 5, published_videos: null, autoclipr_published: 3, captured_at: '2026-12-02T01:00:00Z' };
    const ig = { platform: 'instagram', captured_at: '2026-12-02T01:00:00Z' };
    const { svc, client } = setup({ snapshots: [day1a, day1b, day2, ig] });
    const res = await svc.history('u1', '7d');
    expect(res.available).toBe(true);
    expect(res.series.youtube).toEqual([
      { date: '2026-12-01', followers: 2, views: 10, published: 1 },
      { date: '2026-12-02', followers: null, views: 5, published: 3 },
    ]);
    expect(res.series.instagram).toEqual([{ date: '2026-12-02', followers: null, views: null, published: null }]);
    const all = await svc.history('u1', 'all');
    expect(all.range).toBe('all');
    expect(client.from).toHaveBeenCalledWith('social_account_snapshots');
  });

  it('reports history query errors and unavailable trends', async () => {
    const broken = setup({ snapshots: { error: { message: 'bad' } } });
    await expect(broken.svc.history('u1', '30d')).rejects.toThrow('bad');
    const empty = setup({ snapshots: [] });
    expect(await empty.svc.history('u1', 'bogus' as never)).toMatchObject({ available: false });
  });

  describe('cron', () => {
    it('syncs stale authorized accounts and skips fresh ones', async () => {
      fetchMock.mockResolvedValue(ytChannel());
      const s = setup({
        rows: [conn('youtube'), conn('instagram')],
        cronRows: { data: [{ user_id: 'u1', platform: 'youtube' }, { user_id: 'u1', platform: 'instagram' }], error: null },
        snapshots: [snap('instagram', { captured_at: ago(HOUR) })],
      });
      await s.svc.syncAllAccounts();
      expect(s.inserts).toHaveLength(1);
    });

    it('logs per-account failures and query errors', async () => {
      const s = setup({ cronRows: { data: [{ user_id: 'u1', platform: 'youtube' }], error: null }, snapshots: { error: { message: 'x' } } });
      await expect(s.svc.syncAllAccounts()).resolves.toBeUndefined();
      const q = setup({ cronRows: { data: null, error: { message: 'down' } } });
      await expect(q.svc.syncAllAccounts()).resolves.toBeUndefined();
      const m = setup({ cronRows: { data: null, error: { message: 'relation does not exist' } } });
      await expect(m.svc.syncAllAccounts()).resolves.toBeUndefined();
      const none = setup({ cronRows: { data: null, error: null } });
      await expect(none.svc.syncAllAccounts()).resolves.toBeUndefined();
    });
  });
});

describe('SocialAccountsController', () => {
  const user = { sub: 'u1' } as never;
  const svc = {
    getAll: jest.fn(async () => ({ accounts: [] })),
    getOne: jest.fn(async () => ({ platform: 'youtube' })),
    history: jest.fn(async () => ({ available: false })),
    sync: jest.fn(async () => ({ accounts: [{ platform: 'youtube' }] })),
  };
  const ctrl = new SocialAccountsController(svc as never);

  it('routes to the service', async () => {
    expect((await ctrl.all(user)).data).toEqual({ accounts: [] });
    await ctrl.history(user, '90d');
    expect(svc.history).toHaveBeenLastCalledWith('u1', '90d');
    await ctrl.history(user, 'nope');
    expect(svc.history).toHaveBeenLastCalledWith('u1', '30d');
    await ctrl.history(user);
    await ctrl.syncAll(user);
    expect(svc.sync).toHaveBeenLastCalledWith('u1');
    expect((await ctrl.one(user, 'youtube')).data).toEqual({ platform: 'youtube' });
    expect((await ctrl.syncOne(user, 'youtube')).data).toEqual({ platform: 'youtube' });
    svc.sync.mockResolvedValueOnce({ accounts: [] });
    expect((await ctrl.syncOne(user, 'instagram')).data).toBeNull();
  });

  it('rejects platforms without analytics', async () => {
    await expect(ctrl.one(user, 'tiktok')).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.syncOne(user, 'x')).rejects.toBeInstanceOf(BadRequestException);
  });
});
