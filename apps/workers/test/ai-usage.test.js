const test = require('node:test');
const assert = require('node:assert/strict');
const { estimateCost, aiContext, AiUsageService } = require('../dist/pipeline/ai-usage.service');

const gpt4o = { input_per_1m_tokens: '2.5', output_per_1m_tokens: '10', per_audio_minute: null, per_1m_characters: null };

test('estimateCost: tokens, audio minutes and characters', () => {
  assert.equal(estimateCost({ inputTokens: 1_000_000, outputTokens: 100_000 }, gpt4o), 3.5);
  assert.equal(estimateCost({ audioSeconds: 120 }, { ...gpt4o, per_audio_minute: '0.006' }), 0.012);
  assert.equal(estimateCost({ characters: 2000 }, { per_1m_characters: '15' }), 0.03);
});

test('estimateCost: null without a price or usable figures', () => {
  assert.equal(estimateCost({ inputTokens: 10 }, undefined), null);
  assert.equal(estimateCost({ audioSeconds: 60 }, gpt4o), null);
});

test('record: writes the job context and priced cost; never throws', async () => {
  const calls = [];
  const db = { client: { query: async (sql, params) => {
    calls.push({ sql, params });
    if (sql.startsWith('SELECT')) return { rows: [{ model: 'gpt-4o', ...gpt4o }] };
    return { rows: [] };
  } } };
  const svc = new AiUsageService(db);
  const ctx = { userId: '11111111-1111-4111-8111-111111111111', videoId: 'not-a-uuid', jobId: undefined };
  await aiContext.run(ctx, () => svc.chat('clip_analysis', 'openai', 'gpt-4o', { prompt_tokens: 1000, completion_tokens: 500 }));
  const insert = calls.find((c) => c.sql.includes('INSERT'));
  assert.equal(insert.params[0], ctx.userId);
  assert.equal(insert.params[1], null);
  assert.equal(insert.params[3], 'clip_analysis');
  assert.equal(insert.params[12], 0.0075);

  const broken = new AiUsageService({ client: { query: async () => { throw new Error('db down'); } } });
  await broken.record({ feature: 'x', provider: 'openai', model: 'm' });
});
