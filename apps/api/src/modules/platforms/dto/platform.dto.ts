import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** One hashtag without the #: letters, numbers, underscores (Unicode letters allowed). */
const HASHTAG = /^[\p{L}\p{M}\p{N}_]{1,60}$/u;

/** YouTube Shorts fields. Title is YouTube's 100-character limit. */
export class YoutubeContentDto {
  @IsString()
  @MaxLength(100)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4500)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @Matches(HASHTAG, { each: true })
  hashtags?: string[];

  @IsOptional()
  @IsIn(['public', 'unlisted', 'private'])
  privacy?: 'public' | 'unlisted' | 'private';

  @IsOptional()
  @IsBoolean()
  made_for_kids?: boolean;
}

/** Instagram Reels fields. Caption + hashtags share Instagram's 2,200-character limit. */
export class InstagramContentDto {
  @IsString()
  @MaxLength(2200)
  caption!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @Matches(HASHTAG, { each: true })
  hashtags?: string[];

  /** Cover frame, in milliseconds from the start of the clip. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600_000)
  cover_offset_ms?: number;
}

export class FacebookContentDto {
  /** The Reel's description (Facebook Reels have no separate title). */
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @Matches(HASHTAG, { each: true })
  hashtags?: string[];
}

export class PublishContentDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => YoutubeContentDto)
  youtube?: YoutubeContentDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => InstagramContentDto)
  instagram?: InstagramContentDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => FacebookContentDto)
  facebook?: FacebookContentDto;
}

export const COPY_ACTIONS = ['title', 'caption', 'hashtags', 'engaging', 'professional', 'casual', 'rewrite'] as const;
export type CopyAction = (typeof COPY_ACTIONS)[number];

/** AI writing help for the publish composer. */
export class SuggestCopyDto {
  @IsIn(['youtube', 'instagram', 'facebook'])
  platform!: 'youtube' | 'instagram' | 'facebook';

  @IsIn(COPY_ACTIONS)
  action!: CopyAction;

  /** What the user has written so far, for tone changes and rewrites. */
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  current?: string;
}

export const SUPPORTED_PLATFORMS = ['youtube', 'instagram', 'facebook', 'tiktok'] as const;
export type PlatformId = (typeof SUPPORTED_PLATFORMS)[number];

export class ConnectPlatformDto {
  @IsString()
  @IsIn(SUPPORTED_PLATFORMS)
  platform!: PlatformId;

  @IsOptional()
  @IsString()
  account_name?: string;
}

export class PublishClipDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(SUPPORTED_PLATFORMS, { each: true })
  platforms!: PlatformId[];

  @IsOptional()
  @IsString()
  title?: string;

  /** Per-platform text and settings; each platform keeps its own fields. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PublishContentDto)
  content?: PublishContentDto;
}
