import { IsEmail, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

/** Same policy as sign-up: 8+ characters, a number and a special character. */
export class ResetPasswordDto {
  @IsString()
  @Length(20, 200)
  token!: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters.' })
  @MaxLength(72, { message: 'Password must be at most 72 characters.' })
  @Matches(/\d/, { message: 'Password must include a number.' })
  @Matches(/[^A-Za-z0-9]/, { message: 'Password must include a special character.' })
  password!: string;
}

export class ResetTokenDto {
  @IsString()
  @Length(20, 200)
  token!: string;
}
