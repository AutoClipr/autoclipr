import { AffiliatesAdminRepository } from './affiliates-admin.repository';
import { createMockSupabaseClient, mockQueryBuilder, mockSupabaseAdminService } from '../../test-utils/supabase-mock';

describe('AffiliatesAdminRepository', () => {
  let client: ReturnType<typeof createMockSupabaseClient>;
  let repo: AffiliatesAdminRepository;
  const q = (result: { data?: unknown; error?: unknown }) => {
    const b = mockQueryBuilder({ data: result.data ?? null, error: (result.error as never) ?? null });
    b.like = jest.fn(() => b);
    return b;
  };

  beforeEach(() => {
    client = createMockSupabaseClient();
    repo = new AffiliatesAdminRepository(mockSupabaseAdminService(client) as never);
  });

  it('affiliates: joins profile name, avatar and falls back to the profile email', async () => {
    client.from
      .mockReturnValueOnce(q({ data: [{ id: 'a', user_id: 'u', ref_code: 'x', email: null }, { id: 'b', user_id: null, ref_code: 'y', email: 'b@x.com', commission_rate_override: 40 }] }))
      .mockReturnValueOnce(q({ data: [{ id: 'u', email: 'u@x.com', full_name: 'U', avatar_url: 'pic', subscription_tier: 'pro' }] }));
    const rows = await repo.affiliates();
    expect(rows[0]).toMatchObject({ email: 'u@x.com', full_name: 'U', avatar_url: 'pic', commission_rate_override: null });
    expect(rows[1]).toMatchObject({ email: 'b@x.com', full_name: null, commission_rate_override: 40 });
  });

  it('affiliate finds one by id', async () => {
    client.from.mockReturnValueOnce(q({ data: [{ id: 'a', user_id: null, ref_code: 'x' }] }));
    expect(await repo.affiliate('a')).toMatchObject({ id: 'a' });
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.affiliate('zz')).toBeNull();
  });

  it('pages through more than 1,000 rows and filters by affiliate', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}` }));
    const first = q({ data: full });
    client.from.mockReturnValueOnce(first).mockReturnValueOnce(q({ data: [{ id: 'last' }] }));
    expect(await repo.referrals('a')).toHaveLength(1001);
    expect(first.eq).toHaveBeenCalledWith('affiliate_id', 'a');
    expect(first.range).toHaveBeenCalledWith(0, 999);

    client.from.mockReturnValueOnce(q({ data: [{ id: 'c' }] }));
    expect(await repo.commissions('a')).toEqual([{ id: 'c' }]);
    client.from.mockReturnValueOnce(q({ data: [{ id: 'c' }] }));
    expect(await repo.commissions()).toEqual([{ id: 'c' }]);
    client.from.mockReturnValueOnce(q({ data: [{ id: 'p' }] }));
    expect(await repo.payouts('a')).toEqual([{ id: 'p' }]);
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.payouts()).toEqual([]);
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.referrals()).toEqual([]);
    client.from.mockReturnValueOnce(q({ error: { message: 'boom' } }));
    await expect(repo.referrals()).rejects.toThrow('boom');
  });

  it('payout and transitionPayout', async () => {
    client.from.mockReturnValueOnce(q({ data: { id: 'p' } }));
    expect(await repo.payout('p')).toEqual({ id: 'p' });
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.payout('p')).toBeNull();
    client.from.mockReturnValueOnce(q({ error: { message: 'x' } }));
    await expect(repo.payout('p')).rejects.toThrow('x');

    const b = q({ data: [{ id: 'p', status: 'approved' }] });
    client.from.mockReturnValueOnce(b);
    expect(await repo.transitionPayout('p', ['pending'], { status: 'approved' })).toEqual({ id: 'p', status: 'approved' });
    expect(b.in).toHaveBeenCalledWith('status', ['pending']);
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.transitionPayout('p', ['pending'], {})).toBeNull();
    client.from.mockReturnValueOnce(q({ error: { message: 'y' } }));
    await expect(repo.transitionPayout('p', ['pending'], {})).rejects.toThrow('y');
  });

  it('addPaid adds to the running total', async () => {
    const upd = q({});
    client.from.mockReturnValueOnce(q({ data: { total_paid_paise: 500 } })).mockReturnValueOnce(upd);
    await repo.addPaid('a', 250);
    expect(upd.update).toHaveBeenCalledWith(expect.objectContaining({ total_paid_paise: 750 }));
    client.from.mockReturnValueOnce(q({ error: { message: 'r' } }));
    await expect(repo.addPaid('a', 1)).rejects.toThrow('r');
    client.from.mockReturnValueOnce(q({ data: { total_paid_paise: null } })).mockReturnValueOnce(q({ error: { message: 'w' } }));
    await expect(repo.addPaid('a', 1)).rejects.toThrow('w');
  });

  it('people, profileByEmail, hasAffiliate, refCodeTaken', async () => {
    client.from.mockReturnValueOnce(q({ data: [{ id: 'u', email: 'e' }] }));
    expect((await repo.people(['u', 'u'])).get('u')).toMatchObject({ email: 'e' });
    client.from.mockReturnValueOnce(q({ error: { message: 'p' } }));
    await expect(repo.people(['u'])).rejects.toThrow('p');
    expect((await repo.people([])).size).toBe(0);

    const b = q({ data: [{ id: 'u', email: 'E@x.com' }] });
    client.from.mockReturnValueOnce(b);
    expect(await repo.profileByEmail('e@x.com')).toEqual({ id: 'u', email: 'E@x.com' });
    expect(b.ilike).toHaveBeenCalledWith('email', 'e@x.com');
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.profileByEmail('n@x.com')).toBeNull();
    client.from.mockReturnValueOnce(q({ error: { message: 'e' } }));
    await expect(repo.profileByEmail('n@x.com')).rejects.toThrow('e');

    client.from.mockReturnValueOnce(q({ data: [{ id: 'a' }] }));
    expect(await repo.hasAffiliate('u')).toBe(true);
    client.from.mockReturnValueOnce(q({ error: { message: 'h' } }));
    await expect(repo.hasAffiliate('u')).rejects.toThrow('h');
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.refCodeTaken('c')).toBe(false);
    client.from.mockReturnValueOnce(q({ error: { message: 'c' } }));
    await expect(repo.refCodeTaken('c')).rejects.toThrow('c');
  });

  it('createAffiliate and updateAffiliate', async () => {
    const ins = q({ data: { id: 'n' } });
    client.from.mockReturnValueOnce(ins);
    expect(await repo.createAffiliate({ user_id: 'u', ref_code: 'c', email: 'e', channel_url: null, commission_rate: 30, commission_rate_override: null })).toEqual({ id: 'n' });
    expect(ins.insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'active', approved_at: expect.any(String) }));
    client.from.mockReturnValueOnce(q({ error: { message: 'dup' } }));
    await expect(repo.createAffiliate({ user_id: 'u', ref_code: 'c', email: 'e', channel_url: null, commission_rate: 30, commission_rate_override: null })).rejects.toThrow('dup');

    client.from.mockReturnValueOnce(q({ data: [{ id: 'a' }] }));
    expect(await repo.updateAffiliate('a', { status: 'suspended' })).toBe(true);
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.updateAffiliate('a', {})).toBe(false);
    client.from.mockReturnValueOnce(q({ error: { message: 'u' } }));
    await expect(repo.updateAffiliate('a', {})).rejects.toThrow('u');
  });

  it('tiers and replaceTiers', async () => {
    client.from.mockReturnValueOnce(q({ data: [{ id: 's', rate: 30 }] }));
    expect(await repo.tiers()).toEqual([{ id: 's', rate: 30 }]);
    client.from.mockReturnValueOnce(q({ error: { message: 'missing' } }));
    expect(await repo.tiers()).toBeNull();
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.tiers()).toBeNull();

    const up = q({});
    const del = q({});
    client.from.mockReturnValueOnce(up).mockReturnValueOnce(del);
    await repo.replaceTiers([{ id: 'a', name: 'A', min_conversions: 0, max_conversions: null, rate: 30 }]);
    expect(up.upsert).toHaveBeenCalledWith([expect.objectContaining({ id: 'a', sort: 1 })], { onConflict: 'id' });
    expect(del.not).toHaveBeenCalledWith('id', 'in', '("a")');
    client.from.mockReturnValueOnce(q({ error: { message: 'up' } }));
    await expect(repo.replaceTiers([])).rejects.toThrow('up');
    client.from.mockReturnValueOnce(q({})).mockReturnValueOnce(q({ error: { message: 'del' } }));
    await expect(repo.replaceTiers([])).rejects.toThrow('del');
  });

  it('audit and activity', async () => {
    const ins = q({});
    client.from.mockReturnValueOnce(ins);
    await repo.audit({ actor_id: 'x', actor_email: 'e', target_id: null, action: 'affiliate.tiers.updated' });
    expect(ins.insert).toHaveBeenCalledWith(expect.objectContaining({ previous: null, next: null }));
    client.from.mockReturnValueOnce(q({ error: { message: 'a' } }));
    await expect(repo.audit({ actor_id: null, actor_email: null, target_id: 't', action: 'x' })).rejects.toThrow('a');

    expect(await repo.activity([])).toEqual([]);
    const act = q({ data: [{ action: 'affiliate.suspended' }] });
    client.from.mockReturnValueOnce(act);
    expect(await repo.activity(['a'])).toEqual([{ action: 'affiliate.suspended' }]);
    expect(act.like).toHaveBeenCalledWith('action', 'affiliate%');
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.activity(['a'])).toEqual([]);
    client.from.mockReturnValueOnce(q({ error: { message: 'l' } }));
    await expect(repo.activity(['a'])).rejects.toThrow('l');
  });
});
