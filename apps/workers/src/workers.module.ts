import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import workersConfig from './config/workers.config';
import { bullMqConnectionOptions } from './config/redis-connection';
import { RedisHealthService } from './redis/redis-health.service';
import { DatabaseService } from './database/database.service';
import { ClipProcessor } from './processors/clip.processor';
import { AUTO_REPLY_QUEUE, CLIP_QUEUE } from './jobs.constants';
import { AutoReplyProcessor } from './processors/auto-reply.processor';
import { AutoReplyService } from './auto-reply/auto-reply.service';
import { InstagramMessagingClient } from './auto-reply/instagram-messaging.client';
import { CaptionService } from './pipeline/caption.service';
import { FfmpegService } from './pipeline/ffmpeg.service';
import { HookAnalysisService } from './pipeline/hook-analysis.service';
import { EnhanceAiService } from './pipeline/enhance-ai.service';
import { TempFilesService } from './pipeline/temp-files.service';
import { UrlPipelineService } from './pipeline/url-pipeline.service';
import { PublishService } from './publish/publish.service';
import { ScheduledPublishService } from './publish/scheduled-publish.service';
import { YoutubePublisherService } from './publish/youtube-publisher.service';
import { AiUsageService } from './pipeline/ai-usage.service';
import { FacebookPublisherService } from './publish/facebook-publisher.service';
import { InstagramPublisherService } from './publish/instagram-publisher.service';
import { WhisperService } from './pipeline/whisper.service';
import { WorkersStorageService } from './pipeline/storage.service';
import { YtdlpService } from './pipeline/ytdlp.service';
import { MonitoringModule } from './monitoring/monitoring.module';
import { QueueMetricsService } from './monitoring/queue-metrics.service';
import { EmailModule } from '@autoclipr/emails';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env', '../../../.env'],
      load: [workersConfig],
    }),
    BullModule.forRootAsync({
      useFactory: () => ({
        connection: bullMqConnectionOptions(),
      }),
    }),
    BullModule.registerQueue({ name: CLIP_QUEUE }),
    BullModule.registerQueue({ name: AUTO_REPLY_QUEUE }),
    MonitoringModule,
    EmailModule,
  ],
  providers: [
    DatabaseService,
    RedisHealthService,
    QueueMetricsService,
    ClipProcessor,
    TempFilesService,
    YtdlpService,
    FfmpegService,
    WorkersStorageService,
    WhisperService,
    HookAnalysisService,
    EnhanceAiService,
    CaptionService,
    UrlPipelineService,
    PublishService,
    ScheduledPublishService,
    YoutubePublisherService,
    InstagramPublisherService,
    FacebookPublisherService,
    AiUsageService,
    InstagramMessagingClient,
    AutoReplyService,
    AutoReplyProcessor,
  ],
})
export class WorkersModule {}
