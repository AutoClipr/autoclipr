import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import type { IgMedia, IgProfile } from './instagram-graph.client';

export interface IgAccount {
  id: string;
  user_id: string;
  ig_user_id: string;
  username: string | null;
  name: string | null;
  account_type: string | null;
  profile_picture_url: string | null;
  status: 'connected' | 'disconnected' | 'token_revoked';
  webhook_subscribed: boolean;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface IgToken {
  account_id: string;
  access_token: string;
  token_expires_at: string | null;
  scopes: string[];
  /** 'instagram' = Instagram Login token; 'facebook' = Page token from Facebook Login for Business. */
  auth_provider?: 'instagram' | 'facebook';
  page_id?: string | null;
}

export interface TokenSource {
  provider: 'instagram' | 'facebook';
  pageId: string | null;
}

export interface AutomationRow {
  id: string;
  user_id: string;
  account_id: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  paused_reason: string | null;
  media_scope: string;
  ig_media_id: string | null;
  media_thumbnail_url: string | null;
  media_caption: string | null;
  media_permalink: string | null;
  trigger_type: string;
  match_mode: string;
  whole_word: boolean;
  dm_text: string;
  button_label: string;
  public_replies_enabled: boolean;
  destination_type: string;
  destination_url: string;
  destination_label: string | null;
  link_slug: string;
  priority: number;
  activated_at: string | null;
  created_at: string;
  updated_at: string;
  instagram_automation_keywords?: { keyword: string; kind: 'include' | 'exclude' }[];
  instagram_automation_replies?: { body: string; position: number }[];
}

export interface AutomationStatsRow {
  automation_id: string;
  matched: number;
  sends: number;
  views: number;
  clicks: number;
}

export type MediaRow = Omit<IgMedia, 'id'> & { ig_media_id: string };

type Result<T> = { data: T | null; error: { message: string } | null; count?: number | null };

const ACCOUNT_COLUMNS =
  'id, user_id, ig_user_id, username, name, account_type, profile_picture_url, status, webhook_subscribed, last_synced_at, last_error, created_at, updated_at';
const AUTOMATION_SELECT = '*, instagram_automation_keywords(keyword, kind), instagram_automation_replies(body, position)';

@Injectable()
export class AutoReplyRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  private async run<T>(query: PromiseLike<Result<T>>): Promise<T> {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data as T;
  }

  private async count(query: PromiseLike<Result<unknown>>): Promise<number> {
    const { error, count } = await query;
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  // ── Accounts ──────────────────────────────────────────────────────────────

  getAccount(userId: string): Promise<IgAccount | null> {
    return this.run(this.db.from('instagram_accounts').select(ACCOUNT_COLUMNS).eq('user_id', userId).maybeSingle());
  }

  getAccountByIgUserId(igUserId: string): Promise<IgAccount | null> {
    return this.run(this.db.from('instagram_accounts').select(ACCOUNT_COLUMNS).eq('ig_user_id', igUserId).maybeSingle());
  }

  getToken(accountId: string): Promise<IgToken | null> {
    return this.run(this.db.from('instagram_account_tokens').select('*').eq('account_id', accountId).maybeSingle());
  }

  /** Creates or refreshes the user's account. One Instagram account belongs to one AutoClipr user. */
  async saveAccount(
    userId: string,
    profile: IgProfile,
    token: { accessToken: string; expiresAt: string | null; scopes: string[] },
    source: TokenSource = { provider: 'instagram', pageId: null },
  ): Promise<IgAccount> {
    const now = new Date().toISOString();
    const account = await this.run<IgAccount>(
      this.db
        .from('instagram_accounts')
        .upsert(
          {
            user_id: userId,
            ig_user_id: profile.igUserId,
            username: profile.username,
            name: profile.name,
            account_type: profile.accountType,
            profile_picture_url: profile.profilePictureUrl,
            status: 'connected',
            last_error: null,
            last_synced_at: now,
            updated_at: now,
          },
          { onConflict: 'user_id' },
        )
        .select(ACCOUNT_COLUMNS)
        .single(),
    );
    await this.saveToken(account.id, token.accessToken, token.expiresAt, token.scopes, source);
    return account;
  }

  async saveToken(
    accountId: string,
    accessToken: string,
    expiresAt: string | null,
    scopes?: string[],
    source?: TokenSource,
  ): Promise<void> {
    await this.run(
      this.db.from('instagram_account_tokens').upsert(
        {
          account_id: accountId,
          access_token: accessToken,
          token_expires_at: expiresAt,
          ...(scopes ? { scopes } : {}),
          ...(source ? { auth_provider: source.provider, page_id: source.pageId } : {}),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'account_id' },
      ),
    );
  }

  async deleteToken(accountId: string): Promise<void> {
    await this.run(this.db.from('instagram_account_tokens').delete().eq('account_id', accountId));
  }

  async updateAccount(accountId: string, patch: Partial<IgAccount>): Promise<void> {
    await this.run(
      this.db
        .from('instagram_accounts')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', accountId),
    );
  }

  /** Tokens expiring before `before`, for the refresh sweep. */
  tokensExpiringBefore(before: string): Promise<IgToken[]> {
    return this.run(
      this.db.from('instagram_account_tokens').select('*').not('token_expires_at', 'is', null).lt('token_expires_at', before),
    ).then((rows) => (rows as IgToken[] | null) ?? []);
  }

  // ── Media ─────────────────────────────────────────────────────────────────

  async upsertMedia(userId: string, accountId: string, media: IgMedia[]): Promise<void> {
    if (media.length === 0) return;
    const now = new Date().toISOString();
    await this.run(
      this.db.from('instagram_media').upsert(
        media.map(({ id, ...m }) => ({ ...m, ig_media_id: id, user_id: userId, account_id: accountId, synced_at: now })),
        { onConflict: 'account_id,ig_media_id' },
      ),
    );
  }

  listMedia(accountId: string): Promise<MediaRow[]> {
    return this.run(
      this.db
        .from('instagram_media')
        .select('ig_media_id, caption, media_type, media_product_type, permalink, thumbnail_url, posted_at, like_count, comments_count')
        .eq('account_id', accountId)
        .order('posted_at', { ascending: false })
        .limit(60),
    ).then((rows) => (rows as MediaRow[] | null) ?? []);
  }

  getMedia(accountId: string, igMediaId: string): Promise<MediaRow | null> {
    return this.run(
      this.db
        .from('instagram_media')
        .select('ig_media_id, caption, media_type, media_product_type, permalink, thumbnail_url, posted_at, like_count, comments_count')
        .eq('account_id', accountId)
        .eq('ig_media_id', igMediaId)
        .maybeSingle(),
    );
  }

  // ── Automations ───────────────────────────────────────────────────────────

  listAutomations(userId: string): Promise<AutomationRow[]> {
    return this.run(
      this.db
        .from('instagram_automations')
        .select(AUTOMATION_SELECT)
        .eq('user_id', userId)
        .order('priority', { ascending: true })
        .order('created_at', { ascending: false }),
    ).then((rows) => (rows as AutomationRow[] | null) ?? []);
  }

  getAutomation(userId: string, id: string): Promise<AutomationRow | null> {
    return this.run(
      this.db.from('instagram_automations').select(AUTOMATION_SELECT).eq('user_id', userId).eq('id', id).maybeSingle(),
    );
  }

  getAutomationBySlug(slug: string): Promise<Pick<AutomationRow, 'id' | 'user_id' | 'destination_url'> | null> {
    return this.run(
      this.db.from('instagram_automations').select('id, user_id, destination_url').eq('link_slug', slug).maybeSingle(),
    );
  }

  insertAutomation(row: Partial<AutomationRow>): Promise<AutomationRow> {
    return this.run(this.db.from('instagram_automations').insert(row).select('*').single());
  }

  async updateAutomation(userId: string, id: string, patch: Partial<AutomationRow>): Promise<void> {
    await this.run(
      this.db
        .from('instagram_automations')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('id', id),
    );
  }

  async deleteAutomation(userId: string, id: string): Promise<void> {
    await this.run(this.db.from('instagram_automations').delete().eq('user_id', userId).eq('id', id));
  }

  /** Replaces keywords and public replies. */
  async replaceChildren(
    userId: string,
    automationId: string,
    keywords: { keyword: string; kind: 'include' | 'exclude' }[],
    replies: string[],
  ): Promise<void> {
    await this.run(this.db.from('instagram_automation_keywords').delete().eq('automation_id', automationId));
    await this.run(this.db.from('instagram_automation_replies').delete().eq('automation_id', automationId));
    if (keywords.length > 0) {
      await this.run(
        this.db
          .from('instagram_automation_keywords')
          .insert(keywords.map((k) => ({ ...k, automation_id: automationId, user_id: userId }))),
      );
    }
    if (replies.length > 0) {
      await this.run(
        this.db
          .from('instagram_automation_replies')
          .insert(replies.map((body, position) => ({ body, position, automation_id: automationId, user_id: userId }))),
      );
    }
  }

  async maxPriority(userId: string): Promise<number> {
    const row = await this.run<{ priority: number } | null>(
      this.db
        .from('instagram_automations')
        .select('priority')
        .eq('user_id', userId)
        .order('priority', { ascending: false })
        .limit(1)
        .maybeSingle(),
    );
    return row?.priority ?? -1;
  }

  async setPriorities(userId: string, ids: string[]): Promise<void> {
    for (const [priority, id] of ids.entries()) {
      await this.updateAutomation(userId, id, { priority });
    }
  }

  /** System pause (token revoked, disconnected). User-paused and drafts are left alone. */
  async pauseActiveForAccount(accountId: string, reason: string): Promise<void> {
    await this.run(
      this.db
        .from('instagram_automations')
        .update({ status: 'paused', paused_reason: reason, updated_at: new Date().toISOString() })
        .eq('account_id', accountId)
        .eq('status', 'active'),
    );
  }

  // ── Tracking and analytics ────────────────────────────────────────────────

  async insertClick(row: { automation_id: string; user_id: string; visitor_hash: string | null; user_agent: string | null; referer: string | null }) {
    await this.run(this.db.from('instagram_link_clicks').insert(row));
  }

  async markSeen(messageIds: string[], seenAt: string): Promise<void> {
    if (messageIds.length === 0) return;
    await this.run(
      this.db
        .from('instagram_message_logs')
        .update({ seen_at: seenAt })
        .in('ig_message_id', messageIds)
        .is('seen_at', null),
    );
  }

  automationStats(userId: string): Promise<AutomationStatsRow[]> {
    return this.run(
      this.db.from('instagram_automation_stats').select('automation_id, matched, sends, views, clicks').eq('user_id', userId),
    ).then((rows) => (rows as AutomationStatsRow[] | null) ?? []);
  }

  /** Private replies sent since `since` (the monthly usage meter). */
  dmsSentSince(userId: string, since: string): Promise<number> {
    return this.count(
      this.db
        .from('instagram_message_logs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('kind', 'private_reply')
        .eq('status', 'sent')
        .gte('sent_at', since),
    );
  }
}
