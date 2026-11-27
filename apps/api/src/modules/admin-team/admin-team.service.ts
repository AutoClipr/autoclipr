import {
  BadRequestException, ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { EmailService } from '@autoclipr/emails';
import {
  GRANTABLE_PERMISSIONS, permissionsFor, ROLE_PERMISSIONS, type AdminAccess, type AdminRole,
} from '../../common/admin/permissions';
import type { AuthUser } from '../../common/guards/jwt-auth.guard';
import { AdminAccessService } from './admin-access.service';
import { AdminDbError, AdminTeamRepository, type Actor, type AdminMember, type AdminStatus } from './admin-team.repository';

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

export const ROLE_LABELS: Record<AdminRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  support: 'Support Admin',
  analyst: 'Analyst',
  finance: 'Finance Admin',
};

export interface RequestContext {
  ip: string | null;
  requestId: string | null;
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

@Injectable()
export class AdminTeamService {
  constructor(
    private readonly repo: AdminTeamRepository,
    private readonly access: AdminAccessService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  async me(admin: AdminAccess) {
    const auth = await this.repo.getAuthUser(admin.userId);
    return {
      email: admin.email,
      role: admin.role,
      roleLabel: ROLE_LABELS[admin.role],
      permissions: admin.permissions,
      isOwner: admin.isOwner,
      memberId: admin.memberId,
      aal: admin.aal,
      mfaEnabled: auth?.mfaEnabled ?? false,
      require2fa: await this.access.require2fa(),
    };
  }

  async overview() {
    const members = (await this.repo.list()).filter((m) => m.status !== 'revoked');
    const enriched = await Promise.all(members.map((m) => this.enrich(m)));
    const owners = this.access.owners().map((email) => ({
      id: null as string | null,
      email,
      full_name: null as string | null,
      role: 'super_admin' as AdminRole,
      roleLabel: ROLE_LABELS.super_admin,
      status: 'active' as AdminStatus,
      isOwner: true,
      expired: false,
      lastLoginAt: null as string | null,
      createdAt: null as string | null,
      mfaEnabled: null as boolean | null,
      avatarUrl: null as string | null,
    }));
    const now = Date.now();
    return {
      counts: {
        total: owners.length + members.length,
        active: owners.length + members.filter((m) => m.status === 'active').length,
        pending: members.filter((m) => m.status === 'invited' && !this.isExpired(m, now)).length,
        suspended: members.filter((m) => m.status === 'suspended').length,
      },
      members: [...owners, ...enriched],
      roles: (Object.keys(ROLE_LABELS) as AdminRole[]).map((r) => ({ id: r, label: ROLE_LABELS[r], permissions: ROLE_PERMISSIONS[r] })),
      grantable: GRANTABLE_PERMISSIONS,
      require2fa: await this.access.require2fa(),
    };
  }

  async detail(id: string) {
    const member = await this.mustGet(id);
    const [view, sessions, activity] = await Promise.all([
      this.enrich(member),
      member.user_id ? this.repo.listSessions(member.user_id) : Promise.resolve([]),
      this.repo.auditLog({ memberId: member.id, userId: member.user_id, limit: 50 }),
    ]);
    return {
      ...view,
      extraPermissions: member.extra_permissions,
      permissions: permissionsFor(member.role, member.extra_permissions),
      invitedByEmail: member.invited_by_email,
      acceptedAt: member.accepted_at,
      lastActiveAt: member.last_active_at,
      inviteExpiresAt: member.invite_expires_at,
      sessionsRevokedAt: member.sessions_revoked_at,
      sessions,
      activity,
    };
  }

  auditLog(limit = 100) {
    return this.repo.auditLog({ limit: Math.min(Math.max(limit, 1), 500) });
  }

  // ── Invitations ──────────────────────────────────────────────────────

  async invite(admin: AdminAccess, input: { email: string; fullName?: string; role: AdminRole; extraPermissions?: string[] }, ctx: RequestContext) {
    const email = input.email.trim().toLowerCase();
    this.assertCanAssign(admin, input.role, input.extraPermissions ?? []);

    if (this.access.owners().includes(email)) throw new ConflictException('This person is already an owner.');
    const existing = await this.repo.findLiveByEmail(email);
    if (existing) {
      throw new ConflictException(
        existing.status === 'invited' ? 'An invitation is already pending for this email. Resend it instead.' : 'This email already belongs to an administrator.',
      );
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const member = await this.run(() =>
      this.repo.invite({
        email,
        fullName: input.fullName?.trim() || null,
        role: input.role,
        extra: this.cleanExtras(input.role, input.extraPermissions ?? []),
        tokenHash: hashToken(token),
        expiresAt,
        actor: this.actor(admin, ctx),
      }),
    );
    await this.sendInvite(member, admin, token, expiresAt);
    return member;
  }

  async resendInvite(admin: AdminAccess, id: string, ctx: RequestContext) {
    const member = await this.mustGet(id);
    if (member.status !== 'invited') throw new BadRequestException('Only pending invitations can be resent.');
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const updated = await this.run(() =>
      this.repo.change({
        id, action: 'admin.invite_resent', actor: this.actor(admin, ctx), ownerCount: this.access.owners().length,
        tokenHash: hashToken(token), expiresAt,
      }),
    );
    await this.sendInvite(updated, admin, token, expiresAt);
    return updated;
  }

  async previewInvite(token: string) {
    const member = await this.repo.findByTokenHash(hashToken(token));
    if (!member || member.status !== 'invited') throw new NotFoundException('This invitation is invalid or has already been used.');
    if (this.isExpired(member, Date.now())) throw new GoneException('This invitation has expired. Ask for a new one.');
    return {
      email: member.email,
      role: member.role,
      roleLabel: ROLE_LABELS[member.role],
      invitedByEmail: member.invited_by_email,
      expiresAt: member.invite_expires_at,
    };
  }

  async acceptInvite(user: AuthUser, token: string, ctx: RequestContext) {
    if (!user.email) throw new BadRequestException('Your account has no email address.');
    const auth = await this.repo.getAuthUser(user.sub);
    const member = await this.run(() =>
      this.repo.accept({
        tokenHash: hashToken(token), userId: user.sub, email: user.email!, fullName: auth?.fullName ?? null,
        ip: ctx.ip, requestId: ctx.requestId,
      }),
    );
    return { id: member.id, role: member.role, roleLabel: ROLE_LABELS[member.role] };
  }

  // ── Member changes ───────────────────────────────────────────────────

  async updateRole(admin: AdminAccess, id: string, input: { role: AdminRole; extraPermissions?: string[] }, ctx: RequestContext) {
    const member = await this.mustGetEditable(admin, id);
    this.assertCanAssign(admin, input.role, input.extraPermissions ?? []);
    if (member.status === 'revoked') throw new BadRequestException('This admin has been removed.');
    return this.run(() =>
      this.repo.change({
        id, action: 'admin.role_changed', actor: this.actor(admin, ctx), ownerCount: this.access.owners().length,
        role: input.role, extra: this.cleanExtras(input.role, input.extraPermissions ?? []),
      }),
    );
  }

  async suspend(admin: AdminAccess, id: string, ctx: RequestContext) {
    const member = await this.mustGetEditable(admin, id);
    if (member.status !== 'active') throw new BadRequestException('Only active admins can be suspended.');
    return this.run(() =>
      this.repo.change({ id, action: 'admin.suspended', actor: this.actor(admin, ctx), ownerCount: this.access.owners().length, status: 'suspended', revokeSessions: true }),
    );
  }

  async reactivate(admin: AdminAccess, id: string, ctx: RequestContext) {
    const member = await this.mustGetEditable(admin, id);
    if (member.status !== 'suspended') throw new BadRequestException('Only suspended admins can be reactivated.');
    return this.run(() =>
      this.repo.change({ id, action: 'admin.reactivated', actor: this.actor(admin, ctx), ownerCount: this.access.owners().length, status: 'active' }),
    );
  }

  async revoke(admin: AdminAccess, id: string, ctx: RequestContext) {
    const member = await this.mustGetEditable(admin, id);
    if (member.status === 'revoked') throw new BadRequestException('Access is already revoked.');
    return this.run(() =>
      this.repo.change({
        id, action: member.status === 'invited' ? 'admin.invite_cancelled' : 'admin.revoked',
        actor: this.actor(admin, ctx), ownerCount: this.access.owners().length,
        status: 'revoked', revokeSessions: true, clearInvite: true,
      }),
    );
  }

  async forceLogout(admin: AdminAccess, id: string, ctx: RequestContext) {
    const member = await this.mustGetEditable(admin, id);
    if (!member.user_id || member.status === 'invited') throw new BadRequestException('This admin has not signed in yet.');
    const updated = await this.run(() =>
      this.repo.change({ id, action: 'admin.force_logout', actor: this.actor(admin, ctx), ownerCount: this.access.owners().length, revokeSessions: true }),
    );
    const sessionsEnded = await this.repo.revokeSessions(member.user_id);
    return { ...updated, sessionsEnded };
  }

  // ── Security settings ────────────────────────────────────────────────

  async setRequire2fa(admin: AdminAccess, value: boolean, ctx: RequestContext) {
    if (value && admin.aal !== 'aal2') {
      throw new ForbiddenException('Set up and verify two-factor authentication on your own account first.');
    }
    const previous = await this.access.require2fa();
    await this.repo.setRequire2fa(value, admin.userId);
    this.access.invalidateSettings();
    await this.repo.audit({
      actor_id: admin.userId, actor_email: admin.email, target_id: null, target_email: null,
      action: 'security.require_2fa_changed', previous: { require2fa: previous }, next: { require2fa: value },
      ip: ctx.ip, request_id: ctx.requestId,
    });
    return { require2fa: value };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** Only Super Admins manage the team, and nobody can grant what they don't hold. */
  private assertCanAssign(admin: AdminAccess, role: AdminRole, extras: string[]) {
    if (admin.role !== 'super_admin') throw new ForbiddenException('Only Super Admins can manage administrators.');
    const bad = extras.filter((p) => !GRANTABLE_PERMISSIONS.includes(p as never) || !admin.permissions.includes(p as never));
    if (bad.length) throw new ForbiddenException(`You can't grant: ${bad.join(', ')}`);
    void role;
  }

  /** Store only extras the role doesn't already include. */
  private cleanExtras(role: AdminRole, extras: string[]): string[] {
    return [...new Set(extras)].filter((p) => !ROLE_PERMISSIONS[role].includes(p as never));
  }

  private async mustGet(id: string): Promise<AdminMember> {
    const member = await this.repo.getById(id);
    if (!member) throw new NotFoundException('Administrator not found.');
    return member;
  }

  private async mustGetEditable(admin: AdminAccess, id: string): Promise<AdminMember> {
    const member = await this.mustGet(id);
    if (member.user_id && member.user_id === admin.userId) throw new ForbiddenException("You can't change your own access.");
    if (this.access.owners().includes(member.email.toLowerCase())) throw new ForbiddenException('Owner accounts are managed through ADMIN_EMAILS.');
    return member;
  }

  private isExpired(m: AdminMember, now: number) {
    return !m.invite_expires_at || new Date(m.invite_expires_at).getTime() < now;
  }

  private async enrich(m: AdminMember) {
    const auth = m.user_id ? await this.repo.getAuthUser(m.user_id) : null;
    return {
      id: m.id as string | null,
      email: m.email,
      full_name: m.full_name ?? auth?.fullName ?? null,
      role: m.role,
      roleLabel: ROLE_LABELS[m.role],
      status: m.status,
      isOwner: false,
      expired: m.status === 'invited' && this.isExpired(m, Date.now()),
      lastLoginAt: auth?.lastSignInAt ?? null,
      createdAt: m.accepted_at ?? m.created_at,
      mfaEnabled: m.user_id ? (auth?.mfaEnabled ?? false) : null,
      avatarUrl: auth?.avatarUrl ?? null,
    };
  }

  private actor(admin: AdminAccess, ctx: RequestContext): Actor {
    return { id: admin.userId, email: admin.email, ip: ctx.ip, requestId: ctx.requestId };
  }

  private async sendInvite(member: AdminMember, admin: AdminAccess, token: string, expiresAt: string) {
    const webUrl = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    await this.email.sendAdminInvitation(member.email, {
      inviterEmail: admin.email,
      roleLabel: ROLE_LABELS[member.role],
      acceptUrl: `${webUrl}/admin-invite?token=${encodeURIComponent(token)}`,
      expiresAt,
    });
  }

  /** Map database rule violations to HTTP errors. */
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof AdminDbError)) throw e;
      switch (e.code) {
        case 'ADMIN_NOT_FOUND': throw new NotFoundException('Administrator not found.');
        case 'LAST_SUPER_ADMIN': throw new ConflictException('You can’t remove the last Super Admin.');
        case 'INVITE_EXPIRED': throw new GoneException('This invitation has expired. Ask for a new one.');
        case 'INVITE_EMAIL_MISMATCH': throw new ForbiddenException('Sign in with the email address this invitation was sent to.');
        case 'ALREADY_ADMIN': throw new ConflictException('Your account is already an administrator.');
        case 'DUPLICATE': throw new ConflictException('This email already has a pending invitation or admin account.');
        default: throw new NotFoundException('This invitation is invalid or has already been used.');
      }
    }
  }
}
