import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { AUDIENCES } from './custom-campaigns.repository';
import { CustomCampaignsService } from './custom-campaigns.service';

class CampaignContentDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(500) description?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(150) subject?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(200) previewText?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(150) headline?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(10000) body?: string | null;
  @IsOptional() @IsIn(['announcement', 'offer']) template?: 'announcement' | 'offer';
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() couponId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(40) ctaLabel?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(300) ctaPath?: string | null;
  @IsOptional() @IsIn(AUDIENCES) audience?: (typeof AUDIENCES)[number];
  @IsOptional() @IsIn(['none', 'weekly']) recurrence?: 'none' | 'weekly';
}

class SaveCampaignDto extends CampaignContentDto {
  @IsString() @MaxLength(120) declare name: string;
  @IsIn(['draft', 'schedule', 'now']) mode!: 'draft' | 'schedule' | 'now';
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() sendAt?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(64) timezone?: string | null;
  @IsOptional() @IsUUID() idempotencyKey?: string;
}

class PreviewDto extends CampaignContentDto {
  @IsOptional() @IsUUID() campaignId?: string;
}

const actorOf = (u: AuthUser) => ({ id: u.sub, email: u.email ?? null });

@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/campaigns')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('campaigns.manage')
export class CustomCampaignsController {
  constructor(private readonly service: CustomCampaignsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Campaign KPIs, daily series, status counts, automation and calendar' })
  async overview(@Query('days') days?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return ApiResponse.ok(await this.service.overview({ days, from, to }));
  }

  @Get('search')
  @ApiOperation({ summary: 'Paginated, filtered campaign list with per-campaign delivery counts' })
  async search(@Query() q: Record<string, string | undefined>) {
    return ApiResponse.ok(await this.service.list(q));
  }

  @Get('audience-estimate')
  async estimate(@Query('audience') audience: string) {
    return ApiResponse.ok(await this.service.estimate(audience));
  }

  @Get('eligible-coupons')
  async eligibleCoupons() {
    return ApiResponse.ok(await this.service.eligibleCoupons());
  }

  @Post('render')
  @ApiOperation({ summary: 'Render an email for preview. Sends nothing.' })
  async render(@Body() dto: PreviewDto) {
    return ApiResponse.ok(await this.service.render(dto));
  }

  @Post('test-email')
  @ApiOperation({ summary: 'Send the email to the signed-in admin only' })
  async test(@CurrentUser() user: AuthUser, @Body() dto: PreviewDto) {
    return ApiResponse.ok(await this.service.sendTest(actorOf(user), dto));
  }

  @Post('weekend/run')
  @ApiOperation({ summary: 'Run the weekend offer now (idempotent per wave), with an audit record' })
  async runWeekend(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.service.runWeekendOffer(actorOf(user)));
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: SaveCampaignDto) {
    return ApiResponse.ok(await this.service.create(actorOf(user), dto));
  }

  @Get(':id/details')
  async details(@Param('id') id: string) {
    return ApiResponse.ok(await this.service.details(id));
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SaveCampaignDto) {
    return ApiResponse.ok(await this.service.update(actorOf(user), id, dto));
  }

  @Post(':id/send-now')
  async sendNow(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return ApiResponse.ok(await this.service.sendNow(actorOf(user), id));
  }

  @Post(':id/cancel')
  async cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return ApiResponse.ok(await this.service.cancel(actorOf(user), id));
  }

  @Post(':id/retry')
  async retry(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return ApiResponse.ok(await this.service.retry(actorOf(user), id));
  }

  @Post(':id/duplicate')
  async duplicate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return ApiResponse.ok(await this.service.duplicate(actorOf(user), id));
  }
}
