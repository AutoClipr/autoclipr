import { IsOptional, Matches } from 'class-validator';

export class HeartbeatDto {
  /** Visitor's country from IP geolocation (ISO 3166-1 alpha-2). Saved once per account. */
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  country?: string;
}
