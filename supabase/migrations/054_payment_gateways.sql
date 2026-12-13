-- 054: Multiple payment gateways (Dodo Payments + Razorpay). Safe to re-run.
--
-- * payment_gateways: central, admin-editable config per provider. The API
--   reads it (cached, invalidated on change) to decide which gateways appear
--   at checkout. Credentials are NEVER stored here; they stay in env vars.
-- * payment_settings: key/value settings, starting with default routing.
-- * payment_gateway_audit_log: one row per admin change to the above.
-- * payment_webhook_events: idempotency log for provider webhooks.
-- * payment_orders: one-time gateway orders (Razorpay) awaiting verification.
-- * Provider columns on user_subscriptions / billing_transactions, with
--   every existing row backfilled as 'dodo'.
--
-- Only the API (service role) touches these tables; the workers do not, so
-- no grants for the workers' role are needed. Run as postgres.

create table if not exists public.payment_gateways (
  provider              text primary key check (provider in ('dodo', 'razorpay')),
  display_name          text not null,
  enabled               boolean not null default false,
  checkout_enabled      boolean not null default false,
  priority              integer not null default 100 check (priority between 1 and 1000),
  supported_currencies  text[] not null default '{}',
  -- Empty = every country.
  supported_countries   text[] not null default '{}',
  payment_types         text[] not null default '{}',
  refunds_enabled       boolean not null default false,
  last_success_at       timestamptz,
  last_webhook_at       timestamptz,
  last_error            text,
  last_error_at         timestamptz,
  last_test_at          timestamptz,
  last_test_ok          boolean,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  updated_by            uuid,
  updated_by_email      text
);

-- Dodo keeps exactly its current role; Razorpay starts switched off.
insert into public.payment_gateways
  (provider, display_name, enabled, checkout_enabled, priority, supported_currencies, supported_countries, payment_types, refunds_enabled)
values
  ('dodo', 'Dodo Payments', true, true, 1, '{INR}', '{}', '{subscription}', false),
  ('razorpay', 'Razorpay', false, false, 2, '{INR}', '{IN}', '{one_time}', true)
on conflict (provider) do nothing;

create table if not exists public.payment_settings (
  key               text primary key,
  value             jsonb not null,
  updated_at        timestamptz not null default now(),
  updated_by        uuid,
  updated_by_email  text
);

insert into public.payment_settings (key, value)
values ('default_routing', '"auto"'::jsonb)
on conflict (key) do nothing;

create table if not exists public.payment_gateway_audit_log (
  id           uuid primary key default gen_random_uuid(),
  provider     text,              -- null for global settings such as routing
  action       text not null,
  previous     jsonb,
  next         jsonb,
  actor_id     uuid,
  actor_email  text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_payment_gateway_audit_created
  on public.payment_gateway_audit_log (created_at desc);

create table if not exists public.payment_webhook_events (
  id            uuid primary key default gen_random_uuid(),
  provider      text not null,
  event_id      text not null,
  event_type    text not null,
  status        text not null default 'processing' check (status in ('processing', 'processed', 'ignored')),
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  unique (provider, event_id)
);

create table if not exists public.payment_orders (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references public.profiles(id) on delete cascade,
  provider             text not null,
  provider_order_id    text not null,
  provider_payment_id  text,
  plan_id              text not null,
  billing_period       text not null check (billing_period in ('monthly', 'yearly')),
  amount_minor         integer not null check (amount_minor > 0),
  currency             text not null,
  coupon_code          text,
  status               text not null default 'created'
                       check (status in ('created', 'paid', 'failed', 'refunded', 'partially_refunded')),
  -- Set once when credits/plan are granted; the guard for exactly-once activation.
  activated_at         timestamptz,
  refunded_amount_minor integer not null default 0,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (provider, provider_order_id)
);
create index if not exists idx_payment_orders_user on public.payment_orders (user_id, created_at desc);

alter table public.user_subscriptions
  add column if not exists payment_provider text not null default 'dodo',
  add column if not exists provider_subscription_id text,
  add column if not exists provider_payment_id text,
  add column if not exists provider_order_id text;

alter table public.billing_transactions
  add column if not exists payment_provider text not null default 'dodo',
  add column if not exists provider_payment_id text,
  add column if not exists provider_order_id text,
  add column if not exists provider_subscription_id text;

-- Backfill: every existing record came from Dodo.
update public.user_subscriptions
   set provider_subscription_id = stripe_subscription_id
 where provider_subscription_id is null and stripe_subscription_id is not null;
update public.user_subscriptions set payment_provider = 'dodo' where payment_provider is null;
update public.billing_transactions set payment_provider = 'dodo' where payment_provider is null;

alter table public.payment_gateways enable row level security;
alter table public.payment_settings enable row level security;
alter table public.payment_gateway_audit_log enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.payment_orders enable row level security;
-- No policies: only the service role (API) reads or writes them.
