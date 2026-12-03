import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  FeatureSettingsService,
  applyVideoSourcesPatch,
  defaultVideoSources,
  normalizeVideoSources,
} from './feature-settings.service';
import { FeatureManagementController, PublicFeaturesController } from './features.controller';

type Row = { value: unknown; updated_at: string; updated_by: string | null; updated_by_email: string | null } | null;

function fakeDb(opts: { row?: Row; readError?: string; writeError?: string; auditError?: string; auditThrows?: boolean } = {}) {
  const upserts: unknown[] = [];
  const audits: unknown[] = [];
  let row: Row = opts.row ?? null;
  const client = {
    from: (table: string) => {
      if (table === 'admin_audit_log') {
        return {
          insert: (v: unknown) => {
            if (opts.auditThrows) throw new Error('boom');
            audits.push(v);
            return Promise.resolve({ error: opts.auditError ? { message: opts.auditError } : null });
          },
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve(opts.readError ? { data: null, error: { message: opts.readError } } : { data: row, error: null }),
          }),
        }),
        upsert: (v: { value: unknown; updated_at: string; updated_by: string | null; updated_by_email: string | null }) => {
          upserts.push(v);
          if (opts.writeError) return Promise.resolve({ error: { message: opts.writeError } });
          row = { value: v.value, updated_at: v.updated_at, updated_by: v.updated_by, updated_by_email: v.updated_by_email };
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = new FeatureSettingsService({ getClient: () => client } as any);
  return { svc, upserts, audits };
}

const actor = { id: 'admin-1', email: 'a@x.com' };

describe('video source config helpers', () => {
  it('normalizes missing or bad values to the defaults', () => {
    expect(normalizeVideoSources(undefined)).toEqual(defaultVideoSources());
    const n = normalizeVideoSources({ urlImport: { enabled: 'yes', providers: { loom: false } }, localUpload: { enabled: false } });
    expect(n.urlImport.enabled).toBe(true);
    expect(n.urlImport.providers.loom).toBe(false);
    expect(n.urlImport.providers.youtube).toBe(true);
    expect(n.localUpload.enabled).toBe(false);
  });

  it('applies a partial patch', () => {
    const next = applyVideoSourcesPatch(defaultVideoSources(), { urlImport: { enabled: false, providers: { vimeo: false } }, localUpload: { enabled: false } });
    expect(next.urlImport.enabled).toBe(false);
    expect(next.urlImport.providers.vimeo).toBe(false);
    expect(next.localUpload.enabled).toBe(false);
    expect(applyVideoSourcesPatch(defaultVideoSources(), {})).toEqual(defaultVideoSources());
  });

  it.each([
    [null, 'Send a configuration object.'],
    [{ other: 1 }, 'Unknown setting "other".'],
    [{ urlImport: null }, 'urlImport must be an object.'],
    [{ urlImport: { foo: true } }, 'Unknown setting "urlImport.foo".'],
    [{ urlImport: { enabled: 'no' } }, 'urlImport.enabled must be true or false.'],
    [{ urlImport: { providers: null } }, 'urlImport.providers must be an object.'],
    [{ urlImport: { providers: { tiktok: true } } }, 'Unknown URL provider "tiktok".'],
    [{ urlImport: { providers: { youtube: 1 } } }, 'urlImport.providers.youtube must be true or false.'],
    [{ localUpload: 'x' }, 'localUpload must be an object.'],
    [{ localUpload: { maxBytes: 5 } }, 'Unknown setting "localUpload.maxBytes".'],
    [{ localUpload: { enabled: 0 } }, 'localUpload.enabled must be true or false.'],
  ])('rejects %j', (patch, message) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => applyVideoSourcesPatch(defaultVideoSources(), patch as any)).toThrow(new BadRequestException(message));
  });
});

describe('FeatureSettingsService', () => {
  it('uses defaults when the table is missing', async () => {
    const { svc } = fakeDb({ readError: 'relation "platform_feature_settings" does not exist' });
    const r = await svc.get();
    expect(r.videoSources).toEqual(defaultVideoSources());
    expect(r.updatedAt).toBeNull();
  });

  it('reads the stored row and caches it', async () => {
    const { svc } = fakeDb({ row: { value: { localUpload: { enabled: false } }, updated_at: 't', updated_by: 'u', updated_by_email: 'e' } });
    const r = await svc.get();
    expect(r.videoSources.localUpload.enabled).toBe(false);
    expect(r.updatedBy).toEqual({ id: 'u', email: 'e' });
    expect(await svc.get()).toBe(r);
  });

  it('reports no updater when the row has none', async () => {
    const { svc } = fakeDb({ row: { value: {}, updated_at: 't', updated_by: null, updated_by_email: null } });
    expect((await svc.get()).updatedBy).toBeNull();
  });

  it('saves, audits previous and next values, and returns the new state', async () => {
    const { svc, upserts, audits } = fakeDb();
    const r = await svc.update(actor, { localUpload: { enabled: false } });
    expect(r.videoSources.localUpload.enabled).toBe(false);
    expect(r.updatedBy).toEqual({ id: 'admin-1', email: 'a@x.com' });
    expect(upserts).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: 'admin-1',
      action: 'features.video_sources.updated',
      previous: { localUpload: { enabled: true } },
      next: { localUpload: { enabled: false } },
    });
  });

  it('asks for the migration when the table is missing on save', async () => {
    const { svc } = fakeDb({ writeError: 'relation "platform_feature_settings" does not exist' });
    await expect(svc.update(actor, {})).rejects.toThrow('Run migration 048_feature_settings.sql first.');
  });

  it('passes other save errors through', async () => {
    const { svc } = fakeDb({ writeError: 'db down' });
    await expect(svc.update(actor, {})).rejects.toThrow('db down');
  });

  it('still saves when the audit insert fails', async () => {
    const a = fakeDb({ auditError: 'nope' });
    await expect(a.svc.update(actor, { localUpload: { enabled: false } })).resolves.toBeDefined();
    const b = fakeDb({ auditThrows: true });
    await expect(b.svc.update(actor, { localUpload: { enabled: false } })).resolves.toBeDefined();
  });

  it('exposes public config with the upload limit', async () => {
    const { svc } = fakeDb();
    const c = await svc.publicConfig();
    expect(c.videoSources.localUpload).toEqual({ enabled: true, maxBytes: 500 * 1024 * 1024 });
    expect(c.videoSources.urlImport.providers.youtube).toBe(true);
  });

  it('blocks uploads when disabled', async () => {
    const on = fakeDb();
    await expect(on.svc.assertLocalUploadEnabled()).resolves.toBeUndefined();
    const off = fakeDb({ row: { value: { localUpload: { enabled: false } }, updated_at: 't', updated_by: null, updated_by_email: null } });
    await expect(off.svc.assertLocalUploadEnabled()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks URL imports when disabled, per provider', async () => {
    const off = fakeDb({ row: { value: { urlImport: { enabled: false } }, updated_at: 't', updated_by: null, updated_by_email: null } });
    await expect(off.svc.assertUrlImportAllowed('youtube')).rejects.toThrow('Importing from a URL is currently disabled');
    const noLoom = fakeDb({ row: { value: { urlImport: { providers: { loom: false } } }, updated_at: 't', updated_by: null, updated_by_email: null } });
    await expect(noLoom.svc.assertUrlImportAllowed('loom')).rejects.toThrow('Loom links are currently disabled');
    await expect(noLoom.svc.assertUrlImportAllowed('youtube')).resolves.toBeUndefined();
    await expect(noLoom.svc.assertUrlImportAllowed('unknown')).resolves.toBeUndefined();
  });
});

describe('feature controllers', () => {
  it('admin GET and PATCH return config with labels and upload capabilities', async () => {
    const { svc } = fakeDb();
    const ctrl = new FeatureManagementController(svc);
    const got = await ctrl.get();
    expect(got.data?.providerLabels.googleDrive).toBe('Google Drive');
    expect(got.data?.upload.maxBytes).toBe(500 * 1024 * 1024);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const patched = await ctrl.update({ sub: 'admin-1', email: undefined } as any, { urlImport: { enabled: false } });
    expect(patched.data?.videoSources.urlImport.enabled).toBe(false);
    expect(patched.data?.updatedBy).toEqual({ id: 'admin-1', email: null });
  });

  it('public GET returns availability', async () => {
    const { svc } = fakeDb();
    const res = await new PublicFeaturesController(svc).features_();
    expect(res.data?.videoSources.urlImport.enabled).toBe(true);
  });
});
