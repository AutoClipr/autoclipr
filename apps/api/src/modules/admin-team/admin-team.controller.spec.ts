import { AdminInvitationsController, AdminMeController, AdminTeamController, requestContext } from './admin-team.controller';

const ok = (data: unknown) => ({ success: true, data, meta: undefined });

describe('admin team controllers', () => {
  const admin = { userId: 'me' } as never;
  const req = { headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1', 'x-request-id': 'rid' }, ip: '127.0.0.1' } as never;
  let svc: Record<string, jest.Mock>;

  beforeEach(() => {
    svc = Object.fromEntries(
      ['me', 'overview', 'auditLog', 'setRequire2fa', 'invite', 'detail', 'updateRole', 'resendInvite', 'suspend', 'reactivate', 'revoke', 'forceLogout', 'previewInvite', 'acceptInvite']
        .map((k) => [k, jest.fn().mockResolvedValue({ k })]),
    );
  });

  it('requestContext prefers proxy headers and falls back sensibly', () => {
    expect(requestContext(req)).toEqual({ ip: '9.9.9.9', requestId: 'rid' });
    expect(requestContext({ headers: { 'x-forwarded-for': ['8.8.8.8'], 'x-request-id': ['a'] }, ip: 'x' } as never)).toEqual({ ip: '8.8.8.8', requestId: 'a' });
    const bare = requestContext({ headers: {}, ip: undefined } as never);
    expect(bare.ip).toBeNull();
    expect(bare.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestContext({ headers: {}, ip: '1.2.3.4' } as never).ip).toBe('1.2.3.4');
  });

  it('me', async () => {
    await expect(new AdminMeController(svc as never).me(admin)).resolves.toEqual(ok({ k: 'me' }));
  });

  it('team routes delegate with the request context', async () => {
    const c = new AdminTeamController(svc as never);
    const rc = { ip: '9.9.9.9', requestId: 'rid' };
    await expect(c.list()).resolves.toEqual(ok({ k: 'overview' }));
    await c.audit(20);
    expect(svc.auditLog).toHaveBeenCalledWith(20);
    await c.security(admin, { require2fa: true }, req);
    expect(svc.setRequire2fa).toHaveBeenCalledWith(admin, true, rc);
    await c.invite(admin, { email: 'a@b.com', role: 'admin' }, req);
    expect(svc.invite).toHaveBeenCalledWith(admin, { email: 'a@b.com', role: 'admin' }, rc);
    await c.detail('id');
    expect(svc.detail).toHaveBeenCalledWith('id');
    await c.updateRole(admin, 'id', { role: 'support' }, req);
    expect(svc.updateRole).toHaveBeenCalledWith(admin, 'id', { role: 'support' }, rc);
    for (const m of ['resend', 'suspend', 'reactivate', 'revoke', 'forceLogout'] as const) {
      await expect(c[m](admin, 'id', req)).resolves.toBeDefined();
    }
    expect(svc.resendInvite).toHaveBeenCalledWith(admin, 'id', rc);
    expect(svc.forceLogout).toHaveBeenCalledWith(admin, 'id', rc);
  });

  it('invitation routes', async () => {
    const c = new AdminInvitationsController(svc as never);
    await expect(c.preview({ token: 't' })).resolves.toEqual(ok({ k: 'previewInvite' }));
    await c.accept({ sub: 'u', email: 'e' }, { token: 't' }, req);
    expect(svc.acceptInvite).toHaveBeenCalledWith({ sub: 'u', email: 'e' }, 't', { ip: '9.9.9.9', requestId: 'rid' });
  });
});
