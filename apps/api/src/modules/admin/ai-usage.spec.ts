import { BadRequestException, NotFoundException } from '@nestjs/common';
import { aiOverview, applyRefund, buildOperations, errorCategory, splitCharge, isRefundReason, FEATURES, JobRow, LedgerRow } from './ai-usage-analytics';
import { AiUsageAdminService } from './ai-usage.service';
import { AiUsageAdminController } from './ai-usage.controller';
import { createMockSupabaseClient, mockQueryBuilder, mockSupabaseAdminService } from '../../test-utils/supabase-mock';

const DAY = 86400000;
const NOW = Date.parse('2026-12-03T12:00:00Z');
const ago = (d: number, h = 0) => new Date(NOW - d * DAY - h * 3600_000).toISOString();
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ledger = (n: number, amount: number, reason: string, ref: string | null, at: string, user = 'u1'): LedgerRow => ({ id: ID(n), user_id: user, amount, reason, reference_id: ref, created_at: at });
const job = (id: string, video: string, at: string, over: Partial<JobRow> = {}): JobRow => ({
  id, user_id: 'u1', video_id: video, job_type: 'url_pipeline', status: 'completed', payload: { clip_count: 2 },
  error_message: null, attempts: 1, created_at: at, started_at: at, completed_at: new Date(new Date(at).getTime() + 90_000).toISOString(), ...over,
});

describe('credit split', () => {
  it('splits hook, enhancements by rate, and the rest as clipping', () => {
    const { split, features } = splitCharge(48, {
      clip_count: 2, hook: { credits: 3 },
      enhancements: { motion_graphics: {}, enhance_audio: {}, ai_emojis: {}, off: null },
      enhancement_billing: { per_minute: 12, charged: 24 },
    });
    expect(split).toEqual({ clip_generation: 18, ai_hooks: 6, motion_graphics: 12, enhance_audio: 12, ai_emojis: 0 });
    expect(features).toEqual(['clip_generation', 'ai_hooks', 'motion_graphics', 'enhance_audio', 'ai_emojis']);
    expect(splitCharge(5, null)).toEqual({ split: { clip_generation: 5 }, features: ['clip_generation'] });
  });

  it('refunds come off the part they refund', () => {
    const s = { clip_generation: 18, ai_hooks: 6, motion_graphics: 12, enhance_audio: 12 };
    applyRefund(s, 'hook_render_failed', 3);
    expect(s.ai_hooks).toBe(3);
    applyRefund(s, 'enhancement_settle', 12);
    expect(s.motion_graphics).toBe(6);
    expect(s.enhance_audio).toBe(6);
    applyRefund(s, 'url_import_pipeline_failed', 999);
    expect(Object.values(s).every((v) => Math.abs(v) < 1e-9)).toBe(true);
    const empty = { clip_generation: 0 };
    applyRefund(empty, 'hook_render_failed', 3);
    expect(empty).toEqual({ clip_generation: 0 });
  });

  it('classifies refund reasons and errors', () => {
    expect(isRefundReason('pipeline_failed')).toBe(true);
    expect(isRefundReason('enhancement_settle')).toBe(true);
    expect(isRefundReason('coupon_bonus')).toBe(false);
    expect(errorCategory(null)).toBe('Unknown');
    expect(errorCategory('OpenAI quota exceeded')).toBe('Provider quota');
    expect(errorCategory('whisper model error')).toBe('AI provider');
    expect(errorCategory('yt-dlp: Sign in to confirm')).toBe('Source download');
    expect(errorCategory('ffmpeg exited 1')).toBe('Rendering');
    expect(errorCategory('Job stalled')).toBe('Timeout');
    expect(errorCategory('bucket not found')).toBe('Storage');
    expect(errorCategory('weird')).toBe('Other');
  });

  it('only lists enabled features', () => {
    expect(FEATURES.map((f) => f.id)).not.toContain('eye_contact');
    expect(FEATURES[0].id).toBe('clip_generation');
  });
});

describe('operations and overview', () => {
  const v1 = 'v1';
  const v2 = 'v2';
  const rows = [
    ledger(1, -10, 'url_import_pipeline', v1, ago(1)),
    ledger(2, 4, 'url_import_pipeline_failed', v1, ago(1, -1)),
    ledger(3, -6, 'clip_generation', v2, ago(2), 'u2'),
    ledger(4, -6, 'clip_generation', v2, ago(1, 2), 'u2'),
    ledger(5, 50, 'coupon_bonus', null, ago(1)),
    ledger(6, -5, 'upload_pipeline', null, ago(40)),
  ];
  const jobs = [
    job('j1', v1, ago(1), { payload: { clip_count: 2, hook: { credits: 2 } } }),
    job('j2', v2, ago(2), { job_type: 'generate_clips', user_id: 'u2', status: 'failed', error_message: 'ffmpeg died', attempts: 2 }),
    job('j3', v2, ago(1, 2), { job_type: 'generate_clips', user_id: 'u2', status: 'processing', completed_at: null }),
    job('j4', 'v9', ago(0), { status: 'queued', started_at: null, completed_at: null }),
  ];
  const ops = buildOperations(rows.filter((r) => r.reason !== 'coupon_bonus'), jobs);

  it('pairs charges with their job and refunds', () => {
    expect(ops.map((o) => [o.id, o.jobId, o.net])).toEqual([[ID(6), null, 5], [ID(3), 'j2', 6], [ID(4), 'j3', 6], [ID(1), 'j1', 6]]);
    const first = ops.find((o) => o.id === ID(1))!;
    expect(first.refunded).toBe(4);
    expect(first.features).toEqual(['clip_generation', 'ai_hooks']);
    expect(first.status).toBe('completed');
    expect(ops.find((o) => o.id === ID(6))!.status).toBe('unknown');
  });

  it('builds KPIs, features, consumers, health and cost from real rows', () => {
    const people = new Map([['u1', { id: 'u1', email: 'a@x.com', full_name: 'Ann', avatar_url: null, subscription_tier: 'pro' }]]);
    const usage = [
      { id: 'e1', created_at: ago(1), user_id: 'u1', video_id: v1, feature: 'transcription', provider: 'openai', model: 'whisper-1', input_tokens: null, output_tokens: null, audio_seconds: 120, characters: null, status: 'success', est_cost_usd: 0.012 },
      { id: 'e2', created_at: ago(1), user_id: 'u1', video_id: v1, feature: 'clip_analysis', provider: 'deepseek', model: 'deepseek-x', input_tokens: 1000, output_tokens: 200, audio_seconds: null, characters: null, status: 'success', est_cost_usd: null },
    ];
    const range = { from: Math.floor(NOW / DAY) * DAY - 6 * DAY, to: NOW };
    const prev = { from: range.from - (range.to - range.from) - 1, to: range.from - 1 };
    const o = aiOverview({ ops, jobs, usage, people }, range, prev, NOW);
    expect(o.kpis.credits.value).toBe(18);
    expect(o.kpis.operations).toMatchObject({ value: 3, changePct: null });
    expect(o.kpis.activeUsers.value).toBe(2);
    expect(o.kpis.topFeature).toEqual({ name: 'AI clipping', operations: 3 });
    expect(o.kpis.avgCredits.value).toBe(6);
    expect(o.kpis.successRate).toMatchObject({ value: 50, finished: 2 });
    expect(o.series).toHaveLength(7);
    expect(o.series.every((s) => s.prevCredits === 0)).toBe(true);
    const hooks = o.features.find((f) => f.id === 'ai_hooks')!;
    expect(hooks).toMatchObject({ operations: 1, users: 1, adoptionPct: 50 });
    expect(o.consumers[0]).toMatchObject({ id: 'u2', credits: 12, plan: 'starter' });
    expect(o.consumers[1]).toMatchObject({ name: 'Ann', topFeature: 'AI hooks & headlines' });
    expect(o.health).toMatchObject({ completed: 1, failed: 1, processing: 1, queued: 1, retried: 1, queueNow: 1, successRate: 50, avgSeconds: 90 });
    expect(o.health.failures[0]).toMatchObject({ id: 'j2', category: 'Rendering', feature: 'Generate clips' });
    expect(o.cost).toMatchObject({ tracked: true, totalUsd: 0.012, requests: 2, unpriced: 1, perOperationUsd: 0.004, perUserUsd: 0.006 });
    expect(o.cost.rows[0]).toMatchObject({ model: 'whisper-1', audioMinutes: 2 });
  });

  it('handles an empty period', () => {
    const o = aiOverview({ ops: [], jobs: [], usage: [], people: new Map() }, { from: NOW - DAY, to: NOW }, null, NOW);
    expect(o.kpis.topFeature).toBeNull();
    expect(o.kpis.avgCredits.value).toBeNull();
    expect(o.kpis.successRate.value).toBeNull();
    expect(o.cost).toMatchObject({ tracked: false, perOperationUsd: null, perUserUsd: null, trackingSince: null });
    expect(o.health.avgSeconds).toBeNull();
  });
});

describe('AiUsageAdminService', () => {
  let client: ReturnType<typeof createMockSupabaseClient>;
  const config = { get: jest.fn(() => 2) };
  const tables: Record<string, unknown[]> = {};
  const setData = () => {
    tables.credit_transactions = [
      { id: ID(1), user_id: 'u1', amount: -10, reason: 'url_import_pipeline', reference_id: 'v1', created_at: new Date(Date.now() - 3600_000).toISOString() },
    ];
    tables.processing_jobs = [];
    tables.ai_usage_events = [];
    tables.profiles = [{ id: 'u1', email: 'ann@x.com', full_name: 'Ann', avatar_url: null, subscription_tier: 'pro' }];
    tables.ai_model_prices = [{ model: 'gpt-4o' }];
  };
  beforeEach(() => {
    setData();
    client = createMockSupabaseClient();
    client.from.mockImplementation((t: string) => mockQueryBuilder({ data: tables[t] ?? [], error: null }));
  });
  const svc = () => new AiUsageAdminService(mockSupabaseAdminService(client) as never, config as never);

  it('range presets, custom and errors', () => {
    const n = NOW;
    const today = Math.floor(n / DAY) * DAY;
    expect(AiUsageAdminService.range({ range: 'all' }, n)).toEqual({ from: null, to: n, prev: null });
    expect(AiUsageAdminService.range({ range: 'today' }, n).from).toBe(today);
    expect(AiUsageAdminService.range({ range: '7' }, n).from).toBe(today - 6 * DAY);
    expect(AiUsageAdminService.range({}, n).from).toBe(today - 29 * DAY);
    expect(AiUsageAdminService.range({ range: 'custom', from: '2026-11-01', to: '2026-11-02' }, n).prev).toEqual({ from: Date.parse('2026-11-01') - (2 * DAY - 1) - 1, to: Date.parse('2026-11-01') - 1 });
    expect(() => AiUsageAdminService.range({ range: 'custom', from: 'x', to: 'y' }, n)).toThrow(BadRequestException);
    expect(() => AiUsageAdminService.range({ from: '2024-01-01', to: '2026-01-01' }, n)).toThrow(BadRequestException);
  });

  it('overview, caching, credit pricing and all-time', async () => {
    const s = svc();
    const o = await s.overview({ range: '7' });
    expect(o.kpis.operations.value).toBe(1);
    expect(o.pricing[0]).toEqual({ feature: 'AI clipping', price: '2 credits per clip', source: 'CLIP_CREDIT_COST' });
    const calls = client.from.mock.calls.length;
    await s.overview({ range: '7' });
    expect(client.from.mock.calls.length).toBe(calls);
    await s.overview({ range: '7', fresh: '1' });
    expect(client.from.mock.calls.length).toBeGreaterThan(calls);
    expect((await s.overview({ range: 'all' })).all).toBe(true);
  });

  it('drops a failed load and survives a missing usage table', async () => {
    client.from.mockImplementation((t: string) => mockQueryBuilder(t === 'ai_usage_events' ? { data: null, error: { message: 'missing' } as never } : { data: tables[t] ?? [], error: null }));
    expect((await svc().overview({})).cost.tracked).toBe(false);
    client.from.mockImplementation(() => mockQueryBuilder({ data: null, error: { message: 'down' } as never }));
    const s = svc();
    await expect(s.overview({})).rejects.toThrow('down');
    client.from.mockImplementation((t: string) => mockQueryBuilder({ data: tables[t] ?? [], error: null }));
    await expect(s.overview({})).resolves.toBeTruthy();
  });

  it('operations list filters, sorts and pages', async () => {
    const s = svc();
    const r = await s.transactions({ range: '7', q: 'ann', feature: 'clip_generation', status: 'unknown', sort: 'credits', page: '1', size: '25' });
    expect(r).toMatchObject({ total: 1, size: 25 });
    expect(r.rows[0]).toMatchObject({ credits: 10, operation: 'AI pipeline', user: { email: 'ann@x.com' } });
    expect((await s.transactions({ range: '7', q: 'zzz' })).total).toBe(0);
    expect((await s.transactions({ range: '7', status: 'processing' })).total).toBe(0);
    expect((await s.transactions({ range: '7', feature: 'ai_hooks' })).total).toBe(0);
    expect((await s.transactions({ range: '7', sort: 'oldest' })).total).toBe(1);
  });

  it('operation detail with provider calls', async () => {
    tables.ai_usage_events = [{ id: 'e', created_at: new Date().toISOString(), video_id: 'v1', est_cost_usd: '0.01' }];
    const d = await svc().transaction(ID(1));
    expect(d).toMatchObject({ net: 10, videoId: 'v1', user: { name: 'Ann' } });
    expect(d.calls[0].est_cost_usd).toBe(0.01);
    expect(d.estCostUsd).toBe(0.01);
    await expect(svc().transaction('bad')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc().transaction(ID(99))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('prices: list, validate, save with audit', async () => {
    const s = svc();
    expect(await s.prices()).toEqual({ configured: true, rows: [{ model: 'gpt-4o' }] });
    await expect(s.savePrice({ id: 'a', email: 'e' }, { model: ' ', provider: 'openai' })).rejects.toThrow('model');
    await expect(s.savePrice({ id: 'a', email: 'e' }, { model: 'm', provider: 'openai' })).rejects.toThrow('at least one');
    await expect(s.savePrice({ id: 'a', email: 'e' }, { model: 'm', provider: 'openai', per_audio_minute: -1 })).rejects.toThrow('between');
    const row = await s.savePrice({ id: 'a', email: 'e' }, { model: 'deepseek-x', provider: '', input_per_1m_tokens: 0.27, output_per_1m_tokens: 1.1 });
    expect(row).toMatchObject({ model: 'deepseek-x', provider: 'openai', per_audio_minute: null });
    client.from.mockImplementation((t: string) => mockQueryBuilder(t === 'ai_model_prices' ? { data: null, error: { message: 'relation "ai_model_prices" does not exist' } as never } : { data: [], error: null }));
    expect(await s.prices()).toEqual({ configured: false, rows: [] });
    await expect(s.savePrice({ id: 'a', email: 'e' }, { model: 'm', provider: 'openai', per_audio_minute: 1 })).rejects.toThrow('047');
  });

  it('people errors propagate', async () => {
    client.from.mockImplementation(() => mockQueryBuilder({ data: null, error: { message: 'p' } as never }));
    await expect(svc().people(['u1'])).rejects.toThrow('p');
  });
});

describe('AiUsageAdminController', () => {
  it('delegates', async () => {
    const service = Object.fromEntries(['overview', 'transactions', 'transaction', 'prices', 'savePrice'].map((k) => [k, jest.fn().mockResolvedValue({ k })]));
    const c = new AiUsageAdminController(service as never);
    await c.overview({ range: '7' });
    await c.operations({ page: '2' });
    await c.operation('x');
    await c.prices();
    await c.savePrice({ sub: 'a', email: 'e' }, { model: 'm', provider: 'p' });
    expect(service.savePrice).toHaveBeenCalledWith({ id: 'a', email: 'e' }, { model: 'm', provider: 'p' });
    expect(service.transactions).toHaveBeenCalledWith({ page: '2' });
  });
});
