/**
 * AI usage analytics from real records:
 * - credit_transactions: one debit per AI pipeline run, refunds tied to the same video
 * - processing_jobs: the run's payload (clip count, hook, enhancements and the
 *   rates charged) and its status
 * - ai_usage_events: provider calls with tokens / seconds / characters and an
 *   estimated cost (migration 047)
 *
 * A run's credits are split across features by the rates recorded in its own
 * payload: hook credits × clips, the enhancement charge by each enhancement's
 * credits-per-minute share, and the rest as clip generation. Refunds come off
 * the part they refund. Nothing is priced from assumptions.
 */

import { ENHANCEMENTS } from '../../common/enhancements';

export const DAY_MS = 24 * 3600 * 1000;

/** Ledger reasons that are AI pipeline charges. */
export const CHARGE_REASONS = new Set(['clip_generation', 'url_import_pipeline', 'upload_pipeline']);
/** Ledger reasons that give AI credits back. */
export const isRefundReason = (r: string) => r.endsWith('_failed') || r === 'enhancement_settle';

export type LedgerRow = { id: string; user_id: string; amount: number; reason: string; reference_id: string | null; created_at: string };
export type JobRow = {
  id: string; user_id: string; video_id: string | null; job_type: string; status: string; payload: Record<string, unknown> | null;
  error_message: string | null; attempts: number; created_at: string; started_at: string | null; completed_at: string | null;
};
export type UsageRow = {
  id: string; created_at: string; user_id: string | null; video_id: string | null; feature: string; provider: string; model: string;
  input_tokens: number | null; output_tokens: number | null; audio_seconds: number | null; characters: number | null; status: string; est_cost_usd: number | null;
};
export type Person = { id: string; email: string | null; full_name: string | null; avatar_url: string | null; subscription_tier: string | null };

export type Category = 'content' | 'video' | 'audio' | 'translation';
export type FeatureMeta = { id: string; name: string; category: Category; pricing: string };

const ENH_CATEGORY: Record<string, Category> = { creative: 'video', look: 'video', sound: 'audio', translate: 'translation' };

/** Features that exist and are enabled in the app; planned ones are left out. */
export const FEATURES: FeatureMeta[] = [
  { id: 'clip_generation', name: 'AI clipping', category: 'content', pricing: 'Per clip (transcription, highlight detection, AI titles)' },
  { id: 'ai_hooks', name: 'AI hooks & headlines', category: 'content', pricing: 'Per clip, by hook template' },
  ...ENHANCEMENTS.filter((e) => e.available).map((e) => ({
    id: e.id, name: e.name, category: ENH_CATEGORY[e.group] ?? 'video',
    pricing: e.creditsPerMinute ? `${e.creditsPerMinute} credits per clip-minute` : 'Included (no extra credits)',
  })),
];
const RATE: Record<string, number> = Object.fromEntries(ENHANCEMENTS.map((e) => [e.id, e.creditsPerMinute]));

const AI_JOB_TYPES = new Set(['url_pipeline', 'analyze_video', 'generate_clips']);
export const JOB_LABEL: Record<string, string> = { url_pipeline: 'Import & clip (URL)', analyze_video: 'Upload & clip', generate_clips: 'Generate clips' };

type Split = Record<string, number>;

/** One charge's credits by feature, from the job payload it paid for. */
export function splitCharge(amount: number, payload: Record<string, unknown> | null): { split: Split; features: string[] } {
  const p = payload ?? {};
  const clips = Number(p.clip_count ?? 0) || 0;
  const hook = (p.hook as { credits?: number } | undefined)?.credits;
  const hookCredits = hook && clips ? Math.min(amount, hook * clips) : 0;
  const enh = Object.entries((p.enhancements as Record<string, unknown> | undefined) ?? {}).filter(([, v]) => v != null).map(([k]) => k);
  const fxCharged = Math.min(amount - hookCredits, Number((p.enhancement_billing as { charged?: number } | undefined)?.charged ?? 0) || 0);
  const split: Split = { clip_generation: Math.max(0, amount - hookCredits - fxCharged) };
  if (hookCredits) split.ai_hooks = hookCredits;
  const rateSum = enh.reduce((s, id) => s + (RATE[id] ?? 0), 0);
  for (const id of enh) split[id] = rateSum ? (fxCharged * (RATE[id] ?? 0)) / rateSum : 0;
  return { split, features: ['clip_generation', ...(hook ? ['ai_hooks'] : []), ...enh] };
}

/** Take a refund off the part it refunds (proportionally within that part). */
export function applyRefund(split: Split, reason: string, amount: number): void {
  const keys = reason === 'hook_render_failed' ? ['ai_hooks']
    : reason === 'enhancement_settle' ? Object.keys(split).filter((k) => k !== 'clip_generation' && k !== 'ai_hooks')
    : Object.keys(split);
  const pool = keys.reduce((s, k) => s + (split[k] ?? 0), 0);
  if (!pool) return;
  const take = Math.min(amount, pool);
  for (const k of keys) split[k] = (split[k] ?? 0) - (take * (split[k] ?? 0)) / pool;
}

export type Operation = {
  id: string; userId: string; videoId: string | null; at: string; charged: number; refunded: number; net: number;
  split: Split; features: string[]; jobId: string | null; jobType: string | null; status: string; error: string | null;
  startedAt: string | null; completedAt: string | null; attempts: number;
};

/** Pair each charge with its refunds and its job. */
export function buildOperations(ledger: LedgerRow[], jobs: JobRow[]): Operation[] {
  const refundsByRef = new Map<string, LedgerRow[]>();
  for (const r of ledger) if (r.amount > 0 && r.reference_id && isRefundReason(r.reason)) refundsByRef.set(r.reference_id, [...(refundsByRef.get(r.reference_id) ?? []), r]);
  const jobsByVideo = new Map<string, JobRow[]>();
  for (const j of jobs) if (j.video_id && AI_JOB_TYPES.has(j.job_type)) jobsByVideo.set(j.video_id, [...(jobsByVideo.get(j.video_id) ?? []), j]);

  const charges = ledger.filter((r) => r.amount < 0 && CHARGE_REASONS.has(r.reason)).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const usedRefunds = new Set<string>();
  const usedJobs = new Set<string>();
  return charges.map((c) => {
    const charged = -c.amount;
    // The job created for this charge: same video, created at or after it, not yet matched.
    const job = c.reference_id
      ? (jobsByVideo.get(c.reference_id) ?? []).filter((j) => !usedJobs.has(j.id) && j.created_at >= new Date(new Date(c.created_at).getTime() - 60_000).toISOString())
          .sort((a, b) => a.created_at.localeCompare(b.created_at))[0] ?? null
      : null;
    if (job) usedJobs.add(job.id);
    const { split, features } = splitCharge(charged, job?.payload ?? null);
    let refunded = 0;
    // Refunds for this video after this charge and before the next charge for the same video.
    const nextCharge = charges.find((x) => x.reference_id === c.reference_id && x.created_at > c.created_at);
    for (const r of c.reference_id ? refundsByRef.get(c.reference_id) ?? [] : []) {
      if (usedRefunds.has(r.id) || r.created_at < c.created_at || (nextCharge && r.created_at >= nextCharge.created_at)) continue;
      usedRefunds.add(r.id);
      const amt = Math.min(r.amount, charged - refunded);
      if (amt <= 0) continue;
      applyRefund(split, r.reason, amt);
      refunded += amt;
    }
    return {
      id: c.id, userId: c.user_id, videoId: c.reference_id, at: c.created_at, charged, refunded, net: charged - refunded,
      split, features, jobId: job?.id ?? null, jobType: job?.job_type ?? null,
      status: job?.status ?? 'unknown', error: job?.error_message ?? null,
      startedAt: job?.started_at ?? null, completedAt: job?.completed_at ?? null, attempts: job?.attempts ?? 0,
    };
  });
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
const change = (c: number, p: number) => (p ? Math.round(((c - p) / p) * 1000) / 10 : null);

export function aiOverview(
  input: { ops: Operation[]; jobs: JobRow[]; usage: UsageRow[]; people: Map<string, Person> },
  range: { from: number; to: number },
  prev: { from: number; to: number } | null,
  now: number,
) {
  const t = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN);
  const inR = (iso: string | null, a: number, b: number) => { const x = t(iso); return x >= a && x <= b; };
  const cur = input.ops.filter((o) => inR(o.at, range.from, range.to));
  const prv = prev ? input.ops.filter((o) => inR(o.at, prev.from, prev.to)) : null;
  const sum = (list: Operation[]) => list.reduce((s, o) => s + o.net, 0);
  const users = (list: Operation[]) => new Set(list.map((o) => o.userId)).size;
  const finished = (list: Operation[]) => list.filter((o) => o.status === 'completed' || o.status === 'failed');
  const success = (list: Operation[]) => pct(list.filter((o) => o.status === 'completed').length, finished(list).length);

  // Features.
  const fStats = new Map<string, { ops: number; credits: number; users: Set<string>; daily: Map<string, number> }>();
  for (const o of cur) {
    for (const f of o.features) {
      const s = fStats.get(f) ?? { ops: 0, credits: 0, users: new Set<string>(), daily: new Map() };
      s.ops++;
      s.credits += o.split[f] ?? 0;
      s.users.add(o.userId);
      const d = o.at.slice(0, 10);
      s.daily.set(d, (s.daily.get(d) ?? 0) + 1);
      fStats.set(f, s);
    }
  }
  const totalCredits = sum(cur);
  const activeUsers = users(cur);
  const features = FEATURES.map((f) => {
    const s = fStats.get(f.id);
    return {
      ...f,
      operations: s?.ops ?? 0,
      users: s?.users.size ?? 0,
      credits: r1(s?.credits ?? 0),
      adoptionPct: pct(s?.users.size ?? 0, activeUsers),
      sharePct: pct(s?.credits ?? 0, totalCredits),
      trend: s ? [...s.daily.entries()].sort().map(([, n]) => n).slice(-14) : [],
    };
  });
  const top = [...features].sort((a, b) => b.operations - a.operations)[0];

  // Series: daily, with the previous period aligned for comparison.
  const start = Math.floor(range.from / DAY_MS) * DAY_MS;
  const days = Math.max(1, Math.floor((range.to - start) / DAY_MS) + 1);
  const series = Array.from({ length: days }, (_, i) => ({ date: new Date(start + i * DAY_MS).toISOString().slice(0, 10), credits: 0, operations: 0, users: new Set<string>(), prevCredits: null as number | null, prevOperations: null as number | null }));
  for (const o of cur) {
    const s = series[Math.floor((t(o.at) - start) / DAY_MS)];
    if (s) { s.credits += o.net; s.operations++; s.users.add(o.userId); }
  }
  if (prev && prv) {
    const pStart = Math.floor(prev.from / DAY_MS) * DAY_MS;
    for (const s of series) { s.prevCredits = 0; s.prevOperations = 0; }
    for (const o of prv) {
      const s = series[Math.floor((t(o.at) - pStart) / DAY_MS)];
      if (s) { s.prevCredits! += o.net; s.prevOperations! += 1; }
    }
  }

  // Users.
  const byUser = new Map<string, { ops: number; credits: number; last: string; feat: Map<string, number> }>();
  for (const o of cur) {
    const u = byUser.get(o.userId) ?? { ops: 0, credits: 0, last: '', feat: new Map() };
    u.ops++;
    u.credits += o.net;
    if (o.at > u.last) u.last = o.at;
    for (const f of o.features) if (f !== 'clip_generation') u.feat.set(f, (u.feat.get(f) ?? 0) + 1);
    byUser.set(o.userId, u);
  }
  const fname = new Map(FEATURES.map((f) => [f.id, f.name]));
  const consumers = [...byUser.entries()].map(([id, u]) => {
    const p = input.people.get(id);
    const fav = [...u.feat.entries()].sort((a, b) => b[1] - a[1])[0];
    return {
      id, name: p?.full_name?.trim() || null, email: p?.email ?? null, avatar_url: p?.avatar_url ?? null, plan: p?.subscription_tier ?? 'starter',
      operations: u.ops, credits: r1(u.credits), lastActivity: u.last, topFeature: fav ? fname.get(fav[0]) ?? fav[0] : 'AI clipping',
    };
  }).sort((a, b) => b.credits - a.credits);

  // Processing health: AI jobs created in the range.
  const jobs = input.jobs.filter((j) => AI_JOB_TYPES.has(j.job_type) && inR(j.created_at, range.from, range.to));
  const durations = jobs.filter((j) => j.status === 'completed' && j.started_at && j.completed_at).map((j) => (t(j.completed_at) - t(j.started_at)) / 1000).filter((s) => s >= 0);
  const count = (s: string) => jobs.filter((j) => j.status === s).length;
  const done = count('completed') + count('failed');
  const failures = jobs.filter((j) => j.status === 'failed').sort((a, b) => (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at)).slice(0, 20).map((j) => {
    const p = input.people.get(j.user_id);
    return { id: j.id, feature: JOB_LABEL[j.job_type] ?? j.job_type, user: { id: j.user_id, name: p?.full_name ?? null, email: p?.email ?? null }, error: j.error_message, category: errorCategory(j.error_message), at: j.completed_at ?? j.created_at, attempts: j.attempts, videoId: j.video_id };
  });

  // Provider cost.
  const usage = input.usage.filter((u) => inR(u.created_at, range.from, range.to));
  const cost = usage.reduce((s, u) => s + Number(u.est_cost_usd ?? 0), 0);
  const unpriced = usage.filter((u) => u.est_cost_usd == null).length;
  const pmap = new Map<string, { provider: string; model: string; feature: string; requests: number; inputTokens: number; outputTokens: number; audioMinutes: number; characters: number; cost: number; unpriced: number }>();
  for (const u of usage) {
    const k = `${u.provider}|${u.model}|${u.feature}`;
    const s = pmap.get(k) ?? { provider: u.provider, model: u.model, feature: u.feature, requests: 0, inputTokens: 0, outputTokens: 0, audioMinutes: 0, characters: 0, cost: 0, unpriced: 0 };
    s.requests++;
    s.inputTokens += u.input_tokens ?? 0;
    s.outputTokens += u.output_tokens ?? 0;
    s.audioMinutes += Number(u.audio_seconds ?? 0) / 60;
    s.characters += u.characters ?? 0;
    s.cost += Number(u.est_cost_usd ?? 0);
    if (u.est_cost_usd == null) s.unpriced++;
    pmap.set(k, s);
  }
  const trackingSince = input.usage.reduce<string | null>((m, u) => (!m || u.created_at < m ? u.created_at : m), null);

  return {
    generatedAt: new Date(now).toISOString(),
    range: { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() },
    kpis: {
      credits: { value: r1(totalCredits), changePct: prv ? change(totalCredits, sum(prv)) : null, spark: series.slice(-14).map((s) => r1(s.credits)) },
      operations: { value: cur.length, changePct: prv ? change(cur.length, prv.length) : null, spark: series.slice(-14).map((s) => s.operations) },
      activeUsers: { value: activeUsers, changePct: prv ? change(activeUsers, users(prv)) : null },
      topFeature: top && top.operations ? { name: top.name, operations: top.operations } : null,
      avgCredits: { value: cur.length ? r1(totalCredits / cur.length) : null, prev: prv && prv.length ? r1(sum(prv) / prv.length) : null },
      successRate: { value: success(cur), prev: prv ? success(prv) : null, finished: finished(cur).length },
    },
    series: series.map((s) => ({ date: s.date, credits: r1(s.credits), operations: s.operations, users: s.users.size, prevCredits: s.prevCredits == null ? null : r1(s.prevCredits), prevOperations: s.prevOperations })),
    features,
    consumers,
    health: {
      completed: count('completed'), failed: count('failed'), processing: count('processing'), queued: count('queued') + count('pending'),
      successRate: pct(count('completed'), done), failureRate: pct(count('failed'), done),
      avgSeconds: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      retried: jobs.filter((j) => j.attempts > 1).length,
      queueNow: input.jobs.filter((j) => AI_JOB_TYPES.has(j.job_type) && (j.status === 'queued' || j.status === 'pending')).length,
      failures,
    },
    cost: {
      tracked: input.usage.length > 0,
      trackingSince,
      totalUsd: Math.round(cost * 10000) / 10000,
      requests: usage.length,
      unpriced,
      perOperationUsd: cur.length ? Math.round((cost / cur.length) * 10000) / 10000 : null,
      perUserUsd: activeUsers ? Math.round((cost / activeUsers) * 10000) / 10000 : null,
      rows: [...pmap.values()].map((r) => ({ ...r, audioMinutes: r1(r.audioMinutes), cost: Math.round(r.cost * 10000) / 10000 })).sort((a, b) => b.cost - a.cost),
    },
  };
}

/** Coarse error category for the failures panel. */
export function errorCategory(msg: string | null): string {
  const m = (msg ?? '').toLowerCase();
  if (!m) return 'Unknown';
  if (/quota|billing|rate limit|429|insufficient/.test(m)) return 'Provider quota';
  if (/openai|deepseek|whisper|llm|model/.test(m)) return 'AI provider';
  if (/download|yt-dlp|youtube|private|unavailable|sign in|bot/.test(m)) return 'Source download';
  if (/ffmpeg|render|encode/.test(m)) return 'Rendering';
  if (/timeout|timed out|stalled/.test(m)) return 'Timeout';
  if (/storage|upload|bucket/.test(m)) return 'Storage';
  return 'Other';
}
