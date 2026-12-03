import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { FeatureSettingsService, PROVIDER_LABELS, UPLOAD_CAPABILITIES, type VideoSourcesPatch } from './feature-settings.service';

/** Admin → Feature Management. settings.manage is Super Admin only. */
@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/feature-management')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('settings.manage')
export class FeatureManagementController {
  constructor(private readonly features: FeatureSettingsService) {}

  private async view() {
    const record = await this.features.get(true);
    return { ...record, providerLabels: PROVIDER_LABELS, upload: UPLOAD_CAPABILITIES };
  }

  @Get()
  @ApiOperation({ summary: 'All feature configuration with last-change metadata' })
  async get() {
    return ApiResponse.ok(await this.view());
  }

  /** Body: a partial { urlImport?: { enabled?, providers? }, localUpload?: { enabled? } }. Validated in the service. */
  @Patch()
  @ApiOperation({ summary: 'Update feature configuration (audited)' })
  async update(@CurrentUser() user: AuthUser, @Body() body: VideoSourcesPatch) {
    await this.features.update({ id: user.sub, email: user.email ?? null }, body);
    return ApiResponse.ok(await this.view());
  }
}

/** Public, user-facing availability. No auth: it only says which inputs are on. */
@ApiTags('Config')
@Controller('config')
export class PublicFeaturesController {
  constructor(private readonly features: FeatureSettingsService) {}

  @Get('features')
  @ApiOperation({ summary: 'Which video input methods and URL providers are available' })
  async features_() {
    return ApiResponse.ok(await this.features.publicConfig());
  }
}
