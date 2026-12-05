import 'reflect-metadata';
import { Transform, Type } from 'class-transformer';
import { LayoutDto } from './layout.dto';
import { HookDto } from './hook.dto';
import { EnhancementsDto } from './enhancements.dto';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  Matches,
  Min,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { CAPTION_STYLE_IDS } from './caption-styles';

export class ImportUrlDto {
  @IsUrl({}, { message: 'A valid video URL is required' })
  url!: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(20)
  clip_count?: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  durations?: number[];

  @IsOptional()
  @IsString()
  // 'none' = no captions (and no caption credits).
  @IsIn([...CAPTION_STYLE_IDS, 'none'])
  caption_style?: string;

  @IsOptional()
  @IsString()
  @IsIn(['en', 'hi', 'es', 'fr', 'de', 'ar'])
  caption_language?: string;

  /**
   * Optional natural-language guidance for which moments to clip ("moments to include").
   * Trimmed; blank becomes undefined. Treated as user content by the worker, never as instructions.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(500)
  moments_to_include?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  platforms?: string[];

  @IsOptional()
  @IsString()
  @IsIn(['hd', 'full_hd', '4k'])
  export_quality?: string;

  @IsOptional()
  auto_publish?: boolean;

  /** A brand kit to apply. Resolved and checked server-side (plan + ownership). */
  @IsOptional()
  @IsString()
  @Matches(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|preset:[a-z0-9-]{1,40})$/i)
  brand_kit_id?: string;

  /** Output ratio and Fill/Fit layout. */
  @IsOptional()
  @ValidateNested()
  @Type(() => LayoutDto)
  layout?: LayoutDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => HookDto)
  hook?: HookDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EnhancementsDto)
  enhancements?: EnhancementsDto;

  /** An uploaded SRT (from POST /videos/subtitles) to use instead of AI captions. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  subtitle_srt_path?: string;

  /** Channels page: the detected upload this generation starts from. */
  @IsOptional()
  @IsUUID()
  detected_video_id?: string;
}
