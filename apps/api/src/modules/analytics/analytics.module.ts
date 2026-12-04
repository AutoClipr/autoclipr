import { Module } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PlatformsModule } from '../platforms/platforms.module';
import { UsersModule } from '../users/users.module';
import { PublicationsRepository } from '../clips/publications.repository';
import { StorageService } from '../storage/storage.service';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { YoutubeStatsService } from './youtube-stats.service';
import { InstagramStatsService } from './instagram-stats.service';
import { FacebookStatsService } from './facebook-stats.service';
import { AccountAnalyticsService } from './account-analytics.service';
import { SocialAccountsController } from './social-accounts.controller';

@Module({
  imports: [PlatformsModule, UsersModule],
  providers: [
    JwtAuthGuard,
    AnalyticsService,
    YoutubeStatsService,
    InstagramStatsService,
    FacebookStatsService,
    AccountAnalyticsService,
    PublicationsRepository,
    StorageService,
  ],
  controllers: [AnalyticsController, SocialAccountsController],
})
export class AnalyticsModule {}
