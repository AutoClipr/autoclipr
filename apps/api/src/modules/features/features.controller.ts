import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { FeatureManagementService, type FeaturePatch } from './feature-management.service';

const actorOf = (u: AuthUser) => ({ id: u.sub, email: u.email ?? null });

/** Admin → Feature Management. settings.manage is Super Admin only. */
@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/feature-management')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('settings.manage')
export class FeatureManagementController {
  constructor(private readonly features: FeatureManagementService) {}

  @Get()
  @ApiOperation({ summary: 'All features with state, credits, config and dependencies' })
  async all() {
    return ApiResponse.ok(await this.features.getAllFeatures());
  }

  /** Body: { changes: [{ key, patch: { enabled?, status?, creditCost?, config? } }] }. Declared before :key. */
  @Patch('bulk')
  @ApiOperation({ summary: 'Update several features in one validated operation (audited)' })
  async bulk(@CurrentUser() user: AuthUser, @Body() body: { changes?: { key: string; patch: FeaturePatch }[] }) {
    return ApiResponse.ok(await this.features.bulkUpdate(actorOf(user), body?.changes as { key: string; patch: FeaturePatch }[]));
  }

  @Get(':key')
  async one(@Param('key') key: string) {
    return ApiResponse.ok(await this.features.getFeatureByKey(key));
  }

  @Get(':key/history')
  async history(@Param('key') key: string, @Query('limit') limit?: string) {
    return ApiResponse.ok(await this.features.history(key, Number(limit) || 50));
  }

  @Get(':key/usage')
  async usage(@Param('key') key: string) {
    return ApiResponse.ok(await this.features.usage(key));
  }

  /** Body: { enabled?, status?, creditCost?, config? }. */
  @Patch(':key')
  @ApiOperation({ summary: 'Update one feature (validated, audited)' })
  async update(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() body: FeaturePatch) {
    return ApiResponse.ok(await this.features.updateFeature(actorOf(user), key, body));
  }
}

/** User-facing availability for signed-in users. No admin metadata. */
@ApiTags('Config')
@ApiBearerAuth('JWT')
@Controller('config')
@UseGuards(JwtAuthGuard)
export class PublicFeaturesController {
  constructor(private readonly features: FeatureManagementService) {}

  @Get('features')
  @ApiOperation({ summary: 'Which features are available, their credits and safe options' })
  async publicFeatures() {
    return ApiResponse.ok(await this.features.getPublicFeatureConfig());
  }
}
