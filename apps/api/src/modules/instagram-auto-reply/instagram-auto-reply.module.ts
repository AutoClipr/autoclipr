import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { UsersModule } from '../users/users.module';
import { AUTO_REPLY_QUEUE } from './auto-reply.constants';
import { AutoReplyController } from './auto-reply.controller';
import { AutoReplyPublicController } from './auto-reply-public.controller';
import { AutoReplyRepository } from './auto-reply.repository';
import { AutoReplyService } from './auto-reply.service';
import { AutoReplyWebhookService } from './auto-reply-webhook.service';
import { InstagramAccountService } from './instagram-account.service';
import { FacebookGraphClient } from './facebook-graph.client';
import { InstagramGraphClient } from './instagram-graph.client';

@Module({
  imports: [UsersModule, BullModule.registerQueue({ name: AUTO_REPLY_QUEUE })],
  providers: [AutoReplyRepository, InstagramGraphClient,
    FacebookGraphClient, InstagramAccountService, AutoReplyService, AutoReplyWebhookService],
  controllers: [AutoReplyController, AutoReplyPublicController],
})
export class InstagramAutoReplyModule {}
