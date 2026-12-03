import { LlmProvider } from './llm-provider';
import { createMockSupabaseClient, mockQueryBuilder, mockSupabaseAdminService } from '../../test-utils/supabase-mock';

const config = (map: Record<string, string | undefined>) => ({ get: jest.fn((k: string) => map[k]) });

async function* chunks(parts: string[], usage?: { prompt_tokens: number; completion_tokens: number }) {
  for (const p of parts) yield { choices: [{ delta: { content: p } }] };
  yield { choices: [], usage };
}

describe('LlmProvider', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('is unconfigured without a key', () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    expect(new LlmProvider(config({}) as never).isConfigured).toBe(false);
    expect(new LlmProvider(config({ llmProvider: 'deepseek' }) as never).isConfigured).toBe(false);
  });

  it('configures OpenAI or DeepSeek', () => {
    expect(new LlmProvider(config({ openaiApiKey: 'k' }) as never).isConfigured).toBe(true);
    expect(new LlmProvider(config({ llmProvider: 'deepseek', deepseekApiKey: 'k' }) as never).isConfigured).toBe(true);
  });

  it('throws when chatting without a provider', async () => {
    delete process.env.OPENAI_API_KEY;
    const p = new LlmProvider(config({}) as never);
    await expect(p.chat([{ role: 'user', content: 'hi' }])).rejects.toThrow('No LLM provider configured');
  });

  it('streams text and records usage with an estimated cost', async () => {
    const client = createMockSupabaseClient();
    const inserted: unknown[] = [];
    client.from.mockImplementation((t: string) => {
      const b = mockQueryBuilder({ data: t === 'ai_model_prices' ? [{ model: 'gpt-4o', input_per_1m_tokens: 2.5, output_per_1m_tokens: 10 }] : null, error: null });
      b.insert = jest.fn((row: unknown) => { inserted.push(row); return b; });
      return b;
    });
    const p = new LlmProvider(config({ openaiApiKey: 'k', openaiModel: 'gpt-4o' }) as never, mockSupabaseAdminService(client) as never);
    const create = jest.fn().mockResolvedValue(chunks(['Hel', 'lo'], { prompt_tokens: 1_000_000, completion_tokens: 100_000 }));
    (p as unknown as { client: unknown }).client = { chat: { completions: { create } } };
    expect(await p.chat([{ role: 'user', content: 'hi' }], { feature: 'copy_suggestions', userId: 'u1' })).toBe('Hello');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ stream: true, stream_options: { include_usage: true } }));
    await new Promise((r) => setTimeout(r, 0));
    expect(inserted[0]).toEqual({ user_id: 'u1', feature: 'copy_suggestions', provider: 'openai', model: 'gpt-4o', input_tokens: 1_000_000, output_tokens: 100_000, est_cost_usd: 3.5 });
  });

  it('records unpriced usage and survives a failing write', async () => {
    const client = createMockSupabaseClient();
    const inserted: unknown[] = [];
    client.from.mockImplementation(() => {
      const b = mockQueryBuilder({ data: [], error: null });
      b.insert = jest.fn((row: unknown) => { inserted.push(row); return b; });
      return b;
    });
    const p = new LlmProvider(config({ openaiApiKey: 'k' }) as never, mockSupabaseAdminService(client) as never);
    (p as unknown as { client: unknown }).client = { chat: { completions: { create: jest.fn().mockResolvedValue(chunks(['x'])) } } };
    for await (const _ of p.streamChat([{ role: 'user', content: 'q' }])) void _;
    await new Promise((r) => setTimeout(r, 0));
    expect(inserted[0]).toMatchObject({ feature: 'assistant', user_id: null, input_tokens: null, est_cost_usd: null });

    client.from.mockImplementation(() => { throw new Error('db down'); });
    (p as unknown as { prices: unknown }).prices = null;
    (p as unknown as { client: unknown }).client = { chat: { completions: { create: jest.fn().mockResolvedValue(chunks(['y'])) } } };
    await expect(p.chat([{ role: 'user', content: 'q' }])).resolves.toBe('y');
  });

  it('skips recording without a database', async () => {
    const p = new LlmProvider(config({ openaiApiKey: 'k' }) as never);
    (p as unknown as { client: unknown }).client = { chat: { completions: { create: jest.fn().mockResolvedValue(chunks(['z'])) } } };
    await expect(p.chat([{ role: 'user', content: 'q' }])).resolves.toBe('z');
  });
});
