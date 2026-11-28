import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { EmailService } from '@autoclipr/emails';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

const TOKEN_TTL_MS = 15 * 60_000;
/** Per-account cap: at most this many reset emails per window. */
const MAX_PER_WINDOW = 3;
const WINDOW = '15 minutes';

export const FORGOT_MESSAGE = 'If an account exists, password reset instructions will be sent.';
export const RESET_MESSAGE = 'Password reset successfully.';
export const INVALID_TOKEN = 'This reset link is invalid or has expired. Request a new one.';

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Forgot / reset password on top of Supabase Auth. Tokens are random, stored
 * hashed, expire in 15 minutes and work once. Responses never reveal whether
 * an email is registered, and raw tokens and passwords are never logged.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  private get db() {
    return this.supabase.getClient();
  }

  /** Always resolves with the same generic message. */
  async requestReset(email: string, ip: string | null): Promise<{ message: string }> {
    try {
      const { data: userId, error } = await this.db.rpc('password_reset_find_user', { p_email: email });
      if (error) throw new Error(error.message);
      if (!userId) return { message: FORGOT_MESSAGE };

      const token = crypto.randomBytes(32).toString('base64url');
      const { data: issued, error: issueErr } = await this.db.rpc('password_reset_issue', {
        p_user_id: userId,
        p_token_hash: hashToken(token),
        p_expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
        p_ip: ip,
        p_max_per_window: MAX_PER_WINDOW,
        p_window: WINDOW,
      });
      if (issueErr) throw new Error(issueErr.message);
      if (!issued) return { message: FORGOT_MESSAGE }; // rate-limited: stay silent

      await this.email.sendPasswordReset(email.trim(), this.resetUrl(token));
    } catch (e) {
      // Log the failure, never the email body, token or address details.
      this.logger.error(`Password reset request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { message: FORGOT_MESSAGE };
  }

  /** Lets the reset page show "expired" before the user types a password. */
  async checkToken(token: string): Promise<{ valid: boolean }> {
    const { data, error } = await this.db
      .from('password_reset_tokens')
      .select('expires_at, used_at')
      .eq('token_hash', hashToken(token))
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { expires_at: string; used_at: string | null } | null;
    return { valid: !!row && !row.used_at && new Date(row.expires_at).getTime() > Date.now() };
  }

  async resetPassword(token: string, password: string): Promise<{ message: string }> {
    const hash = hashToken(token);
    const { data: userId, error } = await this.db.rpc('password_reset_consume', { p_token_hash: hash });
    if (error) throw new Error(error.message);
    if (!userId) throw new BadRequestException(INVALID_TOKEN);

    const { error: updateErr } = await this.db.auth.admin.updateUserById(userId as string, { password });
    if (updateErr) {
      await this.db.rpc('password_reset_release', { p_token_hash: hash });
      throw new BadRequestException(updateErr.message || "Couldn't update your password. Try a different one.");
    }

    // Sign out everywhere: other devices must use the new password.
    const { error: revokeErr } = await this.db.rpc('admin_revoke_user_sessions', { p_user_id: userId });
    if (revokeErr) this.logger.warn(`Session revoke after reset failed: ${revokeErr.message}`);

    return { message: RESET_MESSAGE };
  }

  private resetUrl(token: string): string {
    const base = (this.config.get<string>('webAppUrl') ?? 'https://autoclipr.com').replace(/\/$/, '');
    // Reset links must be HTTPS outside local development.
    const safe = base.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base) ? base.replace('http://', 'https://') : base;
    return `${safe}/reset-password?token=${encodeURIComponent(token)}`;
  }
}
