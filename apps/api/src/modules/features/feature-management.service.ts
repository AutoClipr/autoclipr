import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { MAX_UPLOAD_BYTES } from '../scheduled-posts/scheduled-posts.dto';
import type { VideoSourceType } from '../videos/utils/video-url.util';
import {
  FEATURE_CATALOG,
  FEATURE_STATUSES,
  PROVIDER_LABELS,
  URL_PROVIDERS,
  defaultConfig,
  definitionFor,
  dependentsOf,
  featureForEnhancement,
  featureForHookKind,
  featureForPlatform,
  type FeatureDefinition,
  type FeatureStatus,
  type UrlProvider,
} from './feature-catalog';

export type Actor = { id: string | null; email: string | null };

/** Live state of one flag (from platform_feature_flags, or catalog defaults). */
export type FeatureState = {
  key: string;
  enabled: boolean;
  status: FeatureStatus;
  creditCost: number | null;
  config: Record<string, unknown>;
  createdAt: string | null;
  updatedAt: string | null;
  updatedBy: Actor | null;
};

export type FeaturePatch = {
  enabled?: unknown;
  status?: unknown;
  creditCost?: unknown;
  config?: unknown;
};

type Row = {
  feature_key: string;
  enabled: boolean;
  status: string;
  credit_cost: number | null;
  configuration: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
  updated_by_email: string | null;
};

type Snapshot = { states: Map<string, FeatureState>; at: number; degraded: boolean };

/** Existing upload capabilities, shown read-only. */
export const UPLOAD_CAPABILITIES = {
  maxBytes: MAX_UPLOAD_BYTES, // matches Supabase Storage FILE_SIZE_LIMIT
  formats: 'Any video file (video/*), e.g. MP4, MOV, WebM, M4V',
};

const SOURCE_TO_PROVIDER: Partial<Record<VideoSourceType, UrlProvider>> = {
  youtube: 'youtube',
  vimeo: 'vimeo',
  loom: 'loom',
  google_drive: 'googleDrive',
  direct_mp4: 'directMp4',
};

/** Each API instance re-reads the table at most this often, so a change reaches every instance within this window. */
const CACHE_MS = 10_000;
const TABLE = 'platform_feature_flags';
const HISTORY = 'platform_feature_flag_history';

const ADMIN_FIELDS = ['enabled', 'status', 'creditCost', 'config'];

export class FeatureDisabledException extends ForbiddenException {
  constructor(message: string) {
    super({ code: 'FEATURE_DISABLED', message });
  }
}

/** PostgREST / Postgres "relation does not exist" (table not created yet). */
export function isMissingTable(error: { message?: string; code?: string }): boolean {
  return error.code === 'PGRST205' || error.code === '42P01' || /could not find the table|does not exist/i.test(error.message ?? '');
}

/** Defaults for a feature with no stored row. */
export function defaultState(def: FeatureDefinition): FeatureState {
  return {
    key: def.key,
    enabled: def.implemented,
    status: def.implemented ? def.status : 'coming_soon',
    creditCost: def.credit ? def.credit.default : null,
    config: defaultConfig(def),
    createdAt: null,
    updatedAt: null,
    updatedBy: null,
  };
}

/** Clean a stored config against the feature's schema (drop unknown keys, fill gaps). */
export function normalizeConfig(def: FeatureDefinition, raw: unknown): Record<string, unknown> {
  const base = defaultConfig(def);
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (def.config?.kind === 'providers') {
    const stored = (r.providers && typeof r.providers === 'object' ? r.providers : {}) as Record<string, unknown>;
    return { providers: Object.fromEntries(URL_PROVIDERS.map((p) => [p, typeof stored[p] === 'boolean' ? stored[p] : true])) };
  }
  if (def.config?.kind === 'languages') {
    const opts = def.config.options;
    return Array.isArray(r.languages) ? { languages: opts.filter((l) => (r.languages as unknown[]).includes(l)) } : base;
  }
  return {};
}

function fromRow(def: FeatureDefinition, row: Row): FeatureState {
  const status = (FEATURE_STATUSES as readonly string[]).includes(row.status) ? (row.status as FeatureStatus) : def.status;
  return {
    key: def.key,
    // An unbuilt feature can never be on, whatever the row says.
    enabled: def.implemented && row.enabled,
    status: def.implemented ? (status === 'coming_soon' ? def.status : status) : 'coming_soon',
    creditCost: def.credit ? (row.credit_cost ?? def.credit.default) : null,
    config: normalizeConfig(def, row.configuration),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by || row.updated_by_email ? { id: row.updated_by, email: row.updated_by_email } : null,
  };
}

/**
 * Apply a patch to one feature's state. Validates shape and values; the
 * cross-feature dependency check happens in validateDependencies.
 */
export function applyPatch(def: FeatureDefinition, current: FeatureState, patch: FeaturePatch): FeatureState {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new BadRequestException('Send an object of changes.');
  for (const k of Object.keys(patch)) if (!ADMIN_FIELDS.includes(k)) throw new BadRequestException(`Unknown field "${k}".`);
  const next: FeatureState = { ...current, config: { ...current.config } };

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false.');
    if (patch.enabled && !def.implemented) throw new BadRequestException(`${def.name} isn't built yet, so it can't be enabled.`);
    next.enabled = patch.enabled;
  }
  if (patch.status !== undefined) {
    if (!def.implemented) throw new BadRequestException(`${def.name} stays Coming Soon until it is built.`);
    if (typeof patch.status !== 'string' || !['standard', 'beta', 'premium'].includes(patch.status)) {
      throw new BadRequestException('status must be standard, beta or premium.');
    }
    next.status = patch.status as FeatureStatus;
  }
  if (patch.creditCost !== undefined) {
    if (!def.credit) throw new BadRequestException(`${def.name} has no credit cost to set.`);
    if (typeof patch.creditCost !== 'number' || !Number.isInteger(patch.creditCost) || patch.creditCost < 0 || patch.creditCost > 1000) {
      throw new BadRequestException('creditCost must be a whole number from 0 to 1000.');
    }
    next.creditCost = patch.creditCost;
  }
  if (patch.config !== undefined) {
    if (!def.config) throw new BadRequestException(`${def.name} has no configuration options.`);
    const c = patch.config as Record<string, unknown>;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new BadRequestException('config must be an object.');
    if (def.config.kind === 'providers') {
      for (const k of Object.keys(c)) if (k !== 'providers') throw new BadRequestException(`Unknown config "${k}".`);
      const p = c.providers as Record<string, unknown>;
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new BadRequestException('config.providers must be an object.');
      const providers = { ...(next.config.providers as Record<string, boolean>) };
      for (const [k, v] of Object.entries(p)) {
        if (!(URL_PROVIDERS as readonly string[]).includes(k)) throw new BadRequestException(`Unknown URL provider "${k}".`);
        if (typeof v !== 'boolean') throw new BadRequestException(`config.providers.${k} must be true or false.`);
        providers[k] = v;
      }
      next.config = { providers };
    } else {
      for (const k of Object.keys(c)) if (k !== 'languages') throw new BadRequestException(`Unknown config "${k}".`);
      const options = def.config.options;
      const langs = c.languages;
      if (!Array.isArray(langs)) throw new BadRequestException('config.languages must be a list.');
      const bad = langs.filter((l) => typeof l !== 'string' || !options.includes(l as string));
      if (bad.length) throw new BadRequestException(`Unsupported language: ${bad.join(', ')}. Supported: ${options.join(', ')}.`);
      next.config = { languages: options.filter((l) => langs.includes(l)) };
    }
  }

  // Required configuration for an enabled feature.
  if (next.enabled && def.config?.kind === 'providers' && !Object.values(next.config.providers as Record<string, boolean>).some(Boolean)) {
    throw new BadRequestException(`Turn on at least one URL provider, or disable ${def.name}.`);
  }
  if (next.enabled && def.config?.kind === 'languages' && !(next.config.languages as string[]).length) {
    throw new BadRequestException(`Choose at least one language, or disable ${def.name}.`);
  }
  return next;
}

/**
 * The whole set must be consistent: an enabled feature's dependencies are
 * enabled. Reports the first problem caused by the changed keys.
 */
export function validateDependencies(states: Map<string, FeatureState>, changed: string[]): void {
  const name = (k: string) => definitionFor(k)?.name ?? k;
  for (const key of changed) {
    const s = states.get(key)!;
    const def = definitionFor(key)!;
    if (s.enabled) {
      const off = (def.dependsOn ?? []).filter((d) => !states.get(d)?.enabled);
      if (off.length) throw new BadRequestException(`${def.name} needs ${off.map(name).join(', ')} enabled first.`);
    } else {
      const on = dependentsOf(key).filter((d) => states.get(d)?.enabled);
      if (on.length) {
        throw new BadRequestException(`${on.map(name).join(', ')} ${on.length === 1 ? 'depends' : 'depend'} on ${def.name}. Disable ${on.length === 1 ? 'it' : 'them'} first.`);
      }
    }
  }
}

/**
 * Feature Management: the single source of truth for feature availability,
 * credit costs and feature configuration. Services call assert*() before doing
 * work; the web app reads publicConfig().
 */
@Injectable()
export class FeatureManagementService implements OnModuleInit {
  private readonly logger = new Logger(FeatureManagementService.name);
  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;
  private seeded = false;
  private warnedMissing = false;

  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  async onModuleInit() {
    await this.seed();
  }

  /** Insert a row for every catalog feature that has none. Never overwrites admin changes. */
  async seed(): Promise<void> {
    try {
      const rows = FEATURE_CATALOG.map((def) => {
        const s = defaultState(def);
        return {
          feature_key: def.key, name: def.name, description: def.description, category: def.category,
          enabled: s.enabled, status: s.status, credit_cost: s.creditCost, configuration: s.config,
        };
      });
      const { error } = await this.db.from(TABLE).upsert(rows, { onConflict: 'feature_key', ignoreDuplicates: true });
      if (error) throw new Error(error.message);
      this.seeded = true;
    } catch (err) {
      this.logger.warn(`Feature flags not seeded (run migration 048_feature_settings.sql?): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async read(): Promise<Snapshot> {
    const { data, error } = await this.db.from(TABLE).select('feature_key, enabled, status, credit_cost, configuration, created_at, updated_at, updated_by, updated_by_email');
    if (error && isMissingTable(error)) {
      // Migration 048 not run yet: the flag system isn't installed, so keep
      // today's behaviour (catalog defaults) rather than switching paid
      // features off for everyone. Admin writes still refuse until it's run.
      if (!this.warnedMissing) this.logger.warn('platform_feature_flags is missing; using catalog defaults. Run migration 048_feature_settings.sql.');
      this.warnedMissing = true;
      const states = new Map(FEATURE_CATALOG.map((def) => [def.key, defaultState(def)]));
      return { states, at: Date.now(), degraded: true };
    }
    if (error) throw new Error(error.message);
    const byKey = new Map(((data ?? []) as Row[]).map((r) => [r.feature_key, r]));
    if (!this.seeded && FEATURE_CATALOG.some((d) => !byKey.has(d.key))) void this.seed();
    const states = new Map<string, FeatureState>();
    for (const def of FEATURE_CATALOG) {
      const row = byKey.get(def.key);
      states.set(def.key, row ? fromRow(def, row) : defaultState(def));
    }
    return { states, at: Date.now(), degraded: false };
  }

  /**
   * Current states, cached per instance for CACHE_MS. If the store can't be
   * read (timeout, network): keep the last good copy; with none, use defaults
   * but fail closed for cost-generating features. A table that doesn't exist
   * yet is handled in read() (defaults, nothing failed closed).
   */
  private async states(fresh = false): Promise<Snapshot> {
    if (!fresh && this.snapshot && Date.now() - this.snapshot.at < CACHE_MS) return this.snapshot;
    if (!fresh && this.loading) return this.loading;
    this.loading = this.read()
      .then((s) => (this.snapshot = s))
      .catch((err) => {
        this.logger.warn(`Feature flags unavailable: ${err instanceof Error ? err.message : String(err)}`);
        if (this.snapshot) return (this.snapshot = { ...this.snapshot, at: Date.now() - CACHE_MS + 2_000 });
        const states = new Map<string, FeatureState>();
        for (const def of FEATURE_CATALOG) {
          const s = defaultState(def);
          states.set(def.key, def.costGenerating ? { ...s, enabled: false } : s);
        }
        return { states, at: Date.now() - CACHE_MS + 2_000, degraded: true };
      })
      .finally(() => (this.loading = null));
    return this.loading;
  }

  private view(def: FeatureDefinition, s: FeatureState) {
    return {
      key: def.key,
      name: def.name,
      description: def.description,
      category: def.category,
      implemented: def.implemented,
      enabled: s.enabled,
      status: s.status,
      credit: def.credit ? { unit: def.credit.unit, amount: s.creditCost ?? def.credit.default, default: def.credit.default } : null,
      configSchema: def.config ? (def.config.kind === 'providers' ? { kind: 'providers', options: [...URL_PROVIDERS], labels: PROVIDER_LABELS } : { kind: 'languages', options: [...def.config.options] }) : null,
      config: s.config,
      dependsOn: def.dependsOn ?? [],
      dependents: dependentsOf(def.key),
      costGenerating: def.costGenerating,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      updatedBy: s.updatedBy,
    };
  }

  /* ── Admin reads ─────────────────────────────────────────────────── */

  async getAllFeatures() {
    const snap = await this.states(true);
    const features = FEATURE_CATALOG.map((def) => this.view(def, snap.states.get(def.key)!));
    return { features, degraded: snap.degraded, upload: UPLOAD_CAPABILITIES };
  }

  async getFeatureByKey(key: string) {
    const def = definitionFor(key);
    if (!def) throw new NotFoundException(`Unknown feature "${key}".`);
    const snap = await this.states(true);
    return this.view(def, snap.states.get(key)!);
  }

  async history(key: string, limit = 50) {
    if (!definitionFor(key)) throw new NotFoundException(`Unknown feature "${key}".`);
    const { data, error } = await this.db
      .from(HISTORY)
      .select('id, action, previous, next, actor_id, actor_email, created_at')
      .eq('feature_key', key)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 200));
    if (error) throw new BadRequestException(error.message.includes(HISTORY) ? 'Run migration 048_feature_settings.sql first.' : error.message);
    return data ?? [];
  }

  /** Real usage over the last 30 days; null where usage isn't tracked for this feature. */
  async usage(key: string) {
    const def = definitionFor(key);
    if (!def) throw new NotFoundException(`Unknown feature "${key}".`);
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const count = async (build: () => PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
      try {
        const { count: c, error } = await build();
        return error ? null : (c ?? 0);
      } catch {
        return null;
      }
    };
    const jobs = () => this.db.from('processing_jobs').select('id', { count: 'exact', head: true }).gte('created_at', since);
    let uses: number | null = null;
    let label = 'Uses in the last 30 days';
    if (def.enhancement) uses = await count(() => jobs().not(`payload->enhancements->${def.enhancement}`, 'is', null));
    else if (def.hookKind) uses = await count(() => jobs().eq('payload->hook->>kind', def.hookKind!));
    else if (def.platform) {
      label = 'Posts published in the last 30 days';
      uses = await count(() => this.db.from('clip_publications').select('id', { count: 'exact', head: true }).eq('platform', def.platform!).gte('created_at', since));
    } else if (key === 'social_media_publishing') {
      label = 'Posts published in the last 30 days';
      uses = await count(() => this.db.from('clip_publications').select('id', { count: 'exact', head: true }).gte('created_at', since));
    } else if (key === 'post_scheduling') {
      label = 'Posts scheduled in the last 30 days';
      uses = await count(() => this.db.from('scheduled_posts').select('id', { count: 'exact', head: true }).gte('created_at', since));
    } else if (key === 'ai_clip_generation') {
      label = 'Generation jobs in the last 30 days';
      uses = await count(() => jobs());
    } else if (key === 'video_url_import' || key === 'local_video_upload') {
      label = 'Videos added in the last 30 days';
      const q = () => this.db.from('videos').select('id', { count: 'exact', head: true }).gte('created_at', since);
      uses = await count(() => (key === 'local_video_upload' ? q().eq('source_type', 'upload') : q().neq('source_type', 'upload')));
    } else if (key === 'subtitle_upload') {
      uses = await count(() => jobs().not('payload->subtitle_srt_path', 'is', null));
    }
    return { key, windowDays: 30, label, uses, tracked: uses !== null };
  }

  /* ── Admin writes ────────────────────────────────────────────────── */

  async updateFeature(actor: Actor, key: string, patch: FeaturePatch) {
    await this.bulkUpdate(actor, [{ key, patch }]);
    return this.getFeatureByKey(key);
  }

  /** Validate every change against the combined result, then write. All or nothing at validation. */
  async bulkUpdate(actor: Actor, changes: { key: string; patch: FeaturePatch }[]) {
    if (!Array.isArray(changes) || !changes.length) throw new BadRequestException('Send at least one change.');
    if (changes.length > FEATURE_CATALOG.length) throw new BadRequestException('Too many changes in one request.');
    const snap = await this.states(true);
    if (snap.degraded) throw new BadRequestException('Feature settings are unavailable right now. Run migration 048_feature_settings.sql, then try again.');
    const next = new Map(snap.states);
    const seen = new Set<string>();
    for (const c of changes) {
      const def = c && typeof c.key === 'string' ? definitionFor(c.key) : undefined;
      if (!def) throw new BadRequestException(`Unknown feature "${String(c?.key)}".`);
      if (seen.has(def.key)) throw new BadRequestException(`${def.name} appears twice in one request.`);
      seen.add(def.key);
      next.set(def.key, applyPatch(def, next.get(def.key)!, c.patch));
    }
    validateDependencies(next, [...seen]);

    const now = new Date().toISOString();
    for (const key of seen) {
      const def = definitionFor(key)!;
      const before = snap.states.get(key)!;
      const after = next.get(key)!;
      const { error } = await this.db.from(TABLE).upsert(
        {
          feature_key: key, name: def.name, description: def.description, category: def.category,
          enabled: after.enabled, status: after.status, credit_cost: after.creditCost, configuration: after.config,
          updated_at: now, updated_by: actor.id, updated_by_email: actor.email,
        },
        { onConflict: 'feature_key' },
      );
      if (error) throw new BadRequestException(error.message.includes(TABLE) ? 'Run migration 048_feature_settings.sql first.' : error.message);
      await this.record(actor, key, this.diffAction(before, after), before, after);
    }
    this.snapshot = null;
    return this.getAllFeatures();
  }

  private diffAction(before: FeatureState, after: FeatureState): string {
    if (before.enabled !== after.enabled) return after.enabled ? 'enabled' : 'disabled';
    if (before.creditCost !== after.creditCost) return 'credits_changed';
    if (before.status !== after.status) return 'status_changed';
    return 'config_changed';
  }

  private async record(actor: Actor, key: string, action: string, before: FeatureState, after: FeatureState) {
    const pick = (s: FeatureState) => ({ enabled: s.enabled, status: s.status, creditCost: s.creditCost, config: s.config });
    const previous = pick(before);
    const next = pick(after);
    try {
      const h = await this.db.from(HISTORY).insert({ feature_key: key, action, previous, next, actor_id: actor.id, actor_email: actor.email });
      if (h.error) throw new Error(h.error.message);
      const a = await this.db.from('admin_audit_log').insert({
        actor_id: actor.id, actor_email: actor.email, target_id: null, action: `feature.${action}`,
        previous: { feature_key: key, ...previous }, next: { feature_key: key, ...next },
      });
      if (a.error) throw new Error(a.error.message);
    } catch (err) {
      this.logger.error(`Feature change on ${key} not fully audited: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /* ── Checks used by other services ───────────────────────────────── */

  async isFeatureEnabled(key: string): Promise<boolean> {
    if (!definitionFor(key)) return false;
    return (await this.states()).states.get(key)!.enabled;
  }

  async getFeatureCreditCost(key: string): Promise<number | null> {
    const def = definitionFor(key);
    if (!def?.credit) return null;
    return (await this.states()).states.get(key)!.creditCost ?? def.credit.default;
  }

  async getFeatureConfig(key: string): Promise<Record<string, unknown>> {
    if (!definitionFor(key)) return {};
    return (await this.states()).states.get(key)!.config;
  }

  /** Throws FEATURE_DISABLED (403) unless every key is enabled. */
  async assertEnabled(...keys: string[]): Promise<void> {
    const { states } = await this.states();
    for (const key of keys) {
      const s = states.get(key);
      if (!s?.enabled) {
        const name = definitionFor(key)?.name ?? key;
        throw new FeatureDisabledException(`${name} is currently unavailable. Please check back later.`);
      }
    }
  }

  /** Same as assertEnabled; the user is accepted for future per-plan or per-user rules. */
  async validateFeatureAccess(key: string, _user?: { id: string }): Promise<void> {
    await this.assertEnabled(key);
  }

  async assertLocalUpload(): Promise<void> {
    await this.assertEnabled('ai_clip_generation', 'local_video_upload');
  }

  async assertUrlImport(sourceType: VideoSourceType): Promise<void> {
    await this.assertEnabled('ai_clip_generation', 'video_url_import');
    const provider = SOURCE_TO_PROVIDER[sourceType];
    const providers = (await this.getFeatureConfig('video_url_import')).providers as Record<string, boolean>;
    if (provider && providers[provider] === false) {
      throw new FeatureDisabledException(`${PROVIDER_LABELS[provider]} links are currently disabled. Try another source.`);
    }
  }

  /** Publishing in general plus each requested platform. */
  async assertPublishing(platforms: string[]): Promise<void> {
    await this.assertEnabled('social_media_publishing');
    for (const p of platforms) {
      // Platforms without a publisher (TikTok, LinkedIn, X) are rejected by the publish
      // flow itself; only built ones have a switch to check.
      const def = featureForPlatform(p);
      if (def?.implemented) await this.assertEnabled(def.key);
    }
  }

  async assertScheduling(platforms: string[] = []): Promise<void> {
    await this.assertPublishing(platforms);
    await this.assertEnabled('post_scheduling');
  }

  /**
   * Enhancements a request turned on: each must be enabled, languages must be
   * allowed, and the per-minute rate comes from here (not the code default).
   */
  async enhancementRates(ids: string[], languages: Record<string, string | undefined> = {}): Promise<Record<string, number>> {
    const { states } = await this.states();
    const rates: Record<string, number> = {};
    for (const id of ids) {
      const def = featureForEnhancement(id);
      if (!def) continue;
      const s = states.get(def.key)!;
      if (!s.enabled) throw new FeatureDisabledException(`${def.name} is currently unavailable. Turn it off and try again.`);
      const lang = languages[id];
      if (lang && def.config?.kind === 'languages' && !(s.config.languages as string[]).includes(lang)) {
        throw new FeatureDisabledException(`${def.name} isn't available for that language right now.`);
      }
      rates[id] = s.creditCost ?? def.credit?.default ?? 0;
    }
    return rates;
  }

  /** Hook or headline: enabled check and credits per clip. */
  async hookCredits(kind: string): Promise<number> {
    const def = featureForHookKind(kind);
    if (!def) return 0;
    const s = (await this.states()).states.get(def.key)!;
    if (!s.enabled) throw new FeatureDisabledException(`${def.name} are currently unavailable. Turn it off and try again.`);
    return s.creditCost ?? def.credit?.default ?? 0;
  }

  /**
   * Per-clip credits for captions (every clip gets captions). Off in Feature
   * Management means captions are free, not removed: the renderer always adds them.
   */
  async captionCredits(): Promise<number> {
    const s = (await this.states()).states.get('ai_captions');
    if (!s?.enabled) return 0;
    return s.creditCost ?? definitionFor('ai_captions')?.credit?.default ?? 0;
  }

  /* ── Public ──────────────────────────────────────────────────────── */

  /** What the web app may show. Only availability, status, credits and safe config. */
  async getPublicFeatureConfig() {
    const { states } = await this.states();
    const features: Record<string, { enabled: boolean; status: FeatureStatus; credits?: { unit: string; amount: number }; config?: Record<string, unknown> }> = {};
    for (const def of FEATURE_CATALOG) {
      const s = states.get(def.key)!;
      features[def.key] = {
        enabled: s.enabled,
        status: s.status,
        ...(def.credit ? { credits: { unit: def.credit.unit, amount: s.creditCost ?? def.credit.default } } : {}),
        ...(def.config ? { config: s.config } : {}),
      };
    }
    return { features, upload: { maxBytes: UPLOAD_CAPABILITIES.maxBytes } };
  }
}
