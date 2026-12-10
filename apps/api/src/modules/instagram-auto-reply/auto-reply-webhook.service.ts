import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import * as crypto from 'crypto';
import { AUTO_REPLY_COMMENT_JOB, AUTO_REPLY_QUEUE } from './auto-reply.constants';
import { AutoReplyRepository } from './auto-reply.repository';

/** What the workers receive for one comment. */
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

type CommentValue = {
  id?: string;
  text?: string;
  parent_id?: string;
  from?: { id?: string; username?: string };
  media?: { id?: string };
};

type WebhookEntry = {
  id?: string;
  time?: number;
  changes?: { field?: string; value?: CommentValue }[];
  messaging?: { read?: { mid?: string }; timestamp?: number }[];
};

/** Link-preview fetchers that open the DM link without a person tapping it. */
const BOT_UA = /facebookexternalhit|facebot|instagram.*bot|bot\b|crawler|spider|preview|slurp|whatsapp/i;

@Injectable()
export class AutoReplyWebhookService {
  private readonly logger = new Logger(AutoReplyWebhookService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly repo: AutoReplyRepository,
    @InjectQueue(AUTO_REPLY_QUEUE) private readonly queue: Queue,
  ) {}

  /** Meta's subscription handshake (GET hub.challenge). */
  verifyChallenge(mode: string | undefined, token: string | undefined, challenge: string | undefined): string {
    const expected = this.config.get<string>('instagramWebhookVerifyToken');
    if (mode !== 'subscribe' || !expected || token !== expected || !challenge) {
      throw new ForbiddenException('Webhook verification failed');
    }
    return challenge;
  }

  /** X-Hub-Signature-256 is an HMAC-SHA256 of the raw body with the app secret. */
  verifySignature(rawBody: Buffer | undefined, header: string | undefined): boolean {
    // Instagram Login webhooks are signed with the Instagram app secret; webhooks for accounts
    // connected through Facebook Login are signed with the Facebook app secret.
    const secrets = [this.config.get<string>('metaAppSecret'), this.config.get<string>('facebookAppSecret')].filter(
      (s): s is string => !!s,
    );
    if (secrets.length === 0 || !rawBody || !header?.startsWith('sha256=')) return false;
    const given = header.slice('sha256='.length);
    return secrets.some((secret) => {
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    });
  }

  /** Queues each new comment and records DM read receipts. Returns what was done. */
  async handle(payload: { object?: string; entry?: WebhookEntry[] }): Promise<{ queued: number; seen: number }> {
    if (payload.object !== 'instagram') return { queued: 0, seen: 0 };
    let queued = 0;
    const seen: string[] = [];
    let seenAt = new Date().toISOString();

    for (const entry of payload.entry ?? []) {
      if (!entry.id) continue;
      for (const change of entry.changes ?? []) {
        const v = change.value;
        if (change.field !== 'comments' || !v?.id) continue;
        const job: CommentJob = {
          igUserId: entry.id,
          commentId: v.id,
          mediaId: v.media?.id ?? null,
          text: v.text ?? '',
          fromId: v.from?.id ?? null,
          fromUsername: v.from?.username ?? null,
          parentId: v.parent_id ?? null,
          receivedAt: new Date((entry.time ?? Date.now() / 1000) * 1000).toISOString(),
        };
        // jobId dedupes Meta's redeliveries while the job is still around.
        await this.queue.add(AUTO_REPLY_COMMENT_JOB, job, {
          jobId: `ig-comment-${entry.id}-${v.id}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: { age: 24 * 3600, count: 5000 },
          removeOnFail: { age: 7 * 24 * 3600 },
        });
        queued++;
      }
      for (const m of entry.messaging ?? []) {
        if (m.read?.mid) {
          seen.push(m.read.mid);
          if (m.timestamp) seenAt = new Date(m.timestamp).toISOString();
        }
      }
    }
    if (seen.length > 0) {
      await this.repo.markSeen(seen, seenAt).catch((err: Error) => this.logger.warn(`markSeen failed: ${err.message}`));
    }
    return { queued, seen: seen.length };
  }

  /**
   * Resolves a tracked link and records the click. Returns where to redirect,
   * or null for an unknown slug. Bots are redirected without being counted.
   */
  async trackClick(
    slug: string,
    meta: { ip: string | undefined; userAgent: string | undefined; referer: string | undefined },
  ): Promise<string | null> {
    const automation = await this.repo.getAutomationBySlug(slug);
    if (!automation) return null;
    if (!meta.userAgent || !BOT_UA.test(meta.userAgent)) {
      const day = new Date().toISOString().slice(0, 10);
      const visitorHash = meta.ip
        ? crypto.createHash('sha256').update(`${meta.ip}|${day}|${this.config.get<string>('metaAppSecret') ?? ''}`).digest('hex')
        : null;
      await this.repo
        .insertClick({
          automation_id: automation.id,
          user_id: automation.user_id,
          visitor_hash: visitorHash,
          user_agent: meta.userAgent?.slice(0, 300) ?? null,
          referer: meta.referer?.slice(0, 300) ?? null,
        })
        .catch((err: Error) => this.logger.warn(`Click insert failed: ${err.message}`));
    }
    return automation.destination_url;
  }
}
