/** Instagram Auto-Reply (comment-to-DM): shared types and API helpers. */

import { apiFetch, type APIResponse } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";

export type IgAccount = {
  id: string;
  ig_user_id: string;
  username: string | null;
  name: string | null;
  account_type: string | null;
  profile_picture_url: string | null;
  status: "connected" | "disconnected" | "token_revoked";
  webhook_subscribed: boolean;
  last_synced_at: string | null;
  last_error: string | null;
};

export type IgMedia = {
  ig_media_id: string;
  caption: string | null;
  media_type: string | null;
  media_product_type: string | null;
  permalink: string | null;
  thumbnail_url: string | null;
  posted_at: string | null;
  like_count: number | null;
  comments_count: number | null;
};

export type MediaScope = "specific_media" | "all_media" | "next_media";
export type AutomationStatus = "draft" | "active" | "paused" | "archived";

export type Automation = {
  id: string;
  status: AutomationStatus;
  paused_reason: string | null;
  media_scope: MediaScope;
  ig_media_id: string | null;
  media_thumbnail_url: string | null;
  media_caption: string | null;
  media_permalink: string | null;
  trigger_type: "any" | "keywords";
  match_mode: "contains" | "exact";
  whole_word: boolean;
  keywords: string[];
  exclude_keywords: string[];
  dm_text: string;
  button_label: string;
  public_replies_enabled: boolean;
  public_replies: string[];
  destination_type: "url" | "resource";
  destination_url: string;
  destination_label: string | null;
  tracked_url: string;
  priority: number;
  created_at: string;
  stats: { matched: number; sends: number; views: number; clicks: number };
};

export type Overview = {
  account: IgAccount | null;
  plan: { id: string; name: string; paid_scopes: boolean };
  usage: { used: number; limit: number; resets_at: string };
  stats: {
    automations: number;
    active: number;
    comments_matched: number;
    dms_sent: number;
    link_clicks: number;
    ctr: number;
  };
  automations: Automation[];
};

export type AutomationDraft = {
  media_scope: MediaScope;
  ig_media_id: string | null;
  trigger_type: "any" | "keywords";
  match_mode: "contains" | "exact";
  whole_word: boolean;
  keywords: string[];
  exclude_keywords: string[];
  dm_text: string;
  button_label: string;
  public_replies_enabled: boolean;
  public_replies: string[];
  destination_type: "url" | "resource";
  destination_url: string;
  destination_label: string;
};

export const DM_MAX = 640;
export const BUTTON_MAX = 20;
export const REPLY_MAX = 300;
export const MAX_REPLIES = 4;
export const DEFAULT_REPLIES = ["check your dms!", "messaged you! 💌", "it's in your dms 🖤", "answered via dm 👍"];

export function emptyDraft(): AutomationDraft {
  return {
    media_scope: "specific_media",
    ig_media_id: null,
    trigger_type: "any",
    match_mode: "contains",
    whole_word: false,
    keywords: [],
    exclude_keywords: [],
    dm_text: "Hey {{username}}, thanks for reaching out! ❤️ Check out this link 👇",
    button_label: "Check it out 🚀",
    public_replies_enabled: false,
    public_replies: [...DEFAULT_REPLIES],
    destination_type: "url",
    destination_url: "",
    destination_label: "",
  };
}

export function draftFrom(a: Automation): AutomationDraft {
  return {
    media_scope: a.media_scope,
    ig_media_id: a.ig_media_id,
    trigger_type: a.trigger_type,
    match_mode: a.match_mode,
    whole_word: a.whole_word,
    keywords: a.keywords,
    exclude_keywords: a.exclude_keywords,
    dm_text: a.dm_text,
    button_label: a.button_label,
    public_replies_enabled: a.public_replies_enabled,
    public_replies: a.public_replies.length > 0 ? a.public_replies : [...DEFAULT_REPLIES],
    destination_type: a.destination_type,
    destination_url: a.destination_url,
    destination_label: a.destination_label ?? "",
  };
}

/** Length in code points, the way the database counts it (an emoji is one, a flag is two). */
export function charCount(s: string): number {
  return Array.from(s).length;
}

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** Preview of the DM as a commenter named "username" would see it. */
export function previewDm(text: string, username = "username"): string {
  return text.replace(/\{\{\s*username\s*\}\}/gi, `@${username}`);
}

export async function autoReplyApi<T>(path: string, init: RequestInit = {}): Promise<APIResponse<T>> {
  const token = await getAccessToken();
  if (!token) return { success: false, error: { code: "AUTH", message: "Your session expired. Sign in again." } };
  return apiFetch<T>(`/api/v1/instagram-auto-reply${path}`, { ...init, token, skipGlobalLoader: true });
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat("en", { notation: n >= 10000 ? "compact" : "standard" }).format(n);
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
