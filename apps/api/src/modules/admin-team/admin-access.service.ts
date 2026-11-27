import { Injectable, Logger } from '@nestjs/common';
import { ownerEmails, permissionsFor, type AdminAccess } from '../../common/admin/permissions';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { AdminTeamRepository } from './admin-team.repository';

const TOUCH_EVERY_MS = 5 * 60_000;
const SETTINGS_TTL_MS = 30_000;

/** Resolves who is an admin and what they may do — always from the server's own records. */
@Injectable()
export class AdminAccessService {
  private readonly logger = new Logger(AdminAccessService.name);
  private require2faCache: { value: boolean; at: number } | null = null;

  constructor(private readonly repo: AdminTeamRepository) {}

  owners(): string[] {
    return ownerEmails();
  }

  async resolve(user: AuthUser | undefined): Promise<AdminAccess | null> {
    if (!user?.sub || !user.email) return null;
    const email = user.email.toLowerCase();
    const aal = user.aal ?? null;

    if (this.owners().includes(email)) {
      return { userId: user.sub, email, role: 'super_admin', permissions: permissionsFor('super_admin'), isOwner: true, memberId: null, aal };
    }

    const member = await this.repo.findLiveByUser(user.sub);
    if (!member || member.status !== 'active') return null;

    // Force-logout: tokens issued before the revocation no longer grant admin access.
    if (member.sessions_revoked_at && (user.iat ?? 0) * 1000 <= new Date(member.sessions_revoked_at).getTime()) {
      return null;
    }

    if (!member.last_active_at || Date.now() - new Date(member.last_active_at).getTime() > TOUCH_EVERY_MS) {
      this.repo.touchLastActive(member.id).catch((e: unknown) => this.logger.warn(`last_active update failed: ${String(e)}`));
    }

    return {
      userId: user.sub,
      email,
      role: member.role,
      permissions: permissionsFor(member.role, member.extra_permissions),
      isOwner: false,
      memberId: member.id,
      aal,
    };
  }

  async require2fa(): Promise<boolean> {
    if (this.require2faCache && Date.now() - this.require2faCache.at < SETTINGS_TTL_MS) return this.require2faCache.value;
    const value = await this.repo.getRequire2fa();
    this.require2faCache = { value, at: Date.now() };
    return value;
  }

  invalidateSettings(): void {
    this.require2faCache = null;
  }
}
