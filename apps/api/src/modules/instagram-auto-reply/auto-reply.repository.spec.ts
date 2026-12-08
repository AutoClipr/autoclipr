import { chainDb } from '../../test-utils/chain-db.mock';
import { AutoReplyRepository } from './auto-reply.repository';

const profile = { igUserId: 'ig1', username: 'me', name: 'Me', accountType: 'BUSINESS', profilePictureUrl: null };

function repoWith(results: Parameters<typeof chainDb>[0] = {}) {
  const db = chainDb(results);
  return { repo: new AutoReplyRepository(db.admin as never), db };
}

describe('AutoReplyRepository', () => {
  it('reads accounts, tokens and automations', async () => {
    const { repo, db } = repoWith({
      instagram_accounts: [{ data: { id: 'acc' } }],
      instagram_account_tokens: [{ data: { access_token: 't' } }],
      instagram_automations: [{ data: { id: 'a1' } }],
    });
    expect(await repo.getAccount('u1')).toEqual({ id: 'acc' });
    expect(await repo.getAccountByIgUserId('ig1')).toEqual({ id: 'acc' });
    expect(await repo.getToken('acc')).toEqual({ access_token: 't' });
    expect(await repo.getAutomation('u1', 'a1')).toEqual({ id: 'a1' });
    expect(await repo.getAutomationBySlug('s')).toEqual({ id: 'a1' });
    expect(db.calls.find((c) => c.method === 'eq' && c.args[0] === 'link_slug')).toBeTruthy();
  });

  it('throws database errors', async () => {
    const { repo } = repoWith({ instagram_accounts: [{ data: null, error: { message: 'boom' } }] });
    await expect(repo.getAccount('u1')).rejects.toThrow('boom');
    const counted = repoWith({ instagram_message_logs: [{ error: { message: 'nope' } }] });
    await expect(counted.repo.dmsSentSince('u1', '2026-01-01')).rejects.toThrow('nope');
  });

  it('saves the account and its token', async () => {
    const { repo, db } = repoWith({ instagram_accounts: [{ data: { id: 'acc' } }] });
    const account = await repo.saveAccount('u1', profile, { accessToken: 'tok', expiresAt: null, scopes: ['a'] });
    expect(account).toEqual({ id: 'acc' });
    const upserts = db.calls.filter((c) => c.method === 'upsert');
    expect(upserts[0].args[0]).toMatchObject({ user_id: 'u1', ig_user_id: 'ig1', status: 'connected' });
    expect(upserts[1].args[0]).toMatchObject({ account_id: 'acc', access_token: 'tok', scopes: ['a'] });
    await repo.saveToken('acc', 't2', null);
    expect(db.calls.filter((c) => c.method === 'upsert')[2].args[0]).not.toHaveProperty('scopes');
  });

  it('writes account, token and automation updates', async () => {
    const { repo, db } = repoWith({ instagram_automations: [{ data: { id: 'new' } }] });
    await repo.deleteToken('acc');
    await repo.updateAccount('acc', { status: 'disconnected' });
    expect(await repo.insertAutomation({ dm_text: 'x' })).toEqual({ id: 'new' });
    await repo.updateAutomation('u1', 'a1', { status: 'paused' });
    await repo.deleteAutomation('u1', 'a1');
    await repo.pauseActiveForAccount('acc', 'token_revoked');
    await repo.setPriorities('u1', ['a', 'b']);
    const priorities = db.calls.filter((c) => c.method === 'update' && 'priority' in (c.args[0] as object));
    expect(priorities.map((c) => (c.args[0] as { priority: number }).priority)).toEqual([0, 1]);
    expect(db.calls.some((c) => c.method === 'delete')).toBe(true);
  });

  it('lists with empty fallbacks', async () => {
    const { repo } = repoWith();
    expect(await repo.tokensExpiringBefore('x')).toEqual([]);
    expect(await repo.listMedia('acc')).toEqual([]);
    expect(await repo.listAutomations('u1')).toEqual([]);
    expect(await repo.automationStats('u1')).toEqual([]);
    expect(await repo.maxPriority('u1')).toBe(-1);
    expect(await repo.getMedia('acc', 'm')).toBeNull();
    expect(await repo.dmsSentSince('u1', 'x')).toBe(0);
  });

  it('lists rows when present', async () => {
    const { repo } = repoWith({
      instagram_account_tokens: [{ data: [{ account_id: 'acc' }] }],
      instagram_media: [{ data: [{ ig_media_id: 'm' }] }],
      instagram_automations: [{ data: [{ id: 'a' }] }, { data: { priority: 4 } }],
      instagram_automation_stats: [{ data: [{ automation_id: 'a' }] }],
      instagram_message_logs: [{ count: 7 }],
    });
    expect(await repo.tokensExpiringBefore('x')).toHaveLength(1);
    expect(await repo.listMedia('acc')).toHaveLength(1);
    expect(await repo.listAutomations('u1')).toHaveLength(1);
    expect(await repo.maxPriority('u1')).toBe(4);
    expect(await repo.automationStats('u1')).toHaveLength(1);
    expect(await repo.dmsSentSince('u1', 'x')).toBe(7);
  });

  it('upserts media, replaces children, clicks and seen receipts', async () => {
    const { repo, db } = repoWith();
    await repo.upsertMedia('u1', 'acc', []);
    expect(db.calls).toHaveLength(0);
    await repo.upsertMedia('u1', 'acc', [
      { id: 'm1', caption: null, media_type: 'VIDEO', media_product_type: 'REELS', permalink: null, thumbnail_url: null, posted_at: null, like_count: 1, comments_count: 2 },
    ]);
    expect(db.calls[0].args[0]).toEqual([expect.objectContaining({ ig_media_id: 'm1', account_id: 'acc' })]);

    await repo.replaceChildren('u1', 'a1', [], []);
    expect(db.calls.filter((c) => c.method === 'insert')).toHaveLength(0);
    await repo.replaceChildren('u1', 'a1', [{ keyword: 'pdf', kind: 'include' }], ['dms!']);
    const inserts = db.calls.filter((c) => c.method === 'insert');
    expect(inserts[0].args[0]).toEqual([{ keyword: 'pdf', kind: 'include', automation_id: 'a1', user_id: 'u1' }]);
    expect(inserts[1].args[0]).toEqual([{ body: 'dms!', position: 0, automation_id: 'a1', user_id: 'u1' }]);

    await repo.insertClick({ automation_id: 'a1', user_id: 'u1', visitor_hash: null, user_agent: null, referer: null });
    const before = db.calls.length;
    await repo.markSeen([], 'now');
    expect(db.calls.length).toBe(before);
    await repo.markSeen(['mid'], 'now');
    expect(db.calls.some((c) => c.method === 'in' && c.args[0] === 'ig_message_id')).toBe(true);
  });
});
