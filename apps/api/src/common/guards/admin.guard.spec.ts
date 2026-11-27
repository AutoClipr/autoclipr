import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminGuard } from './admin.guard';
import { permissionsFor, type AdminAccess, type AdminRole } from '../admin/permissions';
import {
  ALLOW_WITHOUT_MFA_KEY, ANY_ADMIN_KEY, ANY_PERMISSION_KEY, PERMISSIONS_KEY,
} from '../decorators/require-permissions.decorator';

function admin(role: AdminRole, aal = 'aal1', extras: string[] = []): AdminAccess {
  return { userId: 'u1', email: 'a@x.com', role, permissions: permissionsFor(role, extras), isOwner: false, memberId: 'm1', aal };
}

describe('AdminGuard', () => {
  let meta: Record<string, unknown>;
  let resolve: jest.Mock;
  let require2fa: jest.Mock;
  let guard: AdminGuard;
  let req: Record<string, unknown>;

  const ctx = () =>
    ({ switchToHttp: () => ({ getRequest: () => req }), getHandler: () => 'h', getClass: () => 'c' }) as unknown as ExecutionContext;

  beforeEach(() => {
    meta = {};
    resolve = jest.fn();
    require2fa = jest.fn().mockResolvedValue(false);
    const reflector = { getAllAndOverride: jest.fn((key: string) => meta[key]) } as unknown as Reflector;
    guard = new AdminGuard(reflector, { resolve, require2fa } as never);
    req = { user: { sub: 'u1', email: 'a@x.com' } };
  });

  it('rejects non-admins', async () => {
    resolve.mockResolvedValue(null);
    await expect(guard.canActivate(ctx())).rejects.toThrow('Admin access required.');
  });

  it('attaches the admin and allows a route the role may use', async () => {
    const a = admin('support');
    resolve.mockResolvedValue(a);
    meta[PERMISSIONS_KEY] = ['users.view'];
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
    expect(req.admin).toBe(a);
  });

  it('rejects a missing permission (all-of)', async () => {
    resolve.mockResolvedValue(admin('support'));
    meta[PERMISSIONS_KEY] = ['users.view', 'revenue.view'];
    await expect(guard.canActivate(ctx())).rejects.toThrow(ForbiddenException);
  });

  it('any-of passes with one match and fails with none', async () => {
    resolve.mockResolvedValue(admin('finance'));
    meta[ANY_PERMISSION_KEY] = ['users.view', 'revenue.view'];
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
    meta[ANY_PERMISSION_KEY] = ['users.view'];
    await expect(guard.canActivate(ctx())).rejects.toThrow('You do not have permission to do this.');
  });

  it('routes without metadata are super-admin only', async () => {
    resolve.mockResolvedValue(admin('admin'));
    await expect(guard.canActivate(ctx())).rejects.toThrow(ForbiddenException);
    resolve.mockResolvedValue(admin('super_admin'));
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
  });

  it('AnyAdmin lets every role through', async () => {
    resolve.mockResolvedValue(admin('support'));
    meta[ANY_ADMIN_KEY] = true;
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
  });

  it('enforces 2FA when required, except on AllowWithoutMfa routes', async () => {
    require2fa.mockResolvedValue(true);
    resolve.mockResolvedValue(admin('super_admin', 'aal1'));
    await expect(guard.canActivate(ctx())).rejects.toThrow('Two-factor authentication is required');
    meta[ALLOW_WITHOUT_MFA_KEY] = true;
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
  });

  it('passes 2FA with an aal2 session', async () => {
    require2fa.mockResolvedValue(true);
    resolve.mockResolvedValue(admin('super_admin', 'aal2'));
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
  });
});
