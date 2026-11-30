-- 043: Country for each user (ISO 3166-1 alpha-2, e.g. "IN"), from IP
-- geolocation the first time they're seen signed in. Set once, never
-- overwritten, so it reflects where the account was first used.
-- Approximate by nature (VPNs, travel). Run as postgres.

alter table public.profiles
  add column if not exists country text,
  add column if not exists country_set_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_country_iso2') then
    alter table public.profiles
      add constraint profiles_country_iso2 check (country is null or country ~ '^[A-Z]{2}$');
  end if;
end $$;

create index if not exists profiles_country_idx on public.profiles (country) where country is not null;
