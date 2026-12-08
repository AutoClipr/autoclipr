import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { InstagramApiError, InstagramGraphClient } from './instagram-graph.client';

jest.mock('../../common/utils/fetch-with-timeout.util', () => ({ fetchWithTimeout: jest.fn() }));
const fetchMock = fetchWithTimeout as jest.Mock;
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

describe('InstagramGraphClient', () => {
  const client = new InstagramGraphClient();
  beforeEach(() => fetchMock.mockReset());

  it('exchanges a code and normalises permissions', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 's', permissions: ['a', 'b'] }));
    expect(await client.exchangeCode({ appId: '1', appSecret: 'x', redirectUri: 'r', code: 'c' })).toEqual({ accessToken: 's', permissions: ['a', 'b'] });
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 's', permissions: 'a,b' }));
    expect((await client.exchangeCode({ appId: '1', appSecret: 'x', redirectUri: 'r', code: 'c' })).permissions).toEqual(['a', 'b']);
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 's' }));
    expect((await client.exchangeCode({ appId: '1', appSecret: 'x', redirectUri: 'r', code: 'c' })).permissions).toEqual([]);
    fetchMock.mockResolvedValueOnce(reply(200, {}));
    await expect(client.exchangeCode({ appId: '1', appSecret: 'x', redirectUri: 'r', code: 'c' })).rejects.toThrow('did not return');
  });

  it('maps Instagram errors', async () => {
    fetchMock.mockResolvedValueOnce(reply(400, { error: { message: 'bad', code: 190 } }));
    const err = (await client.profile('t').catch((e) => e)) as InstagramApiError;
    expect(err).toBeInstanceOf(InstagramApiError);
    expect(err.tokenInvalid).toBe(true);
    fetchMock.mockResolvedValueOnce(reply(400, { error_message: 'nope', code: 36 }));
    expect(((await client.profile('t').catch((e) => e)) as InstagramApiError).message).toBe('nope');
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => { throw new Error('html'); } });
    const plain = (await client.profile('t').catch((e) => e)) as InstagramApiError;
    expect(plain.message).toContain('500');
    expect(plain.code).toBeNull();
    expect(plain.tokenInvalid).toBe(false);
  });

  it('long-lived and refreshed tokens', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 'L', expires_in: 60 }));
    const long = await client.longLivedToken('x', 's');
    expect(long.accessToken).toBe('L');
    expect(long.expiresAt).not.toBeNull();
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 'R' }));
    expect(await client.refreshToken('L')).toEqual({ accessToken: 'R', expiresAt: null });
  });

  it('reads the profile, preferring user_id', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { id: 'app', user_id: 123, username: 'me', account_type: 'BUSINESS' }));
    expect(await client.profile('t')).toEqual({ igUserId: '123', username: 'me', name: null, accountType: 'BUSINESS', profilePictureUrl: null });
    fetchMock.mockResolvedValueOnce(reply(200, { id: 'app', name: 'N', profile_picture_url: 'p' }));
    expect(await client.profile('t')).toMatchObject({ igUserId: 'app', username: null, name: 'N', profilePictureUrl: 'p' });
  });

  it('lists media with thumbnails', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(200, {
        data: [
          { id: '1', media_type: 'VIDEO', thumbnail_url: 'th', timestamp: 't', like_count: 1, comments_count: 2, caption: 'c', permalink: 'p', media_product_type: 'REELS' },
          { id: '2', media_type: 'IMAGE', media_url: 'img' },
          { id: '3', media_type: 'VIDEO' },
          { id: '4' },
        ],
      }),
    );
    const media = await client.listMedia('t');
    expect(media.map((m) => m.thumbnail_url)).toEqual(['th', 'img', null, null]);
    expect(media[0]).toMatchObject({ caption: 'c', like_count: 1, comments_count: 2, posted_at: 't' });
    fetchMock.mockResolvedValueOnce(reply(200, {}));
    expect(await client.listMedia('t')).toEqual([]);
  });

  it('subscribes and unsubscribes webhooks', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { success: true }));
    expect(await client.subscribeWebhooks('t')).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toContain('subscribed_fields=comments%2Cmessages%2Cmessaging_seen');
    fetchMock.mockResolvedValueOnce(reply(200, {}));
    expect(await client.subscribeWebhooks('t')).toBe(false);
    fetchMock.mockResolvedValueOnce(reply(200, { success: true }));
    await client.unsubscribeWebhooks('t');
    expect(fetchMock.mock.calls[2][1]).toEqual({ method: 'DELETE' });
  });
});
