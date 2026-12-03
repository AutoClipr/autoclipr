import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';
import { AdminService } from './admin.service';
import { ContentAnalyticsController } from './content-analytics.controller';
import { ContentAnalyticsService } from './content-analytics.service';
import { StorageService } from '../storage/storage.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AdminController, ContentAnalyticsController],
  providers: [AdminRepository, AdminService, ContentAnalyticsService, StorageService, AdminGuard],
})
export class AdminModule {}
