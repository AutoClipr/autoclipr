import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  BUTTON_MAX,
  DM_MAX,
  MAX_KEYWORDS,
  MAX_PUBLIC_REPLIES,
  PUBLIC_REPLY_MAX,
} from '../auto-reply.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((v) => (typeof v === 'string' ? v.trim() : v)).filter((v) => v !== '')
    : value;

export type MediaScope = 'specific_media' | 'all_media' | 'next_media';
export type TriggerType = 'any' | 'keywords';
export type MatchMode = 'contains' | 'exact';
export type DestinationType = 'url' | 'resource';

/** Full automation as sent by the wizard. */
export class SaveAutomationDto {
  @IsIn(['specific_media', 'all_media', 'next_media'])
  media_scope!: MediaScope;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ig_media_id?: string;

  @IsIn(['any', 'keywords'])
  trigger_type!: TriggerType;

  @IsOptional()
  @IsIn(['contains', 'exact'])
  match_mode?: MatchMode;

  @IsOptional()
  @IsBoolean()
  whole_word?: boolean;

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(MAX_KEYWORDS)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  keywords?: string[];

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(MAX_KEYWORDS)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  exclude_keywords?: string[];

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(DM_MAX)
  dm_text!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(BUTTON_MAX)
  button_label!: string;

  @IsOptional()
  @IsBoolean()
  public_replies_enabled?: boolean;

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(MAX_PUBLIC_REPLIES)
  @IsString({ each: true })
  @MaxLength(PUBLIC_REPLY_MAX, { each: true })
  public_replies?: string[];

  @IsIn(['url', 'resource'])
  destination_type!: DestinationType;

  @Transform(trim)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2000)
  destination_url!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  destination_label?: string;

  /** Save as draft (false) or activate (true). */
  @IsOptional()
  @IsBoolean()
  activate?: boolean;
}

export class SetStatusDto {
  @IsIn(['active', 'paused', 'archived'])
  status!: 'active' | 'paused' | 'archived';
}

export class ReorderDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  ids!: string[];
}
