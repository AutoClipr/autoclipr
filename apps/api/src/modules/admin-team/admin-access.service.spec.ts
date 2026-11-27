import { AdminAccessService } from './admin-access.service';

describe('AdminAccessService', () => {
  const prev = process.env.ADMIN_EMAILS;
  let repo: { findLiveByUser: jest.Mock; touchLastActive: jest.Mock; getRequire2fa: jest.Mock };
  let svc: AdminAccessService;

  beforeEach(() => {
    process.env.ADMIN_EMAILS = 'owner@x.com';
    repo = { findLiveByUser: jest.fn(), touchLastActive: jest.fn().mockResolvedValue(undefined), getRequire2fa: jest.fn().mockResolvedValue(true) };
    svc = new AdminAccessService(repo as never);
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prev;
  });

  const member = (over: Record<string, unknown> = {}) => ({
    id: 'm1', role: 'support', status: 'active', extra_permissions: [], sessions_revoked_at: null, last_active_at: new Date().toISOString(), ...over,
  });

  it('returns null without a user or email', async () => {
    await expect(svc.resolve(undefined)).resolves.toBeNull();
    await expect(svc.resolve({ sub: 'u' })).resolves.toBeNull();
  });

  it('treats ADMIN_EMAILS as protected super-admin owners', async () => {
    const a = await svc.resolve({ sub: 'u', email: 'OWNER@x.com', aal: 'aal2' });
    expect(a).toMatchObject({ role: 'super_admin', isOwner: true, memberId: null, aal: 'aal2' });
    expect(a!.permissions).toContain('team.manage');
    expect(repo.findLiveByUser).not.toHaveBeenCalled();
  });

  it('resolves an active member from the database', async () => {
    repo.findLiveByUser.mockResolvedValue(member({ role: 'finance', extra_permissions: ['refunds.manage'] }));
    const a = await svc.resolve({ sub: 'u', email: 'f@x.com' });
    expect(a).toMatchObject({ role: 'finance', isOwner: false, memberId: 'm1', aal: null });
    expect(a!.permissions).toContain('refunds.manage');
    expect(repo.touchLastActive).not.toHaveBeenCalled();
  });

  it('rejects missing, invited or suspended members', async () => {
    repo.findLiveByUser.mockResolvedValue(null);
    await expect(svc.resolve({ sub: 'u', email: 'x@x.com' })).resolves.toBeNull();
    repo.findLiveByUser.mockResolvedValue(member({ status: 'suspended' }));
    await expect(svc.resolve({ sub: 'u', email: 'x@x.com' })).resolves.toBeNull();
  });

  it('honours force-logout: tokens issued before revocation are rejected', async () => {
    const revokedAt = Date.now();
    repo.findLiveByUser.mockResolvedValue(member({ sessions_revoked_at: new Date(revokedAt).toISOString() }));
    await expect(svc.resolve({ sub: 'u', email: 'x@x.com', iat: Math.floor(revokedAt / 1000) - 10 })).resolves.toBeNull();
    await expect(svc.resolve({ sub: 'u', email: 'x@x.com' })).resolves.toBeNull();
    await expect(svc.resolve({ sub: 'u', email: 'x@x.com', iat: Math.floor(revokedAt / 1000) + 10 })).resolves.not.toBeNull();
  });

  it('records last activity at most every few minutes and tolerates failures', async () => {
    repo.touchLastActive.mockRejectedValue(new Error('db'));
    repo.findLiveByUser.mockResolvedValue(member({ last_active_at: null }));
    await svc.resolve({ sub: 'u', email: 'x@x.com' });
    repo.findLiveByUser.mockResolvedValue(member({ last_active_at: '2020-01-01T00:00:00Z' }));
    await svc.resolve({ sub: 'u', email: 'x@x.com' });
    await new Promise((r) => setImmediate(r));
    expect(repo.touchLastActive).toHaveBeenCalledTimes(2);
  });

  it('caches the 2FA setting until invalidated', async () => {
    await expect(svc.require2fa()).resolves.toBe(true);
    await svc.require2fa();
    expect(repo.getRequire2fa).toHaveBeenCalledTimes(1);
    svc.invalidateSettings();
    repo.getRequire2fa.mockResolvedValue(false);
    await expect(svc.require2fa()).resolves.toBe(false);
  });

  it('lists owners', () => {
    expect(svc.owners()).toEqual(['owner@x.com']);
  });
});
