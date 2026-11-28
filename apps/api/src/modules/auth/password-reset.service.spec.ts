import * as crypto from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { createQueryBuilderMock } from '../../test-utils/supabase-query-builder.mock';
import { FORGOT_MESSAGE, INVALID_TOKEN, PasswordResetService, RESET_MESSAGE } from './password-reset.service';

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

describe('PasswordResetService', () => {
  let rpc: jest.Mock;
  let updateUserById: jest.Mock;
  let builderResult: { data: unknown; error: unknown };
  let email: { sendPasswordReset: jest.Mock };
  let config: { get: jest.Mock };
  let svc: PasswordResetService;

  beforeEach(() => {
    rpc = jest.fn();
    updateUserById = jest.fn().mockResolvedValue({ error: null });
    builderResult = { data: null, error: null };
    const client = {
      rpc,
      from: jest.fn(() => createQueryBuilderMock(builderResult as never)),
      auth: { admin: { updateUserById } },
    };
    email = { sendPasswordReset: jest.fn() };
    config = { get: jest.fn(() => 'https://app.x') };
    svc = new PasswordResetService({ getClient: () => client } as never, email as never, config as never);
  });

  const rpcs = (map: Record<string, { data: unknown; error: unknown }>) =>
    rpc.mockImplementation(async (name: string) => map[name] ?? { data: null, error: null });

  describe('requestReset', () => {
    it('issues a hashed 15-minute token and emails an HTTPS link', async () => {
      rpcs({ password_reset_find_user: { data: 'u1', error: null }, password_reset_issue: { data: true, error: null } });
      await expect(svc.requestReset(' A@B.com ', '1.1.1.1')).resolves.toEqual({ message: FORGOT_MESSAGE });
      const [to, url] = email.sendPasswordReset.mock.calls[0];
      expect(to).toBe('A@B.com');
      expect(url.startsWith('https://app.x/reset-password?token=')).toBe(true);
      const token = decodeURIComponent(url.split('token=')[1]);
      const issue = rpc.mock.calls.find((c) => c[0] === 'password_reset_issue')![1];
      expect(issue).toMatchObject({ p_user_id: 'u1', p_token_hash: sha(token), p_ip: '1.1.1.1', p_max_per_window: 3, p_window: '15 minutes' });
      expect(issue.p_token_hash).not.toContain(token);
      const ttl = new Date(issue.p_expires_at).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(14.9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    });

    it('gives the same reply for unknown emails and sends nothing', async () => {
      rpcs({ password_reset_find_user: { data: null, error: null } });
      await expect(svc.requestReset('nobody@x.com', null)).resolves.toEqual({ message: FORGOT_MESSAGE });
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('stays silent when the account is rate-limited', async () => {
      rpcs({ password_reset_find_user: { data: 'u1', error: null }, password_reset_issue: { data: false, error: null } });
      await expect(svc.requestReset('a@b.com', null)).resolves.toEqual({ message: FORGOT_MESSAGE });
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('never surfaces database errors', async () => {
      rpcs({ password_reset_find_user: { data: null, error: { message: 'db down' } } });
      await expect(svc.requestReset('a@b.com', null)).resolves.toEqual({ message: FORGOT_MESSAGE });
      rpcs({ password_reset_find_user: { data: 'u1', error: null }, password_reset_issue: { data: null, error: { message: 'x' } } });
      await expect(svc.requestReset('a@b.com', null)).resolves.toEqual({ message: FORGOT_MESSAGE });
      rpc.mockRejectedValue('boom');
      await expect(svc.requestReset('a@b.com', null)).resolves.toEqual({ message: FORGOT_MESSAGE });
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('upgrades non-local http links to https and keeps localhost', async () => {
      rpcs({ password_reset_find_user: { data: 'u1', error: null }, password_reset_issue: { data: true, error: null } });
      config.get.mockReturnValue('http://autoclipr.com/');
      await svc.requestReset('a@b.com', null);
      expect(email.sendPasswordReset.mock.calls[0][1].startsWith('https://autoclipr.com/reset-password?token=')).toBe(true);
      config.get.mockReturnValue('http://localhost:3000');
      await svc.requestReset('a@b.com', null);
      expect(email.sendPasswordReset.mock.calls[1][1].startsWith('http://localhost:3000/reset-password')).toBe(true);
      config.get.mockReturnValue(undefined);
      await svc.requestReset('a@b.com', null);
      expect(email.sendPasswordReset.mock.calls[2][1].startsWith('https://autoclipr.com/reset-password')).toBe(true);
    });
  });

  describe('checkToken', () => {
    it('valid only when unused and unexpired', async () => {
      builderResult = { data: { expires_at: new Date(Date.now() + 60_000).toISOString(), used_at: null }, error: null };
      await expect(svc.checkToken('t')).resolves.toEqual({ valid: true });
      builderResult = { data: { expires_at: new Date(Date.now() - 1).toISOString(), used_at: null }, error: null };
      await expect(svc.checkToken('t')).resolves.toEqual({ valid: false });
      builderResult = { data: { expires_at: new Date(Date.now() + 60_000).toISOString(), used_at: 'x' }, error: null };
      await expect(svc.checkToken('t')).resolves.toEqual({ valid: false });
      builderResult = { data: null, error: null };
      await expect(svc.checkToken('t')).resolves.toEqual({ valid: false });
      builderResult = { data: null, error: { message: 'boom' } };
      await expect(svc.checkToken('t')).rejects.toThrow('boom');
    });
  });

  describe('resetPassword', () => {
    it('consumes the token, sets the password and signs out everywhere', async () => {
      rpcs({ password_reset_consume: { data: 'u1', error: null }, admin_revoke_user_sessions: { data: 2, error: null } });
      await expect(svc.resetPassword('tok', 'n3w-Pass!')).resolves.toEqual({ message: RESET_MESSAGE });
      expect(rpc).toHaveBeenCalledWith('password_reset_consume', { p_token_hash: sha('tok') });
      expect(updateUserById).toHaveBeenCalledWith('u1', { password: 'n3w-Pass!' });
      expect(rpc).toHaveBeenCalledWith('admin_revoke_user_sessions', { p_user_id: 'u1' });
    });

    it('still succeeds if ending sessions fails', async () => {
      rpcs({ password_reset_consume: { data: 'u1', error: null }, admin_revoke_user_sessions: { data: null, error: { message: 'x' } } });
      await expect(svc.resetPassword('tok', 'n3w-Pass!')).resolves.toEqual({ message: RESET_MESSAGE });
    });

    it('rejects invalid, used or expired tokens', async () => {
      rpcs({ password_reset_consume: { data: null, error: null } });
      await expect(svc.resetPassword('tok', 'p')).rejects.toThrow(INVALID_TOKEN);
      expect(updateUserById).not.toHaveBeenCalled();
      rpcs({ password_reset_consume: { data: null, error: { message: 'db' } } });
      await expect(svc.resetPassword('tok', 'p')).rejects.toThrow('db');
    });

    it('gives the token back if Supabase rejects the password', async () => {
      rpcs({ password_reset_consume: { data: 'u1', error: null } });
      updateUserById.mockResolvedValue({ error: { message: 'Password is too weak' } });
      await expect(svc.resetPassword('tok', 'p')).rejects.toThrow(new BadRequestException('Password is too weak'));
      expect(rpc).toHaveBeenCalledWith('password_reset_release', { p_token_hash: sha('tok') });
      updateUserById.mockResolvedValue({ error: { message: '' } });
      await expect(svc.resetPassword('tok', 'p')).rejects.toThrow("Couldn't update your password");
    });
  });
});
