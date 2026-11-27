import * as crypto from 'crypto';
import { BadRequestException, ConflictException, ForbiddenException, GoneException, NotFoundException } from '@nestjs/common';
import { permissionsFor, type AdminAccess, type AdminRole } from '../../common/admin/permissions';
import { AdminDbError } from './admin-team.repository';
import { AdminTeamService } from './admin-team.service';

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const ctx = { ip: '1.1.1.1', requestId: 'r1' };
const future = () => new Date(Date.now() + 3600_000).toISOString();
const past = () => new Date(Date.now() - 3600_000).toISOString();

function who(role: AdminRole = 'super_admin', over: Partial<AdminAccess> = {}): AdminAccess {
  return { userId: 'me', email: 'me@x.com', role, permissions: permissionsFor(role), isOwner: false, memberId: 'mine', aal: 'aal2', ...over };
}
function member(over: Record<string, unknown> = {}) {
  return {
    id: 'm1', email: 'm@x.com', full_name: null, user_id: 'u1', role: 'admin', extra_permissions: [], status: 'active',
    invite_expires_at: null, invited_by: 'me', invited_by_email: 'me@x.com', accepted_at: 't1', sessions_revoked_at: null,
    last_active_at: null, created_at: 't0', updated_at: 't0', ...over,
  };
}

describe('AdminTeamService', () => {
  let repo: Record<string, jest.Mock>;
  let access: { owners: jest.Mock; require2fa: jest.Mock; invalidateSettings: jest.Mock };
  let email: { sendAdminInvitation: jest.Mock };
  let config: { get: jest.Mock };
  let svc: AdminTeamService;

  beforeEach(() => {
    repo = {
      list: jest.fn().mockResolvedValue([]),
      getById: jest.fn().mockResolvedValue(member()),
      findLiveByEmail: jest.fn().mockResolvedValue(null),
      findByTokenHash: jest.fn(),
      invite: jest.fn(async (i) => member({ id: 'new', email: i.email, role: i.role, status: 'invited', user_id: null, invite_expires_at: i.expiresAt })),
      change: jest.fn(async (i) => member({ ...(i.status ? { status: i.status } : {}), ...(i.role ? { role: i.role } : {}) })),
      accept: jest.fn().mockResolvedValue(member({ role: 'finance' })),
      audit: jest.fn(),
      auditLog: jest.fn().mockResolvedValue([]),
      listSessions: jest.fn().mockResolvedValue([{ id: 's' }]),
      revokeSessions: jest.fn().mockResolvedValue(2),
      setRequire2fa: jest.fn(),
      getAuthUser: jest.fn().mockResolvedValue({ lastSignInAt: 'L', mfaEnabled: true, fullName: 'Auth Name', avatarUrl: 'av' }),
    };
    access = { owners: jest.fn(() => ['owner@x.com']), require2fa: jest.fn().mockResolvedValue(false), invalidateSettings: jest.fn() };
    email = { sendAdminInvitation: jest.fn() };
    config = { get: jest.fn(() => 'https://app.x') };
    svc = new AdminTeamService(repo as never, access as never, config as never, email as never);
  });

  describe('reads', () => {
    it('me()', async () => {
      await expect(svc.me(who())).resolves.toMatchObject({ role: 'super_admin', roleLabel: 'Super Admin', mfaEnabled: true, require2fa: false });
      repo.getAuthUser.mockResolvedValue(null);
      await expect(svc.me(who())).resolves.toMatchObject({ mfaEnabled: false });
    });

    it('overview() merges owners, hides revoked and counts by status', async () => {
      repo.list.mockResolvedValue([
        member(),
        member({ id: 'i1', status: 'invited', user_id: null, invite_expires_at: future() }),
        member({ id: 'i2', status: 'invited', user_id: null, invite_expires_at: past() }),
        member({ id: 's1', status: 'suspended', full_name: 'Stored' }),
        member({ id: 'r1', status: 'revoked' }),
      ]);
      const o = await svc.overview();
      expect(o.counts).toEqual({ total: 5, active: 2, pending: 1, suspended: 1 });
      expect(o.members[0]).toMatchObject({ email: 'owner@x.com', isOwner: true, id: null });
      expect(o.members.find((m) => m.id === 'i2')).toMatchObject({ expired: true, mfaEnabled: null, lastLoginAt: null });
      expect(o.members.find((m) => m.id === 'm1')).toMatchObject({ full_name: 'Auth Name', mfaEnabled: true, createdAt: 't1' });
      expect(o.members.find((m) => m.id === 's1')!.full_name).toBe('Stored');
      expect(o.roles).toHaveLength(5);
      expect(o.grantable).not.toContain('team.manage');
    });

    it('overview() handles members without auth info', async () => {
      repo.list.mockResolvedValue([member({ accepted_at: null })]);
      repo.getAuthUser.mockResolvedValue(null);
      const o = await svc.overview();
      expect(o.members[1]).toMatchObject({ full_name: null, mfaEnabled: false, createdAt: 't0', avatarUrl: null });
    });

    it('detail() includes permissions, sessions and activity', async () => {
      repo.getById.mockResolvedValue(member({ role: 'finance', extra_permissions: ['refunds.manage'] }));
      const d = await svc.detail('m1');
      expect(d.permissions).toContain('refunds.manage');
      expect(d.sessions).toEqual([{ id: 's' }]);
      expect(repo.auditLog).toHaveBeenCalledWith({ memberId: 'm1', userId: 'u1', limit: 50 });
    });

    it('detail() skips sessions for invitees and 404s unknown ids', async () => {
      repo.getById.mockResolvedValue(member({ user_id: null, status: 'invited' }));
      await expect(svc.detail('m1')).resolves.toMatchObject({ sessions: [] });
      expect(repo.listSessions).not.toHaveBeenCalled();
      repo.getById.mockResolvedValue(null);
      await expect(svc.detail('x')).rejects.toThrow(NotFoundException);
    });

    it('auditLog() clamps the limit', async () => {
      await svc.auditLog(9999);
      expect(repo.auditLog).toHaveBeenCalledWith({ limit: 500 });
      await svc.auditLog(0);
      expect(repo.auditLog).toHaveBeenLastCalledWith({ limit: 1 });
      await svc.auditLog();
      expect(repo.auditLog).toHaveBeenLastCalledWith({ limit: 100 });
    });
  });

  describe('invite', () => {
    it('stores only a hash of a random token, expires in 24h and emails the link', async () => {
      const m = await svc.invite(who(), { email: ' New@X.com ', fullName: '  ', role: 'finance', extraPermissions: ['refunds.manage', 'revenue.view'] }, ctx);
      const arg = repo.invite.mock.calls[0][0];
      expect(arg).toMatchObject({ email: 'new@x.com', fullName: null, role: 'finance', extra: ['refunds.manage'], actor: { id: 'me', ip: '1.1.1.1', requestId: 'r1' } });
      const link = email.sendAdminInvitation.mock.calls[0][1].acceptUrl as string;
      const token = decodeURIComponent(link.split('token=')[1]);
      expect(link.startsWith('https://app.x/admin-invite?token=')).toBe(true);
      expect(arg.tokenHash).toBe(sha(token));
      expect(arg.tokenHash).not.toContain(token);
      const ttl = new Date(arg.expiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(23.9 * 3600_000);
      expect(ttl).toBeLessThanOrEqual(24 * 3600_000);
      expect(m.id).toBe('new');
      expect(email.sendAdminInvitation.mock.calls[0][1].roleLabel).toBe('Finance Admin');
    });

    it('keeps a provided name and works without extras or webAppUrl', async () => {
      config.get.mockReturnValue(undefined);
      await svc.invite(who(), { email: 'a@b.com', fullName: ' Ann ', role: 'support' }, ctx);
      expect(repo.invite.mock.calls[0][0]).toMatchObject({ fullName: 'Ann', extra: [] });
      expect(email.sendAdminInvitation.mock.calls[0][1].acceptUrl.startsWith('http://localhost:3000/')).toBe(true);
    });

    it('only super admins can invite', async () => {
      await expect(svc.invite(who('admin'), { email: 'a@b.com', role: 'support' }, ctx)).rejects.toThrow('Only Super Admins');
    });

    it('blocks granting role-only or unknown permissions', async () => {
      await expect(svc.invite(who(), { email: 'a@b.com', role: 'support', extraPermissions: ['team.manage'] }, ctx)).rejects.toThrow(ForbiddenException);
    });

    it('rejects owners, pending invites and existing admins', async () => {
      await expect(svc.invite(who(), { email: 'OWNER@x.com', role: 'admin' }, ctx)).rejects.toThrow('already an owner');
      repo.findLiveByEmail.mockResolvedValue(member({ status: 'invited' }));
      await expect(svc.invite(who(), { email: 'm@x.com', role: 'admin' }, ctx)).rejects.toThrow('already pending');
      repo.findLiveByEmail.mockResolvedValue(member({ status: 'suspended' }));
      await expect(svc.invite(who(), { email: 'm@x.com', role: 'admin' }, ctx)).rejects.toThrow('already belongs');
      expect(repo.invite).not.toHaveBeenCalled();
    });

    it('maps a race-condition duplicate to 409', async () => {
      repo.invite.mockRejectedValue(new AdminDbError('DUPLICATE', 'dup'));
      await expect(svc.invite(who(), { email: 'a@b.com', role: 'admin' }, ctx)).rejects.toThrow(ConflictException);
    });

    it('resend rotates the token for pending invites only', async () => {
      repo.getById.mockResolvedValue(member({ status: 'invited' }));
      await svc.resendInvite(who(), 'm1', ctx);
      expect(repo.change.mock.calls[0][0]).toMatchObject({ action: 'admin.invite_resent', ownerCount: 1 });
      expect(repo.change.mock.calls[0][0].tokenHash).toHaveLength(64);
      expect(email.sendAdminInvitation).toHaveBeenCalled();
      repo.getById.mockResolvedValue(member());
      await expect(svc.resendInvite(who(), 'm1', ctx)).rejects.toThrow(BadRequestException);
    });
  });

  describe('accepting', () => {
    it('preview: valid, used/unknown, expired', async () => {
      repo.findByTokenHash.mockResolvedValue(member({ status: 'invited', invite_expires_at: future(), role: 'analyst' }));
      await expect(svc.previewInvite('tok')).resolves.toMatchObject({ email: 'm@x.com', roleLabel: 'Analyst' });
      expect(repo.findByTokenHash).toHaveBeenCalledWith(sha('tok'));
      repo.findByTokenHash.mockResolvedValue(null);
      await expect(svc.previewInvite('tok')).rejects.toThrow(NotFoundException);
      repo.findByTokenHash.mockResolvedValue(member({ status: 'active' }));
      await expect(svc.previewInvite('tok')).rejects.toThrow(NotFoundException);
      repo.findByTokenHash.mockResolvedValue(member({ status: 'invited', invite_expires_at: past() }));
      await expect(svc.previewInvite('tok')).rejects.toThrow(GoneException);
      repo.findByTokenHash.mockResolvedValue(member({ status: 'invited', invite_expires_at: null }));
      await expect(svc.previewInvite('tok')).rejects.toThrow(GoneException);
    });

    it('accept binds the signed-in account by token hash', async () => {
      await expect(svc.acceptInvite({ sub: 'u9', email: 'm@x.com' }, 'tok', ctx)).resolves.toEqual({ id: 'm1', role: 'finance', roleLabel: 'Finance Admin' });
      expect(repo.accept).toHaveBeenCalledWith({ tokenHash: sha('tok'), userId: 'u9', email: 'm@x.com', fullName: 'Auth Name', ip: '1.1.1.1', requestId: 'r1' });
      repo.getAuthUser.mockResolvedValue(null);
      await svc.acceptInvite({ sub: 'u9', email: 'm@x.com' }, 'tok', ctx);
      expect(repo.accept.mock.calls[1][0].fullName).toBeNull();
    });

    it('accept requires an email and maps database errors', async () => {
      await expect(svc.acceptInvite({ sub: 'u9' }, 'tok', ctx)).rejects.toThrow(BadRequestException);
      const cases: [string, unknown][] = [
        ['INVITE_EXPIRED', GoneException], ['INVITE_EMAIL_MISMATCH', ForbiddenException], ['ALREADY_ADMIN', ConflictException],
        ['INVITE_INVALID', NotFoundException], ['ADMIN_NOT_FOUND', NotFoundException],
      ];
      for (const [code, type] of cases) {
        repo.accept.mockRejectedValueOnce(new AdminDbError(code, code));
        await expect(svc.acceptInvite({ sub: 'u9', email: 'm@x.com' }, 'tok', ctx)).rejects.toBeInstanceOf(type as never);
      }
      repo.accept.mockRejectedValueOnce(new Error('network'));
      await expect(svc.acceptInvite({ sub: 'u9', email: 'm@x.com' }, 'tok', ctx)).rejects.toThrow('network');
    });
  });

  describe('changes', () => {
    it('updateRole cleans extras and audits through the RPC', async () => {
      await svc.updateRole(who(), 'm1', { role: 'finance', extraPermissions: ['refunds.manage', 'refunds.manage', 'revenue.view'] }, ctx);
      expect(repo.change.mock.calls[0][0]).toMatchObject({ action: 'admin.role_changed', role: 'finance', extra: ['refunds.manage'] });
      await svc.updateRole(who(), 'm1', { role: 'admin' }, ctx);
      expect(repo.change.mock.calls[1][0].extra).toEqual([]);
    });

    it('updateRole refuses revoked admins, self-edits, owners and non-super-admins', async () => {
      repo.getById.mockResolvedValue(member({ status: 'revoked' }));
      await expect(svc.updateRole(who(), 'm1', { role: 'admin' }, ctx)).rejects.toThrow('removed');
      repo.getById.mockResolvedValue(member({ user_id: 'me' }));
      await expect(svc.updateRole(who(), 'm1', { role: 'admin' }, ctx)).rejects.toThrow("can't change your own");
      repo.getById.mockResolvedValue(member({ email: 'Owner@x.com' }));
      await expect(svc.updateRole(who(), 'm1', { role: 'admin' }, ctx)).rejects.toThrow('ADMIN_EMAILS');
      repo.getById.mockResolvedValue(member());
      await expect(svc.updateRole(who('admin'), 'm1', { role: 'super_admin' }, ctx)).rejects.toThrow(ForbiddenException);
    });

    it('protects the last super admin (database check surfaced as 409)', async () => {
      repo.change.mockRejectedValue(new AdminDbError('LAST_SUPER_ADMIN', 'x'));
      await expect(svc.updateRole(who(), 'm1', { role: 'admin' }, ctx)).rejects.toThrow('last Super Admin');
    });

    it('suspend / reactivate follow the status rules', async () => {
      await svc.suspend(who(), 'm1', ctx);
      expect(repo.change.mock.calls[0][0]).toMatchObject({ action: 'admin.suspended', status: 'suspended', revokeSessions: true });
      repo.getById.mockResolvedValue(member({ status: 'suspended' }));
      await expect(svc.suspend(who(), 'm1', ctx)).rejects.toThrow(BadRequestException);
      await svc.reactivate(who(), 'm1', ctx);
      expect(repo.change.mock.calls[1][0]).toMatchObject({ action: 'admin.reactivated', status: 'active' });
      repo.getById.mockResolvedValue(member());
      await expect(svc.reactivate(who(), 'm1', ctx)).rejects.toThrow(BadRequestException);
    });

    it('revoke cancels invitations or removes admins', async () => {
      repo.getById.mockResolvedValue(member({ status: 'invited' }));
      await svc.revoke(who(), 'm1', ctx);
      expect(repo.change.mock.calls[0][0]).toMatchObject({ action: 'admin.invite_cancelled', status: 'revoked', clearInvite: true });
      repo.getById.mockResolvedValue(member());
      await svc.revoke(who(), 'm1', ctx);
      expect(repo.change.mock.calls[1][0].action).toBe('admin.revoked');
      repo.getById.mockResolvedValue(member({ status: 'revoked' }));
      await expect(svc.revoke(who(), 'm1', ctx)).rejects.toThrow('already revoked');
    });

    it('forceLogout revokes admin tokens and ends auth sessions', async () => {
      await expect(svc.forceLogout(who(), 'm1', ctx)).resolves.toMatchObject({ sessionsEnded: 2 });
      expect(repo.change.mock.calls[0][0]).toMatchObject({ action: 'admin.force_logout', revokeSessions: true });
      expect(repo.revokeSessions).toHaveBeenCalledWith('u1');
      repo.getById.mockResolvedValue(member({ user_id: null, status: 'invited' }));
      await expect(svc.forceLogout(who(), 'm1', ctx)).rejects.toThrow('not signed in');
      repo.getById.mockResolvedValue(member({ status: 'invited' }));
      await expect(svc.forceLogout(who(), 'm1', ctx)).rejects.toThrow('not signed in');
    });
  });

  describe('security settings', () => {
    it('requires the actor to be on a 2FA session before enabling', async () => {
      await expect(svc.setRequire2fa(who('super_admin', { aal: 'aal1' }), true, ctx)).rejects.toThrow(ForbiddenException);
      await expect(svc.setRequire2fa(who(), true, ctx)).resolves.toEqual({ require2fa: true });
      expect(access.invalidateSettings).toHaveBeenCalled();
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'security.require_2fa_changed', previous: { require2fa: false }, next: { require2fa: true } }));
    });

    it('can always be turned off', async () => {
      await expect(svc.setRequire2fa(who('super_admin', { aal: null }), false, ctx)).resolves.toEqual({ require2fa: false });
    });
  });
});
