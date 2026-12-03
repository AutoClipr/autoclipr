import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, MaxLength, Min, ValidateIf } from 'class-validator';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { AiUsageAdminService } from './ai-usage.service';

class PriceDto {
  @IsString() @MaxLength(80) model!: string;
  @IsString() @MaxLength(40) provider!: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) input_per_1m_tokens?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) output_per_1m_tokens?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) per_audio_minute?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) per_1m_characters?: number | null;
}

@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/ai-usage')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('analytics.view')
export class AiUsageAdminController {
  constructor(private readonly service: AiUsageAdminService) {}

  @Get('overview')
  @ApiOperation({ summary: 'AI credits, operations, features, consumers, processing health and provider cost' })
  async overview(@Query() q: Record<string, string | undefined>) {
    return ApiResponse.ok(await this.service.overview(q));
  }

  @Get('operations')
  @ApiOperation({ summary: 'AI operations (pipeline runs), filtered and paginated' })
  async operations(@Query() q: Record<string, string | undefined>) {
    return ApiResponse.ok(await this.service.transactions(q));
  }

  @Get('operations/:id')
  async operation(@Param('id') id: string) {
    return ApiResponse.ok(await this.service.transaction(id));
  }

  @Get('prices')
  async prices() {
    return ApiResponse.ok(await this.service.prices());
  }

  @Put('prices')
  @RequirePermissions('settings.manage')
  async savePrice(@CurrentUser() user: AuthUser, @Body() dto: PriceDto) {
    return ApiResponse.ok(await this.service.savePrice({ id: user.sub, email: user.email ?? null }, dto));
  }
}
