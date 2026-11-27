import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards, DefaultValuePipe } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { randomUUID } from 'crypto';
import { ApiResponse } from '../../common/api-response';
import type { AdminAccess } from '../../common/admin/permissions';
import { CurrentAdmin } from '../../common/decorators/current-admin.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AllowWithoutMfa, AnyAdmin, RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import { JwtAuthGuard, type AuthUser } from '../../common/guards/jwt-auth.guard';
import { InviteAdminDto, InviteTokenDto, SecuritySettingsDto, UpdateAdminDto } from './dto/admin-team.dto';
import { AdminTeamService, type RequestContext } from './admin-team.service';

const INVITE_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const ACCEPT_LIMIT = { default: { limit: 10, ttl: 60_000 } };

export function requestContext(req: Request): RequestContext {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  const rid = req.headers['x-request-id'];
  return { ip: first || req.ip || null, requestId: (Array.isArray(rid) ? rid[0] : rid) || randomUUID() };
}

/** Signed-in admin: who am I, what can I do. */
@ApiTags('Admin Team')
@ApiBearerAuth('JWT')
@Controller('admin')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminMeController {
  constructor(private readonly team: AdminTeamService) {}

  @Get('me')
  @AllowWithoutMfa()
  @AnyAdmin()
  async me(@CurrentAdmin() admin: AdminAccess) {
    return ApiResponse.ok(await this.team.me(admin));
  }
}

/** Team management: Super Admins only (team.manage / security.manage). */
@ApiTags('Admin Team')
@ApiBearerAuth('JWT')
@Controller('admin/team')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminTeamController {
  constructor(private readonly team: AdminTeamService) {}

  @Get()
  @RequirePermissions('team.manage')
  async list() {
    return ApiResponse.ok(await this.team.overview());
  }

  @Get('audit')
  @RequirePermissions('audit.view')
  async audit(@Query('limit', new DefaultValuePipe(100), ParseIntPipe) limit: number) {
    return ApiResponse.ok(await this.team.auditLog(limit));
  }

  @Put('security')
  @RequirePermissions('security.manage')
  async security(@CurrentAdmin() admin: AdminAccess, @Body() dto: SecuritySettingsDto, @Req() req: Request) {
    return ApiResponse.ok(await this.team.setRequire2fa(admin, dto.require2fa, requestContext(req)));
  }

  @Throttle(INVITE_LIMIT)
  @Post('invitations')
  @RequirePermissions('team.manage')
  async invite(@CurrentAdmin() admin: AdminAccess, @Body() dto: InviteAdminDto, @Req() req: Request) {
    return ApiResponse.ok(await this.team.invite(admin, dto, requestContext(req)));
  }

  @Get(':id')
  @RequirePermissions('team.manage')
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.team.detail(id));
  }

  @Patch(':id/role')
  @RequirePermissions('team.manage')
  async updateRole(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAdminDto, @Req() req: Request) {
    return ApiResponse.ok(await this.team.updateRole(admin, id, dto, requestContext(req)));
  }

  @Throttle(INVITE_LIMIT)
  @Post(':id/resend')
  @HttpCode(200)
  @RequirePermissions('team.manage')
  async resend(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return ApiResponse.ok(await this.team.resendInvite(admin, id, requestContext(req)));
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermissions('team.manage')
  async suspend(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return ApiResponse.ok(await this.team.suspend(admin, id, requestContext(req)));
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermissions('team.manage')
  async reactivate(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return ApiResponse.ok(await this.team.reactivate(admin, id, requestContext(req)));
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @RequirePermissions('team.manage')
  async revoke(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return ApiResponse.ok(await this.team.revoke(admin, id, requestContext(req)));
  }

  @Post(':id/force-logout')
  @HttpCode(200)
  @RequirePermissions('team.manage')
  async forceLogout(@CurrentAdmin() admin: AdminAccess, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return ApiResponse.ok(await this.team.forceLogout(admin, id, requestContext(req)));
  }
}

/** Invitation acceptance: signed-in (not yet admin) user, or public preview. */
@ApiTags('Admin Team')
@Controller('admin-invitations')
export class AdminInvitationsController {
  constructor(private readonly team: AdminTeamService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('preview')
  @HttpCode(200)
  async preview(@Body() dto: InviteTokenDto) {
    return ApiResponse.ok(await this.team.previewInvite(dto.token));
  }

  @ApiBearerAuth('JWT')
  @UseGuards(JwtAuthGuard)
  @Throttle(ACCEPT_LIMIT)
  @Post('accept')
  @HttpCode(200)
  async accept(@CurrentUser() user: AuthUser, @Body() dto: InviteTokenDto, @Req() req: Request) {
    return ApiResponse.ok(await this.team.acceptInvite(user, dto.token, requestContext(req)));
  }
}
