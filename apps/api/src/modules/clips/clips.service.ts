import { FeatureManagementService } from '../features/feature-management.service';
import { planFor } from '../../common/plans';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobsService } from '../jobs/jobs.service';
import { JobType } from '../jobs/jobs.constants';
import { StorageService } from '../storage/storage.service';
import { PlatformsRepository } from '../platforms/platforms.repository';
import type { PlatformId } from '../platforms/dto/platform.dto';
import { InsufficientCreditsError, UsersRepository } from '../users/users.repository';
import { VideosRepository } from '../videos/videos.repository';
import { ClipsRepository, type Clip, type ClipListOptions } from './clips.repository';
import { PublicationsRepository, type ClipPublication } from './publications.repository';
import { GenerateClipsDto } from './dto/generate-clips.dto';
import type { PublishClipDto } from '../platforms/dto/platform.dto';

/** Platforms with a working publisher in apps/workers. */
const PUBLISHABLE = new Set<string>(['youtube', 'instagram', 'facebook']);

export type EnrichedClip = Clip & {
  download_url?: string | null;
  thumbnail_url?: string | null;
  publications?: ClipPublication[];
};

@Injectable()
export class ClipsService {
  constructor(
    private readonly clipsRepo: ClipsRepository,
    private readonly publicationsRepo: PublicationsRepository,
    private readonly platformsRepo: PlatformsRepository,
    private readonly videosRepo: VideosRepository,
    private readonly usersRepo: UsersRepository,
    private readonly jobsService: JobsService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
    private readonly features: FeatureManagementService,
  ) {}

  private clipsBucket(): string {
    return this.config.get<string>('buckets.clips') ?? 'clips';
  }

  private async resolveThumbnailUrl(clip: Clip): Promise<string | null> {
    const bucket = this.clipsBucket();
    const candidates = new Set<string>();

    if (clip.storage_path) {
      candidates.add(this.storage.clipThumbPath(clip.storage_path));
    }

    const fromStoredUrl = this.storage.objectPathFrom(
      clip.thumbnail_url,
      bucket,
    );
    if (fromStoredUrl) {
      if (/\.mp4$/i.test(fromStoredUrl)) {
        candidates.add(this.storage.clipThumbPath(fromStoredUrl));
      } else {
        candidates.add(fromStoredUrl);
      }
    }

    // Probe every candidate at once rather than walking them one at a time:
    // each check is a Storage round trip, and they don't depend on each other.
    // Order still decides the winner — the first candidate that resolves wins.
    const resolved = await Promise.all(
      [...candidates]
        .filter(Boolean)
        .map(async (objectPath) => {
          const exists = await this.storage.objectExists(bucket, objectPath);
          if (!exists) return null;
          return this.storage.createSignedDownloadUrl(bucket, objectPath);
        }),
    );

    return resolved.find((url) => Boolean(url)) ?? null;
  }

  private async enrichClip(clip: Clip): Promise<EnrichedClip> {
    const bucket = this.clipsBucket();

    if (clip.status !== 'completed' || !clip.storage_path) {
      const [thumbnail_url, subtitle_url] = await Promise.all([
        this.storage.signedUrlFor(clip.thumbnail_url, bucket),
        this.storage.signedUrlFor(clip.subtitle_url, bucket),
      ]);
      return { ...clip, download_url: null, thumbnail_url, subtitle_url };
    }

    // Independent Storage calls — awaiting them in sequence doubled the
    // latency of every clip in a listing for no reason.
    const [download_url, thumbnail_url, subtitle_url] = await Promise.all([
      this.storage.createSignedDownloadUrl(bucket, clip.storage_path),
      this.resolveThumbnailUrl(clip),
      this.storage.signedUrlFor(clip.subtitle_url, bucket),
    ]);

    return { ...clip, download_url, thumbnail_url, subtitle_url };
  }

  /** Plan limits for the worker, from the profile tier — never the request. */
  private async planPayload(userId: string) {
    const plan = planFor((await this.usersRepo.getById(userId))?.subscription_tier);
    return { plan_id: plan.id, max_video_seconds: plan.maxVideoSeconds, watermark: plan.watermark };
  }

  async generate(userId: string, dto: GenerateClipsDto) {
    await this.features.assertEnabled('ai_clip_generation');
    const video = await this.videosRepo.getById(dto.video_id, userId);
    if (!video) throw new NotFoundException('Video not found');
    if (video.status !== 'ready') {
      throw new BadRequestException(
        video.status === 'processing' || video.status === 'analyzing' || video.status === 'importing'
          ? 'Video is still processing. Wait for analysis to finish, then try again.'
          : 'Video is not ready for processing',
      );
    }

    const clipCount = dto.clip_count ?? 3;
    const costPerClip = this.config.get<number>('clipCreditCost') ?? 5;
    const totalCost = costPerClip * clipCount;

    try {
      await this.usersRepo.deductCredits(userId, totalCost, 'clip_generation', dto.video_id);
    } catch (err) {
      if (err instanceof InsufficientCreditsError) {
        const balance = (await this.usersRepo.getById(userId))?.credits ?? 0;
        throw new BadRequestException(
          `Not enough credits: need ${totalCost} (${clipCount} clips × ${costPerClip} credits). You have ${balance}. Reduce clip count or upgrade your plan.`,
        );
      }
      throw err;
    }

    try {
      return await this.jobsService.enqueueAndDispatch({
        user_id: userId,
        video_id: dto.video_id,
        job_type: JobType.GENERATE_CLIPS,
        payload: {
          video_id: dto.video_id,
          clip_count: clipCount,
          aspect_ratio: dto.aspect_ratio ?? '9:16',
          with_subtitles: dto.with_subtitles ?? true,
          durations: dto.durations ?? [15, 30, 45, 60],
          caption_style: dto.caption_style ?? 'viral',
          caption_language: dto.caption_language ?? 'en',
          platforms: dto.platforms ?? ['tiktok', 'instagram', 'youtube'],
          export_quality: dto.export_quality ?? 'hd',
          credit_cost: totalCost,
          ...(await this.planPayload(userId)),
        },
      });
    } catch (err) {
      // Charged but never queued — give the credits back.
      try {
        await this.usersRepo.refundCredits(
          userId,
          totalCost,
          'clip_generation_enqueue_failed',
          dto.video_id,
        );
      } catch {
        // Swallow: the original enqueue error is the one worth surfacing.
      }
      throw err;
    }
  }

  stats(userId: string) {
    return this.clipsRepo.statsByUser(userId);
  }

  async list(userId: string, page: number, limit: number, videoId?: string, opts?: ClipListOptions) {
    const offset = (page - 1) * limit;
    const { items, total } = opts
      ? await this.clipsRepo.listByUser(userId, limit, offset, videoId, opts)
      : await this.clipsRepo.listByUser(userId, limit, offset, videoId);
    const [publications, videoTitles] = await Promise.all([
      this.publicationsRepo.listByClipIds(items.map((c) => c.id)),
      Promise.resolve()
        .then(() => this.videosRepo.titlesByIds(userId, [...new Set(items.map((c) => c.video_id).filter(Boolean))]))
        .catch(() => ({}) as Record<string, string>),
    ]);
    const pubsByClip = new Map<string, ClipPublication[]>();
    for (const pub of publications) {
      const list = pubsByClip.get(pub.clip_id) ?? [];
      list.push(pub);
      pubsByClip.set(pub.clip_id, list);
    }

    const enriched = await Promise.all(
      items.map(async (clip) => ({
        ...(await this.enrichClip(clip)),
        video_title: videoTitles[clip.video_id] ?? null,
        publications: pubsByClip.get(clip.id) ?? [],
      })),
    );
    return { items: enriched, total };
  }

  async get(userId: string, clipId: string) {
    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');
    const enriched = await this.enrichClip(clip);
    const publications = await this.publicationsRepo.listByClip(clipId, userId);
    return { ...enriched, publications };
  }

  async getPublications(userId: string, clipId: string) {
    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');
    return this.publicationsRepo.listByClip(clipId, userId);
  }

  async publish(userId: string, clipId: string, dto: PublishClipDto) {
    // Feature Management: publishing and each chosen platform must be on.
    await this.features.assertPublishing(dto.platforms);
    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');
    if (clip.status !== 'completed' || !clip.storage_path) {
      throw new BadRequestException('Clip is not ready to publish');
    }

    const connections = await this.platformsRepo.listByUser(userId);
    const connected = new Set(connections.map((c) => c.platform));
    const missing = dto.platforms.filter((p) => !connected.has(p));
    if (missing.length) {
      throw new BadRequestException(
        `Connect these platforms first: ${missing.join(', ')}. Go to Settings → Platforms.`,
      );
    }

    const unauthorized = dto.platforms.filter((platform) => {
      const conn = connections.find((c) => c.platform === platform);
      return (
        platform === 'youtube' &&
        (conn?.auth_status !== 'authorized' || !conn?.has_tokens)
      );
    });
    if (unauthorized.length) {
      throw new BadRequestException(
        'Authorize YouTube posting in Settings → Platforms before publishing to YouTube Shorts.',
      );
    }

    // Only YouTube, Instagram and Facebook have working publishers; fail fast instead of
    // queueing a job that can only fail.
    const unsupported = dto.platforms.filter((p) => !PUBLISHABLE.has(p));
    if (unsupported.length) {
      throw new BadRequestException(`Publishing to ${unsupported.join(', ')} isn't available yet.`);
    }

    // No double posts: a platform already queued or uploading can't be queued again.
    const existing = await this.publicationsRepo.listByClip(clipId, userId);
    const inFlight = dto.platforms.filter((p) =>
      existing.some((e) => e.platform === p && (e.status === 'pending' || e.status === 'processing')),
    );
    if (inFlight.length) {
      throw new ConflictException(`Already publishing to ${inFlight.join(', ')}. Wait for it to finish.`);
    }

    // Keep only the content for platforms being published now.
    const content = Object.fromEntries(
      Object.entries(dto.content ?? {}).filter(([p, v]) => v && dto.platforms.includes(p as PlatformId)),
    );

    const job = await this.jobsService.enqueueAndDispatch({
      user_id: userId,
      clip_id: clipId,
      job_type: JobType.PUBLISH_CLIP,
      payload: {
        clip_id: clipId,
        platforms: dto.platforms,
        ...(dto.title ? { title: dto.title.trim() } : {}),
        ...(Object.keys(content).length ? { content } : {}),
      },
    });

    const publications = [];
    for (const platform of dto.platforms) {
      publications.push(
        await this.publicationsRepo.upsertPending({
          user_id: userId,
          clip_id: clipId,
          platform: platform as PlatformId,
          job_id: job.id,
        }),
      );
    }

    return { job, publications };
  }

  async bulkDownloadUrls(userId: string, clipIds: string[]) {
    // Fetch, then enrich, in two parallel passes. Validation stays in the
    // caller's order so the "not ready" error names the same clip it always
    // did, rather than whichever request happened to land first.
    const clips = await Promise.all(
      clipIds.map((clipId) => this.clipsRepo.getById(clipId, userId)),
    );

    const ready: Clip[] = [];
    clips.forEach((clip, i) => {
      if (!clip) return;
      if (clip.status !== 'completed' || !clip.storage_path) {
        throw new BadRequestException(`Clip ${clipIds[i]} is not ready for download`);
      }
      ready.push(clip);
    });

    const items: EnrichedClip[] = await Promise.all(
      ready.map((clip) => this.enrichClip(clip)),
    );

    if (!items.length) {
      throw new NotFoundException('No clips found');
    }

    return items.map((clip) => ({
      id: clip.id,
      title: clip.title,
      download_url: clip.download_url,
      thumbnail_url: clip.thumbnail_url,
    }));
  }

  async export(userId: string, clipId: string) {
    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');
    if (clip.status !== 'completed') {
      throw new BadRequestException('Clip is not ready for export');
    }

    return this.jobsService.enqueueAndDispatch({
      user_id: userId,
      clip_id: clipId,
      job_type: JobType.EXPORT_CLIP,
      payload: { clip_id: clipId },
    });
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

  private async removeClipAssets(clip: Clip): Promise<void> {
    const paths = this.storagePathsForClip(clip);
    if (!paths.length) return;

    try {
      await this.storage.removeObjects(this.clipsBucket(), paths);
    } catch {
      // Clip row deletion should still proceed if storage files are already gone.
    }
  }

  async delete(userId: string, clipId: string) {
    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');

    await this.removeClipAssets(clip);
    await this.clipsRepo.deleteById(clipId, userId);

    return { deleted: true, id: clipId };
  }

  async bulkDelete(userId: string, clipIds: string[]) {
    // Deleting each clip is independent of the others, so do them together
    // rather than a full fetch/unlink/delete round trip per clip. Mapping
    // preserves the caller's order in the returned ids.
    const results = await Promise.all(
      clipIds.map(async (clipId) => {
        const clip = await this.clipsRepo.getById(clipId, userId);
        if (!clip) return null;

        await this.removeClipAssets(clip);
        const deleted = await this.clipsRepo.deleteById(clipId, userId);
        return deleted ? clipId : null;
      }),
    );

    const deletedIds = results.filter((id): id is string => id !== null);

    if (!deletedIds.length) {
      throw new NotFoundException('No clips found');
    }

    return { deleted_ids: deletedIds };
  }
}
