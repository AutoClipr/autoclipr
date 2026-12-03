import {
  BadRequestException,
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { planFor } from '../../common/plans';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { EmailService } from '@autoclipr/emails';
import { ConnectPlatformDto, type PlatformId } from './dto/platform.dto';
import { PlatformsRepository } from './platforms.repository';
import { UsersRepository } from '../users/users.repository';

const PLATFORM_LABELS: Record<PlatformId, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  facebook: 'Facebook',
  tiktok: 'TikTok',
};

/** Instagram picture URLs are signed and expire after a few days. */
const AVATAR_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Don't hit the platform on every listing when a fetch keeps failing. */
const AVATAR_RETRY_MS = 60 * 60 * 1000;

/** Graph API version for Facebook Login and Pages publishing. */
export const FACEBOOK_GRAPH = 'https://graph.facebook.com/v21.0';
/** Permanent public picture URL for a Facebook Page (redirects to the current image). */
export const facebookPagePicture = (pageId: string) => `${FACEBOOK_GRAPH}/${encodeURIComponent(pageId)}/picture?type=square&width=96&height=96`;

/** What publishing Reels to a Page needs. */
const FACEBOOK_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights', 'business_management'];

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
].join(' ');

@Injectable()
export class PlatformsService {
  constructor(
    private readonly platformsRepo: PlatformsRepository,
    private readonly config: ConfigService,
    private readonly usersRepo: UsersRepository,
    private readonly email: EmailService,
  ) {}

  async list(userId: string) {
    const rows = await this.platformsRepo.listByUser(userId);
    const avatars = await Promise.all(rows.map((row) => this.avatarFor(userId, row)));
    return rows.map((row, i) => ({
        ...row,
        avatar_url: avatars[i],
        platform_label: PLATFORM_LABELS[row.platform] ?? row.platform,
        can_post: row.auth_status === 'authorized' && row.has_tokens,
        oauth_available: this.isOAuthConfigured(row.platform),
      }));
  }

  /**
   * The connected account's profile picture. Stored in metadata at connect time;
   * refreshed now and then because Instagram's picture URLs expire. Best effort:
   * any failure falls back to the stored URL (or none).
   */
  private async avatarFor(
    userId: string,
    row: { platform: PlatformId; auth_status: string; has_tokens: boolean; token_expires_at?: string | null; metadata: Record<string, unknown>; account_id?: string | null },
  ): Promise<string | null> {
    // A Page's picture has a permanent public URL; the CDN link from the API expires.
    if (row.platform === 'facebook' && row.account_id) return facebookPagePicture(row.account_id);
    const meta = row.metadata ?? {};
    const stored = typeof meta.avatar_url === 'string' ? meta.avatar_url : null;
    const fetchedAt = typeof meta.avatar_fetched_at === 'string' ? Date.parse(meta.avatar_fetched_at) : NaN;
    const fresh = stored && Date.now() - fetchedAt < AVATAR_MAX_AGE_MS;
    const lastTry = typeof meta.avatar_tried_at === 'string' ? Date.parse(meta.avatar_tried_at) : NaN;
    const triedRecently = Date.now() - lastTry < AVATAR_RETRY_MS;
    if (fresh || row.auth_status !== 'authorized' || !row.has_tokens) return stored;
    if (row.platform !== 'youtube' && row.platform !== 'instagram') return stored;
    // A failed try is skipped for an hour, unless it failed only because the
    // YouTube token had expired (we can renew it now).
    const expired = row.token_expires_at ? Date.parse(row.token_expires_at) < Date.now() + 60_000 : false;
    if (triedRecently && !(row.platform === 'youtube' && expired)) return stored;
    try {
      const conn = await this.platformsRepo.getByPlatform(userId, row.platform);
      let token = conn?.access_token ?? null;
      if (row.platform === 'youtube' && expired && conn?.refresh_token) {
        token = await this.refreshGoogleToken(userId, conn.refresh_token);
      }
      const avatar = token ? await this.fetchAvatar(row.platform, token) : null;
      const now = new Date().toISOString();
      await this.platformsRepo.mergeMetadata(
        userId,
        row.platform,
        meta,
        avatar ? { avatar_url: avatar, avatar_fetched_at: now, avatar_tried_at: now } : { avatar_tried_at: now },
      );
      return avatar ?? stored;
    } catch {
      return stored;
    }
  }

  /** Renews a YouTube access token and stores it; null when Google refuses. */
  private async refreshGoogleToken(userId: string, refreshToken: string): Promise<string | null> {
    const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.get<string>('googleClientId') ?? '',
        client_secret: this.config.get<string>('googleClientSecret') ?? '',
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      timeoutMs: 4000,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    const expiresAt = data.expires_in != null ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null;
    await this.platformsRepo.updateAccessToken(userId, 'youtube', data.access_token, expiresAt);
    return data.access_token;
  }

  private async fetchAvatar(platform: 'youtube' | 'instagram', accessToken: string): Promise<string | null> {
    try {
      if (platform === 'youtube') {
        const res = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
          headers: { Authorization: `Bearer ${accessToken}` },
          timeoutMs: 4000,
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { items?: Array<{ snippet?: { thumbnails?: Record<string, { url?: string }> } }> };
        const t = body.items?.[0]?.snippet?.thumbnails;
        return t?.medium?.url ?? t?.default?.url ?? null;
      }
      const res = await fetchWithTimeout(
        `https://graph.instagram.com/me?fields=profile_picture_url&access_token=${encodeURIComponent(accessToken)}`,
        { timeoutMs: 4000 },
      );
      if (!res.ok) return null;
      const me = (await res.json()) as { profile_picture_url?: string };
      return me.profile_picture_url ?? null;
    } catch {
      return null;
    }
  }

  async connect(userId: string, dto: ConnectPlatformDto, userEmail?: string) {
    if (dto.platform === 'tiktok') {
      throw new BadRequestException('TikTok posting is not available yet');
    }

    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    if (!(plan.platforms as string[]).includes(dto.platform)) {
      throw new ForbiddenException(
        `${PLATFORM_LABELS[dto.platform]} publishing isn't included in the ${plan.name} plan. Upgrade to connect it.`,
      );
    }

    // Ensure profile exists (Google OAuth users may not have been synced yet)
    await this.usersRepo.upsertFromAuth(userId, userEmail ?? '', '', '').catch(() => {});

    const existing = await this.platformsRepo.getByPlatform(userId, dto.platform);

    const row = await this.platformsRepo.upsert({
      user_id: userId,
      platform: dto.platform,
      account_name: dto.account_name ?? existing?.account_name ?? PLATFORM_LABELS[dto.platform],
      auth_status:
        existing?.auth_status === 'authorized' && existing.access_token
          ? 'authorized'
          : 'connected',
      access_token: existing?.access_token ?? undefined,
      refresh_token: existing?.refresh_token ?? undefined,
      token_expires_at: existing?.token_expires_at ?? undefined,
    });

    // Only send for non-YouTube platforms (YouTube sends after OAuth callback)
    if (dto.platform !== 'youtube') {
      void this.usersRepo.getById(userId).then((profile) => {
        if (profile?.email && profile.email_notifications_enabled !== false && profile.platform_email_notifications !== false) {
          void this.email.sendPlatformConnected(profile.email, {
            userName: profile.full_name || profile.email.split('@')[0],
            platformName: PLATFORM_LABELS[dto.platform],
            accountName: row.account_name ?? PLATFORM_LABELS[dto.platform],
          });
        }
      });
    }

    return {
      ...row,
      platform_label: PLATFORM_LABELS[row.platform],
      can_post: row.auth_status === 'authorized' && row.has_tokens,
      oauth_available: this.isOAuthConfigured(row.platform),
      oauth_url:
        dto.platform === 'youtube' && this.isOAuthConfigured('youtube')
          ? this.buildYoutubeOAuthUrl(userId)
          : dto.platform === 'instagram' && this.isOAuthConfigured('instagram')
            ? this.buildMetaOAuthUrl(userId, 'instagram')
            : dto.platform === 'facebook' && this.isOAuthConfigured('facebook')
              ? this.buildFacebookOAuthUrl(userId)
              : null,
    };
  }

  async disconnect(userId: string, platform: PlatformId) {
    const removed = await this.platformsRepo.delete(userId, platform);
    if (!removed) throw new NotFoundException('Platform connection not found');
    return { removed: true };
  }

  getYoutubeOAuthUrl(userId: string) {
    if (!this.isOAuthConfigured('youtube')) {
      throw new BadRequestException(
        'YouTube OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env',
      );
    }
    return { url: this.buildYoutubeOAuthUrl(userId) };
  }

  async handleYoutubeCallback(code: string, state: string) {
    const userId = this.verifyOAuthState(state, 'youtube');
    const tokens = await this.exchangeGoogleCode(code);

    let accountName = 'YouTube Channel';
    let accountId: string | null = null;
    let avatarUrl: string | null = null;
    try {
      const channelRes = await fetchWithTimeout(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        { headers: { Authorization: `Bearer ${tokens.access_token}` } },
      );
      if (channelRes.ok) {
        const body = (await channelRes.json()) as {
          items?: Array<{ id?: string; snippet?: { title?: string; thumbnails?: Record<string, { url?: string }> } }>;
        };
        accountId = body.items?.[0]?.id ?? null;
        accountName = body.items?.[0]?.snippet?.title ?? accountName;
        const thumbs = body.items?.[0]?.snippet?.thumbnails;
        avatarUrl = thumbs?.medium?.url ?? thumbs?.default?.url ?? null;
      }
    } catch {
      // optional metadata
    }

    await this.platformsRepo.saveOAuthTokens(userId, 'youtube', {
      account_name: accountName,
      account_id: accountId,
      avatar_url: avatarUrl,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? null,
      token_expires_at: tokens.expires_at,
    });

    // Fire-and-forget: notify user of successful YouTube connection
    void this.usersRepo.getById(userId).then((profile) => {
      if (profile?.email && profile.email_notifications_enabled !== false && profile.platform_email_notifications !== false) {
        void this.email.sendPlatformConnected(profile.email, {
          userName: profile.full_name || profile.email.split('@')[0],
          platformName: 'YouTube Shorts',
          accountName,
        });
      }
    });

    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    return `${webUrl}/setup/platforms?from=oauth&platform=youtube&status=success`;
  }

  getInstagramOAuthUrl(userId: string) {
    if (!this.isOAuthConfigured('instagram')) {
      throw new BadRequestException(
        'Instagram OAuth is not configured. Add META_APP_ID and META_APP_SECRET to .env',
      );
    }
    return { url: this.buildMetaOAuthUrl(userId, 'instagram') };
  }

  getFacebookOAuthUrl(userId: string) {
    if (!this.isOAuthConfigured('facebook')) {
      throw new BadRequestException('Facebook OAuth is not configured. Add FACEBOOK_APP_ID and FACEBOOK_APP_SECRET to .env');
    }
    return { url: this.buildFacebookOAuthUrl(userId) };
  }

  private buildFacebookOAuthUrl(userId: string): string {
    const configId = this.config.get<string>('facebookConfigId');
    const params = new URLSearchParams({
      client_id: this.config.get<string>('facebookAppId')!,
      redirect_uri: this.getFacebookRedirectUri(),
      response_type: 'code',
      // Facebook Login for Business takes a saved configuration instead of scopes.
      ...(configId ? { config_id: configId } : { scope: FACEBOOK_SCOPES.join(',') }),
      state: this.createOAuthState(userId, 'facebook'),
    });
    return `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`;
  }

  private getFacebookRedirectUri(): string {
    return (
      this.config.get<string>('facebookRedirectUri') ||
      `${this.config.get<string>('apiPublicUrl') ?? 'http://localhost:8080'}/api/v1/platforms/facebook/callback`
    );
  }

  /**
   * Facebook Login callback. Reels are published to a Page, not a profile,
   * so we store the Page id and its Page access token. A Page token obtained
   * from a long-lived user token does not expire.
   *
   * Returns the web redirect; `reason` explains a failure to the user.
   */
  async handleFacebookCallback(code: string, state: string): Promise<string> {
    const userId = this.verifyOAuthState(state, 'facebook');
    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    const appId = this.config.get<string>('facebookAppId') ?? '';
    const secret = this.config.get<string>('facebookAppSecret') ?? '';

    const tokenRes = await fetchWithTimeout(`${FACEBOOK_GRAPH}/oauth/access_token?${new URLSearchParams({
      client_id: appId, client_secret: secret, redirect_uri: this.getFacebookRedirectUri(), code,
    })}`);
    if (!tokenRes.ok) throw new BadRequestException(`Facebook code exchange failed: ${(await tokenRes.text()).slice(0, 200)}`);
    const short = (await tokenRes.json()) as { access_token?: string };
    if (!short.access_token) throw new BadRequestException('Facebook did not return an access token');

    // Long-lived user token, so the Page tokens derived from it never expire.
    let userToken = short.access_token;
    const llRes = await fetchWithTimeout(`${FACEBOOK_GRAPH}/oauth/access_token?${new URLSearchParams({
      grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: short.access_token,
    })}`);
    if (llRes.ok) userToken = ((await llRes.json()) as { access_token?: string }).access_token ?? userToken;

    const pagesRes = await fetchWithTimeout(`${FACEBOOK_GRAPH}/me/accounts?${new URLSearchParams({
      fields: 'id,name,access_token,tasks', limit: '100', access_token: userToken,
    })}`);
    if (!pagesRes.ok) throw new BadRequestException(`Could not list Facebook Pages: ${(await pagesRes.text()).slice(0, 200)}`);
    const pages = ((await pagesRes.json()) as {
      data?: { id: string; name: string; access_token?: string; tasks?: string[]; picture?: { data?: { url?: string } } }[];
    }).data ?? [];
    // Publishing needs a Page the person can create content on.
    const page = pages.find((p) => p.access_token && (!p.tasks || p.tasks.includes('CREATE_CONTENT') || p.tasks.includes('MANAGE')));
    if (!page) return `${webUrl}/setup/platforms?from=oauth&platform=facebook&status=error&reason=no_page`;

    // The app-scoped Facebook user id: Meta's deauthorize and data-deletion
    // callbacks identify the person by it, not by the Page.
    let fbUserId: string | null = null;
    try {
      const meRes = await fetchWithTimeout(`${FACEBOOK_GRAPH}/me?fields=id&access_token=${encodeURIComponent(userToken)}`);
      if (meRes.ok) fbUserId = ((await meRes.json()) as { id?: string }).id ?? null;
    } catch {
      // optional
    }

    await this.platformsRepo.saveOAuthTokens(userId, 'facebook', {
      account_name: page.name,
      account_id: page.id,
      avatar_url: facebookPagePicture(page.id),
      access_token: page.access_token!,
      refresh_token: null,
      token_expires_at: null,
    });
    if (fbUserId) await this.platformsRepo.mergeMetadata(userId, 'facebook', {}, { fb_user_id: fbUserId });

    void this.usersRepo.getById(userId).then((profile) => {
      if (profile?.email && profile.email_notifications_enabled !== false && profile.platform_email_notifications !== false) {
        void this.email.sendPlatformConnected(profile.email, {
          userName: profile.full_name || profile.email.split('@')[0],
          platformName: 'Facebook Reels',
          accountName: page.name,
        });
      }
    });
    return `${webUrl}/setup/platforms?from=oauth&platform=facebook&status=success`;
  }

  async handleInstagramCallback(code: string, state: string) {
    const userId = this.verifyOAuthState(state, 'instagram');
    const tokens = await this.exchangeMetaCode(code, 'instagram');

    // Exchange short-lived token for a long-lived token (60 days)
    const longLived = await this.exchangeForLongLivedToken(tokens.access_token);

    // Fetch the Instagram user ID and username
    let accountName = 'Instagram Account';
    let igUserId: string | null = null;
    let avatarUrl: string | null = null;
    try {
      const meRes = await fetchWithTimeout(
        `https://graph.instagram.com/me?fields=id,username,profile_picture_url&access_token=${longLived.access_token}`,
      );
      if (meRes.ok) {
        const me = (await meRes.json()) as { id?: string; username?: string; profile_picture_url?: string };
        igUserId = me.id ?? null;
        avatarUrl = me.profile_picture_url ?? null;
        accountName = me.username ? `@${me.username}` : accountName;
      }
    } catch {
      // optional metadata
    }

    await this.platformsRepo.saveOAuthTokens(userId, 'instagram', {
      account_name: accountName,
      account_id: igUserId,
      avatar_url: avatarUrl,
      access_token: longLived.access_token,
      refresh_token: null, // Instagram uses long-lived tokens, no refresh_token
      token_expires_at: longLived.expires_at,
    });

    void this.usersRepo.getById(userId).then((profile) => {
      if (profile?.email && profile.email_notifications_enabled !== false && profile.platform_email_notifications !== false) {
        void this.email.sendPlatformConnected(profile.email, {
          userName: profile.full_name || profile.email.split('@')[0],
          platformName: 'Instagram Reels',
          accountName,
        });
      }
    });

    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    return `${webUrl}/setup/platforms?from=oauth&platform=instagram&status=success`;
  }

  private isOAuthConfigured(platform: PlatformId): boolean {
    if (platform === 'youtube') {
      return !!(
        this.config.get<string>('googleClientId') &&
        this.config.get<string>('googleClientSecret')
      );
    }
    if (platform === 'instagram') {
      return !!(
        this.config.get<string>('metaAppId') &&
        this.config.get<string>('metaAppSecret')
      );
    }
    if (platform === 'facebook') {
      return !!(this.config.get<string>('facebookAppId') && this.config.get<string>('facebookAppSecret'));
    }
    return false;
  }

  private buildYoutubeOAuthUrl(userId: string): string {
    const clientId = this.config.get<string>('googleClientId')!;
    const redirectUri = this.getGoogleRedirectUri();
    const state = this.createOAuthState(userId, 'youtube');

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: YOUTUBE_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  private getGoogleRedirectUri(): string {
    return (
      this.config.get<string>('googleRedirectUri') ??
      `${this.config.get<string>('apiPublicUrl') ?? 'http://localhost:8080'}/api/v1/platforms/youtube/callback`
    );
  }

  private createOAuthState(userId: string, platform: PlatformId): string {
    const secret = this.config.get<string>('jwtSecret') ?? 'autoclipr-oauth';
    const nonce = crypto.randomBytes(16).toString('hex');
    const payload = JSON.stringify({ userId, platform, nonce });
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    return Buffer.from(JSON.stringify({ payload, sig })).toString('base64url');
  }

  private verifyOAuthState(state: string, platform: PlatformId): string {
    try {
      const decoded = JSON.parse(
        Buffer.from(state, 'base64url').toString('utf8'),
      ) as { payload?: string; sig?: string };

      if (!decoded.payload || !decoded.sig) {
        throw new Error('Missing state fields');
      }

      const secret = this.config.get<string>('jwtSecret') ?? 'autoclipr-oauth';
      const expected = crypto
        .createHmac('sha256', secret)
        .update(decoded.payload)
        .digest('hex');

      if (decoded.sig !== expected) {
        throw new Error('Invalid signature');
      }

      const data = JSON.parse(decoded.payload) as {
        userId?: string;
        platform?: PlatformId;
      };

      if (!data.userId || data.platform !== platform) {
        throw new Error('Invalid payload');
      }

      return data.userId;
    } catch {
      throw new BadRequestException('Invalid OAuth state');
    }
  }

  /**
   * Meta "Deauthorize callback": the user removed AutoClipr from their
   * Instagram account. Drop the stored connection (and its tokens).
   */
  async handleInstagramDeauthorize(signedRequest: string): Promise<{ removed: number }> {
    const { user_id } = this.parseMetaSignedRequest(signedRequest);
    const removed = await this.platformsRepo.deleteByAccount('instagram', user_id);
    return { removed };
  }

  /**
   * Meta "Data deletion request": delete everything we hold that came from
   * this Instagram account (the connection row: tokens, username, account id)
   * and return the status URL + confirmation code Meta shows the user.
   */
  async handleInstagramDataDeletion(
    signedRequest: string,
  ): Promise<{ url: string; confirmation_code: string }> {
    const { user_id } = this.parseMetaSignedRequest(signedRequest);
    await this.platformsRepo.deleteByAccount('instagram', user_id);
    const code = this.issueDeletionCode();
    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    return { url: `${webUrl}/data-deletion?code=${code}`, confirmation_code: code };
  }

  /** Meta "Deauthorize callback" for Facebook Login: drop that person's Facebook connection. */
  async handleFacebookDeauthorize(signedRequest: string): Promise<{ removed: number }> {
    const { user_id } = this.parseMetaSignedRequest(signedRequest, 'facebookAppSecret');
    return { removed: await this.platformsRepo.deleteFacebookByUser(user_id) };
  }

  /** Meta "Data deletion request" for Facebook Login. */
  async handleFacebookDataDeletion(signedRequest: string): Promise<{ url: string; confirmation_code: string }> {
    const { user_id } = this.parseMetaSignedRequest(signedRequest, 'facebookAppSecret');
    await this.platformsRepo.deleteFacebookByUser(user_id);
    const code = this.issueDeletionCode();
    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    return { url: `${webUrl}/data-deletion?code=${code}`, confirmation_code: code };
  }

  /** Check a confirmation code we issued. Codes are signed, so no table is needed. */
  getDataDeletionStatus(code: string): { valid: boolean; completedAt: string | null } {
    const m = /^DEL-([0-9a-z]+)-([0-9a-f]{16})$/.exec(code ?? '');
    if (!m) return { valid: false, completedAt: null };
    const expected = this.deletionSignature(m[1]);
    const ok = crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(expected));
    const ms = parseInt(m[1], 36);
    return ok && Number.isFinite(ms)
      ? { valid: true, completedAt: new Date(ms).toISOString() }
      : { valid: false, completedAt: null };
  }

  private issueDeletionCode(): string {
    const ts = Date.now().toString(36);
    return `DEL-${ts}-${this.deletionSignature(ts)}`;
  }

  private deletionSignature(ts: string): string {
    return crypto
      .createHmac('sha256', this.config.get<string>('metaAppSecret') ?? '')
      .update(`data-deletion:${ts}`)
      .digest('hex')
      .slice(0, 16);
  }

  /** Verify Meta's `signed_request` (base64url sig + payload, HMAC-SHA256 with the app secret). */
  private parseMetaSignedRequest(signedRequest: string, secretKey: 'metaAppSecret' | 'facebookAppSecret' = 'metaAppSecret'): { user_id: string } {
    const secret = this.config.get<string>(secretKey);
    if (!secret) throw new BadRequestException('Meta app secret is not configured');
    const [sig, payload] = (signedRequest ?? '').split('.', 2);
    if (!sig || !payload) throw new BadRequestException('Malformed signed_request');

    const expected = crypto.createHmac('sha256', secret).update(payload).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      throw new BadRequestException('Invalid signed_request signature');
    }

    let data: { algorithm?: string; user_id?: string | number };
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('Malformed signed_request');
    }
    if (String(data.algorithm ?? '').toUpperCase() !== 'HMAC-SHA256' || data.user_id == null) {
      throw new BadRequestException('Unsupported signed_request');
    }
    return { user_id: String(data.user_id) };
  }

  private buildMetaOAuthUrl(userId: string, platform: PlatformId): string {
    const appId = this.config.get<string>('metaAppId')!;
    const redirectUri = this.getMetaRedirectUri(platform);
    const state = this.createOAuthState(userId, platform);

    // Instagram API with Instagram Login scopes (not Facebook Login scopes)
    const scopes = [
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_insights',
    ].join(',');

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes,
      state,
    });

    // Instagram API with Instagram Login uses api.instagram.com auth endpoint
    return `https://api.instagram.com/oauth/authorize?${params.toString()}`;
  }

  private getMetaRedirectUri(platform: PlatformId): string {
    const configured = this.config.get<string>('metaRedirectUri');
    if (configured) return configured;
    const base = this.config.get<string>('apiPublicUrl') ?? 'http://localhost:8080';
    return `${base}/api/v1/platforms/${platform}/callback`;
  }

  private async exchangeMetaCode(
    code: string,
    platform: PlatformId,
  ): Promise<{ access_token: string }> {
    // Instagram Login API token endpoint
    const res = await fetchWithTimeout('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.get<string>('metaAppId') ?? '',
        client_secret: this.config.get<string>('metaAppSecret') ?? '',
        grant_type: 'authorization_code',
        redirect_uri: this.getMetaRedirectUri(platform),
        code,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new BadRequestException(`Meta OAuth code exchange failed: ${text.slice(0, 200)}`);
    }

    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) throw new BadRequestException('Meta did not return an access token');
    return { access_token: data.access_token };
  }

  private async exchangeForLongLivedToken(
    shortLivedToken: string,
  ): Promise<{ access_token: string; expires_at: string | null }> {
    // Exchange short-lived token for long-lived token via Instagram Graph API
    const res = await fetchWithTimeout(
      `https://graph.instagram.com/access_token?` +
        new URLSearchParams({
          grant_type: 'ig_exchange_token',
          client_secret: this.config.get<string>('metaAppSecret') ?? '',
          access_token: shortLivedToken,
        }),
    );

    if (!res.ok) {
      // Non-fatal — fall back to the short-lived token
      return { access_token: shortLivedToken, expires_at: null };
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    const expiresAt =
      data.expires_in != null
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

    return {
      access_token: data.access_token ?? shortLivedToken,
      expires_at: expiresAt,
    };
  }

  private async exchangeGoogleCode(code: string): Promise<{
    access_token: string;
    refresh_token?: string;
    expires_at: string | null;
  }> {
    const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.config.get<string>('googleClientId') ?? '',
        client_secret: this.config.get<string>('googleClientSecret') ?? '',
        redirect_uri: this.getGoogleRedirectUri(),
        grant_type: 'authorization_code',
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new BadRequestException(`Google OAuth failed: ${text.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    const expiresAt =
      data.expires_in != null
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
    };
  }
}
