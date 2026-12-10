import type { PlanId } from '../../common/plans';

/** BullMQ queue the workers consume. Must match apps/workers/src/jobs.constants.ts. */
export const AUTO_REPLY_QUEUE = 'instagram_auto_reply';
export const AUTO_REPLY_COMMENT_JOB = 'comment';

/** Instagram API with Instagram Login. */
export const IG_GRAPH = 'https://graph.instagram.com/v21.0';
export const IG_GRAPH_ROOT = 'https://graph.instagram.com';
export const IG_OAUTH_AUTHORIZE = 'https://api.instagram.com/oauth/authorize';
export const IG_OAUTH_TOKEN = 'https://api.instagram.com/oauth/access_token';

/** Facebook Login for Business (mobile connect path; avoids the Instagram app's universal links). */
export const FB_GRAPH = 'https://graph.facebook.com/v21.0';
export const FB_OAUTH_DIALOG = 'https://www.facebook.com/v21.0/dialog/oauth';
export const FB_AUTO_REPLY_SCOPES = [
  'instagram_basic',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'business_management',
] as const;

export const AUTO_REPLY_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
] as const;

/** Webhook fields the account is subscribed to. */
export const WEBHOOK_FIELDS = ['comments', 'messages', 'messaging_seen'] as const;

export const DM_MAX = 640;
export const BUTTON_MAX = 20;
export const PUBLIC_REPLY_MAX = 300;
export const MAX_PUBLIC_REPLIES = 4;
export const MAX_KEYWORDS = 20;

export const DEFAULT_PUBLIC_REPLIES = [
  'check your dms!',
  'messaged you! 💌',
  "it's in your dms 🖤",
  'answered via dm 👍',
];

/** DMs a plan can send per calendar month (UTC). The workers enforce the same numbers. */
export const MONTHLY_DM_LIMITS: Record<PlanId, number> = {
  starter: 1000,
  creator: 5000,
  pro: 20000,
  business: 100000,
};

/** "All posts" and "Next post" scopes need a paid plan. */
export const PAID_SCOPES = ['all_media', 'next_media'] as const;

/** Refresh long-lived tokens that expire within this window. */
export const TOKEN_REFRESH_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;
