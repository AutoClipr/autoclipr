import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AdminAccess, Permission } from '../admin/permissions';
import { ALLOW_WITHOUT_MFA_KEY, ANY_ADMIN_KEY, ANY_PERMISSION_KEY, PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { AdminAccessService } from '../../modules/admin-team/admin-access.service';
import type { AuthUser } from './jwt-auth.guard';

/**
 * Admin authorisation. Resolves the caller's role from the database (or the
 * ADMIN_EMAILS owner list), enforces 2FA when required, then checks the
 * route's permission metadata. Routes without metadata are Super Admin only
 * (deny by default).
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AdminAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ user?: AuthUser; admin?: AdminAccess }>();
    const admin = await this.access.resolve(req.user);
    if (!admin) throw new ForbiddenException('Admin access required.');
    req.admin = admin;

    const targets = [context.getHandler(), context.getClass()];
    const allowWithoutMfa = this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_MFA_KEY, targets);
    if (!allowWithoutMfa && admin.aal !== 'aal2' && (await this.access.require2fa())) {
      throw new ForbiddenException('Two-factor authentication is required for admin access.');
    }

    if (this.reflector.getAllAndOverride<boolean>(ANY_ADMIN_KEY, targets)) return true;

    const all = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets);
    const any = this.reflector.getAllAndOverride<Permission[]>(ANY_PERMISSION_KEY, targets);
    const has = (p: Permission) => admin.permissions.includes(p);

    if (all?.length && !all.every(has)) throw new ForbiddenException('You do not have permission to do this.');
    if (any?.length && !any.some(has)) throw new ForbiddenException('You do not have permission to do this.');
    if (!all?.length && !any?.length && admin.role !== 'super_admin') {
      throw new ForbiddenException('You do not have permission to do this.');
    }
    return true;
  }
}
