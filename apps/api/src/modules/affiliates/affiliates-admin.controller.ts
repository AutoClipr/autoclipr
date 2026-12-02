import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsEmail, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested, ValidateIf,
} from 'class-validator';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { AffiliatesAdminService, PAYOUT_TRANSITIONS, PayoutAction } from './affiliates-admin.service';

class CreateAffiliateDto {
  @IsEmail() email!: string;
  @IsOptional() @IsString() @MaxLength(300) channelUrl?: string;
  @IsOptional() @IsString() @MaxLength(32) refCode?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(90) rateOverride?: number | null;
}

class UpdateAffiliateDto {
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(300) channelUrl?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(90) rateOverride?: number | null;
}

class AffiliateStatusDto {
  @IsIn(['active', 'suspended']) status!: 'active' | 'suspended';
}

class PayoutActionDto {
  @IsIn(Object.keys(PAYOUT_TRANSITIONS)) action!: PayoutAction;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

class TierDto {
  @IsString() @MaxLength(32) id!: string;
  @IsString() @MaxLength(40) name!: string;
  @IsInt() @Min(0) min_conversions!: number;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(0) max_conversions!: number | null;
  @IsInt() @Min(1) @Max(90) rate!: number;
}

class SaveTiersDto {
  @ValidateNested({ each: true }) @Type(() => TierDto) @ArrayMaxSize(10) tiers!: TierDto[];
}

const actorOf = (u: AuthUser) => ({ id: u.sub, email: u.email ?? null });

@ApiTags('Admin — Affiliates')
@ApiBearerAuth('JWT')
@Controller('admin/affiliates')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('affiliates.view')
export class AffiliatesAdminController {
  constructor(private readonly service: AffiliatesAdminService) {}

  @Get('overview')
  @ApiOperation({ summary: 'KPIs, 365-day series, tiers, every affiliate with lifetime totals, and payouts' })
  async overview(@Query('days') days?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('fresh') fresh?: string) {
    return ApiResponse.ok(await this.service.overview({ days, from, to, fresh }));
  }

  @Get('tiers')
  async tiers() {
    return ApiResponse.ok(await this.service.tiers());
  }

  @Put('tiers')
  @RequirePermissions('affiliates.manage')
  async saveTiers(@CurrentUser() user: AuthUser, @Body() dto: SaveTiersDto) {
    return ApiResponse.ok(await this.service.saveTiers(actorOf(user), dto.tiers));
  }

  @Post('payouts/:id/action')
  @RequirePermissions('affiliates.manage')
  async payoutAction(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PayoutActionDto) {
    return ApiResponse.ok(await this.service.payoutAction(actorOf(user), id, dto.action, dto));
  }

  @Post()
  @RequirePermissions('affiliates.manage')
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateAffiliateDto) {
    return ApiResponse.ok(await this.service.create(actorOf(user), dto));
  }

  @Get(':id')
  async details(@Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.service.details(id));
  }

  @Patch(':id')
  @RequirePermissions('affiliates.manage')
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAffiliateDto) {
    return ApiResponse.ok(await this.service.update(actorOf(user), id, dto));
  }

  @Post(':id/status')
  @RequirePermissions('affiliates.manage')
  async setStatus(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AffiliateStatusDto) {
    return ApiResponse.ok(await this.service.setStatus(actorOf(user), id, dto.status));
  }
}
