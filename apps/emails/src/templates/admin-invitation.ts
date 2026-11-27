import { baseLayout, h1, p, highlight, infoTable, ctaButton } from './base';

export interface AdminInvitationVars {
  inviterEmail: string;
  roleLabel: string;
  acceptUrl: string;
  expiresAt: string;
  supportEmail: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function adminInvitationTemplate(vars: AdminInvitationVars): { subject: string; html: string; text: string } {
  const subject = `You've been invited to the AutoClipr admin panel`;
  const expires = new Date(vars.expiresAt).toUTCString();

  const html = baseLayout(
    `
    <p style="margin:0 0 16px;font-size:36px;text-align:center;">🛡️</p>
    ${h1(`You're invited as ${highlight(esc(vars.roleLabel))}`)}
    ${p(`${esc(vars.inviterEmail)} invited you to help run AutoClipr. Accept the invitation and sign in with this email address to get access.`)}
    ${infoTable([
      ['Role', esc(vars.roleLabel)],
      ['Invited by', esc(vars.inviterEmail)],
      ['Expires', expires],
    ])}
    ${ctaButton('Accept invitation', vars.acceptUrl)}
    ${p(`This link works once and expires in 24 hours. Admins must set up two-factor authentication. If you weren't expecting this, ignore this email or contact ${esc(vars.supportEmail)}.`, true)}
    `,
    `${vars.inviterEmail} invited you to the AutoClipr admin panel`,
  );

  const text = [
    `You've been invited to the AutoClipr admin panel as ${vars.roleLabel}.`,
    `Invited by: ${vars.inviterEmail}`,
    `Accept: ${vars.acceptUrl}`,
    `This link works once and expires on ${expires}.`,
    `Not expecting this? Ignore this email or contact ${vars.supportEmail}.`,
  ].join('\n\n');

  return { subject, html, text };
}
