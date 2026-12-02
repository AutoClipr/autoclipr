import * as crypto from 'crypto';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PlatformsService } from './platforms.service';
import { PlatformsRepository } from './platforms.repository';
import { UsersRepository } from '../users/users.repository';

type ConfigMap = Record<string, string | undefined>;

function makeConfig(map: ConfigMap) {
  return { get: jest.fn((key: string) => map[key]) };
}

function makeRepo() {
  return {
    listByUser: jest.fn(),
    getByPlatform: jest.fn(),
    upsert: jest.fn(),
    saveOAuthTokens: jest.fn(),
    mergeMetadata: jest.fn(),
    updateAccessToken: jest.fn(),
    delete: jest.fn(),
    deleteByAccount: jest.fn(),
  } as unknown as jest.Mocked<PlatformsRepository>;
}

function makeUsersRepo() {
  return {
    upsertFromAuth: jest.fn(),
    getById: jest.fn(),
  } as unknown as jest.Mocked<UsersRepository>;
}

function makeEmail() {
  return { sendPlatformConnected: jest.fn().mockResolvedValue(undefined) };
}

const FULL_CONFIG: ConfigMap = {
  googleClientId: 'google-client-id',
  googleClientSecret: 'google-client-secret',
  metaAppId: 'meta-app-id',
  metaAppSecret: 'meta-app-secret',
  webAppUrl: 'https://app.example.com',
  apiPublicUrl: 'https://api.example.com',
  googleRedirectUri: undefined,
  metaRedirectUri: undefined,
  jwtSecret: 'test-secret',
};

describe('PlatformsService', () => {
  let repo: jest.Mocked<PlatformsRepository>;
  let usersRepo: jest.Mocked<UsersRepository>;
  let email: ReturnType<typeof makeEmail>;
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;

  beforeEach(() => {
    repo = makeRepo();
    usersRepo = makeUsersRepo();
    email = makeEmail();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function makeService(config: ConfigMap = FULL_CONFIG) {
    return new PlatformsService(
      repo,
      makeConfig(config) as never,
      usersRepo,
      email as never,
    );
  }

  describe('list', () => {
    it('maps platform label, can_post, and oauth_available per row', async () => {
      repo.listByUser.mockResolvedValue([
        {
          id: '1',
          user_id: 'u1',
          platform: 'youtube',
          account_name: 'Chan',
          account_id: 'c1',
          token_expires_at: null,
          auth_status: 'authorized',
          metadata: {},
          created_at: 'c',
          updated_at: 'u',
          has_tokens: true,
        } as never,
        {
          id: '2',
          user_id: 'u1',
          platform: 'tiktok',
          account_name: null,
          account_id: null,
          token_expires_at: null,
          auth_status: 'connected',
          metadata: {},
          created_at: 'c',
          updated_at: 'u',
          has_tokens: false,
        } as never,
      ]);

      const service = makeService();
      const result = await service.list('u1');

      expect(result).toEqual([
        expect.objectContaining({
          platform: 'youtube',
          platform_label: 'YouTube Shorts',
          can_post: true,
          oauth_available: true,
        }),
        expect.objectContaining({
          platform: 'tiktok',
          platform_label: 'TikTok',
          can_post: false,
          oauth_available: false,
        }),
      ]);
    });

    describe('avatars', () => {
      const row = (over: Record<string, unknown> = {}) =>
        ({ platform: 'instagram', auth_status: 'authorized', has_tokens: true, metadata: {}, ...over }) as never;

      it('returns a fresh stored avatar without calling the platform', async () => {
        repo.listByUser.mockResolvedValue([row({ metadata: { avatar_url: 'https://a/x.jpg', avatar_fetched_at: new Date().toISOString() } })]);
        const [r] = await makeService().list('u1');
        expect(r.avatar_url).toBe('https://a/x.jpg');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('fetches and stores a missing Instagram avatar', async () => {
        repo.listByUser.mockResolvedValue([row()]);
        repo.getByPlatform.mockResolvedValue({ access_token: 'tok' } as never);
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ profile_picture_url: 'https://ig/p.jpg' }) });
        const [r] = await makeService().list('u1');
        expect(r.avatar_url).toBe('https://ig/p.jpg');
        expect(String(fetchMock.mock.calls[0][0])).toContain('fields=profile_picture_url');
        expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'instagram', {}, expect.objectContaining({ avatar_url: 'https://ig/p.jpg' }));
      });

      it('fetches a YouTube channel thumbnail', async () => {
        repo.listByUser.mockResolvedValue([row({ platform: 'youtube' })]);
        repo.getByPlatform.mockResolvedValue({ access_token: 'tok' } as never);
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ items: [{ snippet: { thumbnails: { default: { url: 'https://yt/d.jpg' } } } }] }) });
        const [r] = await makeService().list('u1');
        expect(r.avatar_url).toBe('https://yt/d.jpg');
      });

      it('keeps the old avatar and records the attempt when the fetch fails', async () => {
        repo.listByUser.mockResolvedValue([row({ metadata: { avatar_url: 'https://old', avatar_fetched_at: '2020-01-01T00:00:00Z' } })]);
        repo.getByPlatform.mockResolvedValue({ access_token: 'tok' } as never);
        fetchMock.mockResolvedValue({ ok: false });
        const [r] = await makeService().list('u1');
        expect(r.avatar_url).toBe('https://old');
        expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'instagram', expect.anything(), { avatar_tried_at: expect.any(String) });
      });

      it('skips recently tried, unauthorised and unsupported connections', async () => {
        repo.listByUser.mockResolvedValue([
          row({ metadata: { avatar_tried_at: new Date().toISOString() } }),
          row({ auth_status: 'connected' }),
          row({ platform: 'facebook' }),
        ]);
        const rows = await makeService().list('u1');
        expect(rows.map((r) => r.avatar_url)).toEqual([null, null, null]);
        expect(repo.getByPlatform).not.toHaveBeenCalled();
      });

      it('renews an expired YouTube token before fetching, even right after a failed try', async () => {
        repo.listByUser.mockResolvedValue([
          row({ platform: 'youtube', token_expires_at: '2020-01-01T00:00:00Z', metadata: { avatar_tried_at: new Date().toISOString() } }),
        ]);
        repo.getByPlatform.mockResolvedValue({ access_token: 'old', refresh_token: 'rt' } as never);
        fetchMock
          .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'new', expires_in: 3600 }) })
          .mockResolvedValueOnce({ ok: true, json: async () => ({ items: [{ snippet: { thumbnails: { medium: { url: 'https://yt/m.jpg' } } } }] }) });
        const [r] = await makeService().list('u1');
        expect(repo.updateAccessToken).toHaveBeenCalledWith('u1', 'youtube', 'new', expect.any(String));
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer new');
        expect(r.avatar_url).toBe('https://yt/m.jpg');
      });

      it('gives up quietly when Google refuses the refresh', async () => {
        repo.listByUser.mockResolvedValue([row({ platform: 'youtube', token_expires_at: '2020-01-01T00:00:00Z' })]);
        repo.getByPlatform.mockResolvedValue({ access_token: 'old', refresh_token: 'rt' } as never);
        fetchMock.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({}) });
        const [r] = await makeService().list('u1');
        expect(r.avatar_url).toBeNull();
        expect(repo.updateAccessToken).not.toHaveBeenCalled();
      });

      it('skips a recent failed try when the token is still valid', async () => {
        repo.listByUser.mockResolvedValue([row({ platform: 'youtube', token_expires_at: '2999-01-01T00:00:00Z', metadata: { avatar_tried_at: new Date().toISOString() } })]);
        await makeService().list('u1');
        expect(repo.getByPlatform).not.toHaveBeenCalled();
      });

      it('survives a thrown fetch or repository error', async () => {
        repo.listByUser.mockResolvedValue([row({ platform: 'youtube' }), row()]);
        repo.getByPlatform.mockResolvedValueOnce({ access_token: 't' } as never).mockRejectedValueOnce(new Error('db'));
        fetchMock.mockRejectedValue(new Error('net'));
        const rows = await makeService().list('u1');
        expect(rows.map((r) => r.avatar_url)).toEqual([null, null]);
      });
    });

    it('falls back to raw platform value when label is unknown', async () => {
      repo.listByUser.mockResolvedValue([
        {
          platform: 'mystery',
          auth_status: 'connected',
          has_tokens: false,
        } as never,
      ]);
      const service = makeService();
      const result = await service.list('u1');
      expect(result[0].platform_label).toBe('mystery');
    });

    it('can_post is false when authorized but no tokens', async () => {
      repo.listByUser.mockResolvedValue([
        { platform: 'youtube', auth_status: 'authorized', has_tokens: false } as never,
      ]);
      const service = makeService();
      const result = await service.list('u1');
      expect(result[0].can_post).toBe(false);
    });
  });

  describe('connect', () => {
    // The plan check reads the profile first; default to a paid plan so these
    // tests exercise the rest of connect().
    beforeEach(() => {
      usersRepo.getById.mockResolvedValueOnce({ subscription_tier: 'creator' } as never);
    });

    it('refuses a platform the plan does not include', async () => {
      usersRepo.getById.mockReset();
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      const service = makeService();
      await expect(service.connect('u1', { platform: 'facebook' } as never, 'a@b.com')).rejects.toThrow(
        "Facebook publishing isn't included in the Starter plan",
      );
      expect(repo.upsert).not.toHaveBeenCalled();
    });

    it('rejects tiktok', async () => {
      const service = makeService();
      await expect(
        service.connect('u1', { platform: 'tiktok' } as never, 'a@b.com'),
      ).rejects.toThrow(BadRequestException);
      expect(repo.upsert).not.toHaveBeenCalled();
    });

    it('ensures profile exists and swallows upsertFromAuth failures', async () => {
      usersRepo.upsertFromAuth.mockRejectedValue(new Error('sync failed'));
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'Facebook',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        email_notifications_enabled: true,
        full_name: null,
      } as never);

      const service = makeService();
      await expect(
        service.connect('u1', { platform: 'facebook' } as never, 'a@b.com'),
      ).resolves.toBeDefined();
      expect(usersRepo.upsertFromAuth).toHaveBeenCalledWith('u1', 'a@b.com', '', '');
    });

    it('carries forward existing auth_status/tokens when previously authorized', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue({
        account_name: 'Existing',
        auth_status: 'authorized',
        access_token: 'tok',
        refresh_token: 'rtok',
        token_expires_at: 'exp',
      } as never);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'Existing',
        auth_status: 'authorized',
        has_tokens: true,
      } as never);
      usersRepo.getById.mockResolvedValue(null);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          auth_status: 'authorized',
          access_token: 'tok',
          refresh_token: 'rtok',
          token_expires_at: 'exp',
        }),
      );
    });

    it('downgrades to connected status when previously not authorized', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue({
        account_name: 'Existing',
        auth_status: 'connected',
        access_token: null,
      } as never);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'Existing',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue(null);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ auth_status: 'connected' }),
      );
    });

    it('sends platform-connected email for non-youtube platforms when notifications enabled', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'My FB',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        full_name: 'Al Ice',
        email_notifications_enabled: true,
      } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');
      // fire-and-forget email dispatch — flush microtasks
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).toHaveBeenCalledWith('a@b.com', {
        userName: 'Al Ice',
        platformName: 'Facebook',
        accountName: 'My FB',
      });
    });

    it('falls back to the platform label as accountName in the email when row.account_name is null', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: null,
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        full_name: null,
        email_notifications_enabled: true,
      } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).toHaveBeenCalledWith(
        'a@b.com',
        expect.objectContaining({ accountName: 'Facebook' }),
      );
    });

    it('does not send email when notifications are disabled', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'My FB',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        email_notifications_enabled: false,
      } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).not.toHaveBeenCalled();
    });

    it('does not send email when platform emails are turned off', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        account_name: 'My FB',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        email_notifications_enabled: true,
        platform_email_notifications: false,
      } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).not.toHaveBeenCalled();
    });

    it('does not send email when profile has no email', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue({ email: null } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).not.toHaveBeenCalled();
    });

    it('does not send email for youtube (sent after OAuth callback instead)', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'youtube',
        auth_status: 'connected',
        has_tokens: false,
      } as never);

      const service = makeService();
      await service.connect('u1', { platform: 'youtube' } as never, 'a@b.com');
      await Promise.resolve();

      // Only the plan check reads the profile; no email lookup for youtube.
      expect(usersRepo.getById).toHaveBeenCalledTimes(1);
      expect(email.sendPlatformConnected).not.toHaveBeenCalled();
    });

    it('includes a youtube oauth_url when configured', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'youtube',
        auth_status: 'connected',
        has_tokens: false,
      } as never);

      const service = makeService();
      const result = await service.connect('u1', { platform: 'youtube' } as never, 'a@b.com');

      expect(result.oauth_url).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
    });

    it('includes an instagram oauth_url when configured', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'instagram',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue(null);

      const service = makeService();
      const result = await service.connect('u1', { platform: 'instagram' } as never, 'a@b.com');

      expect(result.oauth_url).toContain('https://api.instagram.com/oauth/authorize?');
    });

    it('oauth_url is null when platform has no OAuth flow (facebook)', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'facebook',
        auth_status: 'connected',
        has_tokens: false,
      } as never);
      usersRepo.getById.mockResolvedValue(null);

      const service = makeService();
      const result = await service.connect('u1', { platform: 'facebook' } as never, 'a@b.com');

      expect(result.oauth_url).toBeNull();
    });

    it('oauth_url is null when youtube OAuth is not configured', async () => {
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null);
      repo.upsert.mockResolvedValue({
        platform: 'youtube',
        auth_status: 'connected',
        has_tokens: false,
      } as never);

      const service = makeService({ ...FULL_CONFIG, googleClientId: undefined });
      const result = await service.connect('u1', { platform: 'youtube' } as never, 'a@b.com');

      expect(result.oauth_url).toBeNull();
    });
  });

  describe('disconnect', () => {
    it('returns removed: true when deleted', async () => {
      repo.delete.mockResolvedValue(true);
      const service = makeService();
      await expect(service.disconnect('u1', 'youtube')).resolves.toEqual({ removed: true });
    });

    it('throws NotFoundException when nothing was deleted', async () => {
      repo.delete.mockResolvedValue(false);
      const service = makeService();
      await expect(service.disconnect('u1', 'youtube')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getYoutubeOAuthUrl', () => {
    it('returns a URL with the required scopes when configured', () => {
      const service = makeService();
      const { url } = service.getYoutubeOAuthUrl('u1');
      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      expect(parsed.searchParams.get('scope')).toBe(
        'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      );
      expect(parsed.searchParams.get('client_id')).toBe('google-client-id');
      expect(parsed.searchParams.get('access_type')).toBe('offline');
      expect(parsed.searchParams.get('prompt')).toBe('consent');
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('state')).toBeTruthy();
    });

    it('uses the configured redirect URI when set', () => {
      const service = makeService({ ...FULL_CONFIG, googleRedirectUri: 'https://custom/redirect' });
      const { url } = service.getYoutubeOAuthUrl('u1');
      expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://custom/redirect');
    });

    it('derives the redirect URI from apiPublicUrl when not explicitly configured', () => {
      const service = makeService(FULL_CONFIG);
      const { url } = service.getYoutubeOAuthUrl('u1');
      expect(new URL(url).searchParams.get('redirect_uri')).toBe(
        'https://api.example.com/api/v1/platforms/youtube/callback',
      );
    });

    it('throws BadRequestException when client id/secret missing', () => {
      const service = makeService({ ...FULL_CONFIG, googleClientId: undefined });
      expect(() => service.getYoutubeOAuthUrl('u1')).toThrow(BadRequestException);
    });
  });

  describe('getInstagramOAuthUrl', () => {
    it('returns a URL with the expected Instagram Login scopes', () => {
      const service = makeService();
      const { url } = service.getInstagramOAuthUrl('u1');
      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe('https://api.instagram.com/oauth/authorize');
      expect(parsed.searchParams.get('scope')).toBe(
        'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights',
      );
      expect(parsed.searchParams.get('client_id')).toBe('meta-app-id');
    });

    it('throws BadRequestException when meta app id/secret missing', () => {
      const service = makeService({ ...FULL_CONFIG, metaAppId: undefined });
      expect(() => service.getInstagramOAuthUrl('u1')).toThrow(BadRequestException);
    });

    it('uses the configured meta redirect URI when set', () => {
      const service = makeService({ ...FULL_CONFIG, metaRedirectUri: 'https://custom/ig' });
      const { url } = service.getInstagramOAuthUrl('u1');
      expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://custom/ig');
    });
  });

  describe('handleYoutubeCallback', () => {
    function makeState(service: PlatformsService, userId: string, platform = 'youtube') {
      return (service as never as { createOAuthState: (u: string, p: string) => string })[
        'createOAuthState'
      ](userId, platform);
    }

    it('exchanges the code, fetches channel metadata, saves tokens, and returns a success redirect', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            access_token: 'yt-access',
            refresh_token: 'yt-refresh',
            expires_in: 3600,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            items: [{ id: 'chan1', snippet: { title: 'My Channel' } }],
          }),
        });
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        full_name: null,
        email_notifications_enabled: true,
      } as never);

      const redirect = await service.handleYoutubeCallback('auth-code', state);

      expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://oauth2.googleapis.com/token', expect.objectContaining({ method: 'POST' }));
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        expect.objectContaining({
          headers: { Authorization: 'Bearer yt-access' },
          // Supplied by fetchWithTimeout — proves the call is time-bounded.
          signal: expect.any(AbortSignal),
        }),
      );
      expect(repo.saveOAuthTokens).toHaveBeenCalledWith('u1', 'youtube', {
        account_name: 'My Channel',
        account_id: 'chan1',
        avatar_url: null,
        access_token: 'yt-access',
        refresh_token: 'yt-refresh',
        token_expires_at: expect.any(String),
      });
      expect(redirect).toBe(
        'https://app.example.com/setup/platforms?from=oauth&platform=youtube&status=success',
      );

      // Fire-and-forget confirmation email — flush microtasks
      await Promise.resolve();
      await Promise.resolve();
      expect(email.sendPlatformConnected).toHaveBeenCalledWith('a@b.com', {
        userName: 'a',
        platformName: 'YouTube Shorts',
        accountName: 'My Channel',
      });
    });

    it('does not send a confirmation email when the profile has notifications disabled', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue({
        email: 'a@b.com',
        email_notifications_enabled: false,
      } as never);

      await service.handleYoutubeCallback('auth-code', state);
      await Promise.resolve();
      await Promise.resolve();

      expect(email.sendPlatformConnected).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when state is valid JSON but missing payload/sig fields', async () => {
      const service = makeService();
      const malformed = Buffer.from(JSON.stringify({ foo: 'bar' })).toString('base64url');
      await expect(service.handleYoutubeCallback('code', malformed)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('falls back to default channel name when channel metadata fetch fails', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ access_token: 'yt-access' }),
        })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleYoutubeCallback('auth-code', state);

      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'youtube',
        expect.objectContaining({ account_name: 'YouTube Channel', account_id: null }),
      );
    });

    it('swallows channel-metadata fetch exceptions and still saves tokens', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockRejectedValueOnce(new Error('network down'));
      usersRepo.getById.mockResolvedValue(null);

      await expect(service.handleYoutubeCallback('auth-code', state)).resolves.toBeDefined();
      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'youtube',
        expect.objectContaining({ account_name: 'YouTube Channel' }),
      );
    });

    it('throws BadRequestException when the state is invalid', async () => {
      const service = makeService();
      await expect(service.handleYoutubeCallback('code', 'not-a-valid-state')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when the state was signed for a different platform', async () => {
      const service = makeService();
      const state = makeState(service, 'u1', 'instagram');
      await expect(service.handleYoutubeCallback('code', state)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when the state signature does not match', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      const decoded = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
      decoded.sig = 'tampered';
      const tampered = Buffer.from(JSON.stringify(decoded)).toString('base64url');
      await expect(service.handleYoutubeCallback('code', tampered)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when Google token exchange fails', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      fetchMock.mockResolvedValueOnce({ ok: false, text: async () => 'invalid_grant' });
      await expect(service.handleYoutubeCallback('bad-code', state)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('falls back to localhost web URL when webAppUrl is not configured', async () => {
      const service = makeService({ ...FULL_CONFIG, webAppUrl: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      const redirect = await service.handleYoutubeCallback('code', state);

      expect(redirect).toBe(
        'http://localhost:3000/setup/platforms?from=oauth&platform=youtube&status=success',
      );
    });

    it('derives the google redirect URI from the localhost default when neither googleRedirectUri nor apiPublicUrl are set', async () => {
      const service = makeService({ ...FULL_CONFIG, googleRedirectUri: undefined, apiPublicUrl: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleYoutubeCallback('code', state);

      const exchangeCall = fetchMock.mock.calls[0];
      const body = exchangeCall[1].body as URLSearchParams;
      expect(body.get('redirect_uri')).toBe('http://localhost:8080/api/v1/platforms/youtube/callback');
    });

    it('sends empty-string client credentials to the google token endpoint when not configured', async () => {
      const service = makeService({ ...FULL_CONFIG, googleClientId: undefined, googleClientSecret: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleYoutubeCallback('code', state);

      const exchangeCall = fetchMock.mock.calls[0];
      const body = exchangeCall[1].body as URLSearchParams;
      expect(body.get('client_id')).toBe('');
      expect(body.get('client_secret')).toBe('');
    });

    it('sets token_expires_at to null when the Google token response omits expires_in', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'yt-access' }) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleYoutubeCallback('code', state);

      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'youtube',
        expect.objectContaining({ token_expires_at: null }),
      );
    });
  });

  describe('handleInstagramCallback', () => {
    function makeState(service: PlatformsService, userId: string, platform = 'instagram') {
      return (service as never as { createOAuthState: (u: string, p: string) => string })[
        'createOAuthState'
      ](userId, platform);
    }

    it('exchanges code, upgrades to long-lived token, fetches profile, and saves', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ access_token: 'long-tok', expires_in: 5184000 }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ id: 'ig1', username: 'creator' }),
        });
      usersRepo.getById.mockResolvedValue({
        email: 'creator@b.com',
        full_name: 'Creator Name',
        email_notifications_enabled: true,
      } as never);

      const redirect = await service.handleInstagramCallback('auth-code', state);

      expect(repo.saveOAuthTokens).toHaveBeenCalledWith('u1', 'instagram', {
        account_name: '@creator',
        account_id: 'ig1',
        avatar_url: null,
        access_token: 'long-tok',
        refresh_token: null,
        token_expires_at: expect.any(String),
      });
      expect(redirect).toBe(
        'https://app.example.com/setup/platforms?from=oauth&platform=instagram&status=success',
      );

      await Promise.resolve();
      await Promise.resolve();
      expect(email.sendPlatformConnected).toHaveBeenCalledWith('creator@b.com', {
        userName: 'Creator Name',
        platformName: 'Instagram Reels',
        accountName: '@creator',
      });
    });

    it('throws BadRequestException when state is valid JSON but missing payload/sig fields', async () => {
      const service = makeService();
      const malformed = Buffer.from(JSON.stringify({ foo: 'bar' })).toString('base64url');
      await expect(service.handleInstagramCallback('code', malformed)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('falls back to the short-lived token when long-lived exchange fails', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleInstagramCallback('auth-code', state);

      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'instagram',
        expect.objectContaining({
          account_name: 'Instagram Account',
          access_token: 'short-tok',
          token_expires_at: null,
        }),
      );
    });

    it('swallows profile-fetch exceptions and still saves tokens', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');

      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ access_token: 'long-tok', expires_in: 100 }),
        })
        .mockRejectedValueOnce(new Error('network down'));
      usersRepo.getById.mockResolvedValue(null);

      await expect(service.handleInstagramCallback('auth-code', state)).resolves.toBeDefined();
      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'instagram',
        expect.objectContaining({ account_name: 'Instagram Account' }),
      );
    });

    it('throws BadRequestException when the meta code exchange fails', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      fetchMock.mockResolvedValueOnce({ ok: false, text: async () => 'bad code' });
      await expect(service.handleInstagramCallback('bad-code', state)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when meta does not return an access token', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
      await expect(service.handleInstagramCallback('code', state)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException for an invalid state', async () => {
      const service = makeService();
      await expect(service.handleInstagramCallback('code', 'garbage')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('falls back to localhost web URL when webAppUrl is not configured', async () => {
      const service = makeService({ ...FULL_CONFIG, webAppUrl: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      const redirect = await service.handleInstagramCallback('code', state);

      expect(redirect).toBe(
        'http://localhost:3000/setup/platforms?from=oauth&platform=instagram&status=success',
      );
    });

    it('derives the meta redirect URI from the localhost default when neither metaRedirectUri nor apiPublicUrl are set', async () => {
      const service = makeService({ ...FULL_CONFIG, metaRedirectUri: undefined, apiPublicUrl: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleInstagramCallback('code', state);

      const exchangeCall = fetchMock.mock.calls[0];
      const body = exchangeCall[1].body as URLSearchParams;
      expect(body.get('redirect_uri')).toBe('http://localhost:8080/api/v1/platforms/instagram/callback');
    });

    it('sends empty-string client credentials to the meta token endpoint when not configured', async () => {
      const service = makeService({ ...FULL_CONFIG, metaAppId: undefined, metaAppSecret: undefined });
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleInstagramCallback('code', state);

      const exchangeCall = fetchMock.mock.calls[0];
      const body = exchangeCall[1].body as URLSearchParams;
      expect(body.get('client_id')).toBe('');
      expect(body.get('client_secret')).toBe('');
    });

    it('treats a missing expires_in on the long-lived exchange as expires_at: null and keeps the short-lived token if access_token is absent', async () => {
      const service = makeService();
      const state = makeState(service, 'u1');
      fetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-tok' }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: false });
      usersRepo.getById.mockResolvedValue(null);

      await service.handleInstagramCallback('code', state);

      expect(repo.saveOAuthTokens).toHaveBeenCalledWith(
        'u1',
        'instagram',
        expect.objectContaining({ access_token: 'short-tok', token_expires_at: null }),
      );
    });
  });

  describe('Meta deauthorize / data deletion', () => {
    const sign = (payload: object, secret = 'meta-app-secret') => {
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
      return `${sig}.${body}`;
    };
    const valid = () => sign({ algorithm: 'HMAC-SHA256', user_id: '1789', issued_at: 1 });

    it('deauthorize removes the Instagram connection for that account', async () => {
      repo.deleteByAccount.mockResolvedValue(1);
      await expect(makeService().handleInstagramDeauthorize(valid())).resolves.toEqual({ removed: 1 });
      expect(repo.deleteByAccount).toHaveBeenCalledWith('instagram', '1789');
    });

    it('accepts a numeric user_id', async () => {
      repo.deleteByAccount.mockResolvedValue(0);
      await makeService().handleInstagramDeauthorize(sign({ algorithm: 'HMAC-SHA256', user_id: 42 }));
      expect(repo.deleteByAccount).toHaveBeenCalledWith('instagram', '42');
    });

    it('data deletion deletes and returns a verifiable confirmation code', async () => {
      repo.deleteByAccount.mockResolvedValue(1);
      const svc = makeService();
      const res = await svc.handleInstagramDataDeletion(valid());
      expect(repo.deleteByAccount).toHaveBeenCalledWith('instagram', '1789');
      expect(res.confirmation_code).toMatch(/^DEL-[0-9a-z]+-[0-9a-f]{16}$/);
      expect(res.url).toBe(`https://app.example.com/data-deletion?code=${res.confirmation_code}`);
      const status = svc.getDataDeletionStatus(res.confirmation_code);
      expect(status.valid).toBe(true);
      expect(typeof status.completedAt).toBe('string');
    });

    it('falls back to localhost for the status URL when webAppUrl is unset', async () => {
      repo.deleteByAccount.mockResolvedValue(0);
      const res = await makeService({ ...FULL_CONFIG, webAppUrl: undefined }).handleInstagramDataDeletion(valid());
      expect(res.url.startsWith('http://localhost:3000/data-deletion?code=DEL-')).toBe(true);
    });

    it('rejects forged, tampered or unknown status codes', () => {
      const svc = makeService();
      expect(svc.getDataDeletionStatus('nope')).toEqual({ valid: false, completedAt: null });
      expect(svc.getDataDeletionStatus(undefined as never)).toEqual({ valid: false, completedAt: null });
      expect(svc.getDataDeletionStatus('DEL-abc-0000000000000000')).toEqual({ valid: false, completedAt: null });
    });

    it('rejects a bad signature', async () => {
      await expect(makeService().handleInstagramDeauthorize(sign({ algorithm: 'HMAC-SHA256', user_id: '1' }, 'other'))).rejects.toThrow('Invalid signed_request signature');
      expect(repo.deleteByAccount).not.toHaveBeenCalled();
    });

    it('rejects malformed or unsupported requests', async () => {
      const svc = makeService();
      await expect(svc.handleInstagramDeauthorize('')).rejects.toThrow('Malformed signed_request');
      await expect(svc.handleInstagramDeauthorize(undefined as never)).rejects.toThrow('Malformed signed_request');
      const bad = Buffer.from('not json').toString('base64url');
      const badSig = crypto.createHmac('sha256', 'meta-app-secret').update(bad).digest('base64url');
      await expect(svc.handleInstagramDeauthorize(`${badSig}.${bad}`)).rejects.toThrow('Malformed signed_request');
      await expect(svc.handleInstagramDeauthorize(sign({ algorithm: 'MD5', user_id: '1' }))).rejects.toThrow('Unsupported signed_request');
      await expect(svc.handleInstagramDeauthorize(sign({ algorithm: 'HMAC-SHA256' }))).rejects.toThrow('Unsupported signed_request');
      await expect(svc.handleInstagramDeauthorize(sign({ user_id: '1' }))).rejects.toThrow('Unsupported signed_request');
    });

    it('fails clearly when the app secret is missing', async () => {
      await expect(makeService({ ...FULL_CONFIG, metaAppSecret: undefined }).handleInstagramDeauthorize(valid())).rejects.toThrow('Meta app secret is not configured');
    });

    it('signs codes with an empty key when the secret is unset (status lookup never throws)', () => {
      expect(makeService({ ...FULL_CONFIG, metaAppSecret: undefined }).getDataDeletionStatus('DEL-abc-0000000000000000').valid).toBe(false);
    });
  });

  describe('Facebook (Pages) OAuth', () => {
    const FB = { ...FULL_CONFIG, facebookAppId: 'fb-app', facebookAppSecret: 'fb-secret' };
    const state = (service: PlatformsService, platform = 'facebook') =>
      (service as never as { createOAuthState: (u: string, p: string) => string })['createOAuthState']('u1', platform);
    const ok = (body: unknown) => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });

    it('builds the Facebook Login URL with Page publishing scopes', () => {
      const { url } = makeService(FB).getFacebookOAuthUrl('u1');
      const u = new URL(url);
      expect(u.origin + u.pathname).toBe('https://www.facebook.com/v21.0/dialog/oauth');
      expect(u.searchParams.get('client_id')).toBe('fb-app');
      expect(u.searchParams.get('redirect_uri')).toBe('https://api.example.com/api/v1/platforms/facebook/callback');
      expect(u.searchParams.get('scope')).toContain('pages_manage_posts');
      expect(() => makeService().getFacebookOAuthUrl('u1')).toThrow(BadRequestException);
      const withConfig = new URL(makeService({ ...FB, facebookConfigId: 'cfg1' }).getFacebookOAuthUrl('u1').url);
      expect(withConfig.searchParams.get('config_id')).toBe('cfg1');
      expect(withConfig.searchParams.get('scope')).toBeNull();
    });

    it('stores the first publishable Page and its token', async () => {
      const service = makeService(FB);
      fetchMock
        .mockResolvedValueOnce(ok({ access_token: 'short' }))
        .mockResolvedValueOnce(ok({ access_token: 'long' }))
        .mockResolvedValueOnce(ok({ data: [
          { id: 'p0', name: 'Read only', access_token: 't0', tasks: ['ANALYZE'] },
          { id: 'p1', name: 'My Page', access_token: 'page-tok', tasks: ['CREATE_CONTENT'], picture: { data: { url: 'pic' } } },
        ] }));
      usersRepo.getById.mockResolvedValue({ email: 'a@b.com', full_name: 'A', email_notifications_enabled: true } as never);
      const redirect = await service.handleFacebookCallback('code', state(service));
      expect(redirect).toBe('https://app.example.com/setup/platforms?from=oauth&platform=facebook&status=success');
      expect(repo.saveOAuthTokens).toHaveBeenCalledWith('u1', 'facebook', {
        account_name: 'My Page', account_id: 'p1', avatar_url: 'https://graph.facebook.com/v21.0/p1/picture?type=square&width=96&height=96', access_token: 'page-tok', refresh_token: null, token_expires_at: null,
      });
      expect(String(fetchMock.mock.calls[2][0])).toContain('access_token=long');
    });

    it('falls back to the short token and reports when there is no Page', async () => {
      const service = makeService(FB);
      fetchMock
        .mockResolvedValueOnce(ok({ access_token: 'short' }))
        .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
        .mockResolvedValueOnce(ok({ data: [] }));
      expect(await service.handleFacebookCallback('code', state(service))).toContain('status=error&reason=no_page');
      expect(String(fetchMock.mock.calls[2][0])).toContain('access_token=short');
      expect(repo.saveOAuthTokens).not.toHaveBeenCalled();
    });

    it('rejects bad state, failed exchanges and unlistable Pages', async () => {
      const service = makeService(FB);
      await expect(service.handleFacebookCallback('code', state(service, 'instagram'))).rejects.toThrow(BadRequestException);
      fetchMock.mockResolvedValueOnce({ ok: false, text: async () => 'bad code' });
      await expect(service.handleFacebookCallback('code', state(service))).rejects.toThrow('Facebook code exchange failed');
      fetchMock.mockResolvedValueOnce(ok({}));
      await expect(service.handleFacebookCallback('code', state(service))).rejects.toThrow('did not return');
      fetchMock.mockResolvedValueOnce(ok({ access_token: 's' })).mockResolvedValueOnce(ok({})).mockResolvedValueOnce({ ok: false, text: async () => 'nope' });
      await expect(service.handleFacebookCallback('code', state(service))).rejects.toThrow('Could not list Facebook Pages');
    });

    const signed = (payload: object, secret = 'fb-secret') => {
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${crypto.createHmac('sha256', secret).update(body).digest('base64url')}.${body}`;
    };

    it('stores the Facebook user id for deauthorize and data deletion', async () => {
      const service = makeService(FB);
      fetchMock
        .mockResolvedValueOnce(ok({ access_token: 'short' }))
        .mockResolvedValueOnce(ok({ access_token: 'long' }))
        .mockResolvedValueOnce(ok({ data: [{ id: 'p1', name: 'P', access_token: 't' }] }))
        .mockResolvedValueOnce(ok({ id: 'fbu1' }));
      usersRepo.getById.mockResolvedValue(null as never);
      await service.handleFacebookCallback('code', state(service));
      expect(repo.mergeMetadata).toHaveBeenCalledWith('u1', 'facebook', {}, { fb_user_id: 'fbu1' });
    });

    it('deauthorize and data deletion verify with the Facebook app secret', async () => {
      (repo as unknown as { deleteFacebookByUser: jest.Mock }).deleteFacebookByUser = jest.fn().mockResolvedValue(1);
      const service = makeService(FB);
      const req = signed({ algorithm: 'HMAC-SHA256', user_id: 'fbu1' });
      expect(await service.handleFacebookDeauthorize(req)).toEqual({ removed: 1 });
      const del = await service.handleFacebookDataDeletion(req);
      expect(del.url).toMatch(/^https:\/\/app\.example\.com\/data-deletion\?code=DEL-/);
      expect(service.getDataDeletionStatus(del.confirmation_code).valid).toBe(true);
      await expect(service.handleFacebookDeauthorize(signed({ algorithm: 'HMAC-SHA256', user_id: 'x' }, 'meta-app-secret'))).rejects.toThrow(BadRequestException);
    });

    it('list gives Facebook the permanent Page picture URL', async () => {
      repo.listByUser.mockResolvedValue([{ platform: 'facebook', auth_status: 'authorized', has_tokens: true, account_id: 'p9', metadata: {} }] as never);
      const [row] = await makeService(FB).list('u1');
      expect(row.avatar_url).toBe('https://graph.facebook.com/v21.0/p9/picture?type=square&width=96&height=96');
    });

    it('connect returns the Facebook OAuth URL when configured', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'business', email: 'a@b.com' } as never);
      usersRepo.upsertFromAuth.mockResolvedValue(undefined as never);
      repo.getByPlatform.mockResolvedValue(null as never);
      repo.upsert.mockResolvedValue({ platform: 'facebook', auth_status: 'connected', has_tokens: false, account_name: 'Facebook' } as never);
      const r = await makeService(FB).connect('u1', { platform: 'facebook' } as never);
      expect(r.oauth_available).toBe(true);
      expect(r.oauth_url).toContain('facebook.com/v21.0/dialog/oauth');
    });
  });
});
