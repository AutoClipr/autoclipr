import { Global, Module } from '@nestjs/common';
import { AdminGuard } from '../../common/guards/admin.guard';
import { FeatureManagementController, PublicFeaturesController } from './features.controller';
import { FeatureManagementService } from './feature-management.service';

/** Global: any service can inject FeatureManagementService to enforce flags. */
@Global()
@Module({
  controllers: [FeatureManagementController, PublicFeaturesController],
  providers: [FeatureManagementService, AdminGuard],
  exports: [FeatureManagementService],
})
export class FeaturesModule {}
