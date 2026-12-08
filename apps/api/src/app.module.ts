import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import configuration from './config/configuration';
import { bullMqConnectionOptions } from './config/redis-connection';
import { throttlerModuleOptions } from './config/throttle.config';
import { RedisHealthService } from './redis/redis-health.service';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { VideosModule } from './modules/videos/videos.module';
import { ClipsModule } from './modules/clips/clips.module';
import { BillingModule } from './modules/billing/billing.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { ChannelsModule } from './modules/channels/channels.module';
import { PlatformsModule } from './modules/platforms/platforms.module';
import { ScheduledPostsModule } from './modules/scheduled-posts/scheduled-posts.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { NewsletterModule } from './modules/newsletter/newsletter.module';
import { AffiliatesModule } from './modules/affiliates/affiliates.module';
import { AdminModule } from './modules/admin/admin.module';
import { AdminTeamModule } from './modules/admin-team/admin-team.module';
import { RetentionModule } from './modules/retention/retention.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { CreatorsModule } from './modules/creators/creators.module';
import { BrandKitsModule } from './modules/brand-kits/brand-kits.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { FeaturesModule } from './modules/features/features.module';
import { InstagramAutoReplyModule } from './modules/instagram-auto-reply/instagram-auto-reply.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { EmailModule } from '@autoclipr/emails';
import { HttpLoggingInterceptor } from './common/interceptors/http-logging.interceptor';
import { ActionLoggingInterceptor } from './common/interceptors/action-logging.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: ['.env', '../../.env', '../../../.env'],
    }),
    ThrottlerModule.forRoot(throttlerModuleOptions),
    // Drives the Starter-plan retention sweep. The sweep itself is gated on
    // RETENTION_SWEEP_ENABLED, so registering this does not start deleting.
    ScheduleModule.forRoot(),
    MonitoringModule,
    BullModule.forRootAsync({
      useFactory: () => ({
        connection: bullMqConnectionOptions(),
      }),
    }),
    EmailModule,
    DatabaseModule,
    HealthModule,
    AuthModule,
    UsersModule,
    VideosModule,
    ClipsModule,
    BillingModule,
    JobsModule,
    ChannelsModule,
    PlatformsModule,
    ScheduledPostsModule,
    AnalyticsModule,
    FeedbackModule,
    NewsletterModule,
    AffiliatesModule,
    AdminModule,
    AdminTeamModule,
    RetentionModule,
    CouponsModule,
    CreatorsModule,
    BrandKitsModule,
    CampaignsModule,
    AssistantModule,
    FeaturesModule,
    InstagramAutoReplyModule,
  ],
  providers: [
    RedisHealthService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: HttpLoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ActionLoggingInterceptor },
  ],
})
export class AppModule {}
