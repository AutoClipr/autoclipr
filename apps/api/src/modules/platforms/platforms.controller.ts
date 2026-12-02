import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Body,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiResponse } from '../../common/api-response';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { ConnectPlatformDto, type PlatformId } from './dto/platform.dto';
import { PlatformsService } from './platforms.service';

@ApiTags('Platforms')
@ApiBearerAuth('JWT')
@Controller('platforms')
@UseGuards(JwtAuthGuard)
export class PlatformsController {
  constructor(
    private readonly platformsService: PlatformsService,
    private readonly config: ConfigService,
  ) {}

  private webAppUrl(): string {
    return this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const items = await this.platformsService.list(user.sub);
    return ApiResponse.ok(items);
  }

  @Post()
  async connect(@CurrentUser() user: AuthUser, @Body() dto: ConnectPlatformDto) {
    const row = await this.platformsService.connect(user.sub, dto, user.email);
    return ApiResponse.ok(row);
  }

  @Delete(':platform')
  async disconnect(
    @CurrentUser() user: AuthUser,
    @Param('platform') platform: PlatformId,
  ) {
    const result = await this.platformsService.disconnect(user.sub, platform);
    return ApiResponse.ok(result);
  }

  @Get('youtube/oauth-url')
  async youtubeOAuthUrl(@CurrentUser() user: AuthUser) {
    const result = await this.platformsService.getYoutubeOAuthUrl(user.sub);
    return ApiResponse.ok(result);
  }

  @Get('instagram/oauth-url')
  async instagramOAuthUrl(@CurrentUser() user: AuthUser) {
    const result = await this.platformsService.getInstagramOAuthUrl(user.sub);
    return ApiResponse.ok(result);
  }

  @Public()
  @SkipThrottle()
  @Get('instagram/callback')
  async instagramCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const webUrl = this.webAppUrl();

    if (error || !code || !state) {
      return res.redirect(
        `${webUrl}/setup/platforms?from=oauth&platform=instagram&status=error`,
      );
    }

    try {
      const redirect = await this.platformsService.handleInstagramCallback(code, state);
      return res.redirect(redirect);
    } catch {
      return res.redirect(
        `${webUrl}/setup/platforms?from=oauth&platform=instagram&status=error`,
      );
    }
  }

  @Get('facebook/oauth-url')
  async facebookOAuthUrl(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(this.platformsService.getFacebookOAuthUrl(user.sub));
  }

  @Public()
  @SkipThrottle()
  @Get('facebook/callback')
  async facebookCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const fail = `${this.webAppUrl()}/setup/platforms?from=oauth&platform=facebook&status=error`;
    if (error || !code || !state) return res.redirect(fail);
    try {
      return res.redirect(await this.platformsService.handleFacebookCallback(code, state));
    } catch {
      return res.redirect(fail);
    }
  }

  /** Meta calls this when someone removes the app in their Facebook settings. */
  @Public()
  @SkipThrottle()
  @Post('facebook/deauthorize')
  @HttpCode(200)
  async facebookDeauthorize(@Body('signed_request') signedRequest: string) {
    return ApiResponse.ok(await this.platformsService.handleFacebookDeauthorize(signedRequest));
  }

  /** Meta's data deletion request for Facebook Login. Meta expects the bare JSON. */
  @Public()
  @SkipThrottle()
  @Post('facebook/data-deletion')
  @HttpCode(200)
  facebookDataDeletion(@Body('signed_request') signedRequest: string) {
    return this.platformsService.handleFacebookDataDeletion(signedRequest);
  }

  /** Meta calls this when a user removes the app from their Instagram account. */
  @Public()
  @Post('instagram/deauthorize')
  @HttpCode(200)
  async instagramDeauthorize(@Body('signed_request') signedRequest: string) {
    const result = await this.platformsService.handleInstagramDeauthorize(signedRequest);
    return ApiResponse.ok(result);
  }

  /** Meta data deletion callback. Must reply with { url, confirmation_code } (not wrapped). */
  @Public()
  @Post('instagram/data-deletion')
  @HttpCode(200)
  instagramDataDeletion(@Body('signed_request') signedRequest: string) {
    return this.platformsService.handleInstagramDataDeletion(signedRequest);
  }

  /** Public status lookup for the confirmation code shown to the user. */
  @Public()
  @Get('data-deletion/:code')
  dataDeletionStatus(@Param('code') code: string) {
    return ApiResponse.ok(this.platformsService.getDataDeletionStatus(code));
  }

  @Public()
  @SkipThrottle()
  @Get('youtube/callback')
  async youtubeCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const webUrl = this.webAppUrl();

    if (error || !code || !state) {
      return res.redirect(
        `${webUrl}/setup/platforms?from=oauth&platform=youtube&status=error`,
      );
    }

    try {
      const redirect = await this.platformsService.handleYoutubeCallback(code, state);
      return res.redirect(redirect);
    } catch {
      return res.redirect(
        `${webUrl}/setup/platforms?from=oauth&platform=youtube&status=error`,
      );
    }
  }
}
