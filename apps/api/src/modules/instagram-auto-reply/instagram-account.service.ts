import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as crypto from 'crypto';
import { EmailService } from '@autoclipr/emails';
import { UsersRepository } from '../users/users.repository';
import { AUTO_REPLY_SCOPES, IG_OAUTH_AUTHORIZE, TOKEN_REFRESH_WINDOW_MS } from './auto-reply.constants';
import { AutoReplyRepository, type IgAccount, type IgToken } from './auto-reply.repository';
import { InstagramApiError, InstagramGraphClient } from './instagram-graph.client';

const STATE_TTL_MS = 15 * 60 * 1000;

/** Connect, sync and disconnect the Instagram account used for auto-replies. */
@Injectable()
export class InstagramAccountService {
  private readonly logger = new Logger(InstagramAccountService.name);

  constructor(
    private readonly repo: AutoReplyRepository,
    private readonly graph: InstagramGraphClient,
    private readonly config: ConfigService,
    private readonly usersRepo: UsersRepository,
    private readonly email: EmailService,
  ) {}

  private get appId() {
    return this.config.get<string>('metaAppId') ?? '';
  }

  private get appSecret() {
    return this.config.get<string>('metaAppSecret') ?? '';
  }

  private get webUrl() {
    return this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
  }

  redirectUri(): string {
    return (
      this.config.get<string>('instagramAutoReplyRedirectUri') ||
      `${this.config.get<string>('apiPublicUrl') ?? 'http://localhost:8080'}/api/v1/instagram-auto-reply/oauth/callback`
    );
  }

  getOAuthUrl(userId: string): { url: string } {
    if (!this.appId || !this.appSecret) {
      throw new BadRequestException('Instagram is not configured. Add META_APP_ID and META_APP_SECRET.');
    }
    const params = new URLSearchParams({
      client_id: this.appId,
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      scope: AUTO_REPLY_SCOPES.join(','),
      state: this.signState(userId),
    });
    return { url: `${IG_OAUTH_AUTHORIZE}?${params.toString()}` };
  }

  /** Signed, expiring state so the callback knows which user started the login. */
  private signState(userId: string, now = Date.now()): string {
    const payload = Buffer.from(JSON.stringify({ u: userId, t: now })).toString('base64url');
    return `${payload}.${this.hmac(payload)}`;
  }

  verifyState(state: string, now = Date.now()): string {
    const [payload, sig] = state.split('.');
    const expected = payload ? this.hmac(payload) : '';
    if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      throw new BadRequestException('Invalid OAuth state');
    }
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: string; t?: number };
    if (!data.u || typeof data.t !== 'number' || now - data.t > STATE_TTL_MS) {
      throw new BadRequestException('OAuth state expired');
    }
    return data.u;
  }

  private hmac(value: string): string {
    const key = this.config.get<string>('jwtSecret') || this.appSecret;
    return crypto.createHmac('sha256', `ig-auto-reply:${key}`).update(value).digest('base64url');
  }

  /** OAuth callback. Returns the web URL to send the browser to. */
  async handleCallback(code: string, state: string): Promise<string> {
    const page = `${this.webUrl}/instagram-auto-reply`;
    let userId: string;
    try {
      userId = this.verifyState(state);
    } catch {
      return `${page}?connected=error&reason=state`;
    }
    try {
      const short = await this.graph.exchangeCode({
        appId: this.appId,
        appSecret: this.appSecret,
        redirectUri: this.redirectUri(),
        code,
      });
      const missing = AUTO_REPLY_SCOPES.filter((s) => short.permissions.length > 0 && !short.permissions.includes(s));
      if (missing.length > 0) return `${page}?connected=error&reason=permissions`;

      const long = await this.graph.longLivedToken(this.appSecret, short.accessToken);
      const profile = await this.graph.profile(long.accessToken);

      const owner = await this.repo.getAccountByIgUserId(profile.igUserId);
      if (owner && owner.user_id !== userId) return `${page}?connected=error&reason=in_use`;

      const account = await this.repo.saveAccount(userId, profile, {
        accessToken: long.accessToken,
        expiresAt: long.expiresAt,
        scopes: short.permissions.length > 0 ? short.permissions : [...AUTO_REPLY_SCOPES],
      });
      await this.subscribe(account, long.accessToken);
      await this.syncMedia(account, long.accessToken).catch((err: Error) =>
        this.logger.warn(`Media sync after connect failed: ${err.message}`),
      );
      return `${page}?connected=success`;
    } catch (err) {
      this.logger.warn(`Instagram auto-reply connect failed: ${(err as Error).message}`);
      return `${page}?connected=error`;
    }
  }

  private async subscribe(account: IgAccount, token: string): Promise<void> {
    let subscribed = false;
    let lastError: string | null = null;
    try {
      subscribed = await this.graph.subscribeWebhooks(token);
    } catch (err) {
      lastError = `Webhook subscription failed: ${(err as Error).message}`;
    }
    await this.repo.updateAccount(account.id, { webhook_subscribed: subscribed, last_error: lastError });
  }

  getAccount(userId: string): Promise<IgAccount | null> {
    return this.repo.getAccount(userId);
  }

  /** The connected account and a usable token, or a 400 the UI can show. */
  async requireConnected(userId: string): Promise<{ account: IgAccount; token: IgToken }> {
    const account = await this.repo.getAccount(userId);
    if (!account) throw new NotFoundException('Connect an Instagram account first');
    const token = account.status === 'connected' ? await this.repo.getToken(account.id) : null;
    if (!token) throw new BadRequestException('Reconnect your Instagram account to continue');
    return { account, token };
  }

  /** Refreshes profile, media, webhook subscription, and the token when it is close to expiring. */
  async sync(userId: string): Promise<IgAccount> {
    const { account, token } = await this.requireConnected(userId);
    try {
      const accessToken = await this.freshToken(token);
      const profile = await this.graph.profile(accessToken);
      await this.repo.updateAccount(account.id, {
        username: profile.username,
        name: profile.name,
        account_type: profile.accountType,
        profile_picture_url: profile.profilePictureUrl,
        last_synced_at: new Date().toISOString(),
        last_error: null,
      });
      await this.syncMedia(account, accessToken);
      if (!account.webhook_subscribed) await this.subscribe(account, accessToken);
    } catch (err) {
      await this.handleGraphError(account, err);
    }
    return (await this.repo.getAccount(userId)) as IgAccount;
  }

  async listMedia(userId: string, refresh: boolean) {
    const { account, token } = await this.requireConnected(userId);
    if (refresh) {
      try {
        await this.syncMedia(account, token.access_token);
      } catch (err) {
        await this.handleGraphError(account, err);
      }
    }
    return this.repo.listMedia(account.id);
  }

  private async syncMedia(account: IgAccount, token: string): Promise<void> {
    const media = await this.graph.listMedia(token);
    await this.repo.upsertMedia(account.user_id, account.id, media);
  }

  private async freshToken(token: IgToken): Promise<string> {
    const expires = token.token_expires_at ? Date.parse(token.token_expires_at) : NaN;
    if (!(expires - Date.now() < TOKEN_REFRESH_WINDOW_MS)) return token.access_token;
    const next = await this.graph.refreshToken(token.access_token);
    await this.repo.saveToken(token.account_id, next.accessToken, next.expiresAt);
    return next.accessToken;
  }

  /** A revoked token pauses the account's automations; anything else is recorded and rethrown. */
  private async handleGraphError(account: IgAccount, err: unknown): Promise<void> {
    if (err instanceof InstagramApiError && err.tokenInvalid) {
      await this.markRevoked(account, 'Instagram access was revoked or expired');
      throw new BadRequestException('Instagram access was revoked. Reconnect your account.');
    }
    const message = (err as Error).message;
    await this.repo.updateAccount(account.id, { last_error: message });
    throw new BadRequestException(`Instagram sync failed: ${message}`);
  }

  async markRevoked(account: IgAccount, reason: string): Promise<void> {
    await this.repo.updateAccount(account.id, { status: 'token_revoked', last_error: reason });
    await this.repo.deleteToken(account.id);
    await this.repo.pauseActiveForAccount(account.id, 'token_revoked');
    await this.notifyPaused(account, reason);
  }

  async disconnect(userId: string): Promise<{ disconnected: boolean }> {
    const account = await this.repo.getAccount(userId);
    if (!account) return { disconnected: false };
    const token = await this.repo.getToken(account.id);
    if (token) {
      await this.graph.unsubscribeWebhooks(token.access_token).catch((err: Error) =>
        this.logger.warn(`Webhook unsubscribe failed: ${err.message}`),
      );
    }
    await this.repo.deleteToken(account.id);
    await this.repo.pauseActiveForAccount(account.id, 'disconnected');
    await this.repo.updateAccount(account.id, { status: 'disconnected', webhook_subscribed: false });
    return { disconnected: true };
  }

  /** Long-lived tokens last 60 days; extend those close to expiry. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async refreshExpiringTokens(): Promise<number> {
    const before = new Date(Date.now() + TOKEN_REFRESH_WINDOW_MS).toISOString();
    const tokens = await this.repo.tokensExpiringBefore(before).catch(() => [] as IgToken[]);
    let refreshed = 0;
    for (const token of tokens) {
      try {
        const next = await this.graph.refreshToken(token.access_token);
        await this.repo.saveToken(token.account_id, next.accessToken, next.expiresAt);
        refreshed++;
      } catch (err) {
        this.logger.warn(`Token refresh failed for account ${token.account_id}: ${(err as Error).message}`);
      }
    }
    return refreshed;
  }

  private async notifyPaused(account: IgAccount, reason: string): Promise<void> {
    try {
      const profile = await this.usersRepo.getById(account.user_id);
      if (!profile?.email || profile.email_notifications_enabled === false) return;
      await this.email.sendAutoReplyPaused(profile.email, {
        userName: profile.full_name || profile.email.split('@')[0],
        username: account.username ?? 'your account',
        reason,
      });
    } catch (err) {
      this.logger.warn(`Auto-reply paused email failed: ${(err as Error).message}`);
    }
  }
}
