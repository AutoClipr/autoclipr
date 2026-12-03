import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { ENHANCEMENTS } from '../../common/enhancements';
import { HOOK_TEMPLATES } from '../../common/hook-templates';
import {
  CHARGE_REASONS, DAY_MS, FEATURES, JOB_LABEL, JobRow, LedgerRow, Operation, Person, UsageRow, aiOverview, buildOperations, isRefundReason,
} from './ai-usage-analytics';

const PAGE = 1000;
const CACHE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RangeQuery = { range?: string; from?: string; to?: string; fresh?: string };
type Dataset = { ops: Operation[]; jobs: JobRow[]; usage: UsageRow[]; people: Map<string, Person>; earliest: number | null };

export type PriceInput = { model: string; provider: string; input_per_1m_tokens?: number | null; output_per_1m_tokens?: number | null; per_audio_minute?: number | null; per_1m_characters?: number | null };

/** Admin → AI Usage. Reads the ledger, jobs and AI usage events with the service role. */
@Injectable()
export class AiUsageAdminService {
  private readonly logger = new Logger(AiUsageAdminService.name);
  private cache = new Map<string, { at: number; data: Promise<Dataset> }>();

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly config: ConfigService,
  ) {}

  private get db() {
    return this.supabase.getClient();
  }

  private async pages<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data as T[] | null) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  /** today | 7 | 30 | 90 | all | custom (from/to yyyy-mm-dd). The previous period has the same length. */
  static range(q: RangeQuery, now: number): { from: number | null; to: number; prev: { from: number; to: number } | null } {
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    let from: number;
    let to = now;
    if (q.range === 'all') return { from: null, to: now, prev: null };
    if (q.range === 'custom' || (q.from && q.to)) {
      from = Date.parse(q.from ?? '');
      to = Math.min(now, Date.parse(q.to ?? '') + DAY_MS - 1);
      if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new BadRequestException('Choose a valid date range.');
      if (to - from > 366 * DAY_MS) throw new BadRequestException('Choose a range of a year or less.');
    } else if (q.range === 'today') {
      from = today;
    } else {
      const days = [7, 30, 90].includes(Number(q.range)) ? Number(q.range) : 30;
      from = today - (days - 1) * DAY_MS;
    }
    const span = to - from;
    return { from, to, prev: { from: from - span - 1, to: from - 1 } };
  }

  private async load(since: number | null): Promise<Dataset> {
    const sinceIso = since == null ? null : new Date(since).toISOString();
    // Jobs can start a little before their charge is written; look back a day.
    const jobsSince = since == null ? null : new Date(since - DAY_MS).toISOString();
    const [ledger, jobs, usage] = await Promise.all([
      this.pages<LedgerRow>((f, t) => {
        let q = this.db.from('credit_transactions').select('id, user_id, amount, reason, reference_id, created_at');
        if (sinceIso) q = q.gte('created_at', sinceIso);
        return q.order('created_at', { ascending: true }).range(f, t);
      }),
      this.pages<JobRow>((f, t) => {
        let q = this.db.from('processing_jobs')
          .select('id, user_id, video_id, job_type, status, payload, error_message, attempts, created_at, started_at, completed_at')
          .in('job_type', ['url_pipeline', 'analyze_video', 'generate_clips']);
        if (jobsSince) q = q.gte('created_at', jobsSince);
        return q.order('created_at', { ascending: true }).range(f, t);
      }),
      this.pages<UsageRow>((f, t) => {
        let q = this.db.from('ai_usage_events').select('id, created_at, user_id, video_id, feature, provider, model, input_tokens, output_tokens, audio_seconds, characters, status, est_cost_usd');
        if (sinceIso) q = q.gte('created_at', sinceIso);
        return q.order('created_at', { ascending: true }).range(f, t);
      }).catch(() => [] as UsageRow[]), // table missing before migration 047
    ]);
    const relevant = ledger.filter((r) => (r.amount < 0 && CHARGE_REASONS.has(r.reason)) || (r.amount > 0 && isRefundReason(r.reason)));
    const ops = buildOperations(relevant, jobs);
    const people = await this.people([...ops.map((o) => o.userId), ...jobs.map((j) => j.user_id)]);
    const earliest = ops.length ? new Date(ops[0].at).getTime() : null;
    return { ops, jobs, usage, people, earliest };
  }

  async people(ids: string[]): Promise<Map<string, Person>> {
    const map = new Map<string, Person>();
    const unique = [...new Set(ids)].filter(Boolean);
    for (let i = 0; i < unique.length; i += 200) {
      const { data, error } = await this.db.from('profiles').select('id, email, full_name, avatar_url, subscription_tier').in('id', unique.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const p of (data ?? []) as Person[]) map.set(p.id, p);
    }
    return map;
  }

  private dataset(since: number | null, fresh: boolean): Promise<Dataset> {
    const key = since == null ? 'all' : String(Math.floor(since / DAY_MS));
    const hit = this.cache.get(key);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const data = this.load(since);
    this.cache.set(key, { at: Date.now(), data });
    data.catch(() => this.cache.delete(key));
    return data;
  }

  private async resolve(q: RangeQuery) {
    const now = Date.now();
    const r = AiUsageAdminService.range(q, now);
    const data = await this.dataset(r.prev ? r.prev.from : r.from, q.fresh === '1');
    const from = r.from ?? data.earliest ?? Math.floor(now / DAY_MS) * DAY_MS;
    return { now, data, range: { from, to: r.to }, prev: r.prev };
  }

  async overview(q: RangeQuery) {
    const { now, data, range, prev } = await this.resolve(q);
    return { ...aiOverview(data, range, prev, now), pricing: this.creditPricing(), all: q.range === 'all' };
  }

  /** Recent AI operations, server-side filtered and paginated. */
  async transactions(q: RangeQuery & { q?: string; feature?: string; status?: string; sort?: string; page?: string; size?: string }) {
    const { data, range } = await this.resolve(q);
    const term = q.q?.trim().toLowerCase();
    let rows = data.ops.filter((o) => {
      const t = new Date(o.at).getTime();
      return t >= range.from && t <= range.to;
    });
    if (q.feature && q.feature !== 'all') rows = rows.filter((o) => o.features.includes(q.feature!));
    if (q.status && q.status !== 'all') rows = rows.filter((o) => (q.status === 'processing' ? ['processing', 'queued', 'pending'].includes(o.status) : o.status === q.status));
    if (term) rows = rows.filter((o) => {
      const p = data.people.get(o.userId);
      return [p?.email, p?.full_name].some((v) => v?.toLowerCase().includes(term));
    });
    const sort = q.sort ?? 'newest';
    rows = [...rows].sort((a, b) => sort === 'oldest' ? a.at.localeCompare(b.at) : sort === 'credits' ? b.net - a.net : b.at.localeCompare(a.at));
    const size = [10, 25, 50].includes(Number(q.size)) ? Number(q.size) : 10;
    const page = Math.max(1, Number(q.page) || 1);
    const names = new Map(FEATURES.map((f) => [f.id, f.name]));
    return {
      total: rows.length,
      page,
      size,
      rows: rows.slice((page - 1) * size, page * size).map((o) => {
        const p = data.people.get(o.userId);
        return {
          id: o.id, at: o.at, status: o.status, credits: Math.round(o.net * 10) / 10, charged: o.charged, refunded: o.refunded,
          operation: o.jobType ? JOB_LABEL[o.jobType] ?? o.jobType : 'AI pipeline',
          features: o.features.map((f) => names.get(f) ?? f),
          user: { id: o.userId, name: p?.full_name ?? null, email: p?.email ?? null, avatar_url: p?.avatar_url ?? null, plan: p?.subscription_tier ?? 'starter' },
        };
      }),
    };
  }

  /** One operation with its credit split and the provider calls it made. */
  async transaction(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Operation not found.');
    const { data } = await this.resolve({ range: 'all' });
    const o = data.ops.find((x) => x.id === id);
    if (!o) throw new NotFoundException('Operation not found.');
    const p = data.people.get(o.userId);
    let calls: UsageRow[] = [];
    if (o.videoId) {
      const { data: rows } = await this.db.from('ai_usage_events')
        .select('id, created_at, user_id, video_id, feature, provider, model, input_tokens, output_tokens, audio_seconds, characters, status, est_cost_usd')
        .eq('video_id', o.videoId).order('created_at', { ascending: true }).limit(500);
      calls = (rows ?? []) as UsageRow[];
    }
    const names = new Map(FEATURES.map((f) => [f.id, f.name]));
    return {
      id: o.id, at: o.at, status: o.status, error: o.error, jobId: o.jobId, videoId: o.videoId,
      operation: o.jobType ? JOB_LABEL[o.jobType] ?? o.jobType : 'AI pipeline',
      startedAt: o.startedAt, completedAt: o.completedAt, attempts: o.attempts,
      charged: o.charged, refunded: o.refunded, net: o.net,
      split: Object.entries(o.split).map(([k, v]) => ({ feature: names.get(k) ?? k, credits: Math.round(v * 10) / 10 })).filter((x) => x.credits > 0 || x.feature !== 'AI clipping'),
      features: o.features.map((f) => names.get(f) ?? f),
      user: { id: o.userId, name: p?.full_name ?? null, email: p?.email ?? null, avatar_url: p?.avatar_url ?? null, plan: p?.subscription_tier ?? 'starter' },
      calls: calls.map((c) => ({ ...c, est_cost_usd: c.est_cost_usd == null ? null : Number(c.est_cost_usd) })),
      estCostUsd: calls.reduce((s, c) => s + Number(c.est_cost_usd ?? 0), 0),
    };
  }

  /** What each feature costs in credits, from the app's own configuration. */
  creditPricing() {
    const clipCost = this.config.get<number>('clipCreditCost') ?? 1;
    const hookCredits = [...new Set(HOOK_TEMPLATES.map((t) => t.credits))].sort((a, b) => a - b);
    return [
      { feature: 'AI clipping', price: `${clipCost} credit${clipCost === 1 ? '' : 's'} per clip`, source: 'CLIP_CREDIT_COST' },
      { feature: 'AI hooks & headlines', price: hookCredits.length ? `${hookCredits.join(' or ')} credits per clip` : '—', source: 'Hook templates' },
      ...ENHANCEMENTS.filter((e) => e.available).map((e) => ({ feature: e.name, price: e.creditsPerMinute ? `${e.creditsPerMinute} credits per clip-minute` : 'Included', source: 'Enhancement catalogue' })),
    ];
  }

  async prices() {
    const { data, error } = await this.db.from('ai_model_prices').select('*').order('provider').order('model');
    if (error) return { configured: false, rows: [] };
    return { configured: true, rows: data ?? [] };
  }

  async savePrice(actor: { id: string | null; email: string | null }, p: PriceInput) {
    const model = p.model.trim();
    if (!model || model.length > 80) throw new BadRequestException('Enter a model name.');
    const nums = [p.input_per_1m_tokens, p.output_per_1m_tokens, p.per_audio_minute, p.per_1m_characters];
    if (nums.every((n) => n == null)) throw new BadRequestException('Enter at least one price.');
    if (nums.some((n) => n != null && (!Number.isFinite(n) || n < 0 || n > 100000))) throw new BadRequestException('Prices must be between 0 and 100,000 USD.');
    const { data: before } = await this.db.from('ai_model_prices').select('*').eq('model', model).maybeSingle();
    const row = {
      model, provider: p.provider.trim() || 'openai',
      input_per_1m_tokens: p.input_per_1m_tokens ?? null, output_per_1m_tokens: p.output_per_1m_tokens ?? null,
      per_audio_minute: p.per_audio_minute ?? null, per_1m_characters: p.per_1m_characters ?? null,
      updated_at: new Date().toISOString(), updated_by: actor.id,
    };
    const { error } = await this.db.from('ai_model_prices').upsert(row, { onConflict: 'model' });
    if (error) throw new BadRequestException(error.message.includes('ai_model_prices') ? 'Run migration 047_ai_usage_tracking.sql first.' : error.message);
    try {
      await this.db.from('admin_audit_log').insert({ actor_id: actor.id, actor_email: actor.email, target_id: null, action: 'ai.price.updated', previous: before ?? null, next: row });
    } catch (err) {
      this.logger.warn(`Price change not audited: ${err instanceof Error ? err.message : String(err)}`);
    }
    return row;
  }
}
