const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../dist/auto-reply/matching');
const { AutoReplyService, RetryableError } = require('../dist/auto-reply/auto-reply.service');
const { InstagramMessagingClient } = require('../dist/auto-reply/instagram-messaging.client');

const base = {
  id: 'a1', media_scope: 'specific_media', ig_media_id: 'm1', trigger_type: 'any', match_mode: 'contains',
  whole_word: false, keywords: [], exclude_keywords: [],
};

test('keywordMatches: contains, whole word, exact, case-insensitive', () => {
  assert.equal(m.keywordMatches('I want the LINK please', 'link', 'contains', false), true);
  assert.equal(m.keywordMatches('linktree', 'link', 'contains', false), true);
  assert.equal(m.keywordMatches('linktree', 'link', 'contains', true), false);
  assert.equal(m.keywordMatches('send link!', 'link', 'contains', true), true);
  assert.equal(m.keywordMatches('  Link!! ', 'link', 'exact', false), true);
  assert.equal(m.keywordMatches('link me', 'link', 'exact', false), false);
  assert.equal(m.keywordMatches('anything', '   ', 'contains', false), false);
  assert.equal(m.keywordMatches('price (usd)?', '(usd)', 'contains', true), true);
});

test('triggerMatches: any, keywords, excludes', () => {
  assert.equal(m.triggerMatches(base, 'hello'), true);
  const kw = { ...base, trigger_type: 'keywords', keywords: ['guide', 'pdf'] };
  assert.equal(m.triggerMatches(kw, 'send the PDF'), true);
  assert.equal(m.triggerMatches(kw, 'nice video'), false);
  assert.equal(m.triggerMatches({ ...kw, exclude_keywords: ['spam'] }, 'pdf spam'), false);
  assert.equal(m.triggerMatches({ ...base, exclude_keywords: ['no'] }, 'no thanks'), false);
});

test('mediaMatches: specific, all, next', () => {
  assert.equal(m.mediaMatches(base, 'm1'), true);
  assert.equal(m.mediaMatches(base, 'm2'), false);
  assert.equal(m.mediaMatches(base, null), false);
  assert.equal(m.mediaMatches({ ...base, media_scope: 'all_media' }, 'x'), true);
  assert.equal(m.mediaMatches({ ...base, media_scope: 'next_media', ig_media_id: null }, 'x'), 'resolve');
  assert.equal(m.mediaMatches({ ...base, media_scope: 'next_media', ig_media_id: null }, null), false);
  assert.equal(m.mediaMatches({ ...base, media_scope: 'next_media', ig_media_id: 'x' }, 'x'), true);
});

test('renderDm, pickReply, limits', () => {
  assert.equal(m.renderDm('Hey {{username}}, here it is', 'ana'), 'Hey @ana, here it is');
  assert.equal(m.renderDm('Hey {{ username }}, here it is', null), 'Hey, here it is');
  assert.equal(m.pickReply([], () => 0.5), null);
  assert.equal(m.pickReply(['a', 'b'], () => 0.99), 'b');
  assert.equal(m.pickReply(['a', 'b'], () => 1), 'b');
  assert.equal(m.monthlyLimit('pro'), 20000);
  assert.equal(m.monthlyLimit(null), 1000);
  assert.equal(m.monthlyLimit('legacy'), 1000);
  assert.equal(m.monthStartIso(new Date('2026-03-17T10:00:00Z')), '2026-03-01T00:00:00.000Z');
});

// ── Messaging client ───────────────────────────────────────────────────────
function res(status, body) {
  return { ok: status < 400, status, json: async () => body };
}
function client(...responses) {
  const c = new InstagramMessagingClient();
  c.calls = [];
  c.fetchImpl = async (url, init) => {
    c.calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  return c;
}
const dmInput = { igUserId: '9', token: 't', commentId: 'c1', text: 'hi', buttonLabel: 'Go', url: 'https://x' };

test('messaging client classifies outcomes', async () => {
  assert.deepEqual(await client(res(200, { message_id: 'mid' })).sendPrivateReply(dmInput), { kind: 'sent', id: 'mid' });
  assert.equal((await client(res(400, { error: { code: 4, message: 'limit' } })).sendPrivateReply(dmInput)).kind, 'rate_limited');
  assert.equal((await client(res(429, {})).sendPrivateReply(dmInput)).kind, 'rate_limited');
  assert.equal((await client(res(500, { error: { code: 1, message: 'x' } })).sendPrivateReply(dmInput)).kind, 'unknown');
  assert.equal((await client(new Error('timeout')).sendPrivateReply(dmInput)).kind, 'unknown');
  const revoked = await client(res(400, { error: { code: 190, message: 'bad token' } })).sendPrivateReply(dmInput);
  assert.equal(revoked.kind, 'rejected');
  assert.equal(revoked.tokenInvalid, true);
  const tooOld = await client(res(400, { error: { code: 10, message: 'old' } })).sendPrivateReply(dmInput);
  assert.equal(tooOld.tokenInvalid, false);
});

test('messaging client falls back to text when the button template is refused', async () => {
  const c = client(res(400, { error: { code: 100, message: 'template' } }), res(200, { id: 'm2' }));
  assert.deepEqual(await c.sendPrivateReply(dmInput), { kind: 'sent', id: 'm2' });
  assert.equal(c.calls.length, 2);
  assert.match(JSON.parse(c.calls[1].init.body).message.text, /https:\/\/x/);
  const pub = client(res(200, { id: 'r1' }));
  assert.deepEqual(await pub.sendPublicReply({ token: 't', commentId: 'c1', text: 'check dms' }), { kind: 'sent', id: 'r1' });
  assert.match(pub.calls[0].url, /c1\/replies$/);
});

test('messaging client sends from the Page on graph.facebook.com for Facebook-connected accounts', async () => {
  const route = { provider: 'facebook', pageId: 'page1' };
  const dm = client(res(200, { message_id: 'm3' }));
  assert.deepEqual(await dm.sendPrivateReply({ ...dmInput, route }), { kind: 'sent', id: 'm3' });
  assert.equal(dm.calls[0].url, 'https://graph.facebook.com/v21.0/page1/messages');
  const pub = client(res(200, { id: 'r2' }));
  await pub.sendPublicReply({ token: 't', commentId: 'c1', text: 'hi', route });
  assert.equal(pub.calls[0].url, 'https://graph.facebook.com/v21.0/c1/replies');
  const ts = client(res(200, { timestamp: 'x' }));
  await ts.mediaTimestamp('t', 'm', route);
  assert.match(ts.calls[0].url, /^https:\/\/graph\.facebook\.com\/v21\.0\/m\?/);
  const ig = client(res(200, { id: 'm4' }));
  await ig.sendPrivateReply(dmInput);
  assert.match(ig.calls[0].url, /^https:\/\/graph\.instagram\.com\//);
});

test('messaging client mediaTimestamp', async () => {
  assert.equal(await client(res(200, { timestamp: '2026-01-01T00:00:00Z' })).mediaTimestamp('t', 'm'), '2026-01-01T00:00:00Z');
  assert.equal(await client(res(400, {})).mediaTimestamp('t', 'm'), null);
  assert.equal(await client(new Error('x')).mediaTimestamp('t', 'm'), null);
});

// ── Processing service (in-memory database) ────────────────────────────────
function fakeDb(state) {
  const calls = [];
  const query = async (sql, p) => {
    calls.push(sql);
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT a.id, a.user_id, a.ig_user_id')) return { rows: state.account ? [state.account] : [] };
    if (s.startsWith('INSERT INTO instagram_comment_events')) {
      if (state.events[p[2]]) return { rows: [] };
      state.events[p[2]] = { id: 'e-' + p[2], status: 'processing' };
      return { rows: [{ id: 'e-' + p[2] }] };
    }
    if (s.startsWith('SELECT id, status FROM instagram_comment_events')) return { rows: state.events[p[1]] ? [state.events[p[1]]] : [] };
    if (s.startsWith('UPDATE instagram_comment_events SET status = $2')) {
      const e = Object.values(state.events).find((x) => x.id === p[0]);
      Object.assign(e, { status: p[1], automation: p[2], error: p[3] });
      return { rows: [] };
    }
    if (s.startsWith('SELECT a.id, a.user_id, a.media_scope')) return { rows: state.automations };
    if (s.startsWith('UPDATE instagram_automations SET ig_media_id')) {
      const a = state.automations.find((x) => x.id === p[0]);
      a.ig_media_id = a.ig_media_id ?? p[1];
      return { rows: [{ ig_media_id: a.ig_media_id }] };
    }
    if (s.startsWith('SELECT (SELECT subscription_tier')) return { rows: [{ tier: 'starter', sent: String(state.sent ?? 0) }] };
    if (s.startsWith('INSERT INTO instagram_message_logs')) {
      const [, , automationId, , commentId, kind] = p;
      const clash = state.logs.find((l) => l.comment === commentId && l.kind === kind && (l.automation === automationId || kind === 'private_reply'));
      if (!clash) state.logs.push({ id: 'l' + state.logs.length, automation: automationId, comment: commentId, kind, status: 'pending' });
      return { rows: [] };
    }
    if (s.startsWith("UPDATE instagram_message_logs SET status = 'sending'")) {
      const l = state.logs.find((x) => x.comment === p[1] && x.kind === p[2] && x.automation === p[3] && ['pending', 'retry'].includes(x.status));
      if (!l) return { rows: [] };
      l.status = 'sending';
      return { rows: [{ id: l.id, status: 'sending' }] };
    }
    if (s.startsWith('SELECT id, status FROM instagram_message_logs')) {
      const l = state.logs.find((x) => x.comment === p[1] && x.kind === p[2] && x.automation === p[3]);
      return { rows: l ? [l] : [] };
    }
    if (s.startsWith('UPDATE instagram_message_logs SET status = $2')) {
      Object.assign(state.logs.find((x) => x.id === p[0]), { status: p[1], code: p[3] });
      return { rows: [] };
    }
    if (s.startsWith("UPDATE instagram_accounts SET status = 'token_revoked'")) { state.account.status = 'token_revoked'; return { rows: [] }; }
    if (s.startsWith('DELETE FROM instagram_account_tokens')) { state.account.access_token = null; return { rows: [] }; }
    if (s.startsWith("UPDATE instagram_automations SET status = 'paused'")) { state.paused = true; return { rows: [] }; }
    if (s.startsWith('SELECT email, full_name')) return { rows: [{ email: 'u@example.com', full_name: 'U', email_notifications_enabled: true }] };
    if (s.startsWith("UPDATE instagram_comment_events e SET status = 'failed'")) { state.markedFailed = p[1]; return { rows: [] }; }
    throw new Error('unexpected sql: ' + s.slice(0, 80));
  };
  return { client: { query }, calls };
}

function setup(over = {}) {
  const state = {
    account: { id: 'acc', user_id: 'u1', ig_user_id: 'ig1', username: 'me', status: 'connected', access_token: 'tok' },
    events: {},
    logs: [],
    automations: [{
      ...base, user_id: 'u1', dm_text: 'Hi {{username}}', button_label: 'Open', public_replies_enabled: true,
      link_slug: 'slug1', activated_at: '2026-01-01T00:00:00Z', public_replies: ['check your dms!'],
    }],
    ...over,
  };
  const sent = [];
  const ig = {
    outcomes: [],
    sendPrivateReply: async (i) => { sent.push(['dm', i]); return ig.outcomes.shift() ?? { kind: 'sent', id: 'mid' }; },
    sendPublicReply: async (i) => { sent.push(['public', i]); return ig.publicOutcome ?? { kind: 'sent', id: 'r' }; },
    mediaTimestamp: async () => ig.timestamp ?? null,
  };
  const emails = [];
  const email = { sendAutoReplyPaused: async (to, v) => emails.push([to, v]) };
  const svc = new AutoReplyService(fakeDb(state), ig, email);
  return { svc, state, sent, ig, emails };
}

const job = { igUserId: 'ig1', commentId: 'c1', mediaId: 'm1', text: 'send it', fromId: 'f1', fromUsername: 'fan', parentId: null, receivedAt: '2026-02-01T00:00:00Z' };

test('process: matching comment sends exactly one DM and one public reply', async () => {
  const { svc, state, sent } = setup();
  assert.equal(await svc.process(job), 'processed');
  assert.equal(sent.length, 2);
  assert.equal(sent[0][1].text, 'Hi @fan');
  assert.match(sent[0][1].url, /\/api\/v1\/instagram-auto-reply\/r\/slug1$/);
  assert.equal(sent[1][1].text, 'check your dms!');
  assert.equal(state.events.c1.status, 'processed');
  // Redelivery of the same comment does nothing.
  assert.equal(await svc.process(job), 'duplicate');
  assert.equal(sent.length, 2);
});

test('process: ignores unknown/inactive accounts, owner comments, non-matches, limit', async () => {
  assert.equal(await setup({ account: null }).svc.process(job), 'unknown_account');
  const inactive = setup();
  inactive.state.account.status = 'disconnected';
  assert.equal(await inactive.svc.process(job), 'account_inactive');
  const owner = setup();
  assert.equal(await owner.svc.process({ ...job, fromId: 'ig1' }), 'ignored_owner');
  assert.equal(owner.sent.length, 0);
  const other = setup();
  assert.equal(await other.svc.process({ ...job, mediaId: 'zzz' }), 'no_match');
  const full = setup({ sent: 1000 });
  assert.equal(await full.svc.process(job), 'limit_reached');
  assert.equal(full.sent.length, 0);
});

test('process: highest priority match wins; one DM per comment across automations', async () => {
  const { svc, state, sent } = setup();
  state.automations.unshift({ ...state.automations[0], id: 'a0', dm_text: 'first', public_replies_enabled: false });
  assert.equal(await svc.process(job), 'processed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].text, 'first');
  assert.equal(state.events.c1.automation, 'a0');
});

test('process: rate limit retries, then sends once', async () => {
  const { svc, state, sent, ig } = setup();
  ig.outcomes.push({ kind: 'rate_limited', code: '4', message: 'slow down' });
  await assert.rejects(svc.process(job), RetryableError);
  assert.equal(state.logs[0].status, 'retry');
  assert.equal(await svc.process(job), 'processed');
  assert.equal(sent.filter((s) => s[0] === 'dm').length, 2);
  assert.equal(state.logs[0].status, 'sent');
});

test('process: unknown outcome is never resent', async () => {
  const { svc, state, sent, ig } = setup();
  ig.outcomes.push({ kind: 'unknown', code: 'network', message: 'timeout' });
  assert.equal(await svc.process(job), 'failed');
  assert.equal(state.logs[0].status, 'unknown');
  state.events.c1.status = 'processing'; // even if the event were retried
  assert.equal(await svc.process(job), 'failed');
  assert.equal(sent.length, 1);
});

test('process: a crashed in-flight send is not resent', async () => {
  const { svc, state, sent } = setup();
  state.events.c1 = { id: 'e-c1', status: 'processing' };
  state.logs.push({ id: 'l0', automation: 'a1', comment: 'c1', kind: 'private_reply', status: 'sending' });
  assert.equal(await svc.process(job), 'failed');
  assert.equal(sent.length, 0);
});

test('process: public reply retried without resending the DM', async () => {
  const { svc, sent, ig } = setup();
  ig.publicOutcome = { kind: 'rate_limited', code: '4', message: 'x' };
  await assert.rejects(svc.process(job), RetryableError);
  ig.publicOutcome = undefined;
  assert.equal(await svc.process(job), 'processed');
  assert.equal(sent.filter((s) => s[0] === 'dm').length, 1);
  assert.equal(sent.filter((s) => s[0] === 'public').length, 2);
});

test('process: revoked token pauses automations and emails the user', async () => {
  const { svc, state, emails, ig } = setup();
  ig.outcomes.push({ kind: 'rejected', code: '190', message: 'expired', tokenInvalid: true });
  assert.equal(await svc.process(job), 'failed');
  assert.equal(state.account.status, 'token_revoked');
  assert.equal(state.paused, true);
  assert.equal(emails[0][0], 'u@example.com');
});

test('process: next-post automation pins the first post published after activation', async () => {
  const { svc, state, ig } = setup();
  Object.assign(state.automations[0], { media_scope: 'next_media', ig_media_id: null, activated_at: '2026-02-01T00:00:00Z' });
  ig.timestamp = '2026-01-01T00:00:00Z';
  assert.equal(await svc.process({ ...job, commentId: 'old', mediaId: 'older' }), 'no_match');
  ig.timestamp = '2026-02-02T00:00:00Z';
  assert.equal(await svc.process({ ...job, commentId: 'new', mediaId: 'fresh' }), 'processed');
  assert.equal(state.automations[0].ig_media_id, 'fresh');
});

test('markFailed and trackedUrl', async () => {
  const { svc, state } = setup();
  await svc.markFailed(job, 'boom');
  assert.equal(state.markedFailed, 'c1');
  process.env.API_PUBLIC_URL = 'https://api.example.com/';
  assert.equal(svc.trackedUrl('s'), 'https://api.example.com/api/v1/instagram-auto-reply/r/s');
  delete process.env.API_PUBLIC_URL;
});
