-- 042: Password reset tokens (forgot-password flow).
-- Only a SHA-256 hash of each token is stored. Tokens expire after 15 minutes,
-- work once, and issuing a new one invalidates the previous ones.
-- Service-role only (RLS on, no policies). Run as postgres.

create table if not exists public.password_reset_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  token_hash   text not null unique,
  expires_at   timestamptz not null,
  used_at      timestamptz,
  requested_ip text,
  created_at   timestamptz not null default now()
);
create index if not exists password_reset_tokens_user on public.password_reset_tokens (user_id, created_at desc);
alter table public.password_reset_tokens enable row level security;

-- Issue a token: per-account rate limit, invalidate older live tokens, insert.
-- Returns false (and issues nothing) when the account asked too often.
create or replace function public.password_reset_issue(
  p_user_id uuid, p_token_hash text, p_expires_at timestamptz, p_ip text,
  p_max_per_window int, p_window interval
) returns boolean language plpgsql security definer set search_path = public as $$
declare v_recent int;
begin
  perform pg_advisory_xact_lock(hashtext('password_reset:' || p_user_id::text));

  select count(*) into v_recent from public.password_reset_tokens
   where user_id = p_user_id and created_at > now() - p_window;
  if v_recent >= p_max_per_window then return false; end if;

  update public.password_reset_tokens set used_at = now()
   where user_id = p_user_id and used_at is null;

  insert into public.password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
  values (p_user_id, p_token_hash, p_expires_at, p_ip);
  return true;
end $$;

-- Claim a token for use: valid, unexpired and unused → marked used, returns the user.
-- Returns null otherwise. Row lock makes it single-use under concurrency.
create or replace function public.password_reset_consume(p_token_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v public.password_reset_tokens;
begin
  select * into v from public.password_reset_tokens where token_hash = p_token_hash for update;
  if not found or v.used_at is not null or v.expires_at < now() then return null; end if;
  update public.password_reset_tokens set used_at = now() where id = v.id;
  return v.user_id;
end $$;

-- Give a claimed token back if setting the password failed (still bound by expiry).
create or replace function public.password_reset_release(p_token_hash text)
returns void language sql security definer set search_path = public as $$
  update public.password_reset_tokens set used_at = null
   where token_hash = p_token_hash and expires_at > now();
$$;

-- Find the account for an email (auth.users is the source of truth).
create or replace function public.password_reset_find_user(p_email text)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from auth.users where lower(email) = lower(trim(p_email)) and deleted_at is null limit 1;
$$;

revoke all on function public.password_reset_find_user(text) from public, anon, authenticated;
grant execute on function public.password_reset_find_user(text) to service_role;
revoke all on function public.password_reset_issue(uuid, text, timestamptz, text, int, interval) from public, anon, authenticated;
revoke all on function public.password_reset_consume(text) from public, anon, authenticated;
revoke all on function public.password_reset_release(text) from public, anon, authenticated;
grant execute on function public.password_reset_issue(uuid, text, timestamptz, text, int, interval) to service_role;
grant execute on function public.password_reset_consume(text) to service_role;
grant execute on function public.password_reset_release(text) to service_role;
