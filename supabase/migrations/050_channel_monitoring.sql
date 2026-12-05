-- Channel monitoring: auto-detect new uploads on connected YouTube source channels.
-- Extends youtube_channels (no duplicate channel table) and adds detected_videos.

ALTER TABLE public.youtube_channels
  ADD COLUMN IF NOT EXISTS youtube_channel_id TEXT,
  ADD COLUMN IF NOT EXISTS channel_handle TEXT,
  ADD COLUMN IF NOT EXISTS subscriber_count BIGINT,
  ADD COLUMN IF NOT EXISTS video_count BIGINT,
  ADD COLUMN IF NOT EXISTS monitoring_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_error TEXT,
  ADD COLUMN IF NOT EXISTS websub_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_youtube_channels_monitoring
  ON public.youtube_channels(monitoring_enabled, last_synced_at);
CREATE INDEX IF NOT EXISTS idx_youtube_channels_yt_id
  ON public.youtube_channels(youtube_channel_id);

CREATE TABLE IF NOT EXISTS public.detected_videos (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES public.youtube_channels(id) ON DELETE CASCADE,
  youtube_video_id TEXT NOT NULL,
  title TEXT,
  description TEXT,
  thumbnail_url TEXT,
  video_url TEXT NOT NULL,
  duration_seconds INTEGER,
  view_count BIGINT,
  published_at TIMESTAMPTZ,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- available | unavailable (deleted / private / removed)
  availability TEXT NOT NULL DEFAULT 'available',
  -- The generation started from this detection. Status is derived from videos.status.
  video_id UUID REFERENCES public.videos(id) ON DELETE SET NULL,
  generation_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Idempotency key: one row per user per YouTube video.
  UNIQUE (user_id, youtube_video_id)
);

CREATE INDEX IF NOT EXISTS idx_detected_videos_user_published
  ON public.detected_videos(user_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_detected_videos_channel
  ON public.detected_videos(channel_id);
CREATE INDEX IF NOT EXISTS idx_detected_videos_video
  ON public.detected_videos(video_id);

ALTER TABLE public.detected_videos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own detected videos" ON public.detected_videos;
CREATE POLICY "Users read own detected videos" ON public.detected_videos
  FOR SELECT USING (auth.uid() = user_id);
