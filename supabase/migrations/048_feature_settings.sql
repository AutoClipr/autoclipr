-- Centralized feature flags (Admin → Feature Management). Safe to re-run.
--
-- The API's feature catalog (apps/api/src/modules/features/feature-catalog.ts)
-- defines which keys exist and inserts any missing row on start, so new
-- features need no migration. Admins change enabled / status / credits /
-- config here; the API reads it at request time (no deploy or restart).

create table if not exists public.platform_feature_flags (
  id                uuid primary key default gen_random_uuid(),
  feature_key       text not null unique,
  name              text not null,
  description       text not null default '',
  category          text not null,
  enabled           boolean not null default true,
  status            text not null default 'standard'
                    check (status in ('standard', 'beta', 'premium', 'coming_soon')),
  -- Credits per unit (minute or clip) when the feature charges; null otherwise.
  credit_cost       integer check (credit_cost is null or (credit_cost >= 0 and credit_cost <= 1000)),
  -- Feature-specific parameters, e.g. URL providers or supported languages.
  configuration     jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  updated_by        uuid,
  updated_by_email  text
);

-- One row per change, for each feature's history panel. Changes are also
-- written to admin_audit_log for the Audit Logs page.
create table if not exists public.platform_feature_flag_history (
  id           uuid primary key default gen_random_uuid(),
  feature_key  text not null,
  action       text not null,
  previous     jsonb,
  next         jsonb,
  actor_id     uuid,
  actor_email  text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_feature_flag_history_key
  on public.platform_feature_flag_history (feature_key, created_at desc);

-- Only the API (service role) reads or writes these.
alter table public.platform_feature_flags enable row level security;
alter table public.platform_feature_flag_history enable row level security;
