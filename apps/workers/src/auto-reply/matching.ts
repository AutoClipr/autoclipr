/**
 * Comment matching for Instagram auto-replies. Pure functions, no I/O.
 *
 * Keywords are case-insensitive. "contains" finds the keyword anywhere in the
 * comment (optionally only as a whole word); "exact" needs the whole comment to
 * be the keyword, ignoring surrounding spaces and punctuation. Any exclude word
 * stops the automation from matching.
 */

export interface MatchableAutomation {
  id: string;
  media_scope: 'specific_media' | 'all_media' | 'next_media' | string;
  ig_media_id: string | null;
  trigger_type: 'any' | 'keywords' | string;
  match_mode: 'contains' | 'exact' | string;
  whole_word: boolean;
  keywords: string[];
  exclude_keywords: string[];
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const EDGES = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function keywordMatches(text: string, keyword: string, mode: string, wholeWord: boolean): boolean {
  const t = norm(text);
  const k = norm(keyword);
  if (!k) return false;
  if (mode === 'exact') return t.replace(EDGES, '') === k.replace(EDGES, '');
  if (!wholeWord) return t.includes(k);
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(k)}(?![\\p{L}\\p{N}_])`, 'u').test(t);
}

export function triggerMatches(a: MatchableAutomation, text: string): boolean {
  const wholeWord = a.whole_word || a.match_mode === 'exact';
  if (a.exclude_keywords.some((k) => keywordMatches(text, k, 'contains', wholeWord))) return false;
  if (a.trigger_type !== 'keywords') return true;
  return a.keywords.some((k) => keywordMatches(text, k, a.match_mode, a.whole_word));
}

/**
 * Whether the automation watches this media. `next_media` with no post pinned
 * yet returns 'resolve': the caller checks the post was published after the
 * automation went live, then pins it.
 */
export function mediaMatches(a: MatchableAutomation, mediaId: string | null): boolean | 'resolve' {
  if (a.media_scope === 'all_media') return true;
  if (a.media_scope === 'next_media' && !a.ig_media_id) return mediaId ? 'resolve' : false;
  return !!mediaId && a.ig_media_id === mediaId;
}

/** Fills {{username}}; drops it cleanly when the commenter's name is unknown. */
export function renderDm(template: string, username: string | null): string {
  const filled = template.replace(/\{\{\s*username\s*\}\}/gi, username ? `@${username}` : '');
  return filled.replace(/[ \t]{2,}/g, ' ').replace(/ ([,.!?])/g, '$1').trim();
}

export function pickReply(replies: string[], random: () => number = Math.random): string | null {
  if (replies.length === 0) return null;
  return replies[Math.min(replies.length - 1, Math.floor(random() * replies.length))];
}

/** DMs a plan can send per calendar month (UTC). Mirrors apps/api auto-reply.constants.ts. */
export const MONTHLY_DM_LIMITS: Record<string, number> = {
  starter: 1000,
  creator: 5000,
  pro: 20000,
  business: 100000,
};

export function monthlyLimit(tier: string | null | undefined): number {
  return MONTHLY_DM_LIMITS[tier ?? ''] ?? MONTHLY_DM_LIMITS.starter;
}

export function monthStartIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}
