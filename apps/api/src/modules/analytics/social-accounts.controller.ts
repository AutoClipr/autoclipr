import { BadRequestException, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { THROTTLE } from '../../config/throttle.config';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { AccountAnalyticsService, isAnalyticsPlatform } from './account-analytics.service';

const RANGES = ['7d', '30d', '90d', 'all'] as const;
type Range = (typeof RANGES)[number];

/** Account-level analytics for the signed-in user's connected social accounts. */
@ApiTags('Social accounts')
@ApiBearerAuth('JWT')
@Controller('social-accounts')
@UseGuards(JwtAuthGuard)
export class SocialAccountsController {
  constructor(private readonly analytics: AccountAnalyticsService) {}

  private platform(p: string) {
    if (!isAnalyticsPlatform(p)) throw new BadRequestException(`Analytics aren't available for ${p}`);
    return p;
  }

  @Get('analytics')
  async all(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.analytics.getAll(user.sub));
  }

  @Get('analytics/history')
  async history(@CurrentUser() user: AuthUser, @Query('range') range?: string) {
    const r: Range = (RANGES as readonly string[]).includes(range ?? '') ? (range as Range) : '30d';
    return ApiResponse.ok(await this.analytics.history(user.sub, r));
  }

  @Throttle({ default: { limit: THROTTLE.analyticsRefresh.limit, ttl: THROTTLE.analyticsRefresh.ttl } })
  @Post('analytics/sync')
  async syncAll(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.analytics.sync(user.sub));
  }

  @Get(':platform/analytics')
  async one(@CurrentUser() user: AuthUser, @Param('platform') platform: string) {
    return ApiResponse.ok(await this.analytics.getOne(user.sub, this.platform(platform)));
  }

  @Throttle({ default: { limit: THROTTLE.analyticsRefresh.limit, ttl: THROTTLE.analyticsRefresh.ttl } })
  @Post(':platform/analytics/sync')
  async syncOne(@CurrentUser() user: AuthUser, @Param('platform') platform: string) {
    const p = this.platform(platform);
    const data = await this.analytics.sync(user.sub, p);
    return ApiResponse.ok(data.accounts.find((a) => a.platform === p) ?? null);
  }
}
