import { aiContext } from '../pipeline/ai-usage.service';
import { toUserMessage } from '../pipeline/user-error.util';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  MonitoringService,
  NR_EVENTS,
  type DistributedTraceHeaders,
} from '@autoclipr/monitoring';
import { formatForLog } from '../common/log-sanitize.util';
import { DatabaseService } from '../database/database.service';
import { CLIP_QUEUE } from '../jobs.constants';
import { UrlPipelineService } from '../pipeline/url-pipeline.service';
import { diagnosisOf } from '../pipeline/pipeline-error.util';
import { PublishService } from '../publish/publish.service';
import {
  PUBLISH_SCHEDULED_JOB,
  SCHEDULER_TICK_JOB,
  ScheduledPublishService,
} from '../publish/scheduled-publish.service';
import type { UrlPipelinePayload } from '../pipeline/types';

@Processor(CLIP_QUEUE)
export class ClipProcessor extends WorkerHost {
  private readonly logger = new Logger(ClipProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly urlPipeline: UrlPipelineService,
    private readonly publishService: PublishService,
    private readonly monitoring: MonitoringService,
    private readonly scheduledPublish: ScheduledPublishService,
  ) {
    super();
  }

  @OnWorkerEvent('active')
  onActive(job: Job) {
    this.logger.log(
      `QUEUE active bullId=${job.id} name=${job.name} attempts=${job.attemptsMade + 1}\n${formatForLog(job.data)}`,
    );
    this.monitoring.logAction('start', `BullMQ.${job.name}`, {
      jobId: job.data.jobId as string | undefined,
      videoId: job.data.video_id as string | undefined,
      userId: job.data.userId as string | undefined,
      bullId: String(job.id),
      attempt: job.attemptsMade + 1,
    });
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    const ms = job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : 0;
    this.logger.log(`QUEUE completed bullId=${job.id} name=${job.name} ${ms}ms`);
    this.monitoring.recordMetric('Custom/AutoClipr/Job/DurationMs', ms);
    this.monitoring.logAction('success', `BullMQ.${job.name}`, {
      jobId: job.data.jobId as string | undefined,
      videoId: job.data.video_id as string | undefined,
      userId: job.data.userId as string | undefined,
      bullId: String(job.id),
      durationMs: ms,
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error) {
    const id = job?.id ?? 'unknown';
    const name = job?.name ?? 'unknown';
    // errorMessage is written for the customer and cannot name a proxy host or
    // an env var. The diagnosis carries what an operator needs, on the same
    // event — reporting the symptom without it is what made a flagged exit IP
    // indistinguishable from an undeployed worker.
    const diagnosis = diagnosisOf(err);

    this.logger.error(`QUEUE failed bullId=${id} name=${name} — ${err.message}`);
    this.monitoring.logAction('failure', `BullMQ.${name}`, {
      jobId: job?.data?.jobId as string | undefined,
      videoId: job?.data?.video_id as string | undefined,
      userId: job?.data?.userId as string | undefined,
      bullId: String(id),
      errorMessage: err.message,
      ...(diagnosis ? { diagnosis } : {}),
      jobType: name,
      source: 'bullmq.failed',
    });
    this.monitoring.noticeError(err, {
      jobId: job?.data?.jobId as string | undefined,
      videoId: job?.data?.video_id as string | undefined,
      jobType: name,
      ...(diagnosis ? { diagnosis } : {}),
      source: 'bullmq.failed',
    });
  }

  async process(job: Job): Promise<void> {
    const traceHeaders = job.data._nrTrace as DistributedTraceHeaders | undefined;
    return this.monitoring.withBackgroundTransaction(
      `BullMQ/${job.name}`,
      'BullMQ',
      // Every AI call inside this job is attributed to its user, video and job.
      () => aiContext.run(
        { userId: job.data.userId as string | undefined, videoId: job.data.video_id as string | undefined, jobId: job.data.jobId as string | undefined },
        () => this.processJob(job),
      ),
      traceHeaders,
    );
  }

  private async processJob(job: Job): Promise<void> {
    const jobId = job.data.jobId as string | undefined;
    const name = job.name;
    const started = Date.now();
    const userId = job.data.userId as string | undefined;
    const videoId = job.data.video_id as string | undefined;

    this.monitoring.logAction('start', `Job.${name}`, {
      jobId,
      videoId,
      userId,
      bullId: String(job.id),
    });

    this.logger.log(
      `JOB start name=${name} jobId=${jobId ?? '-'} bullId=${job.id}\n${formatForLog(job.data)}`,
    );

    try {
      if (jobId) {
        await this.db.client.query(
          `UPDATE processing_jobs SET status = 'processing', started_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
          [jobId],
        );
      }

      let result: unknown;

      switch (name) {
        case 'url_pipeline':
          await this.urlPipeline.run(job.data as UrlPipelinePayload, jobId);
          result = { status: 'completed', video_id: job.data.video_id };
          break;
        case 'generate_clips':
          await this.handleGenerateClips(job.data, jobId);
          result = { status: 'completed', video_id: job.data.video_id };
          break;
        case 'export_clip':
          await this.handleExport(jobId);
          result = { status: 'completed', job_id: jobId };
          break;
        case 'analyze_video':
          await this.handleAnalyze(job.data, jobId);
          result = { status: 'completed', video_id: job.data.video_id };
          break;
        case 'publish_clip':
          await this.publishService.run(job.data as Record<string, unknown>, jobId);
          result = { status: 'completed', clip_id: job.data.clip_id };
          break;
        case SCHEDULER_TICK_JOB:
          result = { status: 'completed', queued: await this.scheduledPublish.tick() };
          break;
        case PUBLISH_SCHEDULED_JOB:
          await this.scheduledPublish.publishTarget(job.data.targetId as string, job.attemptsMade);
          result = { status: 'completed', target_id: job.data.targetId };
          break;
        default:
          this.logger.warn(`Unknown job type: ${name}`);
          result = { status: 'ignored', name };
      }

      this.monitoring.logAction('success', `Job.${name}`, {
        jobId,
        videoId,
        userId,
        bullId: String(job.id),
        durationMs: Date.now() - started,
        resultSummary: formatForLog(result),
      });

      this.logger.log(
        `JOB done name=${name} jobId=${jobId ?? '-'} bullId=${job.id} ${Date.now() - started}ms\n${formatForLog(result)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';

      this.monitoring.logAction('failure', `Job.${name}`, {
        jobId,
        videoId,
        userId,
        bullId: String(job.id),
        durationMs: Date.now() - started,
        errorMessage: message,
        jobType: name,
      });

      this.logger.error(
        `JOB failed name=${name} jobId=${jobId ?? '-'} bullId=${job.id} ${Date.now() - started}ms — ${message}`,
      );

      this.monitoring.recordEvent(NR_EVENTS.VIDEO_PROCESSING_FAILED, {
        userId,
        videoId,
        jobId,
        error: message.slice(0, 500),
        jobType: name,
      });

      if (err instanceof Error) {
        this.monitoring.noticeError(err, {
          userId,
          videoId,
          jobId,
          jobType: name,
        });
      }

      if (jobId) {
        await this.db.client.query(
          `UPDATE processing_jobs SET status = 'failed', error_message = $1, completed_at = NOW() WHERE id = $2`,
          [toUserMessage(err), jobId],
        );
      }
      if (videoId) {
        await this.db.client.query(`UPDATE videos SET status = 'failed' WHERE id = $1`, [videoId]);
      }
      throw err;
    }
  }

  private async handleGenerateClips(data: Record<string, unknown>, jobId?: string) {
    const videoId = data.video_id as string;
    const clipCount = (data.clip_count as number) ?? 3;
    const durations = (data.durations as number[]) ?? [30, 45, 60];
    const captionStyle = (data.caption_style as string) ?? 'viral';
    const captionLanguage = (data.caption_language as string) ?? 'en';
    const platforms = (data.platforms as string[]) ?? ['tiktok', 'instagram', 'youtube'];
    const exportQuality = (data.export_quality as string) ?? 'hd';

    const userRes = await this.db.client.query(
      `SELECT user_id, storage_path, duration_seconds FROM videos WHERE id = $1`,
      [videoId],
    );
    const row = userRes.rows[0];
    const userId = row?.user_id;
    if (!userId || !row?.storage_path) {
      throw new Error('Video not found or missing storage_path — upload must complete first');
    }

    await this.urlPipeline.run(
      {
        video_id: videoId,
        source_url: `storage://${row.storage_path}`,
        clip_count: clipCount,
        durations,
        caption_style: captionStyle,
        caption_language: captionLanguage,
        ...(typeof data.moments_to_include === 'string' && data.moments_to_include.trim() ? { moments_to_include: data.moments_to_include.trim().slice(0, 500) } : {}),
        platforms,
        export_quality: exportQuality,
        ...(typeof data.max_video_seconds === 'number' ? { max_video_seconds: data.max_video_seconds } : {}),
        ...(typeof data.credit_cost === 'number' ? { credit_cost: data.credit_cost } : {}),
        watermark: data.watermark === true,
      } as UrlPipelinePayload,
      jobId,
    );
  }

  private async handleExport(jobId?: string) {
    if (jobId) {
      await this.db.client.query(
        `UPDATE processing_jobs SET status = 'completed', result = $1::jsonb, completed_at = NOW() WHERE id = $2`,
        [
          JSON.stringify({
            export_url: null,
            resolution: '1080x1920',
            quality: 'hd',
            message: 'Clip already exported during url_pipeline',
          }),
          jobId,
        ],
      );
    }
  }

  private async handleAnalyze(data: Record<string, unknown>, jobId?: string) {
    const videoId = data.video_id as string;
    await this.db.client.query(`UPDATE videos SET status = 'processing' WHERE id = $1`, [videoId]);

    const videoRes = await this.db.client.query(
      `SELECT user_id, storage_path, source_url, duration_seconds FROM videos WHERE id = $1`,
      [videoId],
    );
    const v = videoRes.rows[0];
    if (!v?.storage_path) {
      throw new Error('Video file not available for analysis');
    }

    await this.urlPipeline.run(
      {
        video_id: videoId,
        source_url: v.source_url ?? `storage://${v.storage_path}`,
        // Options chosen on the create screen; older jobs fall back to defaults.
        clip_count: (data.clip_count as number) ?? 5,
        durations: (data.durations as number[]) ?? [30, 45, 60],
        caption_style: data.caption_style as string | undefined,
        caption_language: data.caption_language as string | undefined,
        ...(typeof data.moments_to_include === 'string' && data.moments_to_include.trim() ? { moments_to_include: data.moments_to_include.trim().slice(0, 500) } : {}),
        platforms: data.platforms as string[] | undefined,
        export_quality: data.export_quality as string | undefined,
        ...(typeof data.credit_cost === 'number' ? { credit_cost: data.credit_cost } : {}),
        ...(typeof data.max_video_seconds === 'number' ? { max_video_seconds: data.max_video_seconds } : {}),
        ...(typeof data.plan_id === 'string' ? { plan_id: data.plan_id } : {}),
        ...(data.brand && typeof data.brand === 'object' ? { brand: data.brand } : {}),
        ...(data.layout && typeof data.layout === 'object' ? { layout: data.layout } : {}),
        ...(typeof data.subtitle_srt_path === 'string' ? { subtitle_srt_path: data.subtitle_srt_path } : {}),
        // Missing flag (jobs queued before plans existed) → no watermark.
        watermark: data.watermark === true,
      } as UrlPipelinePayload,
      jobId,
    );
  }
}
