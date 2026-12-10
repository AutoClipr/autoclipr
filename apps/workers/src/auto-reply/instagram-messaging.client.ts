import { Injectable } from '@nestjs/common';

export const IG_GRAPH = 'https://graph.instagram.com/v21.0';
/** Accounts connected through Facebook Login for Business use a Page token on graph.facebook.com. */
export const FB_GRAPH = 'https://graph.facebook.com/v21.0';

/** Which API a token belongs to. Facebook-path DMs are sent from the linked Page. */
export type TokenRoute = { provider: 'instagram' | 'facebook'; pageId: string | null };
const INSTAGRAM_ROUTE: TokenRoute = { provider: 'instagram', pageId: null };

function graphBase(route: TokenRoute): string {
  return route.provider === 'facebook' ? FB_GRAPH : IG_GRAPH;
}

/**
 * Result of a write call to Instagram.
 *  - sent:         Instagram accepted it.
 *  - rate_limited: Instagram refused for now; nothing was sent, safe to retry later.
 *  - rejected:     Instagram refused for good (bad token, comment too old, user can't be messaged).
 *  - unknown:      timeout, network drop or 5xx; it may or may not have been sent. Never resend.
 */
export type SendOutcome =
  | { kind: 'sent'; id: string | null }
  | { kind: 'rate_limited'; code: string; message: string }
  | { kind: 'rejected'; code: string; message: string; tokenInvalid: boolean }
  | { kind: 'unknown'; code: string; message: string };

/** Graph error codes for throttling (app, user, account, and messaging limits). */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80002, 80006]);
const TIMEOUT_MS = 15_000;

type Fetch = typeof fetch;

@Injectable()
export class InstagramMessagingClient {
  /** Overridable in tests. */
  fetchImpl: Fetch = (input, init) => fetch(input, init);

  /** Private reply (DM) to a comment, with a button linking to `url`. */
  async sendPrivateReply(input: {
    igUserId: string;
    token: string;
    commentId: string;
    text: string;
    buttonLabel: string;
    url: string;
    route?: TokenRoute;
  }): Promise<SendOutcome> {
    const route = input.route ?? INSTAGRAM_ROUTE;
    const sender = route.provider === 'facebook' && route.pageId ? route.pageId : input.igUserId;
    const endpoint = `${graphBase(route)}/${encodeURIComponent(sender)}/messages`;
    const withButton = await this.post(endpoint, input.token, {
      recipient: { comment_id: input.commentId },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: input.text,
            buttons: [{ type: 'web_url', url: input.url, title: input.buttonLabel }],
          },
        },
      },
    });
    // Code 100 means the template itself was refused (nothing was sent): fall back to plain text with the link.
    if (withButton.kind !== 'rejected' || withButton.code !== '100') return withButton;
    return this.post(endpoint, input.token, {
      recipient: { comment_id: input.commentId },
      message: { text: `${input.text}\n\n${input.url}`.slice(0, 1000) },
    });
  }

  /** Public reply under the comment. */
  sendPublicReply(input: { token: string; commentId: string; text: string; route?: TokenRoute }): Promise<SendOutcome> {
    const base = graphBase(input.route ?? INSTAGRAM_ROUTE);
    return this.post(`${base}/${encodeURIComponent(input.commentId)}/replies`, input.token, { message: input.text });
  }

  /** Publish time of a post, for "next post" automations. Null when unavailable. */
  async mediaTimestamp(token: string, mediaId: string, route: TokenRoute = INSTAGRAM_ROUTE): Promise<string | null> {
    try {
      const res = await this.fetchImpl(
        `${graphBase(route)}/${encodeURIComponent(mediaId)}?fields=timestamp&access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(TIMEOUT_MS) },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { timestamp?: string };
      return body.timestamp ?? null;
    } catch {
      return null;
    }
  }

  private async post(url: string, token: string, body: unknown): Promise<SendOutcome> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      return { kind: 'unknown', code: 'network', message: (err as Error).message || 'Request failed' };
    }
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      message_id?: string;
      error?: { message?: string; code?: number; error_subcode?: number };
    };
    if (res.ok && !data.error) return { kind: 'sent', id: data.message_id ?? data.id ?? null };

    const code = data.error?.code ?? null;
    const message = data.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 429 || (code !== null && RATE_LIMIT_CODES.has(code))) {
      return { kind: 'rate_limited', code: String(code ?? res.status), message };
    }
    if (res.status >= 500) return { kind: 'unknown', code: String(code ?? res.status), message };
    return { kind: 'rejected', code: String(code ?? res.status), message, tokenInvalid: code === 190 || res.status === 401 };
  }
}
