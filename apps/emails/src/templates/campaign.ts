import { baseLayout, ctaButton, divider, h1, p } from './base';

/**
 * Admin-written campaign email.
 *
 * Everything the admin typed is escaped: campaign content is free text, and an
 * unescaped body would let a typo (or a pasted snippet) inject markup into
 * every inbox. Paragraphs are split on blank lines; single newlines become <br>.
 */
export interface CampaignVars {
  template: 'announcement' | 'offer';
  subject: string;
  previewText: string;
  headline: string;
  body: string;
  /** First name, or "there". */
  userName: string;
  ctaLabel: string | null;
  /** Absolute URL (already routed through click tracking when sending). */
  ctaUrl: string | null;
  coupon: { code: string; offerLabel: string; expiresOn: string | null } | null;
  appUrl: string;
  supportEmail: string;
}

export function escapeCampaignText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** {{name}} is the only merge field. */
const merge = (text: string, name: string) => text.replace(/\{\{\s*name\s*\}\}/gi, name);

export function campaignTemplate(vars: CampaignVars): { subject: string; html: string; text: string } {
  const name = vars.userName;
  const subject = merge(vars.subject, name);
  const paragraphs = merge(vars.body, name)
    .split(/\n\s*\n/)
    .map((x) => x.trim())
    .filter(Boolean);

  const couponBlock =
    vars.template === 'offer' && vars.coupon
      ? `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#10b98108;border-radius:12px;border:1px solid #10b98130;padding:24px;margin:0 0 28px;">
      <tr>
        <td align="center">
          <p style="margin:0 0 6px;font-size:13px;font-weight:700;color:#6ee7b7;">${escapeCampaignText(vars.coupon.offerLabel)}</p>
          <p style="margin:0 0 10px;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#6ee7b7;">Your coupon code</p>
          <p style="margin:0;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:26px;font-weight:700;letter-spacing:3px;color:#ffffff;">${escapeCampaignText(vars.coupon.code)}</p>
          ${vars.coupon.expiresOn ? `<p style="margin:10px 0 0;font-size:12px;color:#9ca3af;">Valid until ${escapeCampaignText(vars.coupon.expiresOn)}</p>` : ''}
        </td>
      </tr>
    </table>`
      : '';

  const html = baseLayout(
    `
    ${h1(escapeCampaignText(merge(vars.headline || vars.subject, name)))}
    ${paragraphs.map((x) => p(escapeCampaignText(x).replace(/\n/g, '<br />'))).join('')}
    ${couponBlock}
    ${vars.ctaLabel && vars.ctaUrl ? ctaButton(escapeCampaignText(vars.ctaLabel), escapeCampaignText(vars.ctaUrl)) : ''}
    ${divider()}
    ${p('Questions? Email <a href="mailto:' + vars.supportEmail + '" style="color:#10b981;">' + vars.supportEmail + '</a>.', true)}
    `,
    escapeCampaignText(merge(vars.previewText, name)),
  )
    .replace(/\{\{appUrl\}\}/g, vars.appUrl)
    .replace(/\{\{supportEmail\}\}/g, vars.supportEmail);

  const text = [
    merge(vars.headline || vars.subject, name),
    '',
    ...paragraphs.flatMap((x) => [x, '']),
    ...(vars.template === 'offer' && vars.coupon
      ? [`${vars.coupon.offerLabel} — code: ${vars.coupon.code}${vars.coupon.expiresOn ? ` (valid until ${vars.coupon.expiresOn})` : ''}`, '']
      : []),
    ...(vars.ctaLabel && vars.ctaUrl ? [`${vars.ctaLabel}: ${vars.ctaUrl}`, ''] : []),
    `Questions? ${vars.supportEmail}`,
  ].join('\n');

  return { subject, html, text };
}
