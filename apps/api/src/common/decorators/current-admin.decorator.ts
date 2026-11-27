import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AdminAccess } from '../admin/permissions';

/** The admin resolved by AdminGuard for this request. */
export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AdminAccess => ctx.switchToHttp().getRequest<{ admin: AdminAccess }>().admin,
);
