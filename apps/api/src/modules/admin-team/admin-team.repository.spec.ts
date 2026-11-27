import { createQueryBuilderMock, type QueryBuilderMock } from '../../test-utils/supabase-query-builder.mock';
import { AdminDbError, AdminTeamRepository } from './admin-team.repository';

describe('AdminTeamRepository', () => {
  let builder: QueryBuilderMock;
  let client: { from: jest.Mock; rpc: jest.Mock; auth: { admin: { getUserById: jest.Mock } } };
  let repo: AdminTeamRepository;
  const actor = { id: 'u1', email: 'a@x.com', ip: '1.1.1.1', requestId: 'r1' };

  function setup(result: Parameters<typeof createQueryBuilderMock>[0], rpc: unknown = { data: null, error: null }) {
    builder = createQueryBuilderMock(result);
    client = { from: jest.fn(() => builder), rpc: jest.fn().mockResolvedValue(rpc), auth: { admin: { getUserById: jest.fn() } } };
    repo = new AdminTeamRepository({ getClient: () => client } as never);
  }

  it('list / getById / lookups return rows or null', async () => {
    setup({ data: [{ id: '1' }], error: null });
    await expect(repo.list()).resolves.toEqual([{ id: '1' }]);
    setup({ data: null, error: null });
    await expect(repo.list()).resolves.toEqual([]);
    await expect(repo.getById('1')).resolves.toBeNull();
    await expect(repo.findLiveByUser('u')).resolves.toBeNull();
    await expect(repo.findByTokenHash('h')).resolves.toBeNull();
    await expect(repo.findLiveByEmail('A@X.com')).resolves.toBeNull();
    expect(builder.eq).toHaveBeenCalledWith('email', 'a@x.com');
    expect(builder.neq).toHaveBeenCalledWith('status', 'revoked');
    setup({ data: { id: '2' }, error: null });
    await expect(repo.getById('2')).resolves.toEqual({ id: '2' });
  });

  it('never selects the invite token hash', async () => {
    setup({ data: [], error: null });
    await repo.list();
    expect(builder.select.mock.calls[0][0]).not.toContain('invite_token_hash');
  });

  it('maps database rule errors to AdminDbError codes', async () => {
    for (const code of ['LAST_SUPER_ADMIN', 'INVITE_EXPIRED', 'INVITE_EMAIL_MISMATCH', 'ALREADY_ADMIN', 'INVITE_INVALID', 'ADMIN_NOT_FOUND']) {
      setup({ data: null, error: null }, { data: null, error: { message: `P0001: ${code}` } });
      await expect(repo.change({ id: 'm', action: 'x', actor, ownerCount: 1 })).rejects.toMatchObject({ code });
    }
    setup({ data: null, error: null }, { data: null, error: { message: 'dup', code: '23505' } });
    await expect(repo.invite({ email: 'e', fullName: null, role: 'admin', extra: [], tokenHash: 'h', expiresAt: 't', actor })).rejects.toBeInstanceOf(AdminDbError);
    setup({ data: null, error: { message: 'boom' } });
    await expect(repo.list()).rejects.toThrow('boom');
  });

  it('invite / change / accept call the transactional RPCs', async () => {
    setup({ data: null, error: null }, { data: { id: 'm' }, error: null });
    await repo.invite({ email: 'e@x.com', fullName: 'E', role: 'admin', extra: ['x'], tokenHash: 'h', expiresAt: 't', actor });
    expect(client.rpc).toHaveBeenCalledWith('admin_member_invite', expect.objectContaining({ p_email: 'e@x.com', p_token_hash: 'h', p_actor_id: 'u1', p_request_id: 'r1' }));
    await repo.change({ id: 'm', action: 'admin.suspended', actor, ownerCount: 2, status: 'suspended', revokeSessions: true });
    expect(client.rpc).toHaveBeenLastCalledWith('admin_member_change', expect.objectContaining({
      p_id: 'm', p_status: 'suspended', p_revoke_sessions: true, p_role: null, p_extra: null, p_clear_invite: false, p_owner_count: 2,
    }));
    await repo.change({ id: 'm', action: 'a', actor, ownerCount: 0, role: 'admin', extra: [], tokenHash: 'h', expiresAt: 't', clearInvite: true });
    expect(client.rpc).toHaveBeenLastCalledWith('admin_member_change', expect.objectContaining({ p_role: 'admin', p_token_hash: 'h', p_clear_invite: true }));
    await expect(repo.accept({ tokenHash: 'h', userId: 'u', email: 'e', fullName: null, ip: null, requestId: null })).resolves.toEqual({ id: 'm' });
  });

  it('audit log: append and filtered reads', async () => {
    setup({ data: null, error: null });
    await repo.audit({ actor_id: 'u', actor_email: 'a', target_id: null, target_email: null, action: 'x', previous: null, next: null, ip: null, request_id: null });
    expect(builder.insert).toHaveBeenCalled();
    await expect(repo.auditLog()).resolves.toEqual([]);
    expect(builder.limit).toHaveBeenCalledWith(100);
    await repo.auditLog({ memberId: 'm', userId: 'u', limit: 5 });
    expect(builder.or).toHaveBeenCalledWith('target_id.eq.m,actor_id.eq.u');
    await repo.auditLog({ memberId: 'm' });
    expect(builder.eq).toHaveBeenCalledWith('target_id', 'm');
  });

  it('settings, activity and sessions', async () => {
    setup({ data: { require_2fa: true }, error: null }, { data: 3, error: null });
    await expect(repo.getRequire2fa()).resolves.toBe(true);
    await repo.setRequire2fa(false, 'u');
    expect(builder.upsert).toHaveBeenCalledWith(expect.objectContaining({ id: true, require_2fa: false, updated_by: 'u' }));
    await repo.touchLastActive('m');
    expect(builder.update).toHaveBeenCalled();
    await expect(repo.revokeSessions('u')).resolves.toBe(3);
    setup({ data: null, error: null }, { data: null, error: null });
    await expect(repo.getRequire2fa()).resolves.toBe(false);
    await expect(repo.listSessions('u')).resolves.toEqual([]);
    await expect(repo.revokeSessions('u')).resolves.toBe(0);
  });

  it('reads last login, 2FA and name from Supabase Auth', async () => {
    setup({ data: null, error: null });
    client.auth.admin.getUserById.mockResolvedValue({
      data: { user: { last_sign_in_at: 't', factors: [{ status: 'unverified' }, { status: 'verified' }], user_metadata: { name: 'N', avatar_url: 'a' } } },
      error: null,
    });
    await expect(repo.getAuthUser('u')).resolves.toEqual({ lastSignInAt: 't', mfaEnabled: true, fullName: 'N', avatarUrl: 'a' });
    client.auth.admin.getUserById.mockResolvedValue({ data: { user: { user_metadata: { full_name: 'F' } } }, error: null });
    await expect(repo.getAuthUser('u')).resolves.toEqual({ lastSignInAt: null, mfaEnabled: false, fullName: 'F', avatarUrl: null });
    client.auth.admin.getUserById.mockResolvedValue({ data: { user: {} }, error: null });
    await expect(repo.getAuthUser('u')).resolves.toEqual({ lastSignInAt: null, mfaEnabled: false, fullName: null, avatarUrl: null });
    client.auth.admin.getUserById.mockResolvedValue({ data: null, error: { message: 'x' } });
    await expect(repo.getAuthUser('u')).resolves.toBeNull();
  });
});
