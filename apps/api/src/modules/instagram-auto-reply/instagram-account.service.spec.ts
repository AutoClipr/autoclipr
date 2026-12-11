import { BadRequestException, NotFoundException } from '@nestjs/common';
import { InstagramAccountService } from './instagram-account.service';
import { InstagramApiError } from './instagram-graph.client';

const account = { id: 'acc', user_id: 'u1', ig_user_id: 'ig1', username: 'me', status: 'connected', webhook_subscribed: true } as never;
const token = { account_id: 'acc', access_token: 'tok', token_expires_at: null, scopes: [] };

function setup(cfg: Record<string, string> = {}) {
  const config = { get: jest.fn((k: string) => ({ metaAppId: 'app', metaAppSecret: 'sec', jwtSecret: 'jwt', webAppUrl: 'https://web', apiPublicUrl: 'https://api', ...cfg })[k]) };
  const repo = {
    getAccount: jest.fn().mockResolvedValue(account),
    getAccountByIgUserId: jest.fn().mockResolvedValue(null),
    getToken: jest.fn().mockResolvedValue(token),
    saveAccount: jest.fn().mockResolvedValue(account),
    saveToken: jest.fn(),
    deleteToken: jest.fn(),
    updateAccount: jest.fn(),
    upsertMedia: jest.fn(),
    listMedia: jest.fn().mockResolvedValue([{ ig_media_id: 'm' }]),
    pauseActiveForAccount: jest.fn(),
    tokensExpiringBefore: jest.fn().mockResolvedValue([]),
  };
  const graph = {
    exchangeCode: jest.fn().mockResolvedValue({ accessToken: 'short', permissions: [] }),
    longLivedToken: jest.fn().mockResolvedValue({ accessToken: 'long', expiresAt: '2027-01-01T00:00:00Z' }),
    refreshToken: jest.fn().mockResolvedValue({ accessToken: 'fresh', expiresAt: 'later' }),
    profile: jest.fn().mockResolvedValue({ igUserId: 'ig1', username: 'me', name: null, accountType: 'BUSINESS', profilePictureUrl: null }),
    listMedia: jest.fn().mockResolvedValue([]),
    subscribeWebhooks: jest.fn().mockResolvedValue(true),
    unsubscribeWebhooks: jest.fn().mockResolvedValue(undefined),
  };
  const fb = {
    exchangeCode: jest.fn().mockResolvedValue('fbshort'),
    longLivedUserToken: jest.fn().mockResolvedValue('fblong'),
    grantedPermissions: jest.fn().mockResolvedValue([
      'instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages', 'pages_show_list',
    ]),
    findLinkedAccount: jest.fn().mockResolvedValue({
      pageId: 'page1',
      pageToken: 'pagetok',
      profile: { igUserId: 'ig1', username: 'me', name: null, accountType: 'BUSINESS', profilePictureUrl: null },
    }),
    profile: jest.fn().mockResolvedValue({ igUserId: 'ig1', username: 'me2', name: null, accountType: 'BUSINESS', profilePictureUrl: null }),
    listMedia: jest.fn().mockResolvedValue([]),
    subscribePage: jest.fn().mockResolvedValue(true),
    unsubscribePage: jest.fn().mockResolvedValue(undefined),
  };
  const users = { getById: jest.fn().mockResolvedValue({ email: 'u@example.com', full_name: '', email_notifications_enabled: true }) };
  const email = { sendAutoReplyPaused: jest.fn() };
  const svc = new InstagramAccountService(repo as never, graph as never, fb as never, config as never, users as never, email as never);
  return { svc, repo, graph, fb, users, email };
}

describe('InstagramAccountService', () => {
  it('builds the OAuth URL with the auto-reply scopes', () => {
    const { svc } = setup();
    const { url } = svc.getOAuthUrl('u1');
    expect(url).toContain('https://api.instagram.com/oauth/authorize?');
    expect(url).toContain('instagram_business_manage_comments%2Cinstagram_business_manage_messages');
    expect(url).toContain(encodeURIComponent('https://api/api/v1/instagram-auto-reply/oauth/callback'));
    expect(setup({ instagramAutoReplyRedirectUri: 'https://x/cb' }).svc.redirectUri()).toBe('https://x/cb');
    expect(() => setup({ metaAppId: '' }).svc.getOAuthUrl('u1')).toThrow(BadRequestException);
  });

  it('signs and verifies state', () => {
    const { svc } = setup();
    const state = new URL(svc.getOAuthUrl('u1').url).searchParams.get('state')!;
    expect(svc.verifyState(state)).toBe('u1');
    expect(() => svc.verifyState(state, Date.now() + 60 * 60 * 1000)).toThrow('expired');
    expect(() => svc.verifyState(`${state}x`)).toThrow('Invalid');
    expect(() => svc.verifyState('nodot')).toThrow('Invalid');
    expect(() => svc.verifyState('')).toThrow('Invalid');
    // Falls back to the app secret when no JWT secret is set.
    const other = setup({ jwtSecret: '' }).svc;
    expect(other.verifyState(new URL(other.getOAuthUrl('u2').url).searchParams.get('state')!)).toBe('u2');
  });

  it('connects an account on callback', async () => {
    const { svc, repo, graph } = setup();
    const state = new URL(svc.getOAuthUrl('u1').url).searchParams.get('state')!;
    expect(await svc.handleCallback('code', state)).toBe('https://web/instagram-auto-reply?connected=success');
    expect(repo.saveAccount).toHaveBeenCalledWith('u1', expect.objectContaining({ igUserId: 'ig1' }), expect.objectContaining({ accessToken: 'long' }));
    expect(graph.subscribeWebhooks).toHaveBeenCalledWith('long');
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', { webhook_subscribed: true, last_error: null });
  });

  it('reports callback failures', async () => {
    const { svc, repo, graph } = setup();
    const state = new URL(svc.getOAuthUrl('u1').url).searchParams.get('state')!;
    expect(await svc.handleCallback('code', 'bad.state')).toContain('reason=state');

    graph.exchangeCode.mockResolvedValueOnce({ accessToken: 's', permissions: ['instagram_business_basic'] });
    expect(await svc.handleCallback('code', state)).toContain('reason=permissions');

    repo.getAccountByIgUserId.mockResolvedValueOnce({ user_id: 'someone-else' });
    expect(await svc.handleCallback('code', state)).toContain('reason=in_use');

    graph.longLivedToken.mockRejectedValueOnce(new Error('down'));
    expect(await svc.handleCallback('code', state)).toBe('https://web/instagram-auto-reply?connected=error&reason=step_token&detail=down');

    graph.subscribeWebhooks.mockRejectedValueOnce(new Error('no perms'));
    graph.listMedia.mockRejectedValueOnce(new Error('media down'));
    graph.exchangeCode.mockResolvedValueOnce({ accessToken: 's', permissions: ['instagram_business_basic', 'instagram_business_manage_comments', 'instagram_business_manage_messages'] });
    expect(await svc.handleCallback('code', state)).toContain('connected=success');
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', { webhook_subscribed: false, last_error: 'Webhook subscription failed: no perms' });
  });

  it('requires a connected account with a token', async () => {
    const { svc, repo } = setup();
    await expect(svc.requireConnected('u1')).resolves.toEqual({ account, token });
    repo.getToken.mockResolvedValueOnce(null);
    await expect(svc.requireConnected('u1')).rejects.toThrow(BadRequestException);
    repo.getAccount.mockResolvedValueOnce({ ...(account as object), status: 'disconnected' });
    await expect(svc.requireConnected('u1')).rejects.toThrow('Reconnect');
    repo.getAccount.mockResolvedValueOnce(null);
    await expect(svc.requireConnected('u1')).rejects.toThrow(NotFoundException);
    expect(await svc.getAccount('u1')).toBe(account);
  });

  it('syncs profile, media, token and webhooks', async () => {
    const { svc, repo, graph } = setup();
    await svc.sync('u1');
    expect(graph.refreshToken).not.toHaveBeenCalled();
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', expect.objectContaining({ username: 'me', last_error: null }));
    expect(graph.subscribeWebhooks).not.toHaveBeenCalled();

    repo.getToken.mockResolvedValueOnce({ ...token, token_expires_at: new Date(Date.now() + 1000).toISOString() });
    repo.getAccount.mockResolvedValueOnce({ ...(account as object), webhook_subscribed: false });
    await svc.sync('u1');
    expect(graph.refreshToken).toHaveBeenCalledWith('tok');
    expect(repo.saveToken).toHaveBeenCalledWith('acc', 'fresh', 'later');
    expect(graph.subscribeWebhooks).toHaveBeenCalledWith('fresh');
  });

  it('pauses automations and emails when the token is revoked', async () => {
    const { svc, repo, graph, email } = setup();
    graph.profile.mockRejectedValueOnce(new InstagramApiError('bad', 400, 190));
    await expect(svc.sync('u1')).rejects.toThrow('revoked');
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', { status: 'token_revoked', last_error: expect.any(String) });
    expect(repo.deleteToken).toHaveBeenCalledWith('acc');
    expect(repo.pauseActiveForAccount).toHaveBeenCalledWith('acc', 'token_revoked');
    expect(email.sendAutoReplyPaused).toHaveBeenCalledWith('u@example.com', expect.objectContaining({ userName: 'u', username: 'me' }));
  });

  it('records other sync errors', async () => {
    const { svc, repo, graph } = setup();
    graph.listMedia.mockRejectedValueOnce(new Error('slow'));
    await expect(svc.listMedia('u1', true)).rejects.toThrow('Instagram sync failed: slow');
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', { last_error: 'slow' });
    expect(await svc.listMedia('u1', false)).toEqual([{ ig_media_id: 'm' }]);
    expect(await svc.listMedia('u1', true)).toEqual([{ ig_media_id: 'm' }]);
  });

  it('skips or survives the paused email', async () => {
    const { svc, users, email } = setup();
    users.getById.mockResolvedValueOnce({ email: 'u@example.com', email_notifications_enabled: false });
    await svc.markRevoked({ ...(account as object), username: null } as never, 'x');
    expect(email.sendAutoReplyPaused).not.toHaveBeenCalled();
    users.getById.mockResolvedValueOnce({ email: 'u@example.com', full_name: 'Full' });
    email.sendAutoReplyPaused.mockRejectedValueOnce(new Error('smtp'));
    await expect(svc.markRevoked({ ...(account as object), username: null } as never, 'x')).resolves.toBeUndefined();
    expect(email.sendAutoReplyPaused).toHaveBeenCalledWith('u@example.com', expect.objectContaining({ userName: 'Full', username: 'your account' }));
  });

  it('disconnects', async () => {
    const { svc, repo, graph } = setup();
    expect(await svc.disconnect('u1')).toEqual({ disconnected: true });
    expect(graph.unsubscribeWebhooks).toHaveBeenCalledWith('tok');
    expect(repo.pauseActiveForAccount).toHaveBeenCalledWith('acc', 'disconnected');
    expect(repo.updateAccount).toHaveBeenCalledWith('acc', { status: 'disconnected', webhook_subscribed: false });

    graph.unsubscribeWebhooks.mockRejectedValueOnce(new Error('gone'));
    await expect(svc.disconnect('u1')).resolves.toEqual({ disconnected: true });
    repo.getToken.mockResolvedValueOnce(null);
    await expect(svc.disconnect('u1')).resolves.toEqual({ disconnected: true });
    repo.getAccount.mockResolvedValueOnce(null);
    expect(await svc.disconnect('u1')).toEqual({ disconnected: false });
  });

  it('refreshes expiring tokens', async () => {
    const { svc, repo, graph } = setup();
    repo.tokensExpiringBefore.mockResolvedValueOnce([token, { ...token, account_id: 'b' }]);
    graph.refreshToken.mockResolvedValueOnce({ accessToken: 'n', expiresAt: 'e' }).mockRejectedValueOnce(new Error('revoked'));
    expect(await svc.refreshExpiringTokens()).toBe(1);
    repo.tokensExpiringBefore.mockRejectedValueOnce(new Error('db'));
    expect(await svc.refreshExpiringTokens()).toBe(0);
  });

  describe('Facebook Login path', () => {
    it('builds the dialog URL with a config_id when set, scopes otherwise', () => {
      const withConfig = setup({ facebookAppId: 'fbapp', facebookAppSecret: 'fbsec', instagramAutoReplyFbConfigId: 'cfg1' }).svc.getFbOAuthUrl('u1').url;
      expect(withConfig).toContain('https://www.facebook.com/v21.0/dialog/oauth?');
      expect(withConfig).toContain('client_id=fbapp');
      expect(withConfig).toContain('config_id=cfg1');
      expect(withConfig).not.toContain('scope=');
      expect(withConfig).toContain(encodeURIComponent('https://api/api/v1/instagram-auto-reply/oauth/fb-callback'));

      const withScopes = setup({ facebookAppId: 'fbapp', facebookAppSecret: 'fbsec' }).svc.getFbOAuthUrl('u1').url;
      expect(withScopes).toContain('instagram_manage_comments');
      expect(() => setup({ metaAppId: '', metaAppSecret: '' }).svc.getFbOAuthUrl('u1')).toThrow(BadRequestException);
    });

    it('stores the Page token and subscribes the Page', async () => {
      const { svc, repo, fb } = setup({ facebookAppId: 'fbapp', facebookAppSecret: 'fbsec' });
      const state = (svc.getFbOAuthUrl('u1').url.match(/state=([^&]+)/) ?? [])[1];
      const to = await svc.handleFbCallback('code', decodeURIComponent(state));
      expect(to).toBe('https://web/instagram-auto-reply?connected=success');
      expect(repo.saveAccount).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({ igUserId: 'ig1' }),
        expect.objectContaining({ accessToken: 'pagetok', expiresAt: null }),
        { provider: 'facebook', pageId: 'page1' },
      );
      expect(fb.subscribePage).toHaveBeenCalledWith('page1', 'pagetok');
      expect(fb.listMedia).toHaveBeenCalledWith('ig1', 'pagetok');
    });

    it('reports a missing linked Page and missing permissions', async () => {
      const a = setup();
      a.fb.findLinkedAccount.mockResolvedValue(null);
      const s1 = decodeURIComponent((a.svc.getFbOAuthUrl('u1').url.match(/state=([^&]+)/) ?? [])[1]);
      expect(await a.svc.handleFbCallback('code', s1)).toContain('reason=no_page');

      const b = setup();
      b.fb.grantedPermissions.mockResolvedValue(['pages_show_list']);
      const s2 = decodeURIComponent((b.svc.getFbOAuthUrl('u1').url.match(/state=([^&]+)/) ?? [])[1]);
      expect(await b.svc.handleFbCallback('code', s2)).toContain('reason=permissions');
    });

    it('syncs and disconnects through graph.facebook.com for Page tokens', async () => {
      const { svc, repo, fb, graph } = setup();
      repo.getToken.mockResolvedValue({ ...token, auth_provider: 'facebook', page_id: 'page1' });
      await svc.sync('u1');
      expect(fb.profile).toHaveBeenCalledWith('ig1', 'tok');
      expect(graph.profile).not.toHaveBeenCalled();
      expect(graph.refreshToken).not.toHaveBeenCalled();
      await svc.disconnect('u1');
      expect(fb.unsubscribePage).toHaveBeenCalledWith('page1', 'tok');
    });
  });
});
