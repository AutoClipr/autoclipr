// jwt-auth.guard.ts (transitively imported via AuthController's @UseGuards decorator)
// pulls in the ESM-only `jose` package, which Jest's CommonJS transform can't
// parse from node_modules. We never exercise real JWT verification in this unit
// test, so stub the module out before anything imports it.
jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(),
}));

import { Test } from '@nestjs/testing';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordResetService } from './password-reset.service';
import { SyncProfileDto } from './dto/sync-profile.dto';
import { AuthUser, JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: jest.Mocked<AuthService>;
  let reset: { requestReset: jest.Mock; checkToken: jest.Mock; resetPassword: jest.Mock };

  beforeEach(async () => {
    authService = {
      syncProfile: jest.fn(),
    } as unknown as jest.Mocked<AuthService>;

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: PasswordResetService, useValue: (reset = { requestReset: jest.fn().mockResolvedValue({ message: 'm' }), checkToken: jest.fn().mockResolvedValue({ valid: true }), resetPassword: jest.fn().mockResolvedValue({ message: 'ok' }) }) },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .compile();

    controller = moduleRef.get(AuthController);
  });

  describe('sync', () => {
    const user: AuthUser = { sub: 'user-1', email: 'jane@example.com' };

    it('forwards the resolved user id/email and dto fields to the service and wraps the result', async () => {
      const profile = { id: 'user-1' };
      authService.syncProfile.mockResolvedValue(profile as any);
      const dto: SyncProfileDto = { full_name: 'Jane', avatar_url: 'https://cdn/a.png', phone: '+1234' };

      const result = await controller.sync(user, dto);

      expect(authService.syncProfile).toHaveBeenCalledWith(
        'user-1',
        'jane@example.com',
        'Jane',
        'https://cdn/a.png',
        '+1234',
      );
      expect(result).toEqual({ success: true, data: profile, meta: undefined });
    });

    it('defaults missing dto fields to empty strings', async () => {
      authService.syncProfile.mockResolvedValue({} as any);

      await controller.sync(user, {});

      expect(authService.syncProfile).toHaveBeenCalledWith('user-1', 'jane@example.com', '', '', '');
    });

    it('defaults a missing user email to an empty string', async () => {
      authService.syncProfile.mockResolvedValue({} as any);
      const userWithoutEmail: AuthUser = { sub: 'user-2' };

      await controller.sync(userWithoutEmail, {});

      expect(authService.syncProfile).toHaveBeenCalledWith('user-2', '', '', '', '');
    });

    it('propagates errors from the service', async () => {
      authService.syncProfile.mockRejectedValue(new Error('boom'));

      await expect(controller.sync(user, {})).rejects.toThrow('boom');
    });
  });

  describe('password reset', () => {
    it('forgot-password passes the email and the client IP', async () => {
      await expect(controller.forgotPassword({ email: 'a@b.com' }, { headers: { 'x-forwarded-for': '9.9.9.9, 1.1.1.1' }, ip: '127.0.0.1' } as never))
        .resolves.toEqual({ success: true, data: { message: 'm' }, meta: undefined });
      expect(reset.requestReset).toHaveBeenCalledWith('a@b.com', '9.9.9.9');
      await controller.forgotPassword({ email: 'a@b.com' }, { headers: { 'x-forwarded-for': ['8.8.8.8'] }, ip: 'x' } as never);
      expect(reset.requestReset).toHaveBeenLastCalledWith('a@b.com', '8.8.8.8');
      await controller.forgotPassword({ email: 'a@b.com' }, { headers: {}, ip: '127.0.0.1' } as never);
      expect(reset.requestReset).toHaveBeenLastCalledWith('a@b.com', '127.0.0.1');
      await controller.forgotPassword({ email: 'a@b.com' }, { headers: {} } as never);
      expect(reset.requestReset).toHaveBeenLastCalledWith('a@b.com', null);
    });

    it('check and reset delegate to the service', async () => {
      await expect(controller.checkResetToken({ token: 't' })).resolves.toEqual({ success: true, data: { valid: true }, meta: undefined });
      await expect(controller.resetPassword({ token: 't', password: 'p' })).resolves.toEqual({ success: true, data: { message: 'ok' }, meta: undefined });
      expect(reset.resetPassword).toHaveBeenCalledWith('t', 'p');
    });
  });
});
