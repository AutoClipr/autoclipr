-- One-off: make kkmaurya.0095@gmail.com an active Super Admin.
-- Run as postgres AFTER 041_admin_team.sql. Safe to run more than once.
-- The account must already exist (signed up at least once).

do $$
declare
  v_email   text := 'kkmaurya.0095@gmail.com';
  v_user_id uuid;
  v_name    text;
  v_member  public.admin_members;
begin
  select id, coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name')
    into v_user_id, v_name
  from auth.users
  where lower(email) = v_email;

  if v_user_id is null then
    raise exception 'No AutoClipr account for % — sign up first, then run this again.', v_email;
  end if;

  -- Already a live admin? Promote / reactivate instead of inserting a duplicate.
  update public.admin_members
     set role = 'super_admin', status = 'active', user_id = v_user_id,
         accepted_at = coalesce(accepted_at, now()),
         invite_token_hash = null, invite_expires_at = null, updated_at = now()
   where lower(email) = v_email and status <> 'revoked'
  returning * into v_member;

  if v_member.id is null then
    insert into public.admin_members (email, full_name, user_id, role, status, accepted_at)
    values (v_email, v_name, v_user_id, 'super_admin', 'active', now())
    returning * into v_member;
  end if;

  insert into public.admin_audit_log (actor_id, actor_email, target_id, target_email, action, previous, next)
  values (v_user_id, v_email, v_member.id, v_email, 'admin.seeded_super_admin', null, public.admin_member_public(v_member));

  raise notice 'Super Admin ready: % (member %)', v_email, v_member.id;
end $$;

-- Check
select id, email, role, status, user_id, accepted_at
from public.admin_members
where lower(email) = 'kkmaurya.0095@gmail.com';
