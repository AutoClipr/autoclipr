import { Global, Module } from '@nestjs/common';
import { AdminAccessService } from './admin-access.service';
import { AdminTeamRepository } from './admin-team.repository';
import { AdminTeamService } from './admin-team.service';
import { AdminInvitationsController, AdminMeController, AdminTeamController } from './admin-team.controller';

/** Global so AdminGuard (used by several modules) can resolve AdminAccessService. */
@Global()
@Module({
  providers: [AdminTeamRepository, AdminAccessService, AdminTeamService],
  controllers: [AdminMeController, AdminTeamController, AdminInvitationsController],
  exports: [AdminAccessService, AdminTeamRepository],
})
export class AdminTeamModule {}
