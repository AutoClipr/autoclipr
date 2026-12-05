import {
  Body,
  Controller,
  Delete,
  Get,
  BadRequestException,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { IsBoolean } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { THROTTLE } from '../../config/throttle.config';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { ChannelsService } from './channels.service';
import { ChannelMonitorService } from './channel-monitor.service';

class MonitoringDto {
  @IsBoolean()
  enabled!: boolean;
}
import { ConnectChannelDto } from './dto/connect-channel.dto';

@ApiTags('Channels')
@ApiBearerAuth('JWT')
@Controller('channels')
@UseGuards(JwtAuthGuard)
export class ChannelsController {
  constructor(
    private readonly channelsService: ChannelsService,
    private readonly monitor: ChannelMonitorService,
  ) {}

  @Get('overview')
  async overview(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.monitor.overview(user.sub));
  }

  @Get('videos')
  async videos(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('channel_id') channelId?: string,
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
  ) {
    const result = await this.monitor.listDetected(user.sub, {
      status,
      channel_id: channelId,
      q: q?.slice(0, 200),
      sort,
      page: Number(page) || 1,
      page_size: Number(pageSize) || 12,
    });
    return ApiResponse.ok(result);
  }

  @Get('videos/:id')
  async video(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.monitor.getDetected(user.sub, id));
  }

  @Post('sync')
  async syncAll(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.monitor.syncAllOwned(user.sub));
  }

  @Post(':id/sync')
  async syncOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.monitor.syncOwned(user.sub, id));
  }

  @Patch(':id/monitoring')
  async monitoring(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MonitoringDto,
  ) {
    return ApiResponse.ok(await this.monitor.setMonitoring(user.sub, id, dto.enabled));
  }

  /** YouTube WebSub (PubSubHubbub) verification. Public: the hub calls it. */
  @Public()
  @Get('websub/:id')
  async websubVerify(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const challenge = await this.monitor.verifyWebsub(id, query);
    if (!challenge) return res.status(404).send('');
    return res.status(200).type('text/plain').send(challenge);
  }

  /** YouTube WebSub push. The body is ignored; it only schedules a rate-limited re-sync. */
  @Public()
  @Throttle({ default: { limit: THROTTLE.public.limit, ttl: THROTTLE.public.ttl } })
  @Post('websub/:id')
  @HttpCode(204)
  async websubNotify(@Param('id', ParseUUIDPipe) id: string) {
    await this.monitor.onWebsubNotify(id);
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const channels = await this.channelsService.list(user.sub);
    return ApiResponse.ok(channels);
  }

  @Get('suggest')
  async suggest(@Query('q') q?: string) {
    if (!q?.trim()) return ApiResponse.ok([]);
    return ApiResponse.ok(await this.channelsService.suggest(q));
  }

  @Public()
  @Throttle({
    default: {
      limit: THROTTLE.public.limit,
      ttl: THROTTLE.public.ttl,
    },
  })
  @Get('resolve')
  async resolve(@Query('q') q: string) {
    if (!q?.trim()) {
      throw new BadRequestException('Channel name or URL is required');
    }
    const resolved = await this.channelsService.resolveChannel(q);
    return ApiResponse.ok(resolved);
  }

  @Post()
  async connect(@CurrentUser() user: AuthUser, @Body() dto: ConnectChannelDto) {
    const channel = await this.channelsService.connect(user.sub, dto);
    return ApiResponse.ok(channel);
  }

  @Delete(':id')
  async disconnect(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const result = await this.channelsService.disconnect(user.sub, id);
    return ApiResponse.ok(result);
  }
}
