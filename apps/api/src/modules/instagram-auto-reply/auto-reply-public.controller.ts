import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AutoReplyWebhookService } from './auto-reply-webhook.service';
import { InstagramAccountService } from './instagram-account.service';

/** Unauthenticated endpoints: OAuth callback, Meta webhooks and tracked links. */
@ApiTags('Instagram Auto-Reply')
@Controller('instagram-auto-reply')
export class AutoReplyPublicController {
  constructor(
    private readonly accounts: InstagramAccountService,
    private readonly webhooks: AutoReplyWebhookService,
    private readonly config: ConfigService,
  ) {}

  @SkipThrottle()
  @Get('oauth/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const web = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    if (error || !code || !state) {
      return res.redirect(`${web}/instagram-auto-reply?connected=error${error ? '&reason=denied' : ''}`);
    }
    return res.redirect(await this.accounts.handleCallback(code, state));
  }

  /** Facebook Login for Business callback (mobile connect path). */
  @SkipThrottle()
  @Get('oauth/fb-callback')
  async fbCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const web = this.config.get<string>('webAppUrl') ?? 'http://localhost:3000';
    if (error || !code || !state) {
      return res.redirect(`${web}/instagram-auto-reply?connected=error${error ? '&reason=denied' : ''}`);
    }
    return res.redirect(await this.accounts.handleFbCallback(code, state));
  }

  @SkipThrottle()
  @Get('webhook')
  verify(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ) {
    return res.type('text/plain').send(this.webhooks.verifyChallenge(mode, token, challenge));
  }

  @SkipThrottle()
  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: { object?: string; entry?: unknown[] },
  ) {
    if (!this.webhooks.verifySignature(req.rawBody, signature)) {
      throw new UnauthorizedException('Invalid signature');
    }
    return this.webhooks.handle(body as never);
  }

  @SkipThrottle()
  @Get('r/:slug')
  async redirect(@Param('slug') slug: string, @Req() req: Request, @Res() res: Response) {
    const target = await this.webhooks.trackClick(slug, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      referer: req.headers.referer,
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, target ?? (this.config.get<string>('webAppUrl') ?? 'http://localhost:3000'));
  }
}
