-- 032: RLS and grant hardening.
-- Why: the Supabase API is public. anon could write to every public table, TRUNCATE
-- ignores RLS, three tables had no RLS (platform_connections holds OAuth tokens),
-- and handle_new_user was executable by anon.
-- The NestJS API uses the service_role key, which bypasses RLS, so it is not affected.

-- 1. Enable RLS on the three unprotected tables. No policies: anon and authenticated
--    see no rows. Only the service role (API, workers) can read or write them.
alter table public.clip_publications enable row level security;
alter table public.platform_connections enable row level security;
alter table public.processing_jobs enable row level security;

-- 2. anon: no writes and no truncation on any public table. Reads stay governed by RLS.
do $$
declare
  r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from anon', r.tablename);
    -- authenticated: TRUNCATE, REFERENCES and TRIGGER are never needed by clients.
    -- INSERT/UPDATE/DELETE stay, but RLS policies decide what is allowed.
    execute format('revoke truncate, references, trigger on public.%I from authenticated', r.tablename);
  end loop;
end
$$;

-- 3. Trigger function: not callable over the API. Pin search_path (SECURITY DEFINER).
revoke execute on function public.handle_new_user() from public, anon, authenticated;
alter function public.handle_new_user() set search_path = public, pg_temp;
