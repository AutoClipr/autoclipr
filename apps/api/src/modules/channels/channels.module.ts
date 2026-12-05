import { Module } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ChannelsRepository } from './channels.repository';
import { ChannelMonitorService } from './channel-monitor.service';
import { DetectedVideosRepository } from './detected-videos.repository';
import { ChannelsService } from './channels.service';
import { ChannelsController } from './channels.controller';

@Module({
  providers: [ChannelsRepository, DetectedVideosRepository, ChannelMonitorService, ChannelsService, JwtAuthGuard],
  controllers: [ChannelsController],
  exports: [ChannelsService, ChannelMonitorService],
})
export class ChannelsModule {}
