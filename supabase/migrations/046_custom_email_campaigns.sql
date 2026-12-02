-- Admin-created email campaigns, alongside the automated weekend offer.
-- Safe to re-run.
--
-- The weekend offer (type 'saturday_offer') keeps its one-campaign-per-wave
-- guarantee: the unique (type, scheduled_for) index becomes partial so it
-- still covers every automated type, while admin campaigns (type 'custom')
-- may share a date.

alter table public.email_campaigns drop constraint if exists email_campaigns_status_check;
alter table public.email_campaigns add constraint email_campaigns_status_check
  check (status in ('draft', 'scheduled', 'pending', 'running', 'completed', 'failed', 'skipped', 'cancelled'));

drop index if exists public.idx_email_campaigns_type_date;
create unique index if not exists idx_email_campaigns_type_date
  on public.email_campaigns (type, scheduled_for)
  where type <> 'custom';

alter table public.email_campaigns add column if not exists description   text;
alter table public.email_campaigns add column if not exists subject       text;
alter table public.email_campaigns add column if not exists preview_text  text;
alter table public.email_campaigns add column if not exists headline      text;
alter table public.email_campaigns add column if not exists body          text;
-- 'announcement' (no coupon) or 'offer' (shows the coupon code)
alter table public.email_campaigns add column if not exists template      text;
alter table public.email_campaigns add column if not exists cta_label     text;
-- Relative path on the web app, e.g. /pricing. Routed through click tracking.
alter table public.email_campaigns add column if not exists cta_path      text;
-- free | all | creator | pro | business
alter table public.email_campaigns add column if not exists audience      text;
-- none | weekly: a completed weekly campaign schedules its next occurrence
alter table public.email_campaigns add column if not exists recurrence    text not null default 'none';
-- Exact send time (UTC). scheduled_for stays the calendar date.
alter table public.email_campaigns add column if not exists send_at       timestamptz;
-- The admin's timezone when scheduling, for display only.
alter table public.email_campaigns add column if not exists timezone      text;
alter table public.email_campaigns add column if not exists created_by    uuid;
alter table public.email_campaigns add column if not exists updated_at    timestamptz not null default now();
alter table public.email_campaigns add column if not exists cancelled_at  timestamptz;
-- Set when a weekly campaign has scheduled its next occurrence, so it happens once.
alter table public.email_campaigns add column if not exists next_occurrence_id uuid;
-- Sender lease: only one process sends a campaign at a time.
alter table public.email_campaigns add column if not exists locked_until  timestamptz;
alter table public.email_campaigns add column if not exists last_error    text;

-- The sender's query: due admin campaigns.
create index if not exists idx_email_campaigns_due
  on public.email_campaigns (send_at)
  where type = 'custom' and status in ('scheduled', 'running');

create index if not exists idx_campaign_recipients_sent_at
  on public.email_campaign_recipients (sent_at)
  where sent_at is not null;
