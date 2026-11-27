-- 041: Admin team management — role-based admin members, invitations,
-- append-only audit log, security settings and transaction-safe change RPCs.
--
-- Owners stay in the ADMIN_EMAILS env var (always Super Admin, never stored
-- here, cannot be edited from the UI). Everyone else is a row in admin_members.
-- All tables are service-role only (RLS on, no policies).

create table if not exists public.admin_members (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null,
  full_name           text,
  user_id             uuid references auth.users(id) on delete set null,
  role                text not null check (role in ('super_admin', 'admin', 'support', 'analyst', 'finance')),
  extra_permissions   text[] not null default '{}',
  status              text not null default 'invited' check (status in ('invited', 'active', 'suspended', 'revoked')),
  invite_token_hash   text,
  invite_expires_at   timestamptz,
  invited_by          uuid references auth.users(id) on delete set null,
  invited_by_email    text,
  accepted_at         timestamptz,
  sessions_revoked_at timestamptz,
  last_active_at      timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- One live record per email / per auth user; revoked rows are kept for history.
create unique index if not exists admin_members_email_live
  on public.admin_members (lower(email)) where status <> 'revoked';
create unique index if not exists admin_members_user_live
  on public.admin_members (user_id) where status <> 'revoked' and user_id is not null;
create unique index if not exists admin_members_invite_hash
  on public.admin_members (invite_token_hash) where invite_token_hash is not null;

alter table public.admin_members enable row level security;

-- Append-only audit trail of admin-management actions.
create table if not exists public.admin_audit_log (
  id           bigint generated always as identity primary key,
  actor_id     uuid,
  actor_email  text,
  target_id    uuid,
  target_email text,
  action       text not null,
  previous     jsonb,
  next         jsonb,
  ip           text,
  request_id   text,
  created_at   timestamptz not null default now()
);
create index if not exists admin_audit_log_target on public.admin_audit_log (target_id, created_at desc);
create index if not exists admin_audit_log_created on public.admin_audit_log (created_at desc);
alter table public.admin_audit_log enable row level security;

create or replace function public.admin_audit_log_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'admin_audit_log is append-only';
end $$;

drop trigger if exists admin_audit_log_no_change on public.admin_audit_log;
create trigger admin_audit_log_no_change
  before update or delete on public.admin_audit_log
  for each row execute function public.admin_audit_log_immutable();

-- Single-row security settings.
create table if not exists public.admin_settings (
  id          boolean primary key default true check (id),
  require_2fa boolean not null default false,
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);
insert into public.admin_settings (id) values (true) on conflict (id) do nothing;
alter table public.admin_settings enable row level security;

-- Strip secrets before a row goes into the audit log or back to the API.
create or replace function public.admin_member_public(m public.admin_members)
returns jsonb language sql immutable as $$
  select to_jsonb(m) - 'invite_token_hash';
$$;

-- Create an invitation and audit it in one transaction.
create or replace function public.admin_member_invite(
  p_email text, p_full_name text, p_role text, p_extra text[],
  p_token_hash text, p_expires_at timestamptz,
  p_actor_id uuid, p_actor_email text, p_ip text, p_request_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.admin_members;
begin
  insert into public.admin_members (email, full_name, role, extra_permissions, status,
    invite_token_hash, invite_expires_at, invited_by, invited_by_email)
  values (lower(trim(p_email)), nullif(trim(coalesce(p_full_name, '')), ''), p_role, coalesce(p_extra, '{}'), 'invited',
    p_token_hash, p_expires_at, p_actor_id, p_actor_email)
  returning * into v;

  insert into public.admin_audit_log (actor_id, actor_email, target_id, target_email, action, previous, next, ip, request_id)
  values (p_actor_id, p_actor_email, v.id, v.email, 'admin.invited', null, public.admin_member_public(v), p_ip, p_request_id);

  return public.admin_member_public(v);
end $$;

-- Change role / permissions / status / sessions / invite token atomically.
-- Serialised with an advisory lock so two requests can't each remove "the
-- other" last Super Admin. p_owner_count = owners from ADMIN_EMAILS.
create or replace function public.admin_member_change(
  p_id uuid, p_action text,
  p_role text, p_extra text[], p_status text,
  p_revoke_sessions boolean, p_token_hash text, p_expires_at timestamptz, p_clear_invite boolean,
  p_owner_count int,
  p_actor_id uuid, p_actor_email text, p_ip text, p_request_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old public.admin_members; v_new public.admin_members; v_left int;
begin
  perform pg_advisory_xact_lock(hashtext('public.admin_members'));

  select * into v_old from public.admin_members where id = p_id for update;
  if not found then raise exception 'ADMIN_NOT_FOUND'; end if;

  update public.admin_members set
    role                = coalesce(p_role, role),
    extra_permissions   = coalesce(p_extra, extra_permissions),
    status              = coalesce(p_status, status),
    sessions_revoked_at = case when p_revoke_sessions then now() else sessions_revoked_at end,
    invite_token_hash   = case when p_clear_invite then null when p_token_hash is not null then p_token_hash else invite_token_hash end,
    invite_expires_at   = case when p_clear_invite then null when p_expires_at is not null then p_expires_at else invite_expires_at end,
    updated_at          = now()
  where id = p_id
  returning * into v_new;

  if v_old.role = 'super_admin' and v_old.status = 'active'
     and not (v_new.role = 'super_admin' and v_new.status = 'active') then
    select count(*) into v_left from public.admin_members where role = 'super_admin' and status = 'active';
    if v_left + coalesce(p_owner_count, 0) = 0 then raise exception 'LAST_SUPER_ADMIN'; end if;
  end if;

  insert into public.admin_audit_log (actor_id, actor_email, target_id, target_email, action, previous, next, ip, request_id)
  values (p_actor_id, p_actor_email, v_new.id, v_new.email, p_action,
          public.admin_member_public(v_old), public.admin_member_public(v_new), p_ip, p_request_id);

  return public.admin_member_public(v_new);
end $$;

-- Accept an invitation: single use, unexpired, email must match the signed-in account.
create or replace function public.admin_member_accept(
  p_token_hash text, p_user_id uuid, p_email text, p_full_name text, p_ip text, p_request_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old public.admin_members; v_new public.admin_members;
begin
  select * into v_old from public.admin_members where invite_token_hash = p_token_hash for update;
  if not found then raise exception 'INVITE_INVALID'; end if;
  if v_old.status <> 'invited' then raise exception 'INVITE_INVALID'; end if;
  if v_old.invite_expires_at is null or v_old.invite_expires_at < now() then raise exception 'INVITE_EXPIRED'; end if;
  if lower(v_old.email) <> lower(trim(p_email)) then raise exception 'INVITE_EMAIL_MISMATCH'; end if;
  if exists (select 1 from public.admin_members where user_id = p_user_id and status <> 'revoked' and id <> v_old.id) then
    raise exception 'ALREADY_ADMIN';
  end if;

  update public.admin_members set
    status = 'active', user_id = p_user_id, accepted_at = now(),
    full_name = coalesce(full_name, nullif(trim(coalesce(p_full_name, '')), '')),
    invite_token_hash = null, invite_expires_at = null, updated_at = now()
  where id = v_old.id
  returning * into v_new;

  insert into public.admin_audit_log (actor_id, actor_email, target_id, target_email, action, previous, next, ip, request_id)
  values (p_user_id, v_new.email, v_new.id, v_new.email, 'admin.invite_accepted',
          public.admin_member_public(v_old), public.admin_member_public(v_new), p_ip, p_request_id);

  return public.admin_member_public(v_new);
end $$;

-- Read an admin's auth sessions (for the session list) and revoke them (force logout).
create or replace function public.admin_list_user_sessions(p_user_id uuid)
returns setof jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id,
    'created_at', s.created_at,
    'updated_at', s.updated_at,
    'aal', s.aal,
    'user_agent', to_jsonb(s) ->> 'user_agent',
    'ip', to_jsonb(s) ->> 'ip'
  )
  from auth.sessions s
  where s.user_id = p_user_id
  order by coalesce(s.updated_at, s.created_at) desc
  limit 20;
$$;

create or replace function public.admin_revoke_user_sessions(p_user_id uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from auth.sessions where user_id = p_user_id;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.admin_member_invite(text, text, text, text[], text, timestamptz, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_member_change(uuid, text, text, text[], text, boolean, text, timestamptz, boolean, int, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_member_accept(text, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_list_user_sessions(uuid) from public, anon, authenticated;
revoke all on function public.admin_revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_member_invite(text, text, text, text[], text, timestamptz, uuid, text, text, text) to service_role;
grant execute on function public.admin_member_change(uuid, text, text, text[], text, boolean, text, timestamptz, boolean, int, uuid, text, text, text) to service_role;
grant execute on function public.admin_member_accept(text, uuid, text, text, text, text) to service_role;
grant execute on function public.admin_list_user_sessions(uuid) to service_role;
grant execute on function public.admin_revoke_user_sessions(uuid) to service_role;
