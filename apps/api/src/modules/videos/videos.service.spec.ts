import { allFeaturesOn } from '../features/feature-test-double';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { VideosService } from './videos.service';
import { VideosRepository } from './videos.repository';
import { ClipsRepository } from '../clips/clips.repository';
import { StorageService } from '../storage/storage.service';
import { JobsService } from '../jobs/jobs.service';
import { JobsRepository } from '../jobs/jobs.repository';
import { InsufficientCreditsError, UsersRepository } from '../users/users.repository';
import { JobType } from '../jobs/jobs.constants';

describe('VideosService', () => {
  let brandKits: { renderConfig: jest.Mock };
  let service: VideosService;
  let videosRepo: jest.Mocked<VideosRepository>;
  let clipsRepo: jest.Mocked<ClipsRepository>;
  let storage: jest.Mocked<StorageService>;
  let jobsService: jest.Mocked<JobsService>;
  let jobsRepo: jest.Mocked<JobsRepository>;
  let usersRepo: jest.Mocked<UsersRepository>;
  let monitoring: { recordEvent: jest.Mock; noticeError: jest.Mock };
  let config: { get: jest.Mock };
  let features: ReturnType<typeof allFeaturesOn>;

  beforeEach(() => {
    videosRepo = {
      create: jest.fn(),
      listByUser: jest.fn(),
      findByTitle: jest.fn(),
      listAbandonedUploads: jest.fn(),
      getById: jest.fn(),
      updateStatus: jest.fn(),
      updateAnalysis: jest.fn(),
      updateStoragePath: jest.fn(),
      updateAfterImport: jest.fn(),
      deleteById: jest.fn(),
      recordDeletion: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<VideosRepository>;

    clipsRepo = {
      countByVideoIds: jest.fn().mockResolvedValue({}),
      listByVideoId: jest.fn(),
    } as unknown as jest.Mocked<ClipsRepository>;

    storage = {
      createUploadPath: jest.fn(),
      createSignedUploadUrl: jest.fn(),
      clipThumbPath: jest.fn(),
      parseObjectPathFromUrl: jest.fn(),
      removeObjects: jest.fn(),
      // Thumbnails are stored as paths and signed on read; pass them through in tests.
      signedUrlFor: jest.fn(async (v: string | null | undefined) => v),
    } as unknown as jest.Mocked<StorageService>;
    // objectPathFrom (paths or legacy URLs) is exercised in StorageService's own spec;
    // here it follows the parseObjectPathFromUrl mock each test configures.
    (storage as unknown as { objectPathFrom: jest.Mock }).objectPathFrom = jest.fn((v: string | null | undefined, b: string) =>
      v ? storage.parseObjectPathFromUrl(v, b) : null,
    );

    jobsService = {
      enqueueAndDispatch: jest.fn(),
      getBullJobState: jest.fn(),
      redispatchQueuedJob: jest.fn(),
    } as unknown as jest.Mocked<JobsService>;

    jobsRepo = {
      findLatestByVideo: jest.fn(),
    } as unknown as jest.Mocked<JobsRepository>;

    usersRepo = {
      getById: jest.fn(),
      deductCredits: jest.fn().mockResolvedValue(90),
      refundCredits: jest.fn().mockResolvedValue(100),
    } as unknown as jest.Mocked<UsersRepository>;

    monitoring = { recordEvent: jest.fn(), noticeError: jest.fn() };
    brandKits = { renderConfig: jest.fn().mockResolvedValue({ kit_id: 'bk1', name: 'My brand' }) };
    config = { get: jest.fn() };
    features = allFeaturesOn();

    service = new VideosService(
      videosRepo,
      clipsRepo,
      storage,
      jobsService,
      jobsRepo,
      usersRepo,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      monitoring as any,
      config as any,
      brandKits as any,
      features as any,
    );
  });

  describe('initUpload', () => {
    it('refuses before signing anything when uploads are disabled', async () => {
      features.assertLocalUpload.mockRejectedValueOnce(new Error('Uploading files is currently disabled.'));
      await expect(service.initUpload('user-1', { title: 't', filename: 'a.mp4' })).rejects.toThrow('Uploading files is currently disabled.');
      expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
      expect(videosRepo.create).not.toHaveBeenCalled();
    });

    it('uses the configured bucket and returns upload info', async () => {
      config.get.mockReturnValue('custom-videos-bucket');
      storage.createUploadPath.mockReturnValue('u1/123_file.mp4');
      storage.createSignedUploadUrl.mockResolvedValue({
        signedUrl: 'https://signed.example/upload',
        path: 'u1/123_file.mp4',
      });
      videosRepo.create.mockResolvedValue({ id: 'v1' } as never);
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);

      const result = await service.initUpload('u1', {
        title: 'My video',
        filename: 'file.mp4',
        mime_type: 'video/mp4',
        size: 100,
      });

      expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(
        'u1/123_file.mp4',
        'custom-videos-bucket',
      );
      expect(videosRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u1',
          title: 'My video',
          status: 'uploading',
          source_type: 'upload',
        }),
      );
      expect(monitoring.recordEvent).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ userId: 'u1', videoId: 'v1', plan: 'pro' }),
      );
      expect(result).toEqual({
        video_id: 'v1',
        upload_url: 'https://signed.example/upload',
        storage_path: 'u1/123_file.mp4',
      });
    });

    it('falls back to STORAGE_BUCKET_VIDEOS env var when config has no bucket', async () => {
      config.get.mockReturnValue(undefined);
      process.env.STORAGE_BUCKET_VIDEOS = 'env-bucket';
      storage.createUploadPath.mockReturnValue('path');
      storage.createSignedUploadUrl.mockResolvedValue({ signedUrl: 'url', path: 'path' });
      videosRepo.create.mockResolvedValue({ id: 'v1' } as never);
      usersRepo.getById.mockResolvedValue(null);

      await service.initUpload('u1', { title: 't', filename: 'f.mp4' });

      expect(storage.createSignedUploadUrl).toHaveBeenCalledWith('path', 'env-bucket');
      delete process.env.STORAGE_BUCKET_VIDEOS;
    });

    it('falls back to "videos" when neither config nor env var is set', async () => {
      config.get.mockReturnValue(undefined);
      delete process.env.STORAGE_BUCKET_VIDEOS;
      storage.createUploadPath.mockReturnValue('path');
      storage.createSignedUploadUrl.mockResolvedValue({ signedUrl: 'url', path: 'path' });
      videosRepo.create.mockResolvedValue({ id: 'v1' } as never);
      usersRepo.getById.mockResolvedValue(null);

      await service.initUpload('u1', { title: 't', filename: 'f.mp4' });

      expect(storage.createSignedUploadUrl).toHaveBeenCalledWith('path', 'videos');
    });

    it('defaults plan to "free" when the profile is missing', async () => {
      config.get.mockReturnValue('videos');
      storage.createUploadPath.mockReturnValue('path');
      storage.createSignedUploadUrl.mockResolvedValue({ signedUrl: 'url', path: 'path' });
      videosRepo.create.mockResolvedValue({ id: 'v1' } as never);
      usersRepo.getById.mockResolvedValue(null);

      await service.initUpload('u1', { title: 't', filename: 'f.mp4' });

      expect(monitoring.recordEvent).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ plan: 'free' }),
      );
    });
  });

  describe('importFromUrl', () => {
    const dto = { url: 'https://www.youtube.com/watch?v=abc123' };

    it('refuses a detected video longer than the plan before charging', async () => {
      const monitor = { assertCanGenerate: jest.fn().mockResolvedValue({ video_url: 'https://www.youtube.com/watch?v=det1', title: 't', duration_seconds: 3600 }), linkGeneration: jest.fn() };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = new VideosService(videosRepo, clipsRepo, storage, jobsService, jobsRepo, usersRepo, monitoring as any, config as any, brandKits as any, features as any, monitor as any);
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      await expect(svc.importFromUrl('u1', { url: 'x', detected_video_id: 'd1' })).rejects.toThrow(/supports videos up to/);
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('uses the detected video as the source and links the generation', async () => {
      const monitor = {
        assertCanGenerate: jest.fn().mockResolvedValue({ video_url: 'https://www.youtube.com/watch?v=det1', title: 'Detected' }),
        linkGeneration: jest.fn().mockRejectedValue(new Error('db')),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = new VideosService(videosRepo, clipsRepo, storage, jobsService, jobsRepo, usersRepo, monitoring as any, config as any, brandKits as any, features as any, monitor as any);
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 'Detected' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'j1' } as never);
      const out = await svc.importFromUrl('u1', { url: 'https://evil.example/x', detected_video_id: 'd1' });
      expect(monitor.assertCanGenerate).toHaveBeenCalledWith('u1', 'd1');
      expect(videosRepo.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Detected', source_url: expect.stringContaining('det1') }));
      expect(monitor.linkGeneration).toHaveBeenCalledWith('u1', 'd1', 'v1');
      expect(out.video_id).toBe('v1');

      monitor.assertCanGenerate.mockResolvedValueOnce({ video_url: 'https://www.youtube.com/watch?v=det2', title: null });
      monitor.linkGeneration.mockResolvedValueOnce(undefined);
      await svc.importFromUrl('u1', { url: 'x', detected_video_id: 'd2', title: 'Mine' });
      expect(videosRepo.create).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Mine' }));
    });

    it('refuses a disabled source before charging or creating a row', async () => {
      features.assertUrlImport.mockRejectedValueOnce(new Error('Loom links are currently disabled.'));
      await expect(service.importFromUrl('user-1', { url: 'https://www.loom.com/share/abc' })).rejects.toThrow('Loom links are currently disabled.');
      expect(features.assertUrlImport).toHaveBeenCalledWith('loom');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
      expect(videosRepo.create).not.toHaveBeenCalled();
    });

    it('throws BadRequestException for an unsupported URL', async () => {
      await expect(
        service.importFromUrl('u1', { url: 'https://example.com/page' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when the atomic deduction reports insufficient credits', async () => {
      config.get.mockReturnValue(2); // clipCreditCost
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      usersRepo.deductCredits.mockRejectedValue(new InsufficientCreditsError(20));
      usersRepo.getById.mockResolvedValue({ credits: 5 } as never);

      await expect(
        service.importFromUrl('u1', { ...dto, clip_count: 10 }),
      ).rejects.toThrow(/Not enough credits: need 20/);
    });

    it('treats a missing profile as zero credits in the rejection message', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      usersRepo.deductCredits.mockRejectedValue(new InsufficientCreditsError(10));
      usersRepo.getById.mockResolvedValue(null);

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow(/You have 0/);
    });

    it('never enqueues a job when the deduction is rejected', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      usersRepo.deductCredits.mockRejectedValue(new InsufficientCreditsError(10));
      usersRepo.getById.mockResolvedValue({ credits: 0 } as never);

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow(BadRequestException);

      expect(jobsService.enqueueAndDispatch).not.toHaveBeenCalled();
      expect(videosRepo.updateStatus).toHaveBeenCalledWith('v1', 'failed');
    });

    it('charges credits before the job is enqueued, not after processing', async () => {
      // Regression guard: the old flow only *checked* the balance here and
      // deducted inside the worker after the pipeline finished, so concurrent
      // requests could all pass the check and overspend.
      const callOrder: string[] = [];
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      usersRepo.deductCredits.mockImplementation(async () => {
        callOrder.push('deduct');
        return 90;
      });
      jobsService.enqueueAndDispatch.mockImplementation(async () => {
        callOrder.push('enqueue');
        return { id: 'job1' } as never;
      });

      await service.importFromUrl('u1', dto);

      expect(callOrder).toEqual(['deduct', 'enqueue']);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith(
        'u1',
        10,
        'url_import_pipeline',
        'v1',
      );
    });

    it('refunds the credits when enqueueing fails after charging', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockRejectedValue(new Error('redis down'));

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow('redis down');

      expect(usersRepo.refundCredits).toHaveBeenCalledWith(
        'u1',
        10,
        'url_import_enqueue_failed',
        'v1',
      );
      expect(videosRepo.updateStatus).toHaveBeenCalledWith('v1', 'failed');
    });

    it('still surfaces the enqueue error when the refund itself fails', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockRejectedValue(new Error('redis down'));
      usersRepo.refundCredits.mockRejectedValue(new Error('refund exploded'));

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow('redis down');
      expect(monitoring.noticeError).toHaveBeenCalled();
    });

    it('wraps a non-Error refund rejection before reporting it', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockRejectedValue(new Error('redis down'));
      usersRepo.refundCredits.mockRejectedValue('refund string failure');

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow('redis down');
      expect(monitoring.noticeError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'refund string failure' }),
        expect.objectContaining({ source: 'refundCredits' }),
      );
    });

    it('propagates a non-insufficient deduction error unchanged', async () => {
      config.get.mockReturnValue(1);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      usersRepo.deductCredits.mockRejectedValue(new Error('db exploded'));

      await expect(service.importFromUrl('u1', dto)).rejects.toThrow('db exploded');
      expect(jobsService.enqueueAndDispatch).not.toHaveBeenCalled();
    });

    it('uses default clip_count (10) and costPerClip (1) when not configured/provided', async () => {
      config.get.mockReturnValue(undefined);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 'YouTube import · x' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.importFromUrl('u1', dto);

      const jobCall = jobsService.enqueueAndDispatch.mock.calls[0][0];
      expect(jobCall.payload.credit_cost).toBe(10); // 1 * 10
      expect(jobCall.payload.clip_count).toBe(10);
    });

    it('generates a default title when dto.title is blank/whitespace', async () => {
      config.get.mockReturnValue(1);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 'generated' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.importFromUrl('u1', { ...dto, title: '   ' });

      const createCall = videosRepo.create.mock.calls[0][0];
      expect(createCall.title).toMatch(/YouTube import/);
    });

    it('uses the trimmed dto.title when provided', async () => {
      config.get.mockReturnValue(1);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 'My Title' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.importFromUrl('u1', { ...dto, title: '  My Title  ' });

      const createCall = videosRepo.create.mock.calls[0][0];
      expect(createCall.title).toBe('My Title');
    });

    it('applies defaults for durations/caption_style/platforms/etc when omitted', async () => {
      config.get.mockReturnValue(1);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.importFromUrl('u1', dto);

      const jobCall = jobsService.enqueueAndDispatch.mock.calls[0][0];
      expect(jobCall.job_type).toBe(JobType.URL_PIPELINE);
      expect(jobCall.payload).toMatchObject({
        durations: [15, 30, 45, 60],
        caption_style: 'viral',
        caption_language: 'en',
        platforms: ['tiktok', 'instagram', 'youtube', 'linkedin'],
        export_quality: 'hd',
        auto_publish: false,
      });
    });

    it('passes through explicit dto overrides into the job payload', async () => {
      config.get.mockReturnValue(1);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 't' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.importFromUrl('u1', {
        ...dto,
        durations: [5],
        caption_style: 'emoji',
        caption_language: 'fr',
        platforms: ['tiktok'],
        export_quality: '4k',
        auto_publish: true,
      });

      const jobCall = jobsService.enqueueAndDispatch.mock.calls[0][0];
      expect(jobCall.payload).toMatchObject({
        durations: [5],
        caption_style: 'emoji',
        caption_language: 'fr',
        platforms: ['tiktok'],
        export_quality: '4k',
        auto_publish: true,
      });
    });

    it('returns the expected response shape on success', async () => {
      config.get.mockReturnValue(1);
      usersRepo.getById.mockResolvedValue({ credits: 100 } as never);
      videosRepo.create.mockResolvedValue({ id: 'v1', title: 'My Title' } as never);
      videosRepo.updateStoragePath.mockResolvedValue(undefined);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      const result = await service.importFromUrl('u1', dto);

      expect(result).toEqual({
        video_id: 'v1',
        job_id: 'job1',
        source_type: 'youtube',
        source_label: 'YouTube',
        title: 'My Title',
        status: 'importing',
      });
      expect(videosRepo.updateStoragePath).toHaveBeenCalledWith('v1', 'url-import:v1');
    });
  });

  describe('getPipeline', () => {
    it('throws NotFoundException when the video does not exist', async () => {
      videosRepo.getById.mockResolvedValue(null);
      await expect(service.getPipeline('u1', 'v1')).rejects.toThrow(NotFoundException);
    });

    it('returns defaults when there is no job', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        title: 't',
        status: 'ready',
        source_url: null,
        source_type: null,
        analysis: null,
      } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue(null);

      const result = await service.getPipeline('u1', 'v1');

      expect(result.job).toBeNull();
      expect(result.steps).toEqual([]);
      expect(result.clips_created).toBe(0);
      expect(result.progress_percent).toBe(0);
      expect(result.queue_state).toBeNull();
      expect(result.queue_hint).toBeNull();
    });

    it('leaves queue_hint null when the job is queued with an unrecognized queue state', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState.mockResolvedValue('completed');

      const result = await service.getPipeline('u1', 'v1');
      expect(result.queue_hint).toBeNull();
      expect(result.queue_state).toBe('completed');
    });

    it('uses video.analysis when present, falling back to result.analysis, then null', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        title: 't',
        status: 'ready',
        analysis: { a: 1 },
      } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'completed',
        job_type: 'analyze_video',
        error_message: null,
        result: { analysis: { b: 2 } },
      } as never);

      const result = await service.getPipeline('u1', 'v1');
      expect(result.analysis).toEqual({ a: 1 });
    });

    it('falls back to result.analysis when video.analysis is null', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'ready', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'completed',
        job_type: 'x',
        error_message: null,
        result: { analysis: { b: 2 } },
      } as never);

      const result = await service.getPipeline('u1', 'v1');
      expect(result.analysis).toEqual({ b: 2 });
    });

    it('sets progress to 2 when queued and progress_percent is 0', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState.mockResolvedValue('waiting');

      const result = await service.getPipeline('u1', 'v1');
      expect(result.progress_percent).toBe(2);
      expect(result.queue_state).toBe('waiting');
      expect(result.queue_hint).toMatch(/waiting in the queue/);
    });

    it('uses progressFromResult unmodified when job is not queued', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'processing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'active',
        job_type: 'x',
        error_message: null,
        result: { progress_percent: 42 },
      } as never);

      const result = await service.getPipeline('u1', 'v1');
      expect(result.progress_percent).toBe(42);
      expect(result.queue_state).toBeNull();
    });

    it('sets an "active" queue hint', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState.mockResolvedValue('active');

      const result = await service.getPipeline('u1', 'v1');
      expect(result.queue_hint).toBe('Processing is starting…');
    });

    it('redispatches a missing job and reports requeued when successful', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState
        .mockResolvedValueOnce('missing')
        .mockResolvedValueOnce('waiting');
      jobsService.redispatchQueuedJob.mockResolvedValue(undefined);

      const result = await service.getPipeline('u1', 'v1');
      expect(jobsService.redispatchQueuedJob).toHaveBeenCalledWith('j1');
      expect(result.queue_hint).toBe('Job re-queued — processing will start shortly.');
    });

    it('reports a generic re-queue message when the state is not waiting/delayed after redispatch', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState
        .mockResolvedValueOnce('missing')
        .mockResolvedValueOnce('active');
      jobsService.redispatchQueuedJob.mockResolvedValue(undefined);

      const result = await service.getPipeline('u1', 'v1');
      expect(result.queue_hint).toMatch(/Re-queued your job/);
    });

    it('reports a not-found hint when redispatch throws', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', title: 't', status: 'importing', analysis: null } as never);
      jobsRepo.findLatestByVideo.mockResolvedValue({
        id: 'j1',
        status: 'queued',
        job_type: 'x',
        error_message: null,
        result: {},
      } as never);
      jobsService.getBullJobState.mockResolvedValueOnce('missing');
      jobsService.redispatchQueuedJob.mockRejectedValue(new Error('nope'));

      const result = await service.getPipeline('u1', 'v1');
      expect(result.queue_hint).toMatch(/Job was not found in the queue/);
    });
  });

  describe('plan limits', () => {
    it('puts the plan limits from the profile tier into the job payload', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.completeUpload('u1', 'v1', {});

      expect(jobsService.enqueueAndDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ plan_id: 'starter', max_video_seconds: 300, watermark: true }),
        }),
      );
    });

    it('gives paid tiers longer videos and no watermark', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'business' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.completeUpload('u1', 'v1', {});

      expect(jobsService.enqueueAndDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ plan_id: 'business', max_video_seconds: 1800, watermark: false }),
        }),
      );
    });

    it('rejects an upload the browser measured as too long, before charging', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);

      await expect(service.completeUpload('u1', 'v1', { source_duration_seconds: 700 })).rejects.toThrow(
        'Your Creator plan supports videos up to 10 minutes',
      );
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('allows a measured length within the limit', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await expect(service.completeUpload('u1', 'v1', { source_duration_seconds: 600 })).resolves.toBeDefined();
    });
  });

  describe('brand kits', () => {
    it('resolves the chosen kit server-side and sends it with the upload job', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.completeUpload('u1', 'v1', { brand_kit_id: 'bk1' });

      expect(brandKits.renderConfig).toHaveBeenCalledWith('u1', 'bk1');
      expect(jobsService.enqueueAndDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ brand: { kit_id: 'bk1', name: 'My brand' } }) }),
      );
    });

    it('refuses before charging when the kit is not allowed', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      brandKits.renderConfig.mockRejectedValue(new Error('Brand Kit is available on the Creator'));

      await expect(service.completeUpload('u1', 'v1', { brand_kit_id: 'bk1' })).rejects.toThrow('Brand Kit');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('sends no brand when none is chosen', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
      await service.completeUpload('u1', 'v1', {});
      expect(brandKits.renderConfig).not.toHaveBeenCalled();
      expect((jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any)).not.toHaveProperty('brand');
    });
  });

  describe('enhancements', () => {
    const ready = () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
    };
    const payload = () => (jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any);

    it('charges per-minute features up front at the longest allowed clip length', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      ready();
      // 5 clips × 1 credit + (6 audio + 7 sfx) × 2 started minutes × 5 clips
      await service.completeUpload('u1', 'v1', { clip_count: 5, durations: [30, 90], enhancements: { enhance_audio: {}, auto_sfx: { intensity: 'bold' }, color_correction: {} } } as never);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 5 + 13 * 2 * 5, 'upload_pipeline', 'v1');
      expect(payload().enhancement_billing).toEqual({ per_minute: 13, charged: 130 });
      expect(payload().enhancements).toMatchObject({ auto_sfx: { intensity: 'bold' }, color_correction: {} });
    });

    it('included features cost nothing extra and combine with hooks', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { clip_count: 5, hook: { kind: 'headline', template_id: 'classic' }, enhancements: { speech_cleanup: {}, auto_zoom: {}, transitions: { style: 'fade' }, ai_emojis: {} } } as never);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 10, 'upload_pipeline', 'v1');
      expect(payload().enhancement_billing.charged).toBe(0);
    });

    it('Starter gets the free features only, checked before charging', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { clip_count: 5, enhancements: { ai_emojis: {}, caption_translation: { language: 'hi' } } } as never);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 5, 'upload_pipeline', 'v1');
      usersRepo.deductCredits.mockClear();
      await expect(service.completeUpload('u1', 'v1', { enhancements: { auto_zoom: {} } } as never)).rejects.toThrow('Auto Zoom is available on the Creator');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('rejects unknown, unbuilt and conflicting settings', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'business' } as never);
      ready();
      await expect(service.completeUpload('u1', 'v1', { enhancements: { teleport: {} } } as never)).rejects.toThrow('Unknown enhancement');
      await expect(service.completeUpload('u1', 'v1', { enhancements: { eye_contact: {} } } as never)).rejects.toThrow("isn't available yet");
      await expect(service.completeUpload('u1', 'v1', { enhancements: { voice_dubbing: { language: 'es' }, caption_translation: { language: 'fr' } } } as never)).rejects.toThrow('same language');
    });

    it('ignores an empty enhancements object', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { clip_count: 5, enhancements: {} } as never);
      expect(payload().enhancements).toBeUndefined();
    });

    it('lists enhancements with access', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      const res = await service.enhancementList('u1');
      expect(res.access).toBe('basic');
      expect(res.items.find((e) => e.id === 'ai_emojis')!.allowed).toBe(true);
      expect(res.items.find((e) => e.id === 'auto_zoom')!.allowed).toBe(false);
      expect(res.items.find((e) => e.id === 'eye_contact')!.allowed).toBe(false);
    });
  });

  describe('Feature Management', () => {
    const ready = () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
    };

    it('needs clip generation on before an upload starts AI work', async () => {
      ready();
      features.assertEnabled.mockRejectedValueOnce(new Error('AI Clip Generation is currently unavailable.'));
      await expect(service.completeUpload('u1', 'v1', {} as never)).rejects.toThrow('AI Clip Generation is currently unavailable.');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('checks custom lengths, but not platform tags (nothing is posted here)', async () => {
      ready();
      await service.completeUpload('u1', 'v1', { durations: [30], auto_publish: true, platforms: ['youtube'] } as never);
      expect(features.assertEnabled).toHaveBeenCalledWith('custom_clip_length');
      expect(features.assertPublishing).not.toHaveBeenCalled();
      features.assertEnabled.mockClear();
      await service.completeUpload('u1', 'v1', { auto_publish: true } as never);
      expect(features.assertEnabled).not.toHaveBeenCalledWith('custom_clip_length');
    });

    it('refuses an SRT when subtitle upload is off', async () => {
      ready();
      features.assertEnabled.mockImplementation(async (k: string) => {
        if (k === 'subtitle_upload') throw new Error('Subtitle Upload is currently unavailable.');
      });
      await expect(service.completeUpload('u1', 'v1', { subtitle_srt_path: 'u1/subtitles/a.srt' } as never)).rejects.toThrow('Subtitle Upload');
      await expect(service.createSubtitleUpload('u1', { filename: 'a.srt' } as never)).rejects.toThrow('Subtitle Upload');
      await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).rejects.toThrow('Subtitle Upload');
      features.assertEnabled.mockReset();
    });

    it('charges enhancements and hooks at the admin-set prices', async () => {
      ready();
      features.enhancementRates.mockResolvedValueOnce({ motion_graphics: 9 });
      features.hookCredits.mockResolvedValueOnce(4);
      await service.completeUpload('u1', 'v1', { clip_count: 5, durations: [60], enhancements: { motion_graphics: {} }, hook: { kind: 'viral', template_id: 'halo' } } as never);
      // 5 clips × (1 + 4 hook) + 9/min × 1 min × 5 clips
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 25 + 45, 'upload_pipeline', 'v1');
      expect(features.enhancementRates).toHaveBeenCalledWith(['motion_graphics'], { voice_dubbing: undefined, caption_translation: undefined });
    });

    it('lists enhancements and hooks with live availability and prices', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      features.isFeatureEnabled.mockImplementation(async (k: string) => k !== 'auto_sfx' && k !== 'ai_hooks');
      features.getFeatureCreditCost.mockImplementation(async (k: string) => (k === 'ai_motion_graphics' ? 8 : k === 'ai_headlines' ? 3 : null));
      const list = await service.enhancementList('u1');
      expect(list.items.find((e) => e.id === 'auto_sfx')).toMatchObject({ available: false, paused: true, allowed: false });
      expect(list.items.find((e) => e.id === 'eye_contact')).toMatchObject({ available: false, paused: false });
      expect(list.items.find((e) => e.id === 'motion_graphics')).toMatchObject({ creditsPerMinute: 8, allowed: true });
      expect(list.items.find((e) => e.id === 'enhance_audio')?.creditsPerMinute).toBe(6);
      const hooks = await service.hookTemplates('u1');
      expect(hooks.templates.find((t) => t.kind === 'viral')).toMatchObject({ available: false, allowed: false });
      expect(hooks.templates.find((t) => t.kind === 'headline')).toMatchObject({ credits: 3, available: true });
    });
  });

  describe('AI hooks', () => {
    const ready = () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
    };
    const payload = () => (jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any);

    it('adds the hook to the job and its credits to the cost', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { clip_count: 5, hook: { kind: 'viral', template_id: 'halo' } } as never);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 15, 'upload_pipeline', 'v1');
      expect(payload().hook).toMatchObject({ template_id: 'halo', placement: 'opening', duration: 2.5, sfx: true, sfx_type: 'riser', credits: 2 });
      expect(payload().hook.text).toBeUndefined();
    });

    it('keeps custom text and settings; headlines cost 1 per clip', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { clip_count: 5, hook: { kind: 'headline', template_id: 'classic', placement: 'overlay', duration: 4, text: '  Hi there ', sfx: false } } as never);
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 10, 'upload_pipeline', 'v1');
      expect(payload().hook).toMatchObject({ placement: 'overlay', duration: 4, text: 'Hi there', sfx: false });
    });

    it('enforces plan access before charging', async () => {
      ready();
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      await expect(service.completeUpload('u1', 'v1', { hook: { kind: 'headline', template_id: 'classic' } } as never)).rejects.toThrow('Creator, Pro and Business');
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      await expect(service.completeUpload('u1', 'v1', { hook: { kind: 'viral', template_id: 'neon' } } as never)).rejects.toThrow('Neon hook is available on the Pro and Business');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('rejects a template of the wrong kind', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      await expect(service.completeUpload('u1', 'v1', { hook: { kind: 'headline', template_id: 'halo' } } as never)).rejects.toThrow('Unknown hook template');
    });

    it('rejects a ratio the template does not support', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      const { HOOK_TEMPLATES } = await import('../../common/hook-templates');
      const t = HOOK_TEMPLATES.find((x) => x.id === 'glass')!;
      const saved = t.ratios;
      t.ratios = ['9:16'];
      try {
        await expect(service.completeUpload('u1', 'v1', { layout: { aspect_ratio: '16:9' }, hook: { kind: 'viral', template_id: 'glass' } } as never)).rejects.toThrow("isn't available for 16:9");
      } finally {
        t.ratios = saved;
      }
    });

    it('lists templates with the caller\'s access', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      const res = await service.hookTemplates('u1');
      expect(res.access).toBe('basic');
      expect(res.templates.find((t) => t.id === 'halo')!.allowed).toBe(true);
      expect(res.templates.find((t) => t.id === 'neon')!.allowed).toBe(false);
      usersRepo.getById.mockResolvedValue(null as never);
      expect((await service.hookTemplates('u1')).templates.every((t) => !t.allowed)).toBe(true);
    });
  });

  describe('layout and subtitles', () => {
    const ready = () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
    };

    it('passes an allowed layout to the job', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'creator' } as never);
      ready();
      await service.completeUpload('u1', 'v1', { layout: { aspect_ratio: '16:9', layout: 'fit', background: 'blur' } } as never);
      expect((jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any)).toMatchObject({ layout: { aspect_ratio: '16:9', layout: 'fit' } });
    });

    it('refuses a ratio the plan lacks, before charging', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'starter' } as never);
      ready();
      await expect(service.completeUpload('u1', 'v1', { layout: { aspect_ratio: '1:1' } } as never)).rejects.toThrow('1:1 output is available');
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
      // Default 9:16 is fine on Starter.
      await service.completeUpload('u1', 'v1', { layout: { layout: 'fill' } } as never);
      expect((jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any).layout.aspect_ratio).toBe('9:16');
    });

    it('accepts only the caller\'s own, existing SRT', async () => {
      usersRepo.getById.mockResolvedValue({ subscription_tier: 'pro' } as never);
      ready();
      (storage as any).objectExists = jest.fn().mockResolvedValue(true);
      await service.completeUpload('u1', 'v1', { subtitle_srt_path: 'u1/subtitles/a.srt' } as never);
      expect((jobsService.enqueueAndDispatch.mock.calls[0][0].payload as any).subtitle_srt_path).toBe('u1/subtitles/a.srt');
      await expect(service.completeUpload('u1', 'v1', { subtitle_srt_path: 'u2/subtitles/a.srt' } as never)).rejects.toThrow('Invalid subtitle file');
      (storage as any).objectExists.mockResolvedValue(false);
      await expect(service.completeUpload('u1', 'v1', { subtitle_srt_path: 'u1/subtitles/b.srt' } as never)).rejects.toThrow('Subtitle file not found');
    });

    it('signs an SRT upload and rejects other file types', async () => {
      (storage as any).createSignedUploadUrl = jest.fn().mockResolvedValue({ signedUrl: 'https://up' });
      const res = await service.createSubtitleUpload('u1', { filename: 'Subs.SRT', size: 100 });
      expect(res.path).toMatch(/^u1\/subtitles\/[0-9a-f-]+\.srt$/);
      await expect(service.createSubtitleUpload('u1', { filename: 'a.vtt', size: 10 })).rejects.toThrow('Only .srt');
    });

    it('validates SRT content', async () => {
      (storage as any).createSignedDownloadUrl = jest.fn().mockResolvedValue('https://dl');
      const realFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({ ok: true, text: async () => '1\n00:00:01,000 --> 00:00:02,000\nHello\n\nbad\n' }) as never;
      try {
        await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).resolves.toMatchObject({ cues: 1, skipped: 1, lastEnd: 2 });
        (global.fetch as jest.Mock).mockResolvedValue({ ok: true, text: async () => 'nothing here' });
        await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).rejects.toThrow('No valid subtitles');
        (global.fetch as jest.Mock).mockResolvedValue({ ok: true, text: async () => 'x'.repeat(1_048_577) });
        await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).rejects.toThrow('too large');
        (global.fetch as jest.Mock).mockResolvedValue({ ok: false });
        await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).rejects.toThrow('not found');
        (storage as any).createSignedDownloadUrl.mockResolvedValue(null);
        await expect(service.validateSubtitle('u1', 'u1/subtitles/a.srt')).rejects.toThrow('not found');
        await expect(service.validateSubtitle('u1', 'u2/subtitles/a.srt')).rejects.toThrow('Invalid subtitle file');
      } finally {
        global.fetch = realFetch;
      }
    });
  });

  describe('completeUpload', () => {
    it('throws NotFoundException when the video does not exist', async () => {
      videosRepo.getById.mockResolvedValue(null);
      await expect(service.completeUpload('u1', 'v1')).rejects.toThrow(NotFoundException);
    });

    it('refuses a video that is already processing (no double charge)', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'processing' } as never);
      await expect(service.completeUpload('u1', 'v1')).rejects.toThrow(BadRequestException);
      expect(usersRepo.deductCredits).not.toHaveBeenCalled();
    });

    it('charges credits and enqueues analysis with the chosen options', async () => {
      config.get.mockReturnValue(2); // clipCreditCost
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      const result = await service.completeUpload('u1', 'v1', {
        clip_count: 8,
        durations: [30],
        caption_style: 'karaoke',
        caption_language: 'hi',
      });

      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 16, 'upload_pipeline', 'v1');
      expect(videosRepo.updateStatus).toHaveBeenCalledWith('v1', 'processing');
      expect(jobsService.enqueueAndDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          job_type: JobType.ANALYZE_VIDEO,
          video_id: 'v1',
          payload: expect.objectContaining({
            clip_count: 8,
            durations: [30],
            caption_style: 'karaoke',
            caption_language: 'hi',
            credit_cost: 16,
          }),
        }),
      );
      expect(result).toEqual({ status: 'processing', credit_cost: 16 });
    });

    it('skips the caption charge when captions are off', async () => {
      config.get.mockReturnValue(1);
      features.captionCredits.mockResolvedValue(1);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
      const result = await service.completeUpload('u1', 'v1', { clip_count: 5, caption_style: 'none' });
      expect(result).toEqual({ status: 'processing', credit_cost: 5 });
      expect(features.captionCredits).not.toHaveBeenCalled();
    });

    it('passes moments_to_include to the job only when given', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
      await service.completeUpload('u1', 'v1', { moments_to_include: 'the playoffs' });
      expect(jobsService.enqueueAndDispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ moments_to_include: 'the playoffs' }) }),
      );
      videosRepo.getById.mockResolvedValue({ id: 'v2', status: 'uploading' } as never);
      await service.completeUpload('u1', 'v2', {});
      const payload = jobsService.enqueueAndDispatch.mock.calls.at(-1)![0].payload as Record<string, unknown>;
      expect(payload).not.toHaveProperty('moments_to_include');
    });

    it('adds the per-clip caption price to every clip', async () => {
      config.get.mockReturnValue(1); // clipCreditCost
      features.captionCredits.mockResolvedValue(1);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
      const result = await service.completeUpload('u1', 'v1', { clip_count: 5 });
      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 10, 'upload_pipeline', 'v1');
      expect(result).toEqual({ status: 'processing', credit_cost: 10 });
    });

    it('uses defaults when no options are sent', async () => {
      config.get.mockReturnValue(undefined);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);

      await service.completeUpload('u1', 'v1');

      expect(usersRepo.deductCredits).toHaveBeenCalledWith('u1', 5, 'upload_pipeline', 'v1');
      expect(jobsService.enqueueAndDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            clip_count: 5,
            durations: [15, 30, 45, 60],
            caption_style: 'viral',
            caption_language: 'en',
            export_quality: 'hd',
          }),
        }),
      );
    });

    it('explains the shortfall when credits are insufficient and does not start processing', async () => {
      config.get.mockReturnValue(1);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      usersRepo.deductCredits.mockRejectedValue(new InsufficientCreditsError(10));
      usersRepo.getById.mockResolvedValue({ credits: 3 } as never);

      await expect(service.completeUpload('u1', 'v1', { clip_count: 10 })).rejects.toThrow(
        /need 10 .* You have 3/,
      );
      expect(videosRepo.updateStatus).not.toHaveBeenCalled();
      expect(jobsService.enqueueAndDispatch).not.toHaveBeenCalled();
    });

    it('reports zero balance when the profile cannot be read', async () => {
      config.get.mockReturnValue(1);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      usersRepo.deductCredits.mockRejectedValue(new InsufficientCreditsError(5));
      usersRepo.getById.mockResolvedValue(null);

      await expect(service.completeUpload('u1', 'v1')).rejects.toThrow(/You have 0/);
    });

    it('rethrows unexpected charging errors', async () => {
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      usersRepo.deductCredits.mockRejectedValue(new Error('db down'));
      await expect(service.completeUpload('u1', 'v1')).rejects.toThrow('db down');
    });

    it('refunds and marks failed when the job cannot be queued', async () => {
      config.get.mockReturnValue(1);
      videosRepo.getById.mockResolvedValue({ id: 'v1', status: 'uploading' } as never);
      jobsService.enqueueAndDispatch.mockRejectedValue(new Error('redis down'));

      await expect(service.completeUpload('u1', 'v1', { clip_count: 4 })).rejects.toThrow('redis down');
      expect(usersRepo.refundCredits).toHaveBeenCalledWith('u1', 4, 'upload_enqueue_failed', 'v1');
      expect(videosRepo.updateStatus).toHaveBeenLastCalledWith('v1', 'failed');
    });
  });

  describe('cleanupAbandonedUploads', () => {
    it('deletes stale never-generated uploads and keeps going past failures', async () => {
      videosRepo.listAbandonedUploads.mockResolvedValue([{ id: 'a', user_id: 'u1' }, { id: 'b', user_id: 'u2' }] as never);
      const del = jest.spyOn(service, 'delete').mockRejectedValueOnce(new Error('x')).mockResolvedValue({} as never);
      expect(await service.cleanupAbandonedUploads(1000)).toBe(1);
      expect(del).toHaveBeenCalledWith('u1', 'a', { reason: 'abandoned' });
      expect(del).toHaveBeenCalledWith('u2', 'b', { reason: 'abandoned' });
      const cutoff = videosRepo.listAbandonedUploads.mock.calls[0][0] as Date;
      expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(1000);
    });

    it('uses a 3 hour default and never throws', async () => {
      videosRepo.listAbandonedUploads.mockResolvedValueOnce([] as never);
      expect(await service.cleanupAbandonedUploads()).toBe(0);
      videosRepo.listAbandonedUploads.mockRejectedValueOnce(new Error('db'));
      expect(await service.cleanupAbandonedUploads()).toBe(0);
    });
  });

  describe('replace_duplicates', () => {
    const flush = () => new Promise((r) => setImmediate(r));
    const newVideo = { id: 'v-new', title: 'Talk', status: 'uploading', duration_seconds: null, file_size_bytes: '100' };

    beforeEach(() => {
      videosRepo.getById.mockResolvedValue(newVideo as never);
      jobsService.enqueueAndDispatch.mockResolvedValue({ id: 'job1' } as never);
    });

    it('deletes earlier finished copies after queuing, skipping itself and ones still processing', async () => {
      videosRepo.findByTitle.mockResolvedValue([
        { id: 'v-new', title: 'Talk', status: 'uploading', duration_seconds: 60 },
        { id: 'old1', title: 'Talk', status: 'completed', duration_seconds: 60 },
        { id: 'old2', title: 'Talk', status: 'processing', duration_seconds: 60 },
        { id: 'other', title: 'Talk', status: 'completed', duration_seconds: 300 },
      ] as never);
      const del = jest.spyOn(service, 'delete').mockResolvedValue({} as never);
      await service.completeUpload('u1', 'v-new', { replace_duplicates: true, source_duration_seconds: 60 });
      await flush();
      expect(del.mock.calls.map((c) => c[1])).toEqual(['old1']);
      expect(del).toHaveBeenCalledWith('u1', 'old1', { reason: 'duplicate' });
    });

    it('matches by size when the length is unknown, and swallows failures', async () => {
      videosRepo.findByTitle.mockResolvedValue([
        { id: 'a', title: 'Talk', status: 'completed', duration_seconds: null, file_size_bytes: '100' },
        { id: 'b', title: 'Talk', status: 'failed_x', duration_seconds: null, file_size_bytes: '100' },
      ] as never);
      const del = jest.spyOn(service, 'delete').mockRejectedValueOnce(new Error('storage')).mockResolvedValue({} as never);
      await expect(service.completeUpload('u1', 'v-new', { replace_duplicates: true })).resolves.toMatchObject({ status: 'processing' });
      await flush();
      expect(del).toHaveBeenCalledTimes(2);
    });

    it('survives a failed lookup and does nothing without the flag', async () => {
      videosRepo.findByTitle.mockRejectedValueOnce(new Error('db'));
      await expect(service.completeUpload('u1', 'v-new', { replace_duplicates: true })).resolves.toBeDefined();
      await flush();
      const del = jest.spyOn(service, 'delete');
      videosRepo.findByTitle.mockClear();
      await service.completeUpload('u1', 'v-new', {});
      await flush();
      expect(videosRepo.findByTitle).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
    });
  });

  describe('findDuplicate', () => {
    const existing = {
      id: 'v9',
      title: 'Ashke',
      status: 'ready',
      created_at: '2026-11-19',
      duration_seconds: 218,
      file_size_bytes: '1000',
    };

    it('returns null for a blank title without querying', async () => {
      expect(await service.findDuplicate('u1', '   ', 218)).toBeNull();
      expect(videosRepo.findByTitle).not.toHaveBeenCalled();
    });

    it('matches the same title and length within a second', async () => {
      videosRepo.findByTitle.mockResolvedValue([existing] as never);
      expect(await service.findDuplicate('u1', ' Ashke ', 218.6)).toEqual({
        id: 'v9',
        title: 'Ashke',
        status: 'ready',
        created_at: '2026-11-19',
      });
      expect(videosRepo.findByTitle).toHaveBeenCalledWith('u1', 'Ashke');
    });

    it('does not match a different length', async () => {
      videosRepo.findByTitle.mockResolvedValue([existing] as never);
      expect(await service.findDuplicate('u1', 'Ashke', 300)).toBeNull();
    });

    it('falls back to file size while the earlier video has no length yet', async () => {
      videosRepo.findByTitle.mockResolvedValue([{ ...existing, duration_seconds: null }] as never);
      expect(await service.findDuplicate('u1', 'Ashke', 218, 1000)).not.toBeNull();
      expect(await service.findDuplicate('u1', 'Ashke', 218, 999)).toBeNull();
    });

    it('does not match when neither length nor size can be compared', async () => {
      videosRepo.findByTitle.mockResolvedValue([{ ...existing, duration_seconds: null, file_size_bytes: null }] as never);
      expect(await service.findDuplicate('u1', 'Ashke')).toBeNull();
    });
  });

  describe('list', () => {
    it('computes the correct offset and delegates to the repository', async () => {
      videosRepo.listByUser.mockResolvedValue({ items: [], total: 0 } as never);
      await service.list('u1', 3, 20);
      expect(videosRepo.listByUser).toHaveBeenCalledWith('u1', 20, 40);
    });

    it('adds each video\'s real clip count, and survives a count failure', async () => {
      videosRepo.listByUser.mockResolvedValue({ items: [{ id: 'v1' }, { id: 'v2' }], total: 2 } as never);
      (clipsRepo as any).countByVideoIds = jest.fn().mockResolvedValue({ v1: 7 });
      await expect(service.list('u1', 1, 20)).resolves.toEqual({ items: [{ id: 'v1', clip_count: 7 }, { id: 'v2', clip_count: 0 }], total: 2 });
      (clipsRepo as any).countByVideoIds.mockRejectedValue(new Error('db'));
      await expect(service.list('u1', 1, 20)).resolves.toEqual({ items: [{ id: 'v1', clip_count: 0 }, { id: 'v2', clip_count: 0 }], total: 2 });
    });
  });

  describe('get', () => {
    it('throws NotFoundException when the video does not exist', async () => {
      videosRepo.getById.mockResolvedValue(null);
      await expect(service.get('u1', 'v1')).rejects.toThrow(NotFoundException);
    });

    it('returns the video when found', async () => {
      const video = { id: 'v1' };
      videosRepo.getById.mockResolvedValue(video as never);
      const result = await service.get('u1', 'v1');
      expect(result).toEqual(video);
    });
  });

  describe('delete', () => {
    it('throws NotFoundException when the video does not exist', async () => {
      videosRepo.getById.mockResolvedValue(null);
      await expect(service.delete('u1', 'v1')).rejects.toThrow(NotFoundException);
    });

    it('removes clip and video storage objects and deletes the video row', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'videos/v1.mp4',
        thumbnail_url: 'https://x/storage/v1/object/public/videos/v1_thumb.jpg',
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([
        {
          id: 'c1',
          storage_path: 'clips/c1.mp4',
          thumbnail_url: null,
          subtitle_url: null,
        },
      ] as never);
      config.get.mockImplementation((key: string) =>
        key === 'buckets.clips' ? 'clips' : key === 'buckets.videos' ? 'videos' : undefined,
      );
      storage.clipThumbPath.mockImplementation((p: string) => `${p}_thumb`);
      storage.parseObjectPathFromUrl.mockReturnValue(null);
      storage.removeObjects.mockResolvedValue(undefined);
      videosRepo.deleteById.mockResolvedValue(true);

      const result = await service.delete('u1', 'v1');

      expect(storage.removeObjects).toHaveBeenCalledWith(
        'clips',
        expect.arrayContaining(['clips/c1.mp4', 'clips/c1.mp4_thumb']),
      );
      expect(storage.removeObjects).toHaveBeenCalledWith(
        'videos',
        expect.arrayContaining(['videos/v1.mp4', 'videos/v1.mp4_thumb']),
      );
      expect(videosRepo.deleteById).toHaveBeenCalledWith('v1', 'u1');
      expect(result).toEqual({ deleted: true, id: 'v1' });
    });

    describe('deletion audit trail', () => {
      function arrangeDelete() {
        videosRepo.getById.mockResolvedValue({
          id: 'v1',
          title: 'Podcast ep 4',
          storage_path: 'videos/v1.mp4',
          thumbnail_url: null,
        } as never);
        clipsRepo.listByVideoId.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }] as never);
        config.get.mockImplementation((key: string) =>
          key === 'buckets.clips' ? 'clips' : key === 'buckets.videos' ? 'videos' : undefined,
        );
        storage.clipThumbPath.mockImplementation((p: string) => `${p}_thumb`);
        storage.parseObjectPathFromUrl.mockReturnValue(null);
        storage.removeObjects.mockResolvedValue(undefined);
        videosRepo.deleteById.mockResolvedValue(true);
        videosRepo.recordDeletion.mockResolvedValue(undefined);
      }

      it('records the deletion, defaulting the reason to the user', async () => {
        arrangeDelete();

        await service.delete('u1', 'v1');

        expect(videosRepo.recordDeletion).toHaveBeenCalledWith({
          video_id: 'v1',
          user_id: 'u1',
          title: 'Podcast ep 4',
          reason: 'user',
          clip_count: 2,
        });
      });

      it('records the caller-supplied reason', async () => {
        arrangeDelete();

        await service.delete('u1', 'v1', { reason: 'retention' });

        expect(videosRepo.recordDeletion).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'retention' }),
        );
      });

      it('records only after the row is actually gone', async () => {
        arrangeDelete();
        const order: string[] = [];
        videosRepo.deleteById.mockImplementation(async () => {
          order.push('delete');
          return true;
        });
        videosRepo.recordDeletion.mockImplementation(async () => {
          order.push('record');
        });

        await service.delete('u1', 'v1');

        // Recording first would leave a phantom entry if the delete failed.
        expect(order).toEqual(['delete', 'record']);
      });

      it('does not record when storage removal blocks the delete', async () => {
        arrangeDelete();
        storage.removeObjects.mockRejectedValue(new Error('storage down'));

        await expect(
          service.delete('u1', 'v1', { requireStorageRemoval: true }),
        ).rejects.toThrow('Storage removal failed');

        expect(videosRepo.recordDeletion).not.toHaveBeenCalled();
      });

      it('still succeeds when writing the audit row fails', async () => {
        arrangeDelete();
        videosRepo.recordDeletion.mockRejectedValue(new Error('audit insert failed'));

        // The video really is deleted by this point — losing the audit row
        // must not turn that into an error for the caller.
        await expect(service.delete('u1', 'v1')).resolves.toEqual({ deleted: true, id: 'v1' });
      });
    });

    describe('requireStorageRemoval', () => {
      function arrangeDelete() {
        videosRepo.getById.mockResolvedValue({
          id: 'v1',
          storage_path: 'videos/v1.mp4',
          thumbnail_url: null,
        } as never);
        clipsRepo.listByVideoId.mockResolvedValue([] as never);
        config.get.mockImplementation((key: string) =>
          key === 'buckets.clips' ? 'clips' : key === 'buckets.videos' ? 'videos' : undefined,
        );
        storage.clipThumbPath.mockImplementation((p: string) => `${p}_thumb`);
        storage.parseObjectPathFromUrl.mockReturnValue(null);
        videosRepo.deleteById.mockResolvedValue(true);
      }

      it('keeps the row when Storage rejects the removal', async () => {
        arrangeDelete();
        storage.removeObjects.mockRejectedValue(new Error('storage unavailable'));

        await expect(
          service.delete('u1', 'v1', { requireStorageRemoval: true }),
        ).rejects.toThrow('Storage removal failed for video v1');

        // The row surviving is the point — an orphaned object with no row
        // pointing at it can never be found or cleaned up again.
        expect(videosRepo.deleteById).not.toHaveBeenCalled();
      });

      it('still deletes the row on a Storage failure when not required', async () => {
        arrangeDelete();
        storage.removeObjects.mockRejectedValue(new Error('storage unavailable'));

        // A user clicking delete wants it gone from their dashboard; an
        // already-missing file must not block that.
        await expect(service.delete('u1', 'v1')).resolves.toEqual({ deleted: true, id: 'v1' });
        expect(videosRepo.deleteById).toHaveBeenCalledWith('v1', 'u1');
      });

      it('deletes the row when removal succeeds and it is required', async () => {
        arrangeDelete();
        storage.removeObjects.mockResolvedValue(undefined);

        await expect(
          service.delete('u1', 'v1', { requireStorageRemoval: true }),
        ).resolves.toEqual({ deleted: true, id: 'v1' });
        expect(videosRepo.deleteById).toHaveBeenCalledWith('v1', 'u1');
      });
    });

    it('collects parsed clip thumbnail/subtitle paths, and skips clips with no storage_path', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'videos/v1.mp4',
        thumbnail_url: null,
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([
        {
          id: 'c1',
          storage_path: null,
          thumbnail_url: 'stored-clip-thumb',
          subtitle_url: 'stored-clip-subtitle',
        },
      ] as never);
      config.get.mockReturnValue('bucket');
      storage.parseObjectPathFromUrl.mockImplementation(((url: string | null) => {
        if (url === 'stored-clip-thumb') return 'clips/c1_thumb.jpg';
        if (url === 'stored-clip-subtitle') return 'clips/c1.srt';
        return null;
      }) as never);
      storage.removeObjects.mockResolvedValue(undefined);
      videosRepo.deleteById.mockResolvedValue(true);

      await service.delete('u1', 'v1');

      expect(storage.removeObjects).toHaveBeenCalledWith(
        'bucket',
        expect.arrayContaining(['clips/c1_thumb.jpg', 'clips/c1.srt']),
      );
      // storage_path was null for this clip, so its raw path should never
      // have been passed to removeObjects.
      const allRemovedPaths = storage.removeObjects.mock.calls.flatMap(
        (call) => call[1] as string[],
      );
      expect(allRemovedPaths).not.toContain(null);
      expect(allRemovedPaths).not.toContain(undefined);
    });

    it('excludes url-import storage_path values from cleanup', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'url-import:v1',
        thumbnail_url: null,
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([]);
      config.get.mockReturnValue('videos');
      storage.parseObjectPathFromUrl.mockReturnValue(null);
      videosRepo.deleteById.mockResolvedValue(true);

      await service.delete('u1', 'v1');

      // No paths at all -> removeObjects should not be called for the video bucket.
      expect(storage.removeObjects).not.toHaveBeenCalled();
    });

    it('adds a parsed thumbnail path when parseObjectPathFromUrl resolves one', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: null,
        thumbnail_url: 'https://x/storage/v1/object/public/videos/thumb.jpg',
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([]);
      config.get.mockReturnValue('videos');
      storage.parseObjectPathFromUrl.mockReturnValue('thumb.jpg');
      storage.removeObjects.mockResolvedValue(undefined);
      videosRepo.deleteById.mockResolvedValue(true);

      await service.delete('u1', 'v1');

      expect(storage.removeObjects).toHaveBeenCalledWith('videos', ['thumb.jpg']);
    });

    it('falls back to default bucket names when config has no bucket configured', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'videos/v1.mp4',
        thumbnail_url: null,
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([
        { id: 'c1', storage_path: 'clips/c1.mp4', thumbnail_url: null, subtitle_url: null },
      ] as never);
      config.get.mockReturnValue(undefined);
      delete process.env.STORAGE_BUCKET_VIDEOS;
      storage.clipThumbPath.mockImplementation((p: string) => `${p}_thumb`);
      storage.parseObjectPathFromUrl.mockReturnValue(null);
      storage.removeObjects.mockResolvedValue(undefined);
      videosRepo.deleteById.mockResolvedValue(true);

      await service.delete('u1', 'v1');

      expect(storage.removeObjects).toHaveBeenCalledWith('clips', expect.any(Array));
      expect(storage.removeObjects).toHaveBeenCalledWith('videos', expect.any(Array));
    });

    it('falls back to the STORAGE_BUCKET_VIDEOS env var for the video bucket when unconfigured', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'videos/v1.mp4',
        thumbnail_url: null,
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([]);
      config.get.mockReturnValue(undefined);
      process.env.STORAGE_BUCKET_VIDEOS = 'env-videos-bucket';
      storage.parseObjectPathFromUrl.mockReturnValue(null);
      storage.removeObjects.mockResolvedValue(undefined);
      videosRepo.deleteById.mockResolvedValue(true);

      await service.delete('u1', 'v1');

      expect(storage.removeObjects).toHaveBeenCalledWith('env-videos-bucket', expect.any(Array));
      delete process.env.STORAGE_BUCKET_VIDEOS;
    });

    it('swallows storage removal errors and still deletes the video row', async () => {
      videosRepo.getById.mockResolvedValue({
        id: 'v1',
        storage_path: 'videos/v1.mp4',
        thumbnail_url: null,
      } as never);
      clipsRepo.listByVideoId.mockResolvedValue([]);
      config.get.mockReturnValue('videos');
      storage.clipThumbPath.mockReturnValue('videos/v1_thumb.mp4');
      storage.parseObjectPathFromUrl.mockReturnValue(null);
      storage.removeObjects.mockRejectedValue(new Error('storage down'));
      videosRepo.deleteById.mockResolvedValue(true);

      const result = await service.delete('u1', 'v1');
      expect(result).toEqual({ deleted: true, id: 'v1' });
    });
  });
});
