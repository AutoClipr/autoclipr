import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';
import { AdminService } from './admin.service';
import { ContentAnalyticsController } from './content-analytics.controller';
import { ContentAnalyticsService } from './content-analytics.service';
import { StorageService } from '../storage/storage.service';
import { AiUsageAdminController } from './ai-usage.controller';
import { AiUsageAdminService } from './ai-usage.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AdminController, ContentAnalyticsController, AiUsageAdminController],
  providers: [AdminRepository, AdminService, ContentAnalyticsService, StorageService, AiUsageAdminService, AdminGuard],
})
export class AdminModule {}
