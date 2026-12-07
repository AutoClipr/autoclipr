import { estimateCompletionAt } from './utils/estimate-completion';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ChannelMonitorService } from '../channels/channel-monitor.service';
import { randomUUID } from 'crypto';
import { summarizeSrt } from '../../common/srt';
import { HOOK_TEMPLATES, hookAllowed, hookTemplate } from '../../common/hook-templates';
import { ENHANCEMENTS, enhancement, enhancementAllowed, estimateEnhancementCredits, type EnhancementId } from '../../common/enhancements';
import type { EnhancementsDto } from './dto/enhancements.dto';
import type { HookDto } from './dto/hook.dto';
import type { LayoutDto, SubtitleUploadDto } from './dto/layout.dto';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MonitoringService, NR_EVENTS } from '@autoclipr/monitoring';
import { ClipsRepository, type Clip } from '../clips/clips.repository';
import { JobsService } from '../jobs/jobs.service';
import { JobsRepository } from '../jobs/jobs.repository';
import { JobType } from '../jobs/jobs.constants';
import { InsufficientCreditsError, UsersRepository } from '../users/users.repository';
import { StorageService } from '../storage/storage.service';
import { VideosRepository, type Video, type VideoDeletionReason } from './videos.repository';
import { InitUploadDto } from './dto/init-upload.dto';
import { ImportUrlDto } from './dto/import-url.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { getSourceLabel, parseVideoUrl } from './utils/video-url.util';
import { featureForEnhancement, featureForHookKind } from '../features/feature-catalog';
import { FeatureManagementService } from '../features/feature-management.service';
import { formatMinutes, planFor } from '../../common/plans';
import { BrandKitsService } from '../brand-kits/brand-kits.service';

/** An upload still waiting for "Generate" after this long is treated as abandoned. */
export const ABANDONED_UPLOAD_MS = 3 * 60 * 60 * 1000;

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    private readonly videosRepo: VideosRepository,
    private readonly clipsRepo: ClipsRepository,
    private readonly storage: StorageService,
    private readonly jobsService: JobsService,
    private readonly jobsRepo: JobsRepository,
    private readonly usersRepo: UsersRepository,
    private readonly monitoring: MonitoringService,
    private readonly config: ConfigService,
    private readonly brandKits: BrandKitsService,
    private readonly features: FeatureManagementService,
    @Optional() private readonly channelMonitor?: ChannelMonitorService,
  ) {}

  async initUpload(userId: string, dto: InitUploadDto) {
    await this.features.assertLocalUpload();
    const bucket =
      this.config.get<string>('buckets.videos') ??
      process.env.STORAGE_BUCKET_VIDEOS ??
      'videos';
    const storagePath = this.storage.createUploadPath(userId, dto.filename);
    const signed = await this.storage.createSignedUploadUrl(storagePath, bucket);

    const video = await this.videosRepo.create({
      user_id: userId,
      title: dto.title,
      storage_path: storagePath,
      status: 'uploading',
      mime_type: dto.mime_type,
      file_size_bytes: dto.size,
      source_type: 'upload',
    });

    const profile = await this.usersRepo.getById(userId);
    this.monitoring.recordEvent(NR_EVENTS.VIDEO_UPLOAD_STARTED, {
      userId,
      videoId: video.id,
      fileSize: dto.size,
      plan: profile?.subscription_tier ?? 'free',
    });

    return {
      video_id: video.id,
      upload_url: signed.signedUrl,
      storage_path: storagePath,
    };
  }

  /**
   * The video's real title from YouTube's public oEmbed endpoint, so the row
   * is named even if the download later fails. Null on any error.
   */
  private async fetchYoutubeTitle(url: string): Promise<string | null> {
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
        { signal: AbortSignal.timeout(3000) },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as { title?: string };
      return data.title?.trim() || null;
    } catch {
      return null;
    }
  }

  async importFromUrl(userId: string, dto: ImportUrlDto) {
    // From the Channels page: the detection must be the user's and not already running
    // (a retry/double-click can't charge twice), and its stored URL is the source.
    let detectedSeconds: number | null = null;
    if (dto.detected_video_id && this.channelMonitor) {
      const detected = await this.channelMonitor.assertCanGenerate(userId, dto.detected_video_id);
      detectedSeconds = detected.duration_seconds ?? null;
      dto = { ...dto, url: detected.video_url, title: dto.title ?? detected.title ?? undefined };
    }
    const parsed = parseVideoUrl(dto.url);
    if (!parsed.isSupported) {
      throw new BadRequestException(
        'Unsupported URL. Use YouTube, Vimeo, Loom, Google Drive, or a direct MP4 link.',
      );
    }
    // Feature Management: clip generation, URL import and this provider must be on.
    await this.features.assertUrlImport(parsed.sourceType);
    await this.assertRequestFeatures(dto);

    const limits = await this.planLimits(userId);
    // Length known up front (Channels page): refuse before charging instead of refunding later.
    if (detectedSeconds != null && detectedSeconds > limits.maxVideoSeconds) {
      throw new BadRequestException(limits.tooLongMessage);
    }
    // Before charging: an unknown/foreign kit or a Starter plan fails here.
    const brand = dto.brand_kit_id ? await this.brandKits.renderConfig(userId, dto.brand_kit_id) : null;
    const render = await this.renderOptions(userId, dto.layout, dto.subtitle_srt_path);
    const hook = await this.hookOptions(userId, dto.hook, dto.layout?.aspect_ratio);
    const clipCount = dto.clip_count ?? 10;
    const fx = await this.enhancementOptions(userId, dto.enhancements, clipCount, dto.durations);
    // Captions off (even with a brand kit) → no caption charge.
    const captionCredits = dto.caption_style === 'none' ? 0 : await this.features.captionCredits();
    const costPerClip = (this.config.get<number>('clipCreditCost') ?? 1) + captionCredits + hook.perClip;
    const totalCost = costPerClip * clipCount + fx.credits;

    const title =
      dto.title?.trim() ||
      (parsed.sourceType === 'youtube' ? await this.fetchYoutubeTitle(parsed.normalizedUrl) : null) ||
      `${getSourceLabel(parsed.sourceType)} import · ${new Date().toLocaleDateString()}`;

    const video = await this.videosRepo.create({
      user_id: userId,
      title,
      storage_path: 'url-import:pending',
      status: 'importing',
      source_url: parsed.normalizedUrl,
      source_type: parsed.sourceType,
      mime_type: 'video/mp4',
    });

    await this.videosRepo.updateStoragePath(video.id, `url-import:${video.id}`);

    // Charge before the job is queued, not after the pipeline finishes. The
    // pipeline costs real money (yt-dlp egress, Whisper, LLM analysis, FFmpeg
    // render) the moment it starts, so the balance has to be committed first —
    // otherwise concurrent requests all pass a check against the same balance
    // and get far more processing than they paid for.
    try {
      await this.usersRepo.deductCredits(userId, totalCost, 'url_import_pipeline', video.id);
    } catch (err) {
      await this.videosRepo.updateStatus(video.id, 'failed');
      if (err instanceof InsufficientCreditsError) {
        const balance = (await this.usersRepo.getById(userId))?.credits ?? 0;
        throw new BadRequestException(
          `Not enough credits: need ${totalCost} (${clipCount} clips × ${costPerClip} credits). You have ${balance}. Reduce clip count or upgrade your plan.`,
        );
      }
      throw err;
    }

    let job: Awaited<ReturnType<JobsService['enqueueAndDispatch']>>;
    try {
      job = await this.jobsService.enqueueAndDispatch({
        user_id: userId,
        video_id: video.id,
        job_type: JobType.URL_PIPELINE,
        payload: {
          video_id: video.id,
          source_url: parsed.normalizedUrl,
          source_type: parsed.sourceType,
          clip_count: clipCount,
          durations: dto.durations ?? [15, 30, 45, 60],
          caption_style: dto.caption_style ?? 'viral',
          caption_language: dto.caption_language ?? 'en',
          ...(dto.moments_to_include ? { moments_to_include: dto.moments_to_include } : {}),
          platforms: dto.platforms ?? ['tiktok', 'instagram', 'youtube', 'linkedin'],
          export_quality: dto.export_quality ?? 'hd',
          auto_publish: dto.auto_publish ?? false,
          credit_cost: totalCost,
          ...limits.payload,
          ...(brand ? { brand } : {}),
          ...render,
          ...hook.payload,
          ...fx.payload,
        },
      });
    } catch (err) {
      // Charged but never queued — give the credits back rather than silently
      // keeping them.
      await this.refundQuietly(userId, totalCost, 'url_import_enqueue_failed', video.id);
      await this.videosRepo.updateStatus(video.id, 'failed');
      throw err;
    }

    if (dto.detected_video_id && this.channelMonitor) {
      await this.channelMonitor
        .linkGeneration(userId, dto.detected_video_id, video.id)
        .catch((err: unknown) => this.logger.warn(`Could not link detected video: ${err instanceof Error ? err.message : err}`));
    }

    return {
      video_id: video.id,
      job_id: job.id,
      source_type: parsed.sourceType,
      source_label: parsed.displayName,
      title: video.title,
      status: 'importing',
    };
  }

  /**
   * Plan limits for a job, resolved from the user's profile tier — never from
   * the request. They travel in the job payload so the worker enforces them.
   */
  private async planLimits(userId: string) {
    const profile = await this.usersRepo.getById(userId);
    const plan = planFor(profile?.subscription_tier);
    return {
      maxVideoSeconds: plan.maxVideoSeconds,
      tooLongMessage: `Your ${plan.name} plan supports videos up to ${formatMinutes(plan.maxVideoSeconds)}. Trim the video or upgrade your plan.`,
      payload: {
        plan_id: plan.id,
        max_video_seconds: plan.maxVideoSeconds,
        watermark: plan.watermark,
      },
    };
  }

  /**
   * Layout + subtitle options for a job, checked server-side before charging:
   * the aspect ratio must be on the user's plan, and an SRT must be the
   * caller's own upload that exists.
   */
  private async renderOptions(userId: string, layout?: LayoutDto, srtPath?: string) {
    const out: Record<string, unknown> = {};
    if (layout) {
      const ratio = layout.aspect_ratio ?? '9:16';
      const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
      if (!plan.aspectRatios.includes(ratio)) {
        throw new ForbiddenException(`${ratio} output is available on the Creator, Pro and Business plans.`);
      }
      out.layout = { ...layout, aspect_ratio: ratio };
    }
    if (srtPath) {
      if (!srtPath.startsWith(`${userId}/subtitles/`) || srtPath.includes('..')) {
        throw new BadRequestException('Invalid subtitle file.');
      }
      if (!(await this.storage.objectExists(this.videosBucket(), srtPath))) {
        throw new BadRequestException('Subtitle file not found. Please upload it again.');
      }
      out.subtitle_srt_path = srtPath;
    }
    return out;
  }

  /**
   * AI Hook & Headline: the template must exist, match the kind, support the
   * output ratio and be on the user's plan. Checked before charging; its
   * per-clip credits are added to the job cost (and refunded with it).
   */
  private async hookOptions(userId: string, hook: HookDto | undefined, ratio = '9:16') {
    if (!hook) return { payload: {}, perClip: 0 };
    const t = hookTemplate(hook.template_id);
    if (!t || t.kind !== hook.kind) throw new BadRequestException('Unknown hook template.');
    // Enabled check and the per-clip price come from Feature Management.
    const credits = await this.features.hookCredits(t.kind);
    if (!t.ratios.includes(ratio)) throw new BadRequestException(`${t.name} isn't available for ${ratio} output.`);
    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    if (!hookAllowed(plan.hookAccess, t)) {
      throw new ForbiddenException(
        plan.hookAccess === 'none'
          ? 'AI hooks and headlines are available on the Creator, Pro and Business plans.'
          : `The ${t.name} hook is available on the Pro and Business plans.`,
      );
    }
    return {
      perClip: credits,
      payload: {
        hook: {
          ...hook,
          placement: hook.placement ?? 'opening',
          duration: hook.duration ?? t.defaultSeconds,
          sfx: hook.sfx ?? t.sfx !== 'none',
          sfx_type: t.sfx,
          // Refunded per clip by the worker if this hook fails to render.
          credits,
          text: hook.text?.trim() || undefined,
        },
      },
    };
  }

  /**
   * Video enhancements: each must exist, be built and be on the user's plan.
   * Per-minute features are charged up front at the longest allowed clip
   * length; the worker refunds the difference once real lengths are known.
   */
  private async enhancementOptions(userId: string, dto: EnhancementsDto | undefined, clipCount: number, durations?: number[]) {
    const on = Object.entries(dto ?? {}).filter(([, v]) => v != null).map(([k]) => k);
    if (!on.length) return { payload: {}, credits: 0 };
    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    for (const id of on) {
      const e = enhancement(id);
      if (!e) throw new BadRequestException(`Unknown enhancement: ${id}.`);
      if (!e.available) throw new BadRequestException(`${e.name} isn't available yet.`);
      if (!enhancementAllowed(plan.enhancementAccess, e)) {
        throw new ForbiddenException(`${e.name} is available on the Creator, Pro and Business plans.`);
      }
    }
    if (dto?.voice_dubbing && dto?.caption_translation && dto.voice_dubbing.language !== dto.caption_translation.language) {
      throw new BadRequestException('Voice dubbing and caption translation must use the same language.');
    }
    // Enabled check, allowed languages and per-minute rates come from Feature Management.
    const rates = await this.features.enhancementRates(on, {
      voice_dubbing: dto?.voice_dubbing?.language,
      caption_translation: dto?.caption_translation?.language,
    });
    const maxSeconds = Math.max(60, ...(durations?.length ? durations : [60]));
    const { perMinute, credits } = estimateEnhancementCredits(on as EnhancementId[], clipCount, maxSeconds, rates);
    return {
      credits,
      payload: { enhancements: dto, enhancement_billing: { per_minute: perMinute, charged: credits } },
    };
  }

  /**
   * Per-request options governed by Feature Management: custom clip lengths
   * and an uploaded SRT. Checked before any charge. (`platforms` here are only
   * tags on the result; posting goes through /clips/:id/publish, which checks
   * the publishing flags.)
   */
  private async assertRequestFeatures(dto: { durations?: number[]; subtitle_srt_path?: string }) {
    if (dto.durations?.length) await this.features.assertEnabled('custom_clip_length');
    if (dto.subtitle_srt_path) await this.features.assertEnabled('subtitle_upload');
  }

  /** Enhancements with the caller's access to each. */
  async enhancementList(userId: string) {
    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    return {
      access: plan.enhancementAccess,
      items: await Promise.all(
        ENHANCEMENTS.map(async (e) => {
          // Availability and price as set in Feature Management.
          const key = featureForEnhancement(e.id)?.key;
          const on = key ? await this.features.isFeatureEnabled(key) : e.available;
          const price = key ? await this.features.getFeatureCreditCost(key) : null;
          // paused: built, but switched off by an admin (the web hides it rather than "coming soon").
          const item = { ...e, available: e.available && on, paused: e.available && !on, creditsPerMinute: price ?? e.creditsPerMinute };
          return { ...item, allowed: enhancementAllowed(plan.enhancementAccess, item) };
        }),
      ),
    };
  }

  /** Hook templates with the caller's access to each. */
  async hookTemplates(userId: string) {
    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    return {
      access: plan.hookAccess,
      templates: await Promise.all(
        HOOK_TEMPLATES.map(async (t) => {
          const key = featureForHookKind(t.kind)?.key;
          const on = key ? await this.features.isFeatureEnabled(key) : true;
          const price = key ? await this.features.getFeatureCreditCost(key) : null;
          return { ...t, credits: price ?? t.credits, available: on, allowed: on && hookAllowed(plan.hookAccess, t) };
        }),
      ),
    };
  }

  /** Signed upload URL for an .srt under the caller's own prefix. */
  async createSubtitleUpload(userId: string, dto: SubtitleUploadDto) {
    await this.features.assertEnabled('subtitle_upload');
    if (!/\.srt$/i.test(dto.filename)) throw new BadRequestException('Only .srt subtitle files are supported.');
    const path = `${userId}/subtitles/${randomUUID()}.srt`;
    const signed = await this.storage.createSignedUploadUrl(path, this.videosBucket());
    return { path, upload_url: signed.signedUrl };
  }

  /**
   * Read an uploaded SRT back and check its content (not just the extension):
   * returns cue count, skipped blocks and a short preview.
   */
  async validateSubtitle(userId: string, path: string) {
    await this.features.assertEnabled('subtitle_upload');
    if (!path.startsWith(`${userId}/subtitles/`) || path.includes('..')) throw new BadRequestException('Invalid subtitle file.');
    const url = await this.storage.createSignedDownloadUrl(this.videosBucket(), path, 120);
    if (!url) throw new BadRequestException('Subtitle file not found. Please upload it again.');
    const res = await fetch(url);
    if (!res.ok) throw new BadRequestException('Subtitle file not found. Please upload it again.');
    const text = await res.text();
    if (text.length > 1_048_576) throw new BadRequestException('Subtitle file is too large (max 1 MB).');
    const summary = summarizeSrt(text);
    if (!summary.cues) throw new BadRequestException('No valid subtitles found. Check the file is a valid .srt.');
    return { path, ...summary };
  }

  /**
   * Refund on a failure path. Never throws: the caller is already unwinding a
   * different error and a refund problem shouldn't replace it — log and move on.
   */
  private async refundQuietly(
    userId: string,
    amount: number,
    reason: string,
    referenceId: string,
  ): Promise<void> {
    try {
      await this.usersRepo.refundCredits(userId, amount, reason, referenceId);
    } catch (refundErr) {
      this.monitoring.noticeError(
        refundErr instanceof Error ? refundErr : new Error(String(refundErr)),
        { source: 'refundCredits', userId, amount: String(amount), reason },
      );
    }
  }

  async getPipeline(userId: string, videoId: string) {
    const video = await this.videosRepo.getById(videoId, userId);
    if (!video) throw new NotFoundException('Video not found');

    const job = await this.jobsRepo.findLatestByVideo(videoId);
    const result = (job?.result ?? {}) as Record<string, unknown>;
    const steps = (result.steps as Array<Record<string, unknown>>) ?? [];

    let queueState: string | null = null;
    let queueHint: string | null = null;
    if (job?.status === 'queued') {
      queueState = await this.jobsService.getBullJobState(job.id);
      if (queueState === 'waiting' || queueState === 'delayed') {
        queueHint =
          'Your video is waiting in the queue. If this lasts more than a minute, check that the Railway workers service is running.';
      } else if (queueState === 'active') {
        queueHint = 'Processing is starting…';
      } else if (queueState === 'missing') {
        try {
          await this.jobsService.redispatchQueuedJob(job.id);
          queueState = await this.jobsService.getBullJobState(job.id);
          queueHint =
            queueState === 'waiting' || queueState === 'delayed'
              ? 'Job re-queued — processing will start shortly.'
              : 'Re-queued your job. If nothing happens in a minute, check Railway workers logs.';
        } catch {
          queueHint =
            'Job was not found in the queue. Please upload again or delete this video and retry.';
        }
      }
    }

    const progressFromResult =
      typeof result.progress_percent === 'number' ? result.progress_percent : 0;
    const progress_percent =
      job?.status === 'queued' && progressFromResult === 0
        ? 2
        : progressFromResult;

    return {
      video_id: video.id,
      title: video.title,
      status: video.status,
      source_url: video.source_url,
      source_type: video.source_type,
      analysis: video.analysis ?? result.analysis ?? null,
      job: job
        ? {
            id: job.id,
            type: job.job_type,
            status: job.status,
            error: job.error_message,
          }
        : null,
      current_step: result.current_step ?? null,
      steps,
      clips_created: result.clips_created ?? 0,
      progress_percent,
      estimated_completion_at:
        job?.status === 'processing'
          ? estimateCompletionAt(job.started_at, progress_percent)
          : null,
      queue_state: queueState,
      queue_hint: queueHint,
      error_message: job?.error_message ?? null,
    };
  }

  async completeUpload(userId: string, videoId: string, dto: CompleteUploadDto = {}) {
    const video = await this.videosRepo.getById(videoId, userId);
    if (!video) throw new NotFoundException('Video not found');
    // Only an upload that hasn't started processing can be completed, so a
    // double click or retry never charges twice.
    if (video.status && video.status !== 'uploading') {
      throw new BadRequestException('This video is already being processed.');
    }

    // Feature Management: AI work starts here, so clip generation must be on.
    await this.features.assertEnabled('ai_clip_generation');
    await this.assertRequestFeatures(dto);

    const limits = await this.planLimits(userId);
    // Early, friendly rejection when the browser already measured the file.
    // Not trusted: the worker re-checks the real duration before any AI work.
    if (dto.source_duration_seconds != null && dto.source_duration_seconds > limits.maxVideoSeconds + 5) {
      throw new BadRequestException(limits.tooLongMessage);
    }
    const brand = dto.brand_kit_id ? await this.brandKits.renderConfig(userId, dto.brand_kit_id) : null;
    const render = await this.renderOptions(userId, dto.layout, dto.subtitle_srt_path);
    const hook = await this.hookOptions(userId, dto.hook, dto.layout?.aspect_ratio);

    const clipCount = dto.clip_count ?? 5;
    const fx = await this.enhancementOptions(userId, dto.enhancements, clipCount, dto.durations);
    // Captions off (even with a brand kit) → no caption charge.
    const captionCredits = dto.caption_style === 'none' ? 0 : await this.features.captionCredits();
    const costPerClip = (this.config.get<number>('clipCreditCost') ?? 1) + captionCredits + hook.perClip;
    const totalCost = costPerClip * clipCount + fx.credits;

    // Charged up front, same as URL imports; the pipeline refunds on failure.
    try {
      await this.usersRepo.deductCredits(userId, totalCost, 'upload_pipeline', videoId);
    } catch (err) {
      if (err instanceof InsufficientCreditsError) {
        const balance = (await this.usersRepo.getById(userId))?.credits ?? 0;
        throw new BadRequestException(
          `Not enough credits: need ${totalCost} (${clipCount} clips × ${costPerClip} credits). You have ${balance}. Reduce clip count or upgrade your plan.`,
        );
      }
      throw err;
    }

    await this.videosRepo.updateStatus(videoId, 'processing');

    try {
      await this.jobsService.enqueueAndDispatch({
        user_id: userId,
        video_id: videoId,
        job_type: JobType.ANALYZE_VIDEO,
        payload: {
          video_id: videoId,
          clip_count: clipCount,
          durations: dto.durations?.length ? dto.durations : [15, 30, 45, 60],
          caption_style: dto.caption_style ?? 'viral',
          caption_language: dto.caption_language ?? 'en',
          ...(dto.moments_to_include ? { moments_to_include: dto.moments_to_include } : {}),
          platforms: dto.platforms ?? ['tiktok', 'instagram', 'youtube', 'linkedin'],
          export_quality: dto.export_quality ?? 'hd',
          credit_cost: totalCost,
          ...limits.payload,
          ...(brand ? { brand } : {}),
          ...render,
          ...hook.payload,
          ...fx.payload,
        },
      });
    } catch (err) {
      await this.refundQuietly(userId, totalCost, 'upload_enqueue_failed', videoId);
      await this.videosRepo.updateStatus(videoId, 'failed');
      throw err;
    }

    if (dto.replace_duplicates) void this.deleteDuplicatesQuietly(userId, video, dto.source_duration_seconds);

    return { status: 'processing', credit_cost: totalCost };
  }

  /**
   * An earlier upload of the same video: same title and the same length
   * (within a second). If the earlier one hasn't been measured yet (still
   * processing), the file size has to match instead.
   */
  /**
   * Uploads the user never generated clips from (tab closed, browser crashed):
   * the page deletes its own when it can; this catches the rest. Removes the
   * source file, the row (so it leaves Agent runs and My Clips) and any jobs.
   */
  @Cron(CronExpression.EVERY_30_MINUTES, { name: 'abandoned-upload-cleanup' })
  async cleanupAbandonedUploads(maxAgeMs = ABANDONED_UPLOAD_MS): Promise<number> {
    let removed = 0;
    try {
      const stale = await this.videosRepo.listAbandonedUploads(new Date(Date.now() - maxAgeMs));
      for (const v of stale) {
        try {
          await this.delete(v.user_id, v.id, { reason: 'abandoned' });
          removed++;
        } catch (err) {
          this.logger.warn(`Abandoned upload cleanup failed for ${v.id}: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (removed) this.logger.log(`Removed ${removed} abandoned upload(s)`);
    } catch (err) {
      this.logger.warn(`Abandoned upload lookup failed: ${err instanceof Error ? err.message : err}`);
    }
    return removed;
  }

  async findDuplicate(
    userId: string,
    title: string,
    durationSeconds?: number,
    sizeBytes?: number,
  ): Promise<Pick<Video, 'id' | 'title' | 'status' | 'created_at'> | null> {
    const match = (await this.findDuplicates(userId, title, durationSeconds, sizeBytes))[0];
    return match ? { id: match.id, title: match.title, status: match.status, created_at: match.created_at } : null;
  }

  /** Every earlier upload matching this title and length (or size, when not yet measured). */
  private async findDuplicates(userId: string, title: string, durationSeconds?: number, sizeBytes?: number): Promise<Video[]> {
    const clean = title.trim();
    if (!clean) return [];
    const candidates = await this.videosRepo.findByTitle(userId, clean);
    return candidates.filter((v) => {
      if (v.duration_seconds != null && durationSeconds != null) {
        return Math.abs(Number(v.duration_seconds) - durationSeconds) <= 1;
      }
      // bigint column: arrives as a string
      return v.file_size_bytes != null && sizeBytes != null && Number(v.file_size_bytes) === sizeBytes;
    });
  }

  /**
   * "Upload anyway": delete the earlier copies of this video (rows, source
   * files and their clips). Runs after the new upload is queued and never
   * throws; videos still being processed are left alone.
   */
  private async deleteDuplicatesQuietly(userId: string, video: Video, durationSeconds?: number) {
    try {
      const dupes = (
        await this.findDuplicates(userId, video.title, durationSeconds ?? (video.duration_seconds != null ? Number(video.duration_seconds) : undefined), video.file_size_bytes != null ? Number(video.file_size_bytes) : undefined)
      ).filter((v) => v.id !== video.id && !['uploading', 'processing', 'queued'].includes(v.status ?? ''));
      for (const d of dupes) {
        try {
          await this.delete(userId, d.id, { reason: 'duplicate' });
        } catch (err) {
          this.logger.warn(`Duplicate cleanup failed for ${d.id}: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (dupes.length) this.logger.log(`Removed ${dupes.length} earlier upload(s) of video ${video.id}`);
    } catch (err) {
      this.logger.warn(`Duplicate lookup failed for ${video.id}: ${err instanceof Error ? err.message : err}`);
    }
  }

  async list(userId: string, page: number, limit: number) {
    const offset = (page - 1) * limit;
    const { items, total } = await this.videosRepo.listByUser(userId, limit, offset);
    // Real clip totals per video (the album cards), not just the clips a page loaded.
    const counts = await this.clipsRepo.countByVideoIds(userId, items.map((v) => v.id)).catch(() => ({} as Record<string, number>));
    const withCounts = items.map((v) => ({ ...v, clip_count: counts[v.id] ?? 0 }));
    return { items: await this.withSignedThumbnails(withCounts), total };
  }

  async get(userId: string, videoId: string) {
    const video = await this.videosRepo.getById(videoId, userId);
    if (!video) throw new NotFoundException('Video not found');
    return (await this.withSignedThumbnails([video]))[0];
  }

  /** Thumbnails are stored as paths; return signed read URLs for the browser. */
  private async withSignedThumbnails<T extends { thumbnail_url: string | null }>(
    rows: T[],
  ): Promise<T[]> {
    const bucket = this.videosBucket();
    return Promise.all(
      rows.map(async (row) => ({
        ...row,
        thumbnail_url: await this.storage.signedUrlFor(row.thumbnail_url, bucket),
      })),
    );
  }

  private clipsBucket(): string {
    return this.config.get<string>('buckets.clips') ?? 'clips';
  }

  private videosBucket(): string {
    return (
      this.config.get<string>('buckets.videos') ??
      process.env.STORAGE_BUCKET_VIDEOS ??
      'videos'
    );
  }

  private isStoragePath(path: string | null | undefined): path is string {
    if (!path) return false;
    return !path.startsWith('url-import:');
  }

  private storagePathsForClip(clip: Clip): string[] {
    const bucket = this.clipsBucket();
    const paths = new Set<string>();

    if (clip.storage_path) {
      paths.add(clip.storage_path);
      paths.add(this.storage.clipThumbPath(clip.storage_path));
    }

    const thumbPath = this.storage.objectPathFrom(clip.thumbnail_url, bucket);
    if (thumbPath) paths.add(thumbPath);

    const subtitlePath = this.storage.objectPathFrom(clip.subtitle_url, bucket);
    if (subtitlePath) paths.add(subtitlePath);

    return [...paths].filter(Boolean);
  }

  private storagePathsForVideo(video: {
    storage_path: string | null;
    thumbnail_url: string | null;
  }): string[] {
    const bucket = this.videosBucket();
    const paths = new Set<string>();

    if (this.isStoragePath(video.storage_path)) {
      paths.add(video.storage_path);
      paths.add(this.storage.clipThumbPath(video.storage_path));
    }

    const thumbPath = this.storage.objectPathFrom(video.thumbnail_url, bucket);
    if (thumbPath) paths.add(thumbPath);

    return [...paths].filter(Boolean);
  }

  /** Returns false if Storage rejected the removal, so callers can decide. */
  private async removeStorageObjects(bucket: string, paths: string[]): Promise<boolean> {
    if (!paths.length) return true;
    try {
      await this.storage.removeObjects(bucket, paths);
      return true;
    } catch (err) {
      this.logger.warn(
        `Storage removal failed for ${paths.length} object(s) in ${bucket}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /**
   * `requireStorageRemoval` keeps the database row when Storage removal fails,
   * so the delete can be retried. Off by default: a user clicking delete wants
   * it gone from their dashboard, and an already-missing file shouldn't block
   * that. Retention turns it on, because there the whole point is that the
   * file is gone — dropping the row while the object survives would orphan it
   * in the bucket and make a liar of the notice we emailed the owner.
   *
   * `reason` is recorded in video_deletions, which is the only trace a deleted
   * video leaves — the row itself is hard-deleted.
   */
  async delete(
    userId: string,
    videoId: string,
    opts: { requireStorageRemoval?: boolean; reason?: VideoDeletionReason } = {},
  ) {
    const video = await this.videosRepo.getById(videoId, userId);
    if (!video) throw new NotFoundException('Video not found');

    const clips = await this.clipsRepo.listByVideoId(videoId, userId);

    // One remove call for every clip object rather than one per clip —
    // removeObjects already takes a list, so deleting a video with 20 clips
    // was making 20 sequential Storage round trips for no reason.
    const [clipsRemoved, videoRemoved] = await Promise.all([
      this.removeStorageObjects(
        this.clipsBucket(),
        clips.flatMap((clip) => this.storagePathsForClip(clip)),
      ),
      this.removeStorageObjects(
        this.videosBucket(),
        this.storagePathsForVideo(video),
      ),
    ]);

    if (opts.requireStorageRemoval && !(clipsRemoved && videoRemoved)) {
      throw new Error(
        `Storage removal failed for video ${videoId}; keeping the row so it can be retried`,
      );
    }

    await this.videosRepo.deleteById(videoId, userId);

    // Written after the row is gone, so we never record a deletion that did
    // not happen. Failures are logged and swallowed: the video really is
    // deleted at this point, and losing an audit row must not turn a
    // successful delete into an error for the caller.
    try {
      await this.videosRepo.recordDeletion({
        video_id: videoId,
        user_id: userId,
        title: video.title ?? null,
        reason: opts.reason ?? 'user',
        clip_count: clips.length,
      });
    } catch (err) {
      this.logger.error(
        `Failed to record deletion of video ${videoId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { deleted: true, id: videoId };
  }
}
