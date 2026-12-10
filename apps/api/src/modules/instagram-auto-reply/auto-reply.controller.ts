import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { ReorderDto, SaveAutomationDto, SetStatusDto } from './dto/auto-reply.dto';
import { AutoReplyService } from './auto-reply.service';
import { InstagramAccountService } from './instagram-account.service';

@ApiTags('Instagram Auto-Reply')
@ApiBearerAuth('JWT')
@Controller('instagram-auto-reply')
@UseGuards(JwtAuthGuard)
export class AutoReplyController {
  constructor(
    private readonly service: AutoReplyService,
    private readonly accounts: InstagramAccountService,
  ) {}

  @Get()
  async overview(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.service.overview(user.sub));
  }

  @Get('oauth-url')
  oauthUrl(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(this.accounts.getOAuthUrl(user.sub));
  }

  @Get('fb-oauth-url')
  fbOauthUrl(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(this.accounts.getFbOAuthUrl(user.sub));
  }

  @Post('account/sync')
  async sync(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.accounts.sync(user.sub));
  }

  @Delete('account')
  async disconnect(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.accounts.disconnect(user.sub));
  }

  @Get('media')
  async media(@CurrentUser() user: AuthUser, @Query('refresh') refresh?: string) {
    return ApiResponse.ok(await this.accounts.listMedia(user.sub, refresh === '1' || refresh === 'true'));
  }

  @Post('automations')
  async create(@CurrentUser() user: AuthUser, @Body() dto: SaveAutomationDto) {
    return ApiResponse.ok(await this.service.create(user.sub, dto));
  }

  @Post('automations/reorder')
  async reorder(@CurrentUser() user: AuthUser, @Body() dto: ReorderDto) {
    return ApiResponse.ok(await this.service.reorder(user.sub, dto.ids));
  }

  @Get('automations/:id')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.service.get(user.sub, id));
  }

  @Put('automations/:id')
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveAutomationDto) {
    return ApiResponse.ok(await this.service.update(user.sub, id, dto));
  }

  @Post('automations/:id/duplicate')
  async duplicate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.service.duplicate(user.sub, id));
  }

  @Patch('automations/:id/status')
  async setStatus(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetStatusDto) {
    return ApiResponse.ok(await this.service.setStatus(user.sub, id, dto.status));
  }

  @Delete('automations/:id')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return ApiResponse.ok(await this.service.remove(user.sub, id));
  }
}
