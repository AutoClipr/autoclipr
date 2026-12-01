import { CLIP_SORTS, CLIP_STATUS_FILTERS, type ClipListOptions, type ClipSort, type ClipStatusFilter } from './clips.repository';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { THROTTLE } from '../../config/throttle.config';
import { ApiResponse } from '../../common/api-response';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, AuthUser } from '../../common/guards/jwt-auth.guard';
import { parsePagination } from '../../common/utils/pagination';
import { ClipsService } from './clips.service';
import { GenerateClipsDto } from './dto/generate-clips.dto';
import { BulkDownloadDto } from './dto/bulk-download.dto';
import { BulkDeleteDto } from './dto/bulk-delete.dto';
import { PublishClipDto, SuggestCopyDto } from '../platforms/dto/platform.dto';
import { ClipCopyService } from './clip-copy.service';

@ApiTags('Clips')
@ApiBearerAuth('JWT')
@Controller('clips')
@UseGuards(JwtAuthGuard)
export class ClipsController {
  constructor(
    private readonly clipsService: ClipsService,
    private readonly copyService: ClipCopyService,
  ) {}

  @Throttle({
    default: {
      limit: THROTTLE.expensive.limit,
      ttl: THROTTLE.expensive.ttl,
    },
  })
  @Post('generate')
  async generate(@CurrentUser() user: AuthUser, @Body() dto: GenerateClipsDto) {
    const job = await this.clipsService.generate(user.sub, dto);
    return ApiResponse.ok(job);
  }

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    /** Only this video's clips (an "album"). Ignored unless it's a UUID. */
    @Query('video_id') videoId?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('sort') sort?: string,
  ) {
    const { page: p, limit: l } = parsePagination(
      parseInt(page ?? '1', 10),
      parseInt(limit ?? '20', 10),
    );
    const vid = videoId && /^[0-9a-f-]{36}$/i.test(videoId) ? videoId : undefined;
    const opts: ClipListOptions = {
      ...(q?.trim() ? { q: q.trim().slice(0, 100) } : {}),
      ...((CLIP_STATUS_FILTERS as readonly string[]).includes(status ?? '') ? { status: status as ClipStatusFilter } : {}),
      ...((CLIP_SORTS as readonly string[]).includes(sort ?? '') ? { sort: sort as ClipSort } : {}),
    };
    const { items, total } = Object.keys(opts).length
      ? await this.clipsService.list(user.sub, p, l, vid, opts)
      : await this.clipsService.list(user.sub, p, l, vid);
    return ApiResponse.ok(items, {
      page: p,
      limit: l,
      total,
      has_more: p * l < total,
    });
  }

  @Post('bulk-delete')
  async bulkDelete(@CurrentUser() user: AuthUser, @Body() dto: BulkDeleteDto) {
    const result = await this.clipsService.bulkDelete(user.sub, dto.clip_ids);
    return ApiResponse.ok(result);
  }

  @Post('bulk-download')
  async bulkDownload(@CurrentUser() user: AuthUser, @Body() dto: BulkDownloadDto) {
    const items = await this.clipsService.bulkDownloadUrls(user.sub, dto.clip_ids);
    return ApiResponse.ok({ items });
  }

  @Post(':id/publish')
  async publish(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: PublishClipDto,
  ) {
    const result = await this.clipsService.publish(user.sub, id, dto);
    return ApiResponse.ok(result);
  }

  /** AI-written title, caption or hashtags for the publish composer. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':id/copy-suggestions')
  async copySuggestions(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SuggestCopyDto) {
    return ApiResponse.ok(await this.copyService.suggest(user.sub, id, dto));
  }

  /** Real totals for the My Clips header. */
  @Get('stats')
  async stats(@CurrentUser() user: AuthUser) {
    return ApiResponse.ok(await this.clipsService.stats(user.sub));
  }

  @Get(':id/publications')
  async publications(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const items = await this.clipsService.getPublications(user.sub, id);
    return ApiResponse.ok(items);
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const clip = await this.clipsService.get(user.sub, id);
    return ApiResponse.ok(clip);
  }

  @Delete(':id')
  async delete(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const result = await this.clipsService.delete(user.sub, id);
    return ApiResponse.ok(result);
  }

  @Post(':id/export')
  async export(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const job = await this.clipsService.export(user.sub, id);
    return ApiResponse.ok(job);
  }
}
