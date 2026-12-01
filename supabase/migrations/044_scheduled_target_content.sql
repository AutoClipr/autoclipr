-- Per-platform content for scheduled posts (the composer keeps YouTube and
-- Instagram fields separate). Shape matches the publish job's `content`:
--   youtube:   { title, description, hashtags[], privacy, made_for_kids }
--   instagram: { caption, hashtags[], cover_offset_ms }
-- NULL = use the post's shared title/caption/hashtags (older posts).
ALTER TABLE public.scheduled_post_targets
  ADD COLUMN IF NOT EXISTS content JSONB;
