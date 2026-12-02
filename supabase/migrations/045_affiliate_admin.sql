-- Affiliate admin: configurable commission tiers, per-affiliate rate overrides
-- and payout review fields. Safe to re-run.

create table if not exists public.affiliate_commission_tiers (
  id               text        primary key,
  name             text        not null,
  min_conversions  integer     not null check (min_conversions >= 0),
  max_conversions  integer     check (max_conversions is null or max_conversions >= min_conversions),
  rate             integer     not null check (rate between 1 and 90),
  sort             integer     not null default 0,
  updated_at       timestamptz not null default now()
);

-- Seed with the rates the program has used so far.
insert into public.affiliate_commission_tiers (id, name, min_conversions, max_conversions, rate, sort) values
  ('starter', 'Starter', 0, 5, 30, 1),
  ('growth',  'Growth',  6, 20, 35, 2),
  ('elite',   'Elite',   21, null, 40, 3)
on conflict (id) do nothing;

-- Only the service role (API) reads or writes tiers.
alter table public.affiliate_commission_tiers enable row level security;

-- An admin-set rate that replaces the tier rate for one affiliate (null = use tiers).
alter table public.affiliates
  add column if not exists commission_rate_override integer
    check (commission_rate_override is null or commission_rate_override between 1 and 90);

-- Payout review. Statuses: pending | approved | processing | paid | failed | rejected
alter table public.affiliate_payouts add column if not exists reviewed_at  timestamptz;
alter table public.affiliate_payouts add column if not exists reviewed_by  uuid;
alter table public.affiliate_payouts add column if not exists admin_note   text;
alter table public.affiliate_payouts add column if not exists reference    text;
alter table public.affiliate_payouts add column if not exists updated_at   timestamptz not null default now();

create index if not exists idx_referrals_created   on public.referrals (created_at);
create index if not exists idx_commissions_created on public.affiliate_commissions (created_at);
create index if not exists idx_payouts_status      on public.affiliate_payouts (status, created_at desc);
