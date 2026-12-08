import { Injectable } from '@nestjs/common';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { IG_GRAPH, IG_GRAPH_ROOT, IG_OAUTH_TOKEN, WEBHOOK_FIELDS } from './auto-reply.constants';

/** An error Instagram returned. `code` 190 means the token is invalid or revoked. */
export class InstagramApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | null,
  ) {
    super(message);
  }

  get tokenInvalid(): boolean {
    return this.code === 190 || this.status === 401;
  }
}

export interface IgProfile {
  igUserId: string;
  username: string | null;
  name: string | null;
  accountType: string | null;
  profilePictureUrl: string | null;
}

export interface IgMedia {
  id: string;
  caption: string | null;
  media_type: string | null;
  media_product_type: string | null;
  permalink: string | null;
  thumbnail_url: string | null;
  posted_at: string | null;
  like_count: number | null;
  comments_count: number | null;
}

type RawMedia = {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
};

/** Thin client for the official Instagram API with Instagram Login. */
@Injectable()
export class InstagramGraphClient {
  private async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await fetchWithTimeout(url, init);
    const body = (await res.json().catch(() => ({}))) as T & {
      error?: { message?: string; code?: number };
      error_message?: string;
      code?: number;
    };
    if (!res.ok || body.error) {
      const message = body.error?.message ?? body.error_message ?? `Instagram request failed (${res.status})`;
      throw new InstagramApiError(message, res.status, body.error?.code ?? body.code ?? null);
    }
    return body;
  }

  /** Authorization code → short-lived token. */
  async exchangeCode(input: { appId: string; appSecret: string; redirectUri: string; code: string }) {
    const body = await this.call<{ access_token?: string; user_id?: string | number; permissions?: string[] | string }>(
      IG_OAUTH_TOKEN,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: input.appId,
          client_secret: input.appSecret,
          grant_type: 'authorization_code',
          redirect_uri: input.redirectUri,
          code: input.code,
        }),
      },
    );
    if (!body.access_token) throw new InstagramApiError('Instagram did not return an access token', 400, null);
    const permissions = Array.isArray(body.permissions)
      ? body.permissions
      : typeof body.permissions === 'string'
        ? body.permissions.split(',')
        : [];
    return { accessToken: body.access_token, permissions };
  }

  /** Short-lived → 60-day token. */
  async longLivedToken(appSecret: string, shortToken: string) {
    const body = await this.call<{ access_token: string; expires_in?: number }>(
      `${IG_GRAPH_ROOT}/access_token?${new URLSearchParams({
        grant_type: 'ig_exchange_token',
        client_secret: appSecret,
        access_token: shortToken,
      })}`,
    );
    return { accessToken: body.access_token, expiresAt: expiry(body.expires_in) };
  }

  /** Extends a long-lived token by another 60 days. */
  async refreshToken(token: string) {
    const body = await this.call<{ access_token: string; expires_in?: number }>(
      `${IG_GRAPH_ROOT}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`,
    );
    return { accessToken: body.access_token, expiresAt: expiry(body.expires_in) };
  }

  async profile(token: string): Promise<IgProfile> {
    const me = await this.call<{
      id: string;
      user_id?: string | number;
      username?: string;
      name?: string;
      account_type?: string;
      profile_picture_url?: string;
    }>(
      `${IG_GRAPH}/me?${new URLSearchParams({
        fields: 'id,user_id,username,name,account_type,profile_picture_url',
        access_token: token,
      })}`,
    );
    return {
      // user_id is the professional account id that webhooks report as entry.id.
      igUserId: String(me.user_id ?? me.id),
      username: me.username ?? null,
      name: me.name ?? null,
      accountType: me.account_type ?? null,
      profilePictureUrl: me.profile_picture_url ?? null,
    };
  }

  async listMedia(token: string, limit = 50): Promise<IgMedia[]> {
    const body = await this.call<{ data?: RawMedia[] }>(
      `${IG_GRAPH}/me/media?${new URLSearchParams({
        fields: 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
        limit: String(limit),
        access_token: token,
      })}`,
    );
    return (body.data ?? []).map((m) => ({
      id: m.id,
      caption: m.caption ?? null,
      media_type: m.media_type ?? null,
      media_product_type: m.media_product_type ?? null,
      permalink: m.permalink ?? null,
      // Videos have a thumbnail_url; images only a media_url.
      thumbnail_url: m.thumbnail_url ?? (m.media_type === 'VIDEO' ? null : (m.media_url ?? null)),
      posted_at: m.timestamp ?? null,
      like_count: m.like_count ?? null,
      comments_count: m.comments_count ?? null,
    }));
  }

  /** Turns on comment / message webhooks for this account. */
  async subscribeWebhooks(token: string): Promise<boolean> {
    const body = await this.call<{ success?: boolean }>(
      `${IG_GRAPH}/me/subscribed_apps?${new URLSearchParams({
        subscribed_fields: WEBHOOK_FIELDS.join(','),
        access_token: token,
      })}`,
      { method: 'POST' },
    );
    return body.success === true;
  }

  async unsubscribeWebhooks(token: string): Promise<void> {
    await this.call(`${IG_GRAPH}/me/subscribed_apps?${new URLSearchParams({ access_token: token })}`, {
      method: 'DELETE',
    });
  }
}

function expiry(expiresIn: number | undefined): string | null {
  return expiresIn != null ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
}
