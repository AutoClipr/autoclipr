import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { ADMIN_ROLES, PERMISSIONS, type AdminRole } from '../../../common/admin/permissions';

export class InviteAdminDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  fullName?: string;

  @IsIn(ADMIN_ROLES)
  role!: AdminRole;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PERMISSIONS.length)
  @IsIn(PERMISSIONS, { each: true })
  extraPermissions?: string[];
}

export class UpdateAdminDto {
  @IsIn(ADMIN_ROLES)
  role!: AdminRole;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PERMISSIONS.length)
  @IsIn(PERMISSIONS, { each: true })
  extraPermissions?: string[];
}

export class InviteTokenDto {
  @IsString()
  @Length(20, 200)
  token!: string;
}

export class SecuritySettingsDto {
  @IsBoolean()
  require2fa!: boolean;
}
