import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import type { AdminRole } from '../../common/admin/permissions';

export type AdminStatus = 'invited' | 'active' | 'suspended' | 'revoked';

export interface AdminMember {
  id: string;
  email: string;
  full_name: string | null;
  user_id: string | null;
  role: AdminRole;
  extra_permissions: string[];
  status: AdminStatus;
  invite_expires_at: string | null;
  invited_by: string | null;
  invited_by_email: string | null;
  accepted_at: string | null;
  sessions_revoked_at: string | null;
  last_active_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditEntry {
  id: number;
  actor_id: string | null;
  actor_email: string | null;
  target_id: string | null;
  target_email: string | null;
  action: string;
  previous: Record<string, unknown> | null;
  next: Record<string, unknown> | null;
  ip: string | null;
  request_id: string | null;
  created_at: string;
}

export interface AuthUserInfo {
  lastSignInAt: string | null;
  mfaEnabled: boolean;
  fullName: string | null;
  avatarUrl: string | null;
}

export interface SessionInfo {
  id: string;
  created_at: string | null;
  updated_at: string | null;
  aal: string | null;
  user_agent: string | null;
  ip: string | null;
}

export interface Actor {
  id: string;
  email: string;
  ip: string | null;
  requestId: string | null;
}

/** Columns safe to return (never the invite token hash). */
const COLUMNS =
  'id, email, full_name, user_id, role, extra_permissions, status, invite_expires_at, invited_by, invited_by_email, accepted_at, sessions_revoked_at, last_active_at, created_at, updated_at';

/** Postgres raises these from the RPCs; the service maps them to HTTP errors. */
export class AdminDbError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

function wrap(error: { message: string; code?: string } | null): void {
  if (!error) return;
  const known = ['ADMIN_NOT_FOUND', 'LAST_SUPER_ADMIN', 'INVITE_INVALID', 'INVITE_EXPIRED', 'INVITE_EMAIL_MISMATCH', 'ALREADY_ADMIN'];
  const hit = known.find((k) => error.message.includes(k));
  if (hit) throw new AdminDbError(hit, error.message);
  if (error.code === '23505') throw new AdminDbError('DUPLICATE', error.message);
  throw new Error(error.message);
}

@Injectable()
export class AdminTeamRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  async list(): Promise<AdminMember[]> {
    const { data, error } = await this.db.from('admin_members').select(COLUMNS).order('created_at', { ascending: false });
    wrap(error);
    return (data ?? []) as AdminMember[];
  }

  async getById(id: string): Promise<AdminMember | null> {
    const { data, error } = await this.db.from('admin_members').select(COLUMNS).eq('id', id).maybeSingle();
    wrap(error);
    return (data as AdminMember | null) ?? null;
  }

  async findLiveByUser(userId: string): Promise<AdminMember | null> {
    const { data, error } = await this.db
      .from('admin_members').select(COLUMNS).eq('user_id', userId).neq('status', 'revoked').maybeSingle();
    wrap(error);
    return (data as AdminMember | null) ?? null;
  }

  async findLiveByEmail(email: string): Promise<AdminMember | null> {
    const { data, error } = await this.db
      .from('admin_members').select(COLUMNS).eq('email', email.toLowerCase()).neq('status', 'revoked').maybeSingle();
    wrap(error);
    return (data as AdminMember | null) ?? null;
  }

  async findByTokenHash(hash: string): Promise<AdminMember | null> {
    const { data, error } = await this.db.from('admin_members').select(COLUMNS).eq('invite_token_hash', hash).maybeSingle();
    wrap(error);
    return (data as AdminMember | null) ?? null;
  }

  async invite(input: {
    email: string; fullName: string | null; role: AdminRole; extra: string[]; tokenHash: string; expiresAt: string; actor: Actor;
  }): Promise<AdminMember> {
    const { data, error } = await this.db.rpc('admin_member_invite', {
      p_email: input.email,
      p_full_name: input.fullName,
      p_role: input.role,
      p_extra: input.extra,
      p_token_hash: input.tokenHash,
      p_expires_at: input.expiresAt,
      p_actor_id: input.actor.id,
      p_actor_email: input.actor.email,
      p_ip: input.actor.ip,
      p_request_id: input.actor.requestId,
    });
    wrap(error);
    return data as AdminMember;
  }

  async change(input: {
    id: string; action: string; actor: Actor; ownerCount: number;
    role?: AdminRole; extra?: string[]; status?: AdminStatus;
    revokeSessions?: boolean; tokenHash?: string; expiresAt?: string; clearInvite?: boolean;
  }): Promise<AdminMember> {
    const { data, error } = await this.db.rpc('admin_member_change', {
      p_id: input.id,
      p_action: input.action,
      p_role: input.role ?? null,
      p_extra: input.extra ?? null,
      p_status: input.status ?? null,
      p_revoke_sessions: input.revokeSessions ?? false,
      p_token_hash: input.tokenHash ?? null,
      p_expires_at: input.expiresAt ?? null,
      p_clear_invite: input.clearInvite ?? false,
      p_owner_count: input.ownerCount,
      p_actor_id: input.actor.id,
      p_actor_email: input.actor.email,
      p_ip: input.actor.ip,
      p_request_id: input.actor.requestId,
    });
    wrap(error);
    return data as AdminMember;
  }

  async accept(input: { tokenHash: string; userId: string; email: string; fullName: string | null; ip: string | null; requestId: string | null }): Promise<AdminMember> {
    const { data, error } = await this.db.rpc('admin_member_accept', {
      p_token_hash: input.tokenHash,
      p_user_id: input.userId,
      p_email: input.email,
      p_full_name: input.fullName,
      p_ip: input.ip,
      p_request_id: input.requestId,
    });
    wrap(error);
    return data as AdminMember;
  }

  async audit(entry: Omit<AuditEntry, 'id' | 'created_at'>): Promise<void> {
    const { error } = await this.db.from('admin_audit_log').insert(entry);
    wrap(error);
  }

  /** Newest first. With memberId: actions on that admin, plus actions they took (userId). */
  async auditLog(opts: { memberId?: string; userId?: string | null; limit?: number } = {}): Promise<AuditEntry[]> {
    let q = this.db.from('admin_audit_log').select('*').order('created_at', { ascending: false }).limit(opts.limit ?? 100);
    if (opts.memberId) {
      q = opts.userId ? q.or(`target_id.eq.${opts.memberId},actor_id.eq.${opts.userId}`) : q.eq('target_id', opts.memberId);
    }
    const { data, error } = await q;
    wrap(error);
    return (data ?? []) as AuditEntry[];
  }

  async touchLastActive(id: string): Promise<void> {
    const { error } = await this.db.from('admin_members').update({ last_active_at: new Date().toISOString() }).eq('id', id);
    wrap(error);
  }

  async getRequire2fa(): Promise<boolean> {
    const { data, error } = await this.db.from('admin_settings').select('require_2fa').eq('id', true).maybeSingle();
    wrap(error);
    return !!(data as { require_2fa?: boolean } | null)?.require_2fa;
  }

  async setRequire2fa(value: boolean, actorId: string): Promise<void> {
    const { error } = await this.db
      .from('admin_settings')
      .upsert({ id: true, require_2fa: value, updated_by: actorId, updated_at: new Date().toISOString() });
    wrap(error);
  }

  async listSessions(userId: string): Promise<SessionInfo[]> {
    const { data, error } = await this.db.rpc('admin_list_user_sessions', { p_user_id: userId });
    wrap(error);
    return (data ?? []) as SessionInfo[];
  }

  async revokeSessions(userId: string): Promise<number> {
    const { data, error } = await this.db.rpc('admin_revoke_user_sessions', { p_user_id: userId });
    wrap(error);
    return Number(data ?? 0);
  }

  /** Last sign-in, 2FA factors and profile name from Supabase Auth. */
  async getAuthUser(userId: string): Promise<AuthUserInfo | null> {
    const { data, error } = await this.db.auth.admin.getUserById(userId);
    if (error || !data?.user) return null;
    const u = data.user as {
      last_sign_in_at?: string | null;
      factors?: { status?: string }[];
      user_metadata?: { full_name?: string; name?: string; avatar_url?: string };
    };
    return {
      lastSignInAt: u.last_sign_in_at ?? null,
      mfaEnabled: (u.factors ?? []).some((f) => f.status === 'verified'),
      fullName: u.user_metadata?.full_name ?? u.user_metadata?.name ?? null,
      avatarUrl: u.user_metadata?.avatar_url ?? null,
    };
  }
}
