import { AsyncLocalStorage } from 'async_hooks';
import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

/** Who an AI call is for. Set once per queue job; read by every call inside it. */
export type AiContext = { userId?: string; videoId?: string; jobId?: string };
export const aiContext = new AsyncLocalStorage<AiContext>();

export type AiUsage = {
  feature: string;
  provider: string;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  audioSeconds?: number | null;
  characters?: number | null;
  status?: 'success' | 'error';
  error?: string | null;
};

type Price = { input_per_1m_tokens: string | null; output_per_1m_tokens: string | null; per_audio_minute: string | null; per_1m_characters: string | null };

const PRICE_TTL_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (v?: string) => (v && UUID.test(v) ? v : null);

/** Estimated USD cost of one call; null when the model has no configured price. */
export function estimateCost(u: AiUsage, p: Price | undefined): number | null {
  if (!p) return null;
  const n = (x: string | null) => (x == null ? null : Number(x));
  let cost = 0;
  let priced = false;
  if (u.inputTokens != null && n(p.input_per_1m_tokens) != null) { cost += (u.inputTokens / 1e6) * n(p.input_per_1m_tokens)!; priced = true; }
  if (u.outputTokens != null && n(p.output_per_1m_tokens) != null) { cost += (u.outputTokens / 1e6) * n(p.output_per_1m_tokens)!; priced = true; }
  if (u.audioSeconds != null && n(p.per_audio_minute) != null) { cost += (u.audioSeconds / 60) * n(p.per_audio_minute)!; priced = true; }
  if (u.characters != null && n(p.per_1m_characters) != null) { cost += (u.characters / 1e6) * n(p.per_1m_characters)!; priced = true; }
  return priced ? Math.round(cost * 1e6) / 1e6 : null;
}

/**
 * Records every AI provider call (model, tokens/seconds/characters, estimated
 * cost) in ai_usage_events. Best effort: a failed write never fails a job.
 */
@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);
  private prices: { at: number; map: Map<string, Price> } | null = null;

  constructor(private readonly db: DatabaseService) {}

  private async priceFor(model: string): Promise<Price | undefined> {
    if (!this.prices || Date.now() - this.prices.at > PRICE_TTL_MS) {
      try {
        const res = await this.db.client.query<Price & { model: string }>('SELECT model, input_per_1m_tokens, output_per_1m_tokens, per_audio_minute, per_1m_characters FROM ai_model_prices');
        this.prices = { at: Date.now(), map: new Map(res.rows.map((r) => [r.model, r])) };
      } catch {
        this.prices = { at: Date.now(), map: new Map() };
      }
    }
    return this.prices.map.get(model);
  }

  async record(u: AiUsage): Promise<void> {
    try {
      const ctx = aiContext.getStore() ?? {};
      const cost = estimateCost(u, await this.priceFor(u.model));
      await this.db.client.query(
        `INSERT INTO ai_usage_events
           (user_id, video_id, job_id, feature, provider, model, input_tokens, output_tokens, audio_seconds, characters, status, error, est_cost_usd)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          uuidOrNull(ctx.userId), uuidOrNull(ctx.videoId), uuidOrNull(ctx.jobId), u.feature, u.provider, u.model,
          u.inputTokens ?? null, u.outputTokens ?? null, u.audioSeconds ?? null, u.characters ?? null,
          u.status ?? 'success', u.error?.slice(0, 500) ?? null, cost,
        ],
      );
    } catch (err) {
      this.logger.warn(`AI usage not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Record a chat completion from its usage block. */
  chat(feature: string, provider: string, model: string, usage?: { prompt_tokens?: number; completion_tokens?: number } | null) {
    return this.record({ feature, provider, model, inputTokens: usage?.prompt_tokens ?? null, outputTokens: usage?.completion_tokens ?? null });
  }
}
