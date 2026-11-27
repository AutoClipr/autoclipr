import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import type { ExecutionContext } from '@nestjs/common';
import { CurrentAdmin } from './current-admin.decorator';

describe('CurrentAdmin', () => {
  it('returns req.admin', () => {
    class T {
      handler(@CurrentAdmin() _a: unknown) {
        void _a;
      }
    }
    const meta = Reflect.getMetadata(ROUTE_ARGS_METADATA, T, 'handler');
    const factory = meta[Object.keys(meta)[0]].factory;
    const admin = { email: 'a@x.com' };
    const ctx = { switchToHttp: () => ({ getRequest: () => ({ admin }) }) } as unknown as ExecutionContext;
    expect(factory(undefined, ctx)).toBe(admin);
  });
});
