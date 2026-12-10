import { Injectable, Logger } from '@nestjs/common';
import { EmailService } from '@autoclipr/emails';
import { DatabaseService } from '../database/database.service';
import { InstagramMessagingClient, type SendOutcome, type TokenRoute } from './instagram-messaging.client';
import {
  mediaMatches,
  monthlyLimit,
  monthStartIso,
  pickReply,
  renderDm,
  triggerMatches,
  type MatchableAutomation,
} from './matching';

/** Payload queued by the API webhook (apps/api auto-reply-webhook.service.ts). */
export interface CommentJob {
  igUserId: string;
  commentId: string;
  mediaId: string | null;
  text: string;
  fromId: string | null;
  fromUsername: string | null;
  parentId: string | null;
  receivedAt: string;
}

/** Thrown for transient failures; BullMQ retries the job with backoff. */
export class RetryableError extends Error {}

export type ProcessResult =
  | 'unknown_account'
  | 'account_inactive'
  | 'duplicate'
  | 'ignored_owner'
  | 'no_match'
  | 'limit_reached'
  | 'processed'
  | 'failed';

type Account = {
  id: string;
  user_id: string;
  ig_user_id: string;
  username: string | null;
  status: string;
  access_token: string | null;
  auth_provider: 'instagram' | 'facebook' | null;
  page_id: string | null;
};

function routeOf(account: Account): TokenRoute {
  return { provider: account.auth_provider === 'facebook' ? 'facebook' : 'instagram', pageId: account.page_id };
}

type Automation = MatchableAutomation & {
  user_id: string;
  dm_text: string;
  button_label: string;
  public_replies_enabled: boolean;
  link_slug: string;
  activated_at: string | null;
  public_replies: string[];
};

type LogRow = { id: string; status: string };

const FINAL_EVENT = ['ignored_owner', 'no_match', 'limit_reached', 'processed', 'failed'];

@Injectable()
export class AutoReplyService {
  private readonly logger = new Logger(AutoReplyService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ig: InstagramMessagingClient,
    private readonly email: EmailService,
  ) {}

  private q<T>(sql: string, params: unknown[]): Promise<T[]> {
    return this.db.client.query(sql, params).then((r) => r.rows as T[]);
  }

  trackedUrl(slug: string): string {
    const base = process.env.API_PUBLIC_URL || 'http://localhost:8080';
    return `${base.replace(/\/$/, '')}/api/v1/instagram-auto-reply/r/${slug}`;
  }

  async process(job: CommentJob): Promise<ProcessResult> {
    const [account] = await this.q<Account>(
      `SELECT a.id, a.user_id, a.ig_user_id, a.username, a.status, t.access_token, t.auth_provider, t.page_id
         FROM instagram_accounts a LEFT JOIN instagram_account_tokens t ON t.account_id = a.id
        WHERE a.ig_user_id = $1`,
      [job.igUserId],
    );
    if (!account) return 'unknown_account';
    if (account.status !== 'connected' || !account.access_token) return 'account_inactive';

    const event = await this.claimEvent(account, job);
    if (!event) return 'duplicate';

    // Never answer the account's own comments (including our public replies).
    if (job.fromId && job.fromId === account.ig_user_id) {
      await this.finishEvent(event, 'ignored_owner', null);
      return 'ignored_owner';
    }

    const automation = await this.findAutomation(account, job);
    if (!automation) {
      await this.finishEvent(event, 'no_match', null);
      return 'no_match';
    }

    if (await this.overMonthlyLimit(account.user_id)) {
      await this.finishEvent(event, 'limit_reached', automation.id, 'Monthly DM limit reached');
      return 'limit_reached';
    }

    const dm = await this.sendOnce(account, automation, event, job, 'private_reply', () =>
      this.ig.sendPrivateReply({
        igUserId: account.ig_user_id,
        token: account.access_token!,
        commentId: job.commentId,
        text: renderDm(automation.dm_text, job.fromUsername),
        buttonLabel: automation.button_label,
        url: this.trackedUrl(automation.link_slug),
        route: routeOf(account),
      }),
    );
    if (dm !== 'sent') {
      await this.finishEvent(event, 'failed', automation.id, dm === 'skipped' ? 'DM already attempted' : `DM ${dm}`);
      return 'failed';
    }

    if (automation.public_replies_enabled) {
      const text = pickReply(automation.public_replies);
      if (text) {
        await this.sendOnce(account, automation, event, job, 'public_reply', () =>
          this.ig.sendPublicReply({ token: account.access_token!, commentId: job.commentId, text, route: routeOf(account) }),
        );
      }
    }

    await this.finishEvent(event, 'processed', automation.id);
    return 'processed';
  }

  /** Inserts the comment event, or returns the existing one while it is still unfinished. */
  private async claimEvent(account: Account, job: CommentJob): Promise<{ id: string } | null> {
    const [inserted] = await this.q<{ id: string }>(
      `INSERT INTO instagram_comment_events
         (user_id, account_id, ig_comment_id, ig_media_id, commenter_id, commenter_username, comment_text, status, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing', $8)
       ON CONFLICT (account_id, ig_comment_id) DO NOTHING
       RETURNING id`,
      [account.user_id, account.id, job.commentId, job.mediaId, job.fromId, job.fromUsername, job.text.slice(0, 2200), job.receivedAt],
    );
    if (inserted) return inserted;
    const [existing] = await this.q<{ id: string; status: string }>(
      `SELECT id, status FROM instagram_comment_events WHERE account_id = $1 AND ig_comment_id = $2`,
      [account.id, job.commentId],
    );
    if (!existing || FINAL_EVENT.includes(existing.status)) return null;
    return existing;
  }

  private async finishEvent(event: { id: string }, status: string, automationId: string | null, error?: string) {
    await this.q(
      `UPDATE instagram_comment_events
          SET status = $2, matched_automation_id = $3, error_message = $4, processed_at = NOW()
        WHERE id = $1`,
      [event.id, status, automationId, error ?? null],
    );
  }

  /** Highest-priority active automation that matches the comment. */
  private async findAutomation(account: Account, job: CommentJob): Promise<Automation | null> {
    const rows = await this.q<Automation>(
      `SELECT a.id, a.user_id, a.media_scope, a.ig_media_id, a.trigger_type, a.match_mode, a.whole_word,
              a.dm_text, a.button_label, a.public_replies_enabled, a.link_slug, a.activated_at,
              COALESCE((SELECT array_agg(k.keyword) FROM instagram_automation_keywords k
                         WHERE k.automation_id = a.id AND k.kind = 'include'), '{}') AS keywords,
              COALESCE((SELECT array_agg(k.keyword) FROM instagram_automation_keywords k
                         WHERE k.automation_id = a.id AND k.kind = 'exclude'), '{}') AS exclude_keywords,
              COALESCE((SELECT array_agg(r.body ORDER BY r.position) FROM instagram_automation_replies r
                         WHERE r.automation_id = a.id), '{}') AS public_replies
         FROM instagram_automations a
        WHERE a.account_id = $1 AND a.status = 'active'
        ORDER BY a.priority ASC, a.created_at ASC`,
      [account.id],
    );
    let mediaPostedAt: string | null | undefined;
    for (const a of rows) {
      if (!triggerMatches(a, job.text)) continue;
      const media = mediaMatches(a, job.mediaId);
      if (media === false) continue;
      if (media === 'resolve') {
        // "Next post": the first post published after the automation went live.
        mediaPostedAt ??= await this.ig.mediaTimestamp(account.access_token!, job.mediaId!, routeOf(account));
        if (!mediaPostedAt || !a.activated_at || Date.parse(mediaPostedAt) < Date.parse(a.activated_at)) continue;
        const [pinned] = await this.q<{ ig_media_id: string }>(
          `UPDATE instagram_automations SET ig_media_id = COALESCE(ig_media_id, $2), updated_at = NOW()
            WHERE id = $1 RETURNING ig_media_id`,
          [a.id, job.mediaId],
        );
        if (pinned?.ig_media_id !== job.mediaId) continue;
      }
      return a;
    }
    return null;
  }

  private async overMonthlyLimit(userId: string): Promise<boolean> {
    const [row] = await this.q<{ tier: string | null; sent: string }>(
      `SELECT (SELECT subscription_tier FROM profiles WHERE id = $1) AS tier,
              (SELECT COUNT(*) FROM instagram_message_logs
                WHERE user_id = $1 AND kind = 'private_reply' AND status = 'sent' AND sent_at >= $2) AS sent`,
      [userId, monthStartIso()],
    );
    return Number(row?.sent ?? 0) >= monthlyLimit(row?.tier);
  }

  /**
   * Sends one message at most once per comment and kind.
   *
   * The log row is claimed ('sending') before the request. A row left in
   * 'sending' by a crashed worker, or marked 'unknown' after a timeout, is
   * never resent; only 'pending' and 'retry' (Instagram refused, nothing sent)
   * can be sent. Returns 'sent', 'skipped' (already handled), or the failure kind.
   */
  private async sendOnce(
    account: Account,
    automation: Automation,
    event: { id: string },
    job: CommentJob,
    kind: 'private_reply' | 'public_reply',
    send: () => Promise<SendOutcome>,
  ): Promise<'sent' | 'skipped' | 'rejected' | 'unknown'> {
    await this.q(
      `INSERT INTO instagram_message_logs (user_id, account_id, automation_id, comment_event_id, ig_comment_id, kind, status, recipient_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
       ON CONFLICT DO NOTHING`,
      [account.user_id, account.id, automation.id, event.id, job.commentId, kind, job.fromId],
    );
    const [claimed] = await this.q<LogRow>(
      `UPDATE instagram_message_logs SET status = 'sending', attempts = attempts + 1, updated_at = NOW()
        WHERE account_id = $1 AND ig_comment_id = $2 AND kind = $3 AND automation_id = $4
          AND status IN ('pending', 'retry')
        RETURNING id, status`,
      [account.id, job.commentId, kind, automation.id],
    );
    if (!claimed) {
      const [current] = await this.q<LogRow>(
        `SELECT id, status FROM instagram_message_logs WHERE account_id = $1 AND ig_comment_id = $2 AND kind = $3 AND automation_id = $4`,
        [account.id, job.commentId, kind, automation.id],
      );
      return current?.status === 'sent' ? 'sent' : 'skipped';
    }

    const outcome = await send();
    switch (outcome.kind) {
      case 'sent':
        await this.setLog(claimed.id, 'sent', { messageId: outcome.id });
        return 'sent';
      case 'rate_limited':
        await this.setLog(claimed.id, 'retry', outcome);
        throw new RetryableError(`Instagram rate limit (${outcome.code}): ${outcome.message}`);
      case 'unknown':
        this.logger.warn(`Instagram ${kind} outcome unknown for comment ${job.commentId}: ${outcome.message}`);
        await this.setLog(claimed.id, 'unknown', outcome);
        return 'unknown';
      default:
        await this.setLog(claimed.id, 'failed', outcome);
        if (outcome.tokenInvalid) await this.revokeAccount(account, 'Instagram access was revoked or expired');
        this.logger.warn(`Instagram ${kind} rejected for comment ${job.commentId}: ${outcome.code} ${outcome.message}`);
        return 'rejected';
    }
  }

  private async setLog(id: string, status: string, info: { messageId?: string | null; code?: string; message?: string }) {
    await this.q(
      `UPDATE instagram_message_logs
          SET status = $2, ig_message_id = COALESCE($3, ig_message_id), error_code = $4, error_message = $5,
              sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE sent_at END, updated_at = NOW()
        WHERE id = $1`,
      [id, status, info.messageId ?? null, info.code ?? null, info.message?.slice(0, 500) ?? null],
    );
  }

  /** Token revoked: stop the account, pause its automations, tell the user. */
  async revokeAccount(account: Account, reason: string): Promise<void> {
    await this.q(`UPDATE instagram_accounts SET status = 'token_revoked', last_error = $2, updated_at = NOW() WHERE id = $1`, [
      account.id,
      reason,
    ]);
    await this.q(`DELETE FROM instagram_account_tokens WHERE account_id = $1`, [account.id]);
    await this.q(
      `UPDATE instagram_automations SET status = 'paused', paused_reason = 'token_revoked', updated_at = NOW()
        WHERE account_id = $1 AND status = 'active'`,
      [account.id],
    );
    try {
      const [u] = await this.q<{ email: string | null; full_name: string | null; email_notifications_enabled: boolean | null }>(
        `SELECT email, full_name, email_notifications_enabled FROM profiles WHERE id = $1`,
        [account.user_id],
      );
      if (u?.email && u.email_notifications_enabled !== false) {
        await this.email.sendAutoReplyPaused(u.email, {
          userName: u.full_name || u.email.split('@')[0],
          username: account.username ?? 'your account',
          reason,
        });
      }
    } catch (err) {
      this.logger.warn(`Auto-reply paused email failed: ${(err as Error).message}`);
    }
  }

  /** Last attempt failed: record it so the comment doesn't stay "processing". */
  async markFailed(job: CommentJob, message: string): Promise<void> {
    await this.q(
      `UPDATE instagram_comment_events e SET status = 'failed', error_message = $3, processed_at = NOW()
         FROM instagram_accounts a
        WHERE e.account_id = a.id AND a.ig_user_id = $1 AND e.ig_comment_id = $2 AND e.status = 'processing'`,
      [job.igUserId, job.commentId, message.slice(0, 500)],
    );
  }
}
