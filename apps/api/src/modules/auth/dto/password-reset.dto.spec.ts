import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ForgotPasswordDto, ResetPasswordDto, ResetTokenDto } from './password-reset.dto';

const errs = (cls: new () => object, body: object) => validateSync(plainToInstance(cls, body)).length;
const token = 'x'.repeat(43);

describe('password reset DTOs', () => {
  it('validates email', () => {
    expect(errs(ForgotPasswordDto, { email: 'a@b.com' })).toBe(0);
    expect(errs(ForgotPasswordDto, { email: 'nope' })).toBe(1);
  });
  it('enforces the sign-up password policy', () => {
    expect(errs(ResetPasswordDto, { token, password: 'abcdef1!' })).toBe(0);
    expect(errs(ResetPasswordDto, { token, password: 'abc1!' })).toBe(1);
    expect(errs(ResetPasswordDto, { token, password: 'abcdefgh!' })).toBe(1);
    expect(errs(ResetPasswordDto, { token, password: 'abcdefgh1' })).toBe(1);
    expect(errs(ResetPasswordDto, { token: 'short', password: 'abcdef1!' })).toBe(1);
  });
  it('validates token-only bodies', () => {
    expect(errs(ResetTokenDto, { token })).toBe(0);
    expect(errs(ResetTokenDto, {})).toBe(1);
  });
});
