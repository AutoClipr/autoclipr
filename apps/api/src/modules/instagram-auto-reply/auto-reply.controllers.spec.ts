import { UnauthorizedException } from '@nestjs/common';
import { AutoReplyController } from './auto-reply.controller';
import { AutoReplyPublicController } from './auto-reply-public.controller';

const user = { sub: 'u1' } as never;

describe('AutoReplyController', () => {
  const service = {
    overview: jest.fn().mockResolvedValue({ o: 1 }),
    create: jest.fn().mockResolvedValue({ id: 'n' }),
    reorder: jest.fn().mockResolvedValue({ reordered: 1 }),
    get: jest.fn().mockResolvedValue({ id: 'a' }),
    update: jest.fn().mockResolvedValue({ id: 'a' }),
    duplicate: jest.fn().mockResolvedValue({ id: 'd' }),
    setStatus: jest.fn().mockResolvedValue({ id: 'a' }),
    remove: jest.fn().mockResolvedValue({ deleted: true }),
  };
  const accounts = {
    getOAuthUrl: jest.fn().mockReturnValue({ url: 'u' }),
    sync: jest.fn().mockResolvedValue({ id: 'acc' }),
    disconnect: jest.fn().mockResolvedValue({ disconnected: true }),
    listMedia: jest.fn().mockResolvedValue([]),
  };
  const c = new AutoReplyController(service as never, accounts as never);

  it('delegates every route', async () => {
    expect((await c.overview(user)).data).toEqual({ o: 1 });
    expect(c.oauthUrl(user).data).toEqual({ url: 'u' });
    expect((await c.sync(user)).data).toEqual({ id: 'acc' });
    expect((await c.disconnect(user)).data).toEqual({ disconnected: true });
    await c.media(user, '1');
    await c.media(user, 'true');
    await c.media(user, undefined);
    expect(accounts.listMedia.mock.calls.map((x) => x[1])).toEqual([true, true, false]);
    expect((await c.create(user, {} as never)).data).toEqual({ id: 'n' });
    expect((await c.reorder(user, { ids: ['a'] })).data).toEqual({ reordered: 1 });
    expect((await c.get(user, 'a')).data).toEqual({ id: 'a' });
    expect((await c.update(user, 'a', {} as never)).data).toEqual({ id: 'a' });
    expect((await c.duplicate(user, 'a')).data).toEqual({ id: 'd' });
    expect((await c.setStatus(user, 'a', { status: 'paused' })).data).toEqual({ id: 'a' });
    expect(service.setStatus).toHaveBeenCalledWith('u1', 'a', 'paused');
    expect((await c.remove(user, 'a')).data).toEqual({ deleted: true });
  });
});

describe('AutoReplyPublicController', () => {
  const accounts = { handleCallback: jest.fn().mockResolvedValue('https://web/instagram-auto-reply?connected=success') };
  const webhooks = {
    verifyChallenge: jest.fn().mockReturnValue('42'),
    verifySignature: jest.fn().mockReturnValue(true),
    handle: jest.fn().mockResolvedValue({ queued: 1, seen: 0 }),
    trackClick: jest.fn().mockResolvedValue('https://dest'),
  };
  const config = { get: jest.fn().mockReturnValue('https://web') };
  const c = new AutoReplyPublicController(accounts as never, webhooks as never, config as never);
  const res = () => {
    const r = { redirect: jest.fn(), type: jest.fn(), send: jest.fn(), setHeader: jest.fn() };
    r.type.mockReturnValue(r);
    return r;
  };

  it('handles the OAuth callback', async () => {
    const r = res();
    await c.callback('code', 'state', undefined, r as never);
    expect(r.redirect).toHaveBeenCalledWith('https://web/instagram-auto-reply?connected=success');
    await c.callback(undefined, 'state', 'access_denied', r as never);
    expect(r.redirect).toHaveBeenLastCalledWith('https://web/instagram-auto-reply?connected=error&reason=denied');
    await c.callback(undefined, undefined, undefined, r as never);
    expect(r.redirect).toHaveBeenLastCalledWith('https://web/instagram-auto-reply?connected=error');
    config.get.mockReturnValueOnce(undefined);
    await c.callback(undefined, undefined, undefined, r as never);
    expect(r.redirect).toHaveBeenLastCalledWith('http://localhost:3000/instagram-auto-reply?connected=error');
  });

  it('verifies and receives webhooks', async () => {
    const r = res();
    c.verify('subscribe', 'v', '42', r as never);
    expect(r.send).toHaveBeenCalledWith('42');
    expect(await c.receive({ rawBody: Buffer.from('{}') } as never, 'sha256=x', { object: 'instagram' })).toEqual({ queued: 1, seen: 0 });
    webhooks.verifySignature.mockReturnValueOnce(false);
    await expect(c.receive({} as never, undefined, {})).rejects.toThrow(UnauthorizedException);
  });

  it('redirects tracked links', async () => {
    const r = res();
    await c.redirect('slug', { ip: '1', headers: { 'user-agent': 'x', referer: 'y' } } as never, r as never);
    expect(webhooks.trackClick).toHaveBeenCalledWith('slug', { ip: '1', userAgent: 'x', referer: 'y' });
    expect(r.redirect).toHaveBeenCalledWith(302, 'https://dest');
    webhooks.trackClick.mockResolvedValueOnce(null);
    await c.redirect('nope', { headers: {} } as never, r as never);
    expect(r.redirect).toHaveBeenLastCalledWith(302, 'https://web');
    webhooks.trackClick.mockResolvedValueOnce(null);
    config.get.mockReturnValueOnce(undefined);
    await c.redirect('nope', { headers: {} } as never, r as never);
    expect(r.redirect).toHaveBeenLastCalledWith(302, 'http://localhost:3000');
  });
});
