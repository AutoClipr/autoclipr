-- Instagram Auto-Reply: second connect path through Facebook Login for Business.
--
-- Phones can't finish the Instagram Login flow (iOS hands instagram.com to the
-- Instagram app), so they connect through Facebook instead. That path stores a
-- Page access token, which is used against graph.facebook.com with the Page id.
--
--   auth_provider  'instagram' (Instagram Login, graph.instagram.com) or
--                  'facebook'  (Facebook Login for Business, graph.facebook.com)
--   page_id        the Facebook Page linked to the Instagram account ('facebook' only)
--
-- New columns on an existing table inherit its table-level grants, so the
-- workers' role (autoclipr_worker, granted in 052) needs no new GRANT.

ALTER TABLE public.instagram_account_tokens
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'instagram',
  ADD COLUMN IF NOT EXISTS page_id TEXT;

ALTER TABLE public.instagram_account_tokens
  DROP CONSTRAINT IF EXISTS instagram_account_tokens_auth_provider_check;
ALTER TABLE public.instagram_account_tokens
  ADD CONSTRAINT instagram_account_tokens_auth_provider_check
  CHECK (auth_provider IN ('instagram', 'facebook'));
