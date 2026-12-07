import {
  beginApiLoading,
  endApiLoading,
} from "./api-loading-store";
import { shouldSkipGlobalApiLoader } from "./api-loading";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";

export type APIResponse<T> = {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
  meta?: { page: number; limit: number; total: number; has_more: boolean };
};

export type ApiFetchOptions = RequestInit & {
  token?: string;
  /** Skip the global overlay loader for this request. */
  skipGlobalLoader?: boolean;
};

export async function apiFetch<T>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<APIResponse<T>> {
  const { token, skipGlobalLoader, ...init } = options;
  const headers: HeadersInit = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string>),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const trackLoader =
    typeof window !== "undefined" &&
    !shouldSkipGlobalApiLoader(path, skipGlobalLoader);

  if (trackLoader) beginApiLoading();

  try {
    const res = await fetch(`${API_URL}${path}`, { ...init, headers });
    const body = await res.json().catch(() => null);
    if (body && typeof body === "object" && "success" in body) {
      return body as APIResponse<T>;
    }
    const fallbackMessage =
      (body as { message?: string } | null)?.message ??
      (res.ok ? "Unexpected API response." : `Request failed (${res.status}).`);
    return {
      success: false,
      error: { code: `HTTP_${res.status}`, message: fallbackMessage },
    };
  } catch {
    // API unreachable (down, offline, DNS). Report it like any other failure
    // instead of throwing, so one failed request (e.g. the navbar's profile
    // lookup during server render) can't crash the whole page.
    return {
      success: false,
      error: { code: "NETWORK_ERROR", message: "Couldn't reach AutoClipr. Check your connection and try again." },
    };
  } finally {
    if (trackLoader) endApiLoading();
  }
}

export interface Profile {
  id: string;
  email: string;
  full_name?: string;
  avatar_url?: string;
  phone?: string | null;
  credits: number;
  subscription_tier: string;
  clip_credit_cost?: number;
  email_notifications_enabled?: boolean;
}

export interface Video {
  id: string;
  title: string;
  status: string;
  storage_path: string;
  thumbnail_url?: string;
  duration_seconds?: number;
  source_url?: string;
  source_type?: string;
  analysis?: Record<string, unknown>;
  created_at: string;
  /** All clips made from this video (album size), from the API. */
  clip_count?: number;
}

export interface ViralMetrics {
  hook_strength?: number;
  engagement_prediction?: number;
  retention_prediction?: number;
  social_share_potential?: number;
}

export interface Clip {
  id: string;
  video_id: string;
  title: string;
  status: string;
  start_time_ms: number;
  end_time_ms: number;
  thumbnail_url?: string | null;
  download_url?: string | null;
  /** Signed URL of the clip's subtitle file, when it has captions. */
  subtitle_url?: string | null;
  /** Title of the source video (list responses only). */
  video_title?: string | null;
  ai_score?: number;
  viral_score?: number;
  duration_seconds?: number;
  caption_style?: string;
  caption_language?: string;
  platform_targets?: string[];
  export_quality?: string;
  viral_metrics?: ViralMetrics;
  aspect_ratio: string;
  created_at: string;
  publications?: ClipPublication[];
}

export interface ClipPublication {
  id: string;
  clip_id: string;
  platform: string;
  status: string;
  platform_post_id?: string | null;
  platform_post_url?: string | null;
  error_message?: string | null;
  posted_at?: string | null;
}

export interface PlatformConnection {
  id: string;
  platform: string;
  platform_label?: string;
  account_name?: string | null;
  auth_status: string;
  can_post?: boolean;
  has_tokens?: boolean;
  oauth_available?: boolean;
  /** Connected account's profile picture, when the platform provides one. */
  avatar_url?: string | null;
}

export interface VideoPipeline {
  video_id: string;
  title: string;
  status: string;
  source_url: string | null;
  source_type?: string;
  current_step: number | null;
  progress_percent: number;
  /** ISO time the job is expected to finish; null until there's enough progress to estimate. */
  estimated_completion_at?: string | null;
  steps: Array<{
    id: string;
    label: string;
    status: "pending" | "active" | "completed" | "failed";
    checks?: string[];
  }>;
  clips_created: number;
  analysis?: Record<string, unknown>;
  queue_state?: string | null;
  queue_hint?: string | null;
  error_message?: string | null;
  job?: { id?: string; type?: string; status: string; error?: string };
}

export interface YoutubeChannel {
  id: string;
  channel_url: string;
  channel_name: string;
  thumbnail_url?: string;
  is_trial_channel: boolean;
  created_at: string;
  youtube_channel_id?: string | null;
  channel_handle?: string | null;
  subscriber_count?: number | null;
  video_count?: number | null;
  monitoring_enabled?: boolean;
  last_synced_at?: string | null;
  sync_error?: string | null;
  websub_expires_at?: string | null;
}

export type DetectedStatus = "new" | "processing" | "generated" | "failed" | "unavailable";

export interface DetectedVideo {
  id: string;
  channel_id: string;
  youtube_video_id: string;
  title: string | null;
  description: string | null;
  thumbnail_url: string | null;
  video_url: string;
  duration_seconds: number | null;
  view_count: number | null;
  published_at: string | null;
  detected_at: string;
  video_id: string | null;
  status: DetectedStatus;
  clip_count: number;
  channel_name: string | null;
  channel_thumbnail_url: string | null;
  max_quality?: string | null;
}

export interface DetectedVideoPage {
  items: DetectedVideo[];
  total: number;
  page: number;
  page_size: number;
  counts: Record<"all" | DetectedStatus, number>;
}

export interface ChannelsOverview {
  connected_channels: number;
  monitored_channels: number;
  detected_videos: number;
  clips_generated: number;
  awaiting_generation: number;
  processing: number;
  push_enabled: boolean;
  last_synced_at: string | null;
}

export interface AnalyticsOverview {
  summary: {
    posted_count: number;
    failed_count: number;
    pending_count: number;
    total_views: number;
    total_likes: number;
    connected_platforms_count: number;
  };
  connected_platforms: Array<{
    platform: string;
    platform_label: string;
    account_name?: string | null;
    auth_status: string;
    can_post: boolean;
    metrics_supported: boolean;
  }>;
  by_platform: Record<
    string,
    { posted_count: number; total_views: number; total_likes: number }
  >;
  publications: Array<{
    id: string;
    clip_id: string;
    clip_title: string;
    platform: string;
    platform_label: string;
    platform_post_id?: string | null;
    platform_post_url?: string | null;
    posted_at?: string | null;
    view_count: number;
    like_count: number;
    comment_count: number;
    metrics_updated_at?: string | null;
    metrics_supported: boolean;
    thumbnail_url?: string | null;
    /** Signed video link when there's no thumbnail (uploaded scheduler media). */
    preview_url?: string | null;
  }>;
}
