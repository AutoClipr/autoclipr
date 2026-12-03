-- Platform feature settings: admin-controlled switches read by the API at
-- request time, so toggling a feature needs no deploy or restart.
-- One row per settings group; `value` is validated by the API before saving.
-- Safe to re-run.

create table if not exists public.platform_feature_settings (
  key               text primary key,
  value             jsonb not null,
  updated_at        timestamptz not null default now(),
  updated_by        uuid,
  updated_by_email  text
);

-- Only the API (service role) reads or writes this table.
alter table public.platform_feature_settings enable row level security;

-- Video input methods on the Create page. Everything on by default, which is
-- the behaviour before this table existed.
insert into public.platform_feature_settings (key, value)
values (
  'video_sources',
  '{
    "urlImport": {
      "enabled": true,
      "providers": { "youtube": true, "vimeo": true, "loom": true, "googleDrive": true, "directMp4": true }
    },
    "localUpload": { "enabled": true }
  }'::jsonb
)
on conflict (key) do nothing;
