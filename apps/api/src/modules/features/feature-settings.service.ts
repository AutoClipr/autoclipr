import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { MAX_UPLOAD_BYTES } from '../scheduled-posts/scheduled-posts.dto';
import type { VideoSourceType } from '../videos/utils/video-url.util';

export const URL_PROVIDERS = ['youtube', 'vimeo', 'loom', 'googleDrive', 'directMp4'] as const;
export type UrlProvider = (typeof URL_PROVIDERS)[number];

export type VideoSourcesConfig = {
  urlImport: { enabled: boolean; providers: Record<UrlProvider, boolean> };
  localUpload: { enabled: boolean };
};

export type VideoSourcesPatch = {
  urlImport?: { enabled?: unknown; providers?: Record<string, unknown> };
  localUpload?: { enabled?: unknown };
};

export type FeatureSettingsRecord = {
  videoSources: VideoSourcesConfig;
  updatedAt: string | null;
  updatedBy: { id: string | null; email: string | null } | null;
};

export const PROVIDER_LABELS: Record<UrlProvider, string> = {
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  loom: 'Loom',
  googleDrive: 'Google Drive',
  directMp4: 'Direct MP4',
};

const SOURCE_TO_PROVIDER: Partial<Record<VideoSourceType, UrlProvider>> = {
  youtube: 'youtube',
  vimeo: 'vimeo',
  loom: 'loom',
  google_drive: 'googleDrive',
  direct_mp4: 'directMp4',
};

/** Existing upload capabilities, shown read-only (not configurable here). */
export const UPLOAD_CAPABILITIES = {
  // Matches FILE_SIZE_LIMIT on Supabase Storage and the scheduler's limit.
  maxBytes: MAX_UPLOAD_BYTES,
  // The Create page's file picker accepts any video/* type.
  formats: 'Any video file (video/*), e.g. MP4, MOV, WebM, M4V',
};

const KEY = 'video_sources';
const CACHE_MS = 10_000;

export const defaultVideoSources = (): VideoSourcesConfig => ({
  urlImport: { enabled: true, providers: { youtube: true, vimeo: true, loom: true, googleDrive: true, directMp4: true } },
  localUpload: { enabled: true },
});

/** Fill any missing keys from the defaults so a partial stored row still reads cleanly. */
export function normalizeVideoSources(raw: unknown): VideoSourcesConfig {
  const d = defaultVideoSources();
  const r = (raw ?? {}) as { urlImport?: { enabled?: unknown; providers?: Record<string, unknown> }; localUpload?: { enabled?: unknown } };
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  const providers = { ...d.urlImport.providers };
  for (const p of URL_PROVIDERS) providers[p] = bool(r.urlImport?.providers?.[p], d.urlImport.providers[p]);
  return {
    urlImport: { enabled: bool(r.urlImport?.enabled, d.urlImport.enabled), providers },
    localUpload: { enabled: bool(r.localUpload?.enabled, d.localUpload.enabled) },
  };
}

/** Apply a patch on top of the current config. Rejects unknown keys and non-booleans. */
export function applyVideoSourcesPatch(current: VideoSourcesConfig, patch: VideoSourcesPatch): VideoSourcesConfig {
  if (!patch || typeof patch !== 'object') throw new BadRequestException('Send a configuration object.');
  const allowedTop = ['urlImport', 'localUpload'];
  for (const k of Object.keys(patch)) if (!allowedTop.includes(k)) throw new BadRequestException(`Unknown setting "${k}".`);
  const next = normalizeVideoSources(current);
  const mustBool = (v: unknown, name: string) => {
    if (typeof v !== 'boolean') throw new BadRequestException(`${name} must be true or false.`);
    return v;
  };

  if (patch.urlImport !== undefined) {
    if (!patch.urlImport || typeof patch.urlImport !== 'object') throw new BadRequestException('urlImport must be an object.');
    for (const k of Object.keys(patch.urlImport)) if (!['enabled', 'providers'].includes(k)) throw new BadRequestException(`Unknown setting "urlImport.${k}".`);
    if (patch.urlImport.enabled !== undefined) next.urlImport.enabled = mustBool(patch.urlImport.enabled, 'urlImport.enabled');
    if (patch.urlImport.providers !== undefined) {
      if (!patch.urlImport.providers || typeof patch.urlImport.providers !== 'object') throw new BadRequestException('urlImport.providers must be an object.');
      for (const [k, v] of Object.entries(patch.urlImport.providers)) {
        if (!(URL_PROVIDERS as readonly string[]).includes(k)) throw new BadRequestException(`Unknown URL provider "${k}".`);
        next.urlImport.providers[k as UrlProvider] = mustBool(v, `urlImport.providers.${k}`);
      }
    }
  }
  if (patch.localUpload !== undefined) {
    if (!patch.localUpload || typeof patch.localUpload !== 'object') throw new BadRequestException('localUpload must be an object.');
    for (const k of Object.keys(patch.localUpload)) if (k !== 'enabled') throw new BadRequestException(`Unknown setting "localUpload.${k}".`);
    if (patch.localUpload.enabled !== undefined) next.localUpload.enabled = mustBool(patch.localUpload.enabled, 'localUpload.enabled');
  }
  return next;
}

/**
 * Admin-controlled feature switches, stored in platform_feature_settings and
 * read on each request (cached ~10 s per API instance), so changes apply
 * without a deploy or restart.
 */
@Injectable()
export class FeatureSettingsService {
  private readonly logger = new Logger(FeatureSettingsService.name);
  private cache: { at: number; data: FeatureSettingsRecord } | null = null;

  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  async get(fresh = false): Promise<FeatureSettingsRecord> {
    if (!fresh && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.data;
    const { data, error } = await this.db
      .from('platform_feature_settings')
      .select('value, updated_at, updated_by, updated_by_email')
      .eq('key', KEY)
      .maybeSingle();
    if (error) {
      // Table missing (migration not run) or DB hiccup: keep today's behaviour, everything on.
      this.logger.warn(`Feature settings unavailable, using defaults: ${error.message}`);
      return { videoSources: defaultVideoSources(), updatedAt: null, updatedBy: null };
    }
    const row = data as { value?: unknown; updated_at?: string; updated_by?: string | null; updated_by_email?: string | null } | null;
    const record: FeatureSettingsRecord = {
      videoSources: normalizeVideoSources(row?.value),
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by || row?.updated_by_email ? { id: row?.updated_by ?? null, email: row?.updated_by_email ?? null } : null,
    };
    this.cache = { at: Date.now(), data: record };
    return record;
  }

  async update(actor: { id: string | null; email: string | null }, patch: VideoSourcesPatch): Promise<FeatureSettingsRecord> {
    const before = await this.get(true);
    const next = applyVideoSourcesPatch(before.videoSources, patch);
    const now = new Date().toISOString();
    const { error } = await this.db
      .from('platform_feature_settings')
      .upsert({ key: KEY, value: next, updated_at: now, updated_by: actor.id, updated_by_email: actor.email }, { onConflict: 'key' });
    if (error) {
      throw new BadRequestException(
        error.message.includes('platform_feature_settings') ? 'Run migration 048_feature_settings.sql first.' : error.message,
      );
    }
    try {
      const { error: auditErr } = await this.db.from('admin_audit_log').insert({
        actor_id: actor.id,
        actor_email: actor.email,
        target_id: null,
        action: 'features.video_sources.updated',
        previous: before.videoSources,
        next,
      });
      if (auditErr) throw new Error(auditErr.message);
    } catch (err) {
      this.logger.warn(`Feature change not audited: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.cache = null;
    return this.get(true);
  }

  /** User-facing view: what the Create page may offer. */
  async publicConfig() {
    const { videoSources } = await this.get();
    return {
      videoSources: {
        urlImport: { enabled: videoSources.urlImport.enabled, providers: videoSources.urlImport.providers },
        localUpload: { enabled: videoSources.localUpload.enabled, maxBytes: UPLOAD_CAPABILITIES.maxBytes },
      },
    };
  }

  /** Throws unless local uploads are on. Called by POST /videos/upload. */
  async assertLocalUploadEnabled(): Promise<void> {
    const { videoSources } = await this.get();
    if (!videoSources.localUpload.enabled) {
      throw new ForbiddenException('Uploading files is currently disabled. Please check back later.');
    }
  }

  /** Throws unless URL import and this URL's provider are on. Called by POST /videos/import-url. */
  async assertUrlImportAllowed(sourceType: VideoSourceType): Promise<void> {
    const { videoSources } = await this.get();
    if (!videoSources.urlImport.enabled) {
      throw new ForbiddenException('Importing from a URL is currently disabled. Please check back later.');
    }
    const provider = SOURCE_TO_PROVIDER[sourceType];
    if (provider && !videoSources.urlImport.providers[provider]) {
      throw new ForbiddenException(`${PROVIDER_LABELS[provider]} links are currently disabled. Try another source.`);
    }
  }
}
