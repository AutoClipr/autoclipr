import { baseLayout, h1, p, ctaButton, highlight } from './base';

export interface AutoReplyPausedVars {
  userName: string;
  /** Instagram username, without the @. */
  username: string;
  reason: string;
  appUrl: string;
  supportEmail: string;
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export function autoReplyPausedTemplate(vars: AutoReplyPausedVars) {
  const subject = 'Your Instagram auto-replies are paused';
  const account = `@${vars.username}`;
  const html = baseLayout(
    `
    ${h1(`Your Instagram auto-replies are paused, ${highlight(escape(vars.userName))}`)}
    ${p(`We lost access to ${highlight(escape(account))}: ${escape(vars.reason)}. Until you reconnect it, comments won't get a DM.`)}
    ${p('Reconnect the account, then resume your automations from the Instagram Auto-Reply page.')}
    ${ctaButton('Reconnect Instagram →', `${vars.appUrl}/instagram-auto-reply`)}
    `,
    `Reconnect ${account} to resume your auto-replies.`,
  ).replace(/\{\{appUrl\}\}/g, vars.appUrl).replace(/\{\{supportEmail\}\}/g, vars.supportEmail);
  const text = `Hi ${vars.userName},

We lost access to ${account}: ${vars.reason}. Until you reconnect it, comments won't get a DM.

Reconnect it and resume your automations: ${vars.appUrl}/instagram-auto-reply

— AutoClipr Team`;
  return { subject, html, text };
}
