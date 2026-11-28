import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { THROTTLE } from '../../config/throttle.config';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { AuthService } from './auth.service';
import { SyncProfileDto } from './dto/sync-profile.dto';
import { ForgotPasswordDto, ResetPasswordDto, ResetTokenDto } from './dto/password-reset.dto';
import { PasswordResetService } from './password-reset.service';
import { Public } from '../../common/decorators/public.decorator';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /** Generic reply whether or not the email exists. 5 requests / 15 min per IP. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    const fwd = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim() || req.ip || null;
    return ApiResponse.ok(await this.passwordReset.requestReset(dto.email, ip));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 15 * 60_000 } })
  @Post('reset-password/check')
  @HttpCode(200)
  async checkResetToken(@Body() dto: ResetTokenDto) {
    return ApiResponse.ok(await this.passwordReset.checkToken(dto.token));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return ApiResponse.ok(await this.passwordReset.resetPassword(dto.token, dto.password));
  }

  @Throttle({
    default: { limit: THROTTLE.auth.limit, ttl: THROTTLE.auth.ttl },
  })
  @Post('sync')
  @ApiBearerAuth('JWT')
  @UseGuards(JwtAuthGuard)
  async sync(@CurrentUser() user: AuthUser, @Body() dto: SyncProfileDto) {
    const profile = await this.authService.syncProfile(
      user.sub,
      user.email ?? '',
      dto.full_name ?? '',
      dto.avatar_url ?? '',
      dto.phone ?? '',
    );
    return ApiResponse.ok(profile);
  }
}
