import { Injectable, Logger, Optional } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

export type LlmProviderName = 'openai' | 'deepseek';

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Thin abstraction over the chat provider.
 *
 * Deliberately mirrors apps/workers/src/pipeline/llm-client.util.ts — same
 * LLM_PROVIDER switch, same env vars — so there is one convention across the
 * codebase and no second provider to configure. DeepSeek is reached through
 * the OpenAI SDK with a different baseURL, which is why one client covers both.
 *
 * Nothing above this file knows which provider is in use; swapping one in
 * later means changing this file only.
 */
@Injectable()
export class LlmProvider {
  private readonly logger = new Logger(LlmProvider.name);
  private client: OpenAI | null = null;
  private model = '';
  private label = '';

  private provider: LlmProviderName = 'openai';
  private prices: { at: number; map: Map<string, { input_per_1m_tokens: number | null; output_per_1m_tokens: number | null }> } | null = null;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly supabase?: SupabaseAdminService,
  ) {
    this.init();
  }

  /**
   * Log one call to ai_usage_events with its estimated cost (see migration 047).
   * Best effort: analytics never break a reply.
   */
  private async recordUsage(feature: string, userId: string | undefined, usage: { prompt_tokens?: number; completion_tokens?: number } | null) {
    if (!this.supabase) return;
    try {
      const db = this.supabase.getClient();
      if (!this.prices || Date.now() - this.prices.at > 300_000) {
        const { data } = await db.from('ai_model_prices').select('model, input_per_1m_tokens, output_per_1m_tokens');
        this.prices = { at: Date.now(), map: new Map(((data ?? []) as { model: string; input_per_1m_tokens: number | null; output_per_1m_tokens: number | null }[]).map((p) => [p.model, p])) };
      }
      const p = this.prices.map.get(this.model);
      const inT = usage?.prompt_tokens ?? null;
      const outT = usage?.completion_tokens ?? null;
      const cost = p && inT != null && outT != null && p.input_per_1m_tokens != null && p.output_per_1m_tokens != null
        ? Math.round(((inT / 1e6) * Number(p.input_per_1m_tokens) + (outT / 1e6) * Number(p.output_per_1m_tokens)) * 1e6) / 1e6
        : null;
      await db.from('ai_usage_events').insert({
        user_id: userId ?? null, feature, provider: this.provider, model: this.model, input_tokens: inT, output_tokens: outT, est_cost_usd: cost,
      });
    } catch (err) {
      this.logger.warn(`AI usage not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private init(): void {
    const raw = (this.config.get<string>('llmProvider') ?? process.env.LLM_PROVIDER ?? 'openai')
      .toLowerCase();
    const provider: LlmProviderName = raw === 'deepseek' ? 'deepseek' : 'openai';
    this.provider = provider;

    if (provider === 'deepseek') {
      const apiKey = this.config.get<string>('deepseekApiKey') ?? process.env.DEEPSEEK_API_KEY;
      if (!apiKey) {
        this.logger.warn('DEEPSEEK_API_KEY missing — the assistant will be unavailable');
        return;
      }
      this.model = this.config.get<string>('deepseekModel') ?? process.env.DEEPSEEK_MODEL ?? 'deepseek-v4-flash';
      this.client = new OpenAI({
        apiKey,
        baseURL:
          this.config.get<string>('deepseekBaseUrl') ??
          process.env.DEEPSEEK_BASE_URL ??
          'https://api.deepseek.com',
      });
      this.label = `DeepSeek (${this.model})`;
    } else {
      const apiKey = this.config.get<string>('openaiApiKey') ?? process.env.OPENAI_API_KEY;
      if (!apiKey) {
        this.logger.warn('OPENAI_API_KEY missing — the assistant will be unavailable');
        return;
      }
      this.model = this.config.get<string>('openaiModel') ?? process.env.OPENAI_MODEL ?? 'gpt-4o';
      this.client = new OpenAI({ apiKey });
      this.label = `OpenAI (${this.model})`;
    }

    this.logger.log(`Assistant LLM: ${this.label}`);
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  /**
   * Stream a reply token by token.
   *
   * Streaming rather than a single response because a support answer takes
   * seconds to generate, and watching it appear is the difference between the
   * widget feeling instant and feeling broken.
   */
  async *streamChat(
    messages: ChatTurn[],
    opts: { maxTokens?: number; temperature?: number; feature?: string; userId?: string } = {},
  ): AsyncGenerator<string> {
    if (!this.client) {
      throw new Error('No LLM provider configured');
    }

    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages,
      stream: true,
      // Support answers should be short. A cap also bounds the cost of a
      // prompt that tries to make the assistant monologue.
      max_tokens: opts.maxTokens ?? 700,
      temperature: opts.temperature ?? 0.3,
      // The last chunk then carries token counts, for cost tracking.
      stream_options: { include_usage: true },
    });

    let usage: { prompt_tokens?: number; completion_tokens?: number } | null = null;
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
    void this.recordUsage(opts.feature ?? 'assistant', opts.userId, usage);
  }

  /** Non-streaming variant, for callers that just want the finished text. */
  async chat(messages: ChatTurn[], opts: { maxTokens?: number; feature?: string; userId?: string } = {}): Promise<string> {
    let out = '';
    for await (const piece of this.streamChat(messages, opts)) out += piece;
    return out;
  }
}
