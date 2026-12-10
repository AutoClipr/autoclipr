import { Injectable } from '@nestjs/common';
import { fetchWithTimeout } from '../../common/utils/fetch-with-timeout.util';
import { FB_GRAPH } from './auto-reply.constants';
import { InstagramApiError, type IgMedia, type IgProfile } from './instagram-graph.client';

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

type RawPage = {
  id: string;
  access_token?: string;
  instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string };
};

/** Instagram professional account reached through a Facebook Page (Facebook Login for Business). */
export interface FbLinkedAccount {
  pageId: string;
  pageToken: string;
  profile: IgProfile;
}

/** Instagram Graph calls over graph.facebook.com with a Page access token. */
@Injectable()
export class FacebookGraphClient {
  private async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await fetchWithTimeout(url, init);
    const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
    if (!res.ok || body.error) {
      const message = body.error?.message ?? `Facebook request failed (${res.status})`;
      throw new InstagramApiError(message, res.status, body.error?.code ?? null);
    }
    return body;
  }

  /** Authorization code → short-lived user token. */
  async exchangeCode(input: { appId: string; appSecret: string; redirectUri: string; code: string }): Promise<string> {
    const body = await this.call<{ access_token?: string }>(
      `${FB_GRAPH}/oauth/access_token?${new URLSearchParams({
        client_id: input.appId,
        client_secret: input.appSecret,
        redirect_uri: input.redirectUri,
        code: input.code,
      })}`,
    );
    if (!body.access_token) throw new InstagramApiError('Facebook did not return an access token', 400, null);
    return body.access_token;
  }

  /** Short-lived → long-lived user token. Page tokens fetched with it don't expire. */
  async longLivedUserToken(appId: string, appSecret: string, shortToken: string): Promise<string> {
    const body = await this.call<{ access_token: string }>(
      `${FB_GRAPH}/oauth/access_token?${new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortToken,
      })}`,
    );
    return body.access_token;
  }

  /** Permissions the user actually granted. */
  async grantedPermissions(userToken: string): Promise<string[]> {
    const body = await this.call<{ data?: { permission: string; status: string }[] }>(
      `${FB_GRAPH}/me/permissions?${new URLSearchParams({ access_token: userToken })}`,
    );
    return (body.data ?? []).filter((p) => p.status === 'granted').map((p) => p.permission);
  }

  /** First Page the user manages that has an Instagram professional account linked. */
  async findLinkedAccount(userToken: string): Promise<FbLinkedAccount | null> {
    const body = await this.call<{ data?: RawPage[] }>(
      `${FB_GRAPH}/me/accounts?${new URLSearchParams({
        fields: 'id,access_token,instagram_business_account{id,username,name,profile_picture_url}',
        limit: '100',
        access_token: userToken,
      })}`,
    );
    const page = (body.data ?? []).find((p) => p.instagram_business_account?.id && p.access_token);
    if (!page) return null;
    const ig = page.instagram_business_account!;
    return {
      pageId: page.id,
      pageToken: page.access_token!,
      profile: {
        igUserId: ig.id,
        username: ig.username ?? null,
        name: ig.name ?? null,
        accountType: 'BUSINESS',
        profilePictureUrl: ig.profile_picture_url ?? null,
      },
    };
  }

  async profile(igUserId: string, pageToken: string): Promise<IgProfile> {
    const me = await this.call<{ id: string; username?: string; name?: string; profile_picture_url?: string }>(
      `${FB_GRAPH}/${encodeURIComponent(igUserId)}?${new URLSearchParams({
        fields: 'id,username,name,profile_picture_url',
        access_token: pageToken,
      })}`,
    );
    return {
      igUserId: me.id,
      username: me.username ?? null,
      name: me.name ?? null,
      accountType: 'BUSINESS',
      profilePictureUrl: me.profile_picture_url ?? null,
    };
  }

  async listMedia(igUserId: string, pageToken: string, limit = 50): Promise<IgMedia[]> {
    const body = await this.call<{ data?: RawMedia[] }>(
      `${FB_GRAPH}/${encodeURIComponent(igUserId)}/media?${new URLSearchParams({
        fields: 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
        limit: String(limit),
        access_token: pageToken,
      })}`,
    );
    return (body.data ?? []).map((m) => ({
      id: m.id,
      caption: m.caption ?? null,
      media_type: m.media_type ?? null,
      media_product_type: m.media_product_type ?? null,
      permalink: m.permalink ?? null,
      thumbnail_url: m.thumbnail_url ?? (m.media_type === 'VIDEO' ? null : (m.media_url ?? null)),
      posted_at: m.timestamp ?? null,
      like_count: m.like_count ?? null,
      comments_count: m.comments_count ?? null,
    }));
  }

  /** Installs the app on the Page so Instagram comment and message webhooks are delivered. */
  async subscribePage(pageId: string, pageToken: string): Promise<boolean> {
    const body = await this.call<{ success?: boolean }>(
      `${FB_GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps?${new URLSearchParams({
        subscribed_fields: 'feed,messages',
        access_token: pageToken,
      })}`,
      { method: 'POST' },
    );
    return body.success === true;
  }

  async unsubscribePage(pageId: string, pageToken: string): Promise<void> {
    await this.call(
      `${FB_GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps?${new URLSearchParams({ access_token: pageToken })}`,
      { method: 'DELETE' },
    );
  }
}
