import { Module } from '@nestjs/common';
import { EmailModule } from '@autoclipr/emails';
import { DatabaseModule } from '../../database/database.module';
import { UsersModule } from '../users/users.module';
import { AffiliatesController } from './affiliates.controller';
import { AffiliatesAdminController } from './affiliates-admin.controller';
import { AffiliatesAdminRepository } from './affiliates-admin.repository';
import { AffiliatesAdminService } from './affiliates-admin.service';
import { AffiliatesRepository } from './affiliates.repository';
import { AffiliatesService } from './affiliates.service';

@Module({
  imports: [DatabaseModule, EmailModule, UsersModule],
  controllers: [AffiliatesController, AffiliatesAdminController],
  providers: [AffiliatesRepository, AffiliatesService, AffiliatesAdminRepository, AffiliatesAdminService],
  exports: [AffiliatesService],
})
export class AffiliatesModule {}
