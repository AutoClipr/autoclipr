import { Reflector } from '@nestjs/core';
import {
  ALLOW_WITHOUT_MFA_KEY, ANY_ADMIN_KEY, ANY_PERMISSION_KEY, AllowWithoutMfa, AnyAdmin, PERMISSIONS_KEY, RequireAnyPermission, RequirePermissions,
} from './require-permissions.decorator';

describe('permission decorators', () => {
  it('store metadata', () => {
    class T {
      @RequirePermissions('users.view', 'users.manage') a() {}
      @RequireAnyPermission('revenue.view') b() {}
      @AllowWithoutMfa() @AnyAdmin() c() {}
    }
    const r = new Reflector();
    expect(r.get(PERMISSIONS_KEY, T.prototype.a)).toEqual(['users.view', 'users.manage']);
    expect(r.get(ANY_PERMISSION_KEY, T.prototype.b)).toEqual(['revenue.view']);
    expect(r.get(ALLOW_WITHOUT_MFA_KEY, T.prototype.c)).toBe(true);
    expect(r.get(ANY_ADMIN_KEY, T.prototype.c)).toBe(true);
  });
});
