-- Account-level analytics for connected social accounts (Social Accounts page).
-- One row per sync. The newest row per account is the cache; older rows feed
-- the growth charts. A metric that the platform doesn't expose is NULL, never 0.

CREATE TABLE IF NOT EXISTS public.social_account_snapshots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  account_id TEXT,
  followers BIGINT,
  published_videos BIGINT,
  lifetime_views BIGINT,
  account_posts BIGINT,
  autoclipr_published BIGINT,
  autoclipr_views BIGINT,
  -- Which source each metric came from and why one is missing.
  details JSONB NOT NULL DEFAULT '{}',
  -- 'ok' | 'partial' | 'reconnect' | 'error'
  sync_status TEXT NOT NULL DEFAULT 'ok',
  error_message TEXT,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_social_account_snapshots_user_platform
  ON public.social_account_snapshots (user_id, platform, captured_at DESC);

ALTER TABLE public.social_account_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS social_account_snapshots_select_own ON public.social_account_snapshots;
CREATE POLICY social_account_snapshots_select_own ON public.social_account_snapshots
  FOR SELECT USING (auth.uid() = user_id);
