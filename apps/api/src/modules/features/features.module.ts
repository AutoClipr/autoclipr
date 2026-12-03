import { Module } from '@nestjs/common';
import { AdminGuard } from '../../common/guards/admin.guard';
import { FeatureManagementController, PublicFeaturesController } from './features.controller';
import { FeatureSettingsService } from './feature-settings.service';

@Module({
  controllers: [FeatureManagementController, PublicFeaturesController],
  providers: [FeatureSettingsService, AdminGuard],
  exports: [FeatureSettingsService],
})
export class FeaturesModule {}
