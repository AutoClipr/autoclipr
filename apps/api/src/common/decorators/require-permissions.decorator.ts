import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../admin/permissions';

export const PERMISSIONS_KEY = 'admin:permissions';
export const ANY_PERMISSION_KEY = 'admin:any-permission';
export const ALLOW_WITHOUT_MFA_KEY = 'admin:allow-without-mfa';
export const ANY_ADMIN_KEY = 'admin:any-admin';

/** Caller must hold every listed permission. */
export const RequirePermissions = (...perms: Permission[]) => SetMetadata(PERMISSIONS_KEY, perms);
/** Caller must hold at least one of the listed permissions. */
export const RequireAnyPermission = (...perms: Permission[]) => SetMetadata(ANY_PERMISSION_KEY, perms);
/** Reachable before 2FA is set up (so an admin can see they must enrol). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA_KEY, true);
/** Any signed-in admin, whatever their role. */
export const AnyAdmin = () => SetMetadata(ANY_ADMIN_KEY, true);
