import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '../../common/api-response';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ContentAnalyticsService } from './content-analytics.service';

@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/content')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('content.view')
export class ContentAnalyticsController {
  constructor(private readonly service: ContentAnalyticsService) {}

  @Get('analytics')
  @ApiOperation({ summary: 'Videos & clips KPIs, activity, storage, processing, creators and recent events' })
  async analytics(@Query('days') days?: string, @Query('range') range?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('fresh') fresh?: string) {
    return ApiResponse.ok(await this.service.analytics({ days, range, from, to, fresh }));
  }

  @Get('creators/:id')
  @ApiOperation({ summary: "One creator's videos and clips" })
  async creator(@Param('id') id: string) {
    return ApiResponse.ok(await this.service.creator(id));
  }
}
