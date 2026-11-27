import {
  ADMIN_ROLES, GRANTABLE_PERMISSIONS, PERMISSIONS, ROLE_PERMISSIONS, isAdminRole, isPermission, ownerEmails, permissionsFor,
} from './permissions';

describe('admin permissions', () => {
  it('super admin has every permission', () => {
    expect(permissionsFor('super_admin')).toEqual([...PERMISSIONS]);
  });

  it('only super admin can manage the team or security', () => {
    for (const r of ADMIN_ROLES.filter((x) => x !== 'super_admin')) {
      expect(ROLE_PERMISSIONS[r]).not.toContain('team.manage');
      expect(ROLE_PERMISSIONS[r]).not.toContain('security.manage');
    }
  });

  it('finance gets refunds only as an explicit extra', () => {
    expect(permissionsFor('finance')).not.toContain('refunds.manage');
    expect(permissionsFor('finance', ['refunds.manage'])).toContain('refunds.manage');
  });

  it('ignores unknown and role-only extras', () => {
    const p = permissionsFor('support', ['bogus', 'team.manage', 'security.manage', 'settings.manage']);
    expect(p).toEqual(permissionsFor('support'));
    expect(GRANTABLE_PERMISSIONS).not.toContain('team.manage');
  });

  it('defaults extras to none', () => {
    expect(permissionsFor('analyst')).toEqual(PERMISSIONS.filter((p) => ROLE_PERMISSIONS.analyst.includes(p)));
  });

  it('type guards', () => {
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('root')).toBe(false);
    expect(isAdminRole(3)).toBe(false);
    expect(isPermission('users.view')).toBe(true);
    expect(isPermission('users.delete')).toBe(false);
    expect(isPermission(null)).toBe(false);
  });

  it('parses owner emails', () => {
    expect(ownerEmails(' A@x.com, ,b@y.com ')).toEqual(['a@x.com', 'b@y.com']);
    expect(ownerEmails('')).toEqual([]);
    const prev = process.env.ADMIN_EMAILS;
    delete process.env.ADMIN_EMAILS;
    expect(ownerEmails()).toEqual([]);
    process.env.ADMIN_EMAILS = 'o@x.com';
    expect(ownerEmails()).toEqual(['o@x.com']);
    if (prev === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prev;
  });
});
