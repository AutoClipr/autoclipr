-- AI usage tracking: one row per AI provider call, plus a price table so the
-- admin can see estimated provider cost. Safe to re-run.
--
-- Costs here are ESTIMATES from configured list prices, not invoiced amounts.
-- Credits are what users spend; these rows are what the providers charge us.

create table if not exists public.ai_usage_events (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  user_id        uuid,
  video_id       uuid,
  job_id         uuid,
  -- What the call was for: transcription | clip_analysis | hook_analysis |
  -- enhancement_analysis | voice_dubbing | copy_suggestions | assistant
  feature        text not null,
  provider       text not null,           -- openai | deepseek
  model          text not null,
  input_tokens   integer,
  output_tokens  integer,
  audio_seconds  numeric(10, 2),          -- speech-to-text
  characters     integer,                 -- text-to-speech
  status         text not null default 'success' check (status in ('success', 'error')),
  error          text,
  -- Estimated at write time from ai_model_prices; null when the model has no price.
  est_cost_usd   numeric(14, 6)
);

create index if not exists idx_ai_usage_created  on public.ai_usage_events (created_at desc);
create index if not exists idx_ai_usage_user     on public.ai_usage_events (user_id, created_at desc);
create index if not exists idx_ai_usage_video    on public.ai_usage_events (video_id);
alter table public.ai_usage_events enable row level security;

-- USD list prices per model. Edited from Admin → AI Usage; changes are audited.
create table if not exists public.ai_model_prices (
  model                 text primary key,
  provider              text not null,
  input_per_1m_tokens   numeric(12, 4),
  output_per_1m_tokens  numeric(12, 4),
  per_audio_minute      numeric(12, 6),
  per_1m_characters     numeric(12, 4),
  updated_at            timestamptz not null default now(),
  updated_by            uuid
);
alter table public.ai_model_prices enable row level security;

-- Published list prices at the time of writing; check and update them in the admin.
insert into public.ai_model_prices (model, provider, input_per_1m_tokens, output_per_1m_tokens, per_audio_minute, per_1m_characters) values
  ('gpt-4o',          'openai', 2.50, 10.00, null,  null),
  ('gpt-4o-mini',     'openai', 0.15, 0.60,  null,  null),
  ('whisper-1',       'openai', null, null,  0.006, null),
  ('gpt-4o-mini-tts', 'openai', null, null,  null,  15.00),
  ('tts-1',           'openai', null, null,  null,  15.00)
on conflict (model) do nothing;

-- Ledger queries by date and reason.
create index if not exists idx_credit_tx_created on public.credit_transactions (created_at desc);
create index if not exists idx_credit_tx_reference on public.credit_transactions (reference_id);
create index if not exists idx_jobs_video on public.processing_jobs (video_id);
create index if not exists idx_jobs_created on public.processing_jobs (created_at desc);
