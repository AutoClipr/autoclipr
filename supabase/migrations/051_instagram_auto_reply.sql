-- Instagram Auto-Reply (comment-to-DM).
--
-- One connected Instagram professional account per user (Instagram API with
-- Instagram Login). Automations watch comments on a post/reel and answer with a
-- private reply (DM) plus an optional public reply. Every DM links through a
-- tracked AutoClipr redirect so clicks can be counted.
--
-- Access tokens live in instagram_account_tokens, which has RLS enabled and no
-- policies: only the service role (API / workers) can read them.

-- ── Accounts ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_accounts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  ig_user_id TEXT NOT NULL UNIQUE,
  username TEXT,
  name TEXT,
  account_type TEXT,
  profile_picture_url TEXT,
  -- connected | disconnected | token_revoked
  status TEXT NOT NULL DEFAULT 'connected',
  webhook_subscribed BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.instagram_account_tokens (
  account_id UUID PRIMARY KEY REFERENCES public.instagram_accounts(id) ON DELETE CASCADE,
  access_token TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ,
  scopes TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Media cache (posts / reels shown in the wizard) ─────────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_media (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.instagram_accounts(id) ON DELETE CASCADE,
  ig_media_id TEXT NOT NULL,
  media_type TEXT,
  media_product_type TEXT,
  caption TEXT,
  permalink TEXT,
  thumbnail_url TEXT,
  posted_at TIMESTAMPTZ,
  like_count INTEGER,
  comments_count INTEGER,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, ig_media_id)
);
CREATE INDEX IF NOT EXISTS idx_instagram_media_account_posted
  ON public.instagram_media(account_id, posted_at DESC);

-- ── Automations ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_automations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.instagram_accounts(id) ON DELETE CASCADE,
  -- draft | active | paused | archived
  status TEXT NOT NULL DEFAULT 'draft',
  -- Why it was paused by the system (e.g. token_revoked); NULL when paused by the user.
  paused_reason TEXT,
  -- specific_media | all_media | next_media
  media_scope TEXT NOT NULL DEFAULT 'specific_media',
  ig_media_id TEXT,
  media_thumbnail_url TEXT,
  media_caption TEXT,
  media_permalink TEXT,
  -- any | keywords
  trigger_type TEXT NOT NULL DEFAULT 'any',
  -- contains | exact
  match_mode TEXT NOT NULL DEFAULT 'contains',
  whole_word BOOLEAN NOT NULL DEFAULT FALSE,
  dm_text TEXT NOT NULL CHECK (char_length(dm_text) BETWEEN 1 AND 640),
  button_label TEXT NOT NULL CHECK (char_length(button_label) BETWEEN 1 AND 20),
  public_replies_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  -- url | resource
  destination_type TEXT NOT NULL DEFAULT 'url',
  destination_url TEXT NOT NULL,
  destination_label TEXT,
  -- Public slug of the tracked redirect: /api/v1/instagram-auto-reply/r/<slug>
  link_slug TEXT NOT NULL UNIQUE,
  -- Lower runs first. Instagram allows one DM per comment, so the first match wins.
  priority INTEGER NOT NULL DEFAULT 0,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  CHECK (media_scope IN ('specific_media', 'all_media', 'next_media')),
  CHECK (trigger_type IN ('any', 'keywords')),
  CHECK (match_mode IN ('contains', 'exact')),
  CHECK (destination_type IN ('url', 'resource'))
);
CREATE INDEX IF NOT EXISTS idx_instagram_automations_account_status
  ON public.instagram_automations(account_id, status, priority);
CREATE INDEX IF NOT EXISTS idx_instagram_automations_user
  ON public.instagram_automations(user_id, status, priority);

CREATE TABLE IF NOT EXISTS public.instagram_automation_keywords (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  automation_id UUID NOT NULL REFERENCES public.instagram_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL CHECK (char_length(keyword) BETWEEN 1 AND 100),
  -- include | exclude
  kind TEXT NOT NULL DEFAULT 'include' CHECK (kind IN ('include', 'exclude'))
);
CREATE INDEX IF NOT EXISTS idx_instagram_keywords_automation
  ON public.instagram_automation_keywords(automation_id);

CREATE TABLE IF NOT EXISTS public.instagram_automation_replies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  automation_id UUID NOT NULL REFERENCES public.instagram_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_instagram_replies_automation
  ON public.instagram_automation_replies(automation_id);

-- ── Link clicks ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_link_clicks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  automation_id UUID NOT NULL REFERENCES public.instagram_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- SHA-256 of IP + daily salt; never the raw address.
  visitor_hash TEXT,
  user_agent TEXT,
  referer TEXT
);
CREATE INDEX IF NOT EXISTS idx_instagram_link_clicks_automation
  ON public.instagram_link_clicks(automation_id, clicked_at DESC);

-- ── Comment events (one row per comment per account) ────────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_comment_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.instagram_accounts(id) ON DELETE CASCADE,
  ig_comment_id TEXT NOT NULL,
  ig_media_id TEXT,
  commenter_id TEXT,
  commenter_username TEXT,
  comment_text TEXT,
  -- received | processing | ignored_owner | no_match | limit_reached | processed | failed
  status TEXT NOT NULL DEFAULT 'received',
  matched_automation_id UUID REFERENCES public.instagram_automations(id) ON DELETE SET NULL,
  error_message TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (account_id, ig_comment_id)
);
CREATE INDEX IF NOT EXISTS idx_instagram_comment_events_automation
  ON public.instagram_comment_events(matched_automation_id);
CREATE INDEX IF NOT EXISTS idx_instagram_comment_events_user
  ON public.instagram_comment_events(user_id, received_at DESC);

-- ── Message logs (private DM + public reply attempts) ───────────────────────
CREATE TABLE IF NOT EXISTS public.instagram_message_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.instagram_accounts(id) ON DELETE CASCADE,
  automation_id UUID REFERENCES public.instagram_automations(id) ON DELETE SET NULL,
  comment_event_id UUID REFERENCES public.instagram_comment_events(id) ON DELETE SET NULL,
  ig_comment_id TEXT NOT NULL,
  -- private_reply | public_reply
  kind TEXT NOT NULL CHECK (kind IN ('private_reply', 'public_reply')),
  -- pending   created, not attempted yet
  -- sending   request in flight; if a worker dies here the outcome is unknown,
  --           so a later attempt treats it as unknown and does not resend
  -- retry     Instagram refused for a transient reason (rate limit): safe to resend
  -- sent | failed (definitive) | unknown (timeout / 5xx: never resent)
  status TEXT NOT NULL DEFAULT 'pending',
  recipient_id TEXT,
  ig_message_id TEXT,
  error_code TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Never process a comment twice for one automation.
  UNIQUE (automation_id, ig_comment_id, kind)
);
-- Instagram allows one private reply per comment, whatever the automation.
CREATE UNIQUE INDEX IF NOT EXISTS uq_instagram_message_logs_one_dm_per_comment
  ON public.instagram_message_logs(account_id, ig_comment_id) WHERE kind = 'private_reply';
CREATE INDEX IF NOT EXISTS idx_instagram_message_logs_user_sent
  ON public.instagram_message_logs(user_id, kind, status, sent_at);
CREATE INDEX IF NOT EXISTS idx_instagram_message_logs_mid
  ON public.instagram_message_logs(ig_message_id);

-- ── Per-automation counts ───────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.instagram_automation_stats
WITH (security_invoker = true) AS
SELECT
  a.id AS automation_id,
  a.user_id,
  (SELECT COUNT(*) FROM public.instagram_comment_events e WHERE e.matched_automation_id = a.id) AS matched,
  (SELECT COUNT(*) FROM public.instagram_message_logs m
     WHERE m.automation_id = a.id AND m.kind = 'private_reply' AND m.status = 'sent') AS sends,
  (SELECT COUNT(*) FROM public.instagram_message_logs m
     WHERE m.automation_id = a.id AND m.kind = 'private_reply' AND m.seen_at IS NOT NULL) AS views,
  (SELECT COUNT(*) FROM public.instagram_link_clicks c WHERE c.automation_id = a.id) AS clicks
FROM public.instagram_automations a;

-- ── RLS: users can read their own rows; writes go through the API ───────────
ALTER TABLE public.instagram_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_account_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_automation_keywords ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_automation_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_link_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_comment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_message_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own instagram accounts" ON public.instagram_accounts;
CREATE POLICY "Users read own instagram accounts" ON public.instagram_accounts
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram media" ON public.instagram_media;
CREATE POLICY "Users read own instagram media" ON public.instagram_media
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram automations" ON public.instagram_automations;
CREATE POLICY "Users read own instagram automations" ON public.instagram_automations
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram keywords" ON public.instagram_automation_keywords;
CREATE POLICY "Users read own instagram keywords" ON public.instagram_automation_keywords
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram replies" ON public.instagram_automation_replies;
CREATE POLICY "Users read own instagram replies" ON public.instagram_automation_replies
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram link clicks" ON public.instagram_link_clicks;
CREATE POLICY "Users read own instagram link clicks" ON public.instagram_link_clicks
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram comment events" ON public.instagram_comment_events;
CREATE POLICY "Users read own instagram comment events" ON public.instagram_comment_events
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users read own instagram message logs" ON public.instagram_message_logs;
CREATE POLICY "Users read own instagram message logs" ON public.instagram_message_logs
  FOR SELECT USING (auth.uid() = user_id);
-- instagram_account_tokens: no policy on purpose (service role only).
