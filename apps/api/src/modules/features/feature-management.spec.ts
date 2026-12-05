import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  FeatureDisabledException,
  FeatureManagementService,
  applyPatch,
  defaultState,
  isMissingTable,
  normalizeConfig,
  validateDependencies,
  type FeatureState,
} from './feature-management.service';
import { FEATURE_CATALOG, defaultConfig, definitionFor, dependentsOf, featureForEnhancement, featureForHookKind, featureForPlatform } from './feature-catalog';
import { FeatureManagementController, PublicFeaturesController } from './features.controller';
import { allFeaturesOn } from './feature-test-double';

type Row = Record<string, unknown> & { feature_key: string };

/** Minimal Supabase stand-in: the flags table, history, audit log and count queries. */
function fakeDb(opts: {
  rows?: Row[];
  readError?: string;
  seedError?: string;
  writeError?: string;
  historyError?: string;
  historyReadError?: string;
  auditError?: string;
  count?: number;
  countError?: boolean;
  countThrows?: boolean;
} = {}) {
  let rows: Row[] = opts.rows ?? [];
  const history: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];
  const countQueries: string[][] = [];
  let reads = 0;

  const countChain = (table: string) => {
    const calls: string[] = [table];
    const chain: Record<string, unknown> = {};
    for (const m of ['gte', 'not', 'eq', 'neq']) {
      chain[m] = (...args: unknown[]) => {
        calls.push(`${m}:${args.join(',')}`);
        return chain;
      };
    }
    chain.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
      countQueries.push(calls);
      if (opts.countThrows) return Promise.reject(new Error('boom')).then(resolve, reject);
      return Promise.resolve(opts.countError ? { count: null, error: { message: 'x' } } : { count: opts.count ?? 0, error: null }).then(resolve, reject);
    };
    return chain;
  };

  const client = {
    from: (table: string) => {
      if (table === 'platform_feature_flags') {
        return {
          select: () => {
            reads++;
            return Promise.resolve(opts.readError ? { data: null, error: { message: opts.readError } } : { data: rows, error: null });
          },
          upsert: (v: Row | Row[], o: { ignoreDuplicates?: boolean }) => {
            if (o?.ignoreDuplicates) {
              if (opts.seedError) return Promise.resolve({ error: { message: opts.seedError } });
              for (const r of v as Row[]) if (!rows.some((x) => x.feature_key === r.feature_key)) rows.push({ ...r, created_at: 'c' });
              return Promise.resolve({ error: null });
            }
            if (opts.writeError) return Promise.resolve({ error: { message: opts.writeError } });
            const r = v as Row;
            rows = [...rows.filter((x) => x.feature_key !== r.feature_key), { created_at: 'c', ...r }];
            return Promise.resolve({ error: null });
          },
        };
      }
      if (table === 'platform_feature_flag_history') {
        return {
          insert: (v: Record<string, unknown>) => {
            history.push(v);
            return Promise.resolve({ error: opts.historyError ? { message: opts.historyError } : null });
          },
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () =>
                  Promise.resolve(opts.historyReadError ? { data: null, error: { message: opts.historyReadError } } : { data: history, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'admin_audit_log') {
        return {
          insert: (v: Record<string, unknown>) => {
            audits.push(v);
            return Promise.resolve({ error: opts.auditError ? { message: opts.auditError } : null });
          },
        };
      }
      return { select: () => countChain(table) };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = new FeatureManagementService({ getClient: () => client } as any);
  return { svc, history, audits, countQueries, rows: () => rows, reads: () => reads };
}

const actor = { id: 'admin-1', email: 'a@x.com' };
const row = (key: string, extra: Partial<Row> = {}): Row => {
  const s = defaultState(definitionFor(key)!);
  return { feature_key: key, enabled: s.enabled, status: s.status, credit_cost: s.creditCost, configuration: s.config, created_at: 'c', updated_at: null, updated_by: null, updated_by_email: null, ...extra };
};
const allRows = (over: Record<string, Partial<Row>> = {}) => FEATURE_CATALOG.map((d) => row(d.key, over[d.key]));
const states = (over: Record<string, Partial<FeatureState>> = {}) =>
  new Map(FEATURE_CATALOG.map((d) => [d.key, { ...defaultState(d), ...over[d.key] }]));

describe('feature catalog', () => {
  it('has unique keys and valid dependencies', () => {
    const keys = FEATURE_CATALOG.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of FEATURE_CATALOG) for (const dep of d.dependsOn ?? []) expect(keys).toContain(dep);
  });

  it('seeds the requested credit defaults', () => {
    expect(definitionFor('ai_motion_graphics')?.credit).toEqual({ unit: 'minute', default: 6 });
    expect(definitionFor('enhance_audio')?.credit?.default).toBe(6);
    expect(definitionFor('auto_sfx')?.credit?.default).toBe(7);
    expect(definitionFor('voice_dubbing')?.credit?.default).toBe(10);
  });

  it('marks unbuilt features as not implemented', () => {
    for (const k of ['auto_b_roll', 'audio_enhancement', 'eye_contact_correction', 'tiktok_publishing', 'linkedin_publishing', 'x_publishing']) {
      expect(definitionFor(k)?.implemented).toBe(false);
    }
  });

  it('looks features up by enhancement, hook kind and platform', () => {
    expect(featureForEnhancement('transitions')?.key).toBe('auto_transitions');
    expect(featureForHookKind('headline')?.key).toBe('ai_headlines');
    expect(featureForPlatform('facebook')?.key).toBe('facebook_publishing');
    expect(dependentsOf('social_media_publishing')).toContain('post_scheduling');
    expect(defaultConfig(definitionFor('ai_clip_generation')!)).toEqual({});
  });
});

describe('state helpers', () => {
  const urlDef = definitionFor('video_url_import')!;
  const dubDef = definitionFor('voice_dubbing')!;

  it('defaults unbuilt features to off and coming soon', () => {
    expect(defaultState(definitionFor('auto_b_roll')!)).toMatchObject({ enabled: false, status: 'coming_soon', creditCost: null });
  });

  it('normalizes provider and language config', () => {
    expect(normalizeConfig(urlDef, { providers: { loom: false, junk: 1 } })).toEqual({ providers: { youtube: true, vimeo: true, loom: false, googleDrive: true, directMp4: true } });
    expect(normalizeConfig(urlDef, null)).toEqual(defaultConfig(urlDef));
    expect(normalizeConfig(dubDef, { languages: ['hi', 'zz', 'en'] })).toEqual({ languages: ['en', 'hi'] });
    expect(normalizeConfig(dubDef, {})).toEqual(defaultConfig(dubDef));
    expect(normalizeConfig(definitionFor('auto_zoom')!, { a: 1 })).toEqual({});
  });

  it('applies valid patches', () => {
    const s = defaultState(definitionFor('ai_motion_graphics')!);
    expect(applyPatch(definitionFor('ai_motion_graphics')!, s, { enabled: false, status: 'premium', creditCost: 8 })).toMatchObject({ enabled: false, status: 'premium', creditCost: 8 });
    expect(applyPatch(urlDef, defaultState(urlDef), { config: { providers: { vimeo: false } } }).config.providers).toMatchObject({ vimeo: false, youtube: true });
    expect(applyPatch(dubDef, defaultState(dubDef), { config: { languages: ['fr', 'en'] } }).config).toEqual({ languages: ['en', 'fr'] });
  });

  it.each([
    ['ai_motion_graphics', null, 'Send an object of changes.'],
    ['ai_motion_graphics', { foo: 1 }, 'Unknown field "foo".'],
    ['ai_motion_graphics', { enabled: 'yes' }, 'enabled must be true or false.'],
    ['auto_b_roll', { enabled: true }, "Auto B-roll isn't built yet, so it can't be enabled."],
    ['auto_b_roll', { status: 'beta' }, 'Auto B-roll stays Coming Soon until it is built.'],
    ['ai_motion_graphics', { status: 'coming_soon' }, 'status must be standard, beta or premium.'],
    ['ai_clip_generation', { creditCost: 3 }, 'AI Clip Generation has no credit cost to set.'],
    ['ai_motion_graphics', { creditCost: 1.5 }, 'creditCost must be a whole number from 0 to 1000.'],
    ['ai_motion_graphics', { creditCost: -1 }, 'creditCost must be a whole number from 0 to 1000.'],
    ['ai_clip_generation', { config: {} }, 'AI Clip Generation has no configuration options.'],
    ['video_url_import', { config: [] }, 'config must be an object.'],
    ['video_url_import', { config: { x: 1 } }, 'Unknown config "x".'],
    ['video_url_import', { config: { providers: [] } }, 'config.providers must be an object.'],
    ['video_url_import', { config: { providers: { tiktok: true } } }, 'Unknown URL provider "tiktok".'],
    ['video_url_import', { config: { providers: { loom: 'no' } } }, 'config.providers.loom must be true or false.'],
    ['video_url_import', { config: { providers: { youtube: false, vimeo: false, loom: false, googleDrive: false, directMp4: false } } }, 'Turn on at least one URL provider, or disable Video URL Import.'],
    ['voice_dubbing', { config: { x: 1 } }, 'Unknown config "x".'],
    ['voice_dubbing', { config: { languages: 'en' } }, 'config.languages must be a list.'],
    ['voice_dubbing', { config: { languages: ['en', 'zz'] } }, 'Unsupported language: zz.'],
    ['voice_dubbing', { config: { languages: [] } }, 'Choose at least one language, or disable Voice Dubbing.'],
  ])('%s rejects %j', (key, patch, message) => {
    const def = definitionFor(key)!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => applyPatch(def, defaultState(def), patch as any)).toThrow(message);
  });

  it('blocks enabling a feature whose dependency is off', () => {
    const m = states({ ai_clip_generation: { enabled: false } });
    expect(() => validateDependencies(m, ['ai_motion_graphics'])).toThrow('AI Motion Graphics needs AI Clip Generation enabled first.');
  });

  it('blocks disabling a dependency that enabled features need', () => {
    const one = states({ social_media_publishing: { enabled: false }, youtube_publishing: { enabled: false }, instagram_publishing: { enabled: false }, facebook_publishing: { enabled: false } });
    expect(() => validateDependencies(one, ['social_media_publishing'])).toThrow('Post Scheduling depends on Social Media Publishing. Disable it first.');
    const many = states({ social_media_publishing: { enabled: false } });
    expect(() => validateDependencies(many, ['social_media_publishing'])).toThrow('depend on Social Media Publishing. Disable them first.');
    expect(() => validateDependencies(states(), ['ai_emojis'])).not.toThrow();
  });
});

describe('FeatureManagementService', () => {
  it('seeds missing rows on start without touching existing ones', async () => {
    const db = fakeDb({ rows: [row('ai_emojis', { enabled: false })] });
    await db.svc.onModuleInit();
    expect(db.rows()).toHaveLength(FEATURE_CATALOG.length);
    expect(db.rows().find((r) => r.feature_key === 'ai_emojis')?.enabled).toBe(false);
  });

  it('logs and carries on when seeding fails', async () => {
    const db = fakeDb({ seedError: 'relation "platform_feature_flags" does not exist' });
    await expect(db.svc.seed()).resolves.toBeUndefined();
  });

  it('reads rows, fills gaps from the catalog and caches', async () => {
    const db = fakeDb({ rows: [row('ai_emojis', { enabled: false, status: 'weird', updated_by: 'u', updated_by_email: 'e' }), row('auto_b_roll', { enabled: true, status: 'beta' })] });
    expect(await db.svc.isFeatureEnabled('ai_emojis')).toBe(false);
    expect(await db.svc.isFeatureEnabled('auto_b_roll')).toBe(false); // unbuilt stays off
    expect(await db.svc.isFeatureEnabled('ai_motion_graphics')).toBe(true); // missing row → default
    expect(await db.svc.isFeatureEnabled('nope')).toBe(false);
    expect(db.reads()).toBe(1);
    const one = await db.svc.getFeatureByKey('ai_emojis');
    expect(one.status).toBe('beta');
    expect(one.updatedBy).toEqual({ id: 'u', email: 'e' });
    expect((await db.svc.getFeatureByKey('auto_b_roll')).status).toBe('coming_soon');
  });

  it('treats a stored coming_soon on a built feature as its default status', async () => {
    const db = fakeDb({ rows: [row('ai_hooks', { status: 'coming_soon', credit_cost: null })] });
    const f = await db.svc.getFeatureByKey('ai_hooks');
    expect(f.status).toBe('premium');
    expect(f.credit).toEqual({ unit: 'clip', amount: 2, default: 2 });
  });

  it('keeps current behaviour (defaults) when the table has not been created yet', async () => {
    const db = fakeDb({ readError: "Could not find the table 'public.platform_feature_flags' in the schema cache" });
    expect(await db.svc.isFeatureEnabled('ai_clip_generation')).toBe(true);
    expect(await db.svc.isFeatureEnabled('auto_b_roll')).toBe(false);
    const all = await db.svc.getAllFeatures();
    expect(all.degraded).toBe(true);
    await expect(db.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).rejects.toThrow('Run migration 048');
  });

  it('recognises missing-table errors by code or message', () => {
    expect(isMissingTable({ code: 'PGRST205' })).toBe(true);
    expect(isMissingTable({ code: '42P01' })).toBe(true);
    expect(isMissingTable({ message: 'relation "x" does not exist' })).toBe(true);
    expect(isMissingTable({ message: 'timeout' })).toBe(false);
    expect(isMissingTable({})).toBe(false);
  });

  it('fails closed for cost-generating features when the store is unreadable and nothing is cached', async () => {
    const db = fakeDb({ readError: 'down' });
    expect(await db.svc.isFeatureEnabled('ai_clip_generation')).toBe(false);
    expect(await db.svc.isFeatureEnabled('social_media_publishing')).toBe(true);
    const all = await db.svc.getAllFeatures();
    expect(all.degraded).toBe(true);
    await expect(db.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).rejects.toThrow('Feature settings are unavailable right now');
  });

  it('keeps the last good copy when a later read fails', async () => {
    const db = fakeDb({ rows: allRows({ ai_emojis: { enabled: false } }) });
    expect(await db.svc.isFeatureEnabled('ai_clip_generation')).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db.svc as any).supabase.getClient = () => ({ from: () => ({ select: () => Promise.resolve({ data: null, error: { message: 'down' } }) }) });
    const all = await db.svc.getAllFeatures();
    expect(all.degraded).toBe(false);
    expect(all.features.find((f) => f.key === 'ai_emojis')?.enabled).toBe(false);
  });

  it('shares one read between concurrent callers', async () => {
    const db = fakeDb({ rows: allRows() });
    await Promise.all([db.svc.isFeatureEnabled('ai_emojis'), db.svc.isFeatureEnabled('auto_zoom')]);
    expect(db.reads()).toBe(1);
  });

  it('updates, records history and audit, and refreshes', async () => {
    const db = fakeDb({ rows: allRows() });
    const f = await db.svc.updateFeature(actor, 'ai_motion_graphics', { creditCost: 9 });
    expect(f.credit?.amount).toBe(9);
    expect(f.updatedBy).toEqual(actor);
    expect(db.history[0]).toMatchObject({ feature_key: 'ai_motion_graphics', action: 'credits_changed', previous: { creditCost: 6 }, next: { creditCost: 9 }, actor_id: 'admin-1' });
    expect(db.audits[0]).toMatchObject({ action: 'feature.credits_changed', next: { feature_key: 'ai_motion_graphics', creditCost: 9 } });
    expect(await db.svc.getFeatureCreditCost('ai_motion_graphics')).toBe(9);
  });

  it('names each kind of change', async () => {
    const db = fakeDb({ rows: allRows() });
    await db.svc.updateFeature(actor, 'ai_emojis', { enabled: false });
    await db.svc.updateFeature(actor, 'ai_emojis', { enabled: true });
    await db.svc.updateFeature(actor, 'ai_emojis', { status: 'standard' });
    await db.svc.updateFeature(actor, 'voice_dubbing', { config: { languages: ['en'] } });
    expect(db.history.map((h) => h.action)).toEqual(['disabled', 'enabled', 'status_changed', 'config_changed']);
  });

  it('applies bulk changes as one validated set', async () => {
    const db = fakeDb({ rows: allRows() });
    const off = ['post_scheduling', 'youtube_publishing', 'instagram_publishing', 'facebook_publishing', 'social_media_publishing'];
    await expect(db.svc.updateFeature(actor, 'social_media_publishing', { enabled: false })).rejects.toBeInstanceOf(BadRequestException);
    const res = await db.svc.bulkUpdate(actor, off.map((key) => ({ key, patch: { enabled: false } })));
    expect(res.features.filter((f) => off.includes(f.key)).every((f) => !f.enabled)).toBe(true);
    expect(db.history).toHaveLength(off.length);
  });

  it.each([
    [[], 'Send at least one change.'],
    [undefined, 'Send at least one change.'],
    [[{ key: 'nope', patch: {} }], 'Unknown feature "nope".'],
    [[null], 'Unknown feature "undefined".'],
    [[{ key: 'ai_emojis', patch: {} }, { key: 'ai_emojis', patch: {} }], 'AI Emojis appears twice in one request.'],
    [Array.from({ length: 40 }, () => ({ key: 'ai_emojis', patch: {} })), 'Too many changes in one request.'],
  ])('rejects bulk %#', async (changes, message) => {
    const db = fakeDb({ rows: allRows() });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(db.svc.bulkUpdate(actor, changes as any)).rejects.toThrow(message);
  });

  it('explains a missing table on write, and passes other errors through', async () => {
    const a = fakeDb({ rows: allRows(), writeError: 'relation "platform_feature_flags" does not exist' });
    await expect(a.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).rejects.toThrow('Run migration 048_feature_settings.sql first.');
    const b = fakeDb({ rows: allRows(), writeError: 'db down' });
    await expect(b.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).rejects.toThrow('db down');
  });

  it('still saves when history or audit writes fail', async () => {
    const a = fakeDb({ rows: allRows(), historyError: 'x' });
    await expect(a.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).resolves.toMatchObject({ enabled: false });
    const b = fakeDb({ rows: allRows(), auditError: 'x' });
    await expect(b.svc.updateFeature(actor, 'ai_emojis', { enabled: false })).resolves.toMatchObject({ enabled: false });
  });

  it('returns history, and explains a missing table', async () => {
    const db = fakeDb({ rows: allRows() });
    await db.svc.updateFeature(actor, 'ai_emojis', { enabled: false });
    expect(await db.svc.history('ai_emojis', 999)).toHaveLength(1);
    await expect(db.svc.history('nope')).rejects.toBeInstanceOf(NotFoundException);
    const a = fakeDb({ historyReadError: 'relation "platform_feature_flag_history" does not exist' });
    await expect(a.svc.history('ai_emojis')).rejects.toThrow('Run migration 048_feature_settings.sql first.');
    const b = fakeDb({ historyReadError: 'other' });
    await expect(b.svc.history('ai_emojis', 0)).rejects.toThrow('other');
  });

  it('reports usage from the right table for each kind of feature', async () => {
    const db = fakeDb({ count: 7 });
    const keys = ['ai_motion_graphics', 'ai_hooks', 'facebook_publishing', 'social_media_publishing', 'post_scheduling', 'ai_clip_generation', 'video_url_import', 'local_video_upload', 'subtitle_upload'];
    for (const k of keys) expect(await db.svc.usage(k)).toMatchObject({ key: k, uses: 7, tracked: true, windowDays: 30 });
    expect(db.countQueries.map((q) => q[0])).toEqual(['processing_jobs', 'processing_jobs', 'clip_publications', 'clip_publications', 'scheduled_posts', 'processing_jobs', 'videos', 'videos', 'processing_jobs']);
    expect(db.countQueries[6]).toContain('neq:source_type,upload');
    expect(db.countQueries[7]).toContain('eq:source_type,upload');
    expect(await db.svc.usage('custom_clip_length')).toMatchObject({ uses: null, tracked: false });
    await expect(db.svc.usage('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reports usage as untracked when a count fails', async () => {
    expect(await fakeDb({ countError: true }).svc.usage('ai_emojis')).toMatchObject({ uses: null });
    expect(await fakeDb({ countThrows: true }).svc.usage('ai_emojis')).toMatchObject({ uses: null });
  });

  describe('enforcement', () => {
    it('asserts enabled features and names the disabled one', async () => {
      const db = fakeDb({ rows: allRows({ subtitle_upload: { enabled: false } }) });
      await expect(db.svc.assertEnabled('ai_clip_generation')).resolves.toBeUndefined();
      await expect(db.svc.assertEnabled('subtitle_upload')).rejects.toThrow('Subtitle Upload is currently unavailable.');
      await expect(db.svc.assertEnabled('nope')).rejects.toBeInstanceOf(FeatureDisabledException);
      await expect(db.svc.validateFeatureAccess('subtitle_upload', { id: 'u' })).rejects.toBeInstanceOf(FeatureDisabledException);
      try {
        await db.svc.assertEnabled('subtitle_upload');
      } catch (e) {
        expect((e as FeatureDisabledException).getResponse()).toMatchObject({ code: 'FEATURE_DISABLED' });
      }
    });

    it('checks uploads and URL imports, including providers', async () => {
      const db = fakeDb({ rows: allRows({ video_url_import: { configuration: { providers: { loom: false } } } }) });
      await expect(db.svc.assertLocalUpload()).resolves.toBeUndefined();
      await expect(db.svc.assertUrlImport('youtube')).resolves.toBeUndefined();
      await expect(db.svc.assertUrlImport('unknown')).resolves.toBeUndefined();
      await expect(db.svc.assertUrlImport('loom')).rejects.toThrow('Loom links are currently disabled');
      const off = fakeDb({ rows: allRows({ local_video_upload: { enabled: false } }) });
      await expect(off.svc.assertLocalUpload()).rejects.toThrow('Local Video Upload is currently unavailable');
    });

    it('checks publishing per platform, skipping platforms with no publisher', async () => {
      const db = fakeDb({ rows: allRows({ instagram_publishing: { enabled: false } }) });
      await expect(db.svc.assertPublishing(['youtube', 'tiktok', 'other'])).resolves.toBeUndefined();
      await expect(db.svc.assertPublishing(['instagram'])).rejects.toThrow('Instagram Publishing is currently unavailable');
      await expect(db.svc.assertScheduling(['youtube'])).resolves.toBeUndefined();
      const noSched = fakeDb({ rows: allRows({ post_scheduling: { enabled: false } }) });
      await expect(noSched.svc.assertScheduling()).rejects.toThrow('Post Scheduling is currently unavailable');
    });

    it('prices enhancements from the store and enforces languages', async () => {
      const db = fakeDb({ rows: allRows({ ai_motion_graphics: { credit_cost: 9 }, voice_dubbing: { configuration: { languages: ['hi'] } }, auto_sfx: { enabled: false } }) });
      expect(await db.svc.enhancementRates(['motion_graphics', 'ai_emojis', 'unknown'])).toEqual({ motion_graphics: 9, ai_emojis: 0 });
      await expect(db.svc.enhancementRates(['voice_dubbing'], { voice_dubbing: 'hi' })).resolves.toEqual({ voice_dubbing: 10 });
      await expect(db.svc.enhancementRates(['voice_dubbing'], { voice_dubbing: 'fr' })).rejects.toThrow("Voice Dubbing isn't available for that language");
      await expect(db.svc.enhancementRates(['auto_sfx'])).rejects.toThrow('Auto SFX is currently unavailable');
    });

    it('prices hooks from the store', async () => {
      const db = fakeDb({ rows: allRows({ ai_headlines: { credit_cost: 3 }, ai_hooks: { enabled: false } }) });
      expect(await db.svc.hookCredits('headline')).toBe(3);
      expect(await db.svc.hookCredits('other')).toBe(0);
      await expect(db.svc.hookCredits('viral')).rejects.toThrow('AI Hooks are currently unavailable');
    });

    it('returns null or empty for unknown keys', async () => {
      const db = fakeDb({ rows: allRows() });
      expect(await db.svc.getFeatureCreditCost('ai_clip_generation')).toBeNull();
      expect(await db.svc.getFeatureCreditCost('nope')).toBeNull();
      expect(await db.svc.getFeatureConfig('nope')).toEqual({});
      await expect(db.svc.getFeatureByKey('nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('public config has only availability, status, credits and safe config', async () => {
    const db = fakeDb({ rows: allRows({ ai_emojis: { enabled: false } }) });
    const pub = await db.svc.getPublicFeatureConfig();
    expect(pub.features.ai_emojis).toEqual({ enabled: false, status: 'beta', credits: { unit: 'minute', amount: 0 } });
    expect(pub.features.ai_clip_generation).toEqual({ enabled: true, status: 'standard' });
    expect(pub.features.video_url_import.config).toHaveProperty('providers');
    expect(JSON.stringify(pub)).not.toMatch(/updated_by|updatedBy|email/);
    expect(pub.upload.maxBytes).toBe(500 * 1024 * 1024);
  });
});

describe('feature controllers', () => {
  const user = { sub: 'admin-1', email: undefined } as never;

  it('route admin calls to the service', async () => {
    const db = fakeDb({ rows: allRows() });
    const c = new FeatureManagementController(db.svc);
    expect((await c.all()).data?.features).toHaveLength(FEATURE_CATALOG.length);
    expect((await c.one('ai_emojis')).data?.key).toBe('ai_emojis');
    expect((await c.update(user, 'ai_emojis', { enabled: false })).data?.updatedBy).toEqual({ id: 'admin-1', email: null });
    expect((await c.history('ai_emojis')).data).toHaveLength(1);
    expect((await c.history('ai_emojis', '5')).data).toHaveLength(1);
    expect((await c.usage('ai_emojis')).data?.key).toBe('ai_emojis');
    expect((await c.bulk(user, { changes: [{ key: 'ai_emojis', patch: { enabled: true } }] })).data?.features).toBeDefined();
  });

  it('serves public availability', async () => {
    const res = await new PublicFeaturesController(fakeDb().svc).publicFeatures();
    expect(res.data?.features.ai_clip_generation.enabled).toBe(true);
  });

  it('test double resolves everything', async () => {
    const d = allFeaturesOn();
    expect(await d.hookCredits('headline')).toBe(1);
    expect(await d.hookCredits('viral')).toBe(2);
  });
});

describe('captionCredits', () => {
  it('charges the configured per-clip price, the catalog default, or nothing when off', async () => {
    const svc = Object.create(FeatureManagementService.prototype) as FeatureManagementService;
    const states = (s?: { enabled: boolean; creditCost: number | null }) =>
      jest.spyOn(svc as never, 'states' as never).mockResolvedValue({ states: new Map(s ? [['ai_captions', s]] : []) } as never);
    states({ enabled: true, creditCost: 3 });
    expect(await svc.captionCredits()).toBe(3);
    states({ enabled: true, creditCost: null });
    expect(await svc.captionCredits()).toBe(1);
    states({ enabled: false, creditCost: 3 });
    expect(await svc.captionCredits()).toBe(0);
    states();
    expect(await svc.captionCredits()).toBe(0);
  });
});
