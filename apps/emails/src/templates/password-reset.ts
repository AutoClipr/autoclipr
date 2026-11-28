import { baseLayout, h1, p, ctaButton } from './base';

export interface PasswordResetVars {
  resetUrl: string;
  supportEmail: string;
}

export function passwordResetTemplate(vars: PasswordResetVars): { subject: string; html: string; text: string } {
  const subject = 'Reset your AutoClipr password';

  const html = baseLayout(
    `
    <p style="margin:0 0 16px;font-size:36px;text-align:center;">🔐</p>
    ${h1('Reset your password')}
    ${p('Hi,')}
    ${p('We received a request to reset your AutoClipr password. Click the button below to choose a new password.')}
    ${ctaButton('Reset Password', vars.resetUrl)}
    ${p('This link expires in <strong style="color:#e5e7eb;">15 minutes</strong> and can only be used once.', true)}
    ${p(`If you didn't request a password reset, you can safely ignore this email. Your password won't change.`, true)}
    ${p('— The AutoClipr Team', true)}
    `,
    'Reset your AutoClipr password. The link expires in 15 minutes.',
  );

  const text = [
    'Hi,',
    'We received a request to reset your AutoClipr password.',
    `Choose a new password: ${vars.resetUrl}`,
    'This link expires in 15 minutes and can only be used once.',
    "If you didn't request a password reset, you can safely ignore this email.",
    '— The AutoClipr Team',
  ].join('\n\n');

  return { subject, html, text };
}
