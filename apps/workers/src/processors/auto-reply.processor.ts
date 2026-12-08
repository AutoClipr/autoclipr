import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { AUTO_REPLY_QUEUE } from '../jobs.constants';
import { AutoReplyService, type CommentJob, type ProcessResult } from '../auto-reply/auto-reply.service';

/**
 * Instagram comment → DM. The limiter keeps us well under Instagram's
 * messaging limits across all accounts; per-account throttling from Instagram
 * comes back as a rate-limit error and is retried with backoff.
 */
@Processor(AUTO_REPLY_QUEUE, { concurrency: 4, limiter: { max: 10, duration: 1000 } })
export class AutoReplyProcessor extends WorkerHost {
  private readonly logger = new Logger(AutoReplyProcessor.name);

  constructor(private readonly autoReply: AutoReplyService) {
    super();
  }

  async process(job: Job<CommentJob>): Promise<ProcessResult> {
    const result = await this.autoReply.process(job.data);
    this.logger.log(`auto-reply comment=${job.data.commentId} result=${result}`);
    return result;
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<CommentJob> | undefined, err: Error) {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts ?? 1);
    this.logger.warn(`auto-reply comment=${job.data.commentId} attempt=${job.attemptsMade} failed: ${err.message}`);
    if (final) await this.autoReply.markFailed(job.data, err.message).catch(() => undefined);
  }
}
