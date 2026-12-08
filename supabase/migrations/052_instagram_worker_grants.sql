-- Grant the workers' direct-Postgres role access to the Instagram auto-reply tables.
--
-- The workers connect with DATABASE_URL as the custom role autoclipr_worker (not the
-- Supabase service role), so it has no implicit access to tables created in 051.
-- Without this, AutoReplyProcessor fails with "permission denied for table instagram_accounts".
--
-- No-op on databases where the role does not exist (e.g. hosted Supabase using service_role).
-- RLS is enabled on these tables, so the role also needs BYPASSRLS (or its own policies);
-- check with: SELECT rolbypassrls FROM pg_roles WHERE rolname = 'autoclipr_worker';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autoclipr_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      public.instagram_accounts,
      public.instagram_account_tokens,
      public.instagram_media,
      public.instagram_automations,
      public.instagram_automation_keywords,
      public.instagram_automation_replies,
      public.instagram_link_clicks,
      public.instagram_comment_events,
      public.instagram_message_logs
    TO autoclipr_worker;
  END IF;
END
$$;
