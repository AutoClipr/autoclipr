import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { COMMISSION_TIERS } from './affiliate-program';
import { affiliateOverview, affiliateTotals, revenueOf, AffiliateRow } from './affiliate-analytics';
import { AffiliatesAdminService, validateTiers } from './affiliates-admin.service';
import { AffiliatesAdminController } from './affiliates-admin.controller';

const DAY = 86400000;
const now = new Date('2026-12-01T12:00:00Z');
const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();
const tiers = COMMISSION_TIERS.map((t) => ({ ...t }));

const aff = (id: string, extra: Partial<AffiliateRow> = {}): AffiliateRow => ({
  id, user_id: `u-${id}`, ref_code: `code${id}`, status: 'active', commission_rate: 30, commission_rate_override: null,
  email: `${id}@x.com`, channel_url: null, applied_at: ago(100), approved_at: ago(100), full_name: null, avatar_url: null, ...extra,
});

describe('affiliate analytics', () => {
  const affiliates = [aff('a'), aff('b', { status: 'suspended', applied_at: ago(10) })];
  const referrals = [
    { id: 'r1', affiliate_id: 'a', referred_user_id: 'x1', status: 'converted', plan_id: 'pro', created_at: ago(20), converted_at: ago(5) },
    { id: 'r2', affiliate_id: 'a', referred_user_id: 'x2', status: 'signed_up', plan_id: null, created_at: ago(3), converted_at: null },
    { id: 'r3', affiliate_id: 'a', referred_user_id: 'x3', status: 'converted', plan_id: 'pro', created_at: ago(50), converted_at: ago(45) },
  ];
  const commissions = [
    { id: 'c1', affiliate_id: 'a', referral_id: 'r1', amount_paise: 30000, commission_rate: 30, plan_id: 'pro', status: 'pending', created_at: ago(5) },
    { id: 'c2', affiliate_id: 'a', referral_id: 'r3', amount_paise: 30000, commission_rate: 30, plan_id: 'pro', status: 'approved', created_at: ago(45) },
    { id: 'c3', affiliate_id: 'a', referral_id: 'r3', amount_paise: 99999, commission_rate: 30, plan_id: 'pro', status: 'rejected', created_at: ago(44) },
  ];
  const payouts = [{ id: 'p1', affiliate_id: 'a', amount_paise: 10000, status: 'paid', created_at: ago(2) }];

  it('revenue is the charge behind the commission', () => {
    expect(revenueOf({ amount_paise: 30000, commission_rate: 30 })).toBe(100000);
    expect(revenueOf({ amount_paise: 100, commission_rate: 0 })).toBe(0);
  });

  it('lifetime totals skip rejected commissions and subtract paid payouts', () => {
    const t = affiliateTotals(affiliates[0], referrals, commissions, payouts, tiers, now);
    expect(t).toMatchObject({ referrals: 3, conversions: 2, conversionPct: 66.7, revenuePaise: 200000, commissionPaise: 60000, unpaidPaise: 50000, tierId: 'starter' });
    expect(t.nextTier).toEqual({ id: 'growth', name: 'Growth', needed: 4 });
  });

  it('overview KPIs use the selected range and never invent a comparison', () => {
    const range = { from: now.getTime() - 29 * DAY, to: now.getTime() };
    const o = affiliateOverview({ affiliates, referrals, commissions, payouts, tiers }, range, now);
    expect(o.kpis.totalAffiliates.value).toBe(2);
    expect(o.kpis.totalAffiliates.changePct).toBe(100);
    expect(o.kpis.activeAffiliates).toEqual({ value: 1, sharePct: 50 });
    expect(o.kpis.referrals).toEqual({ value: 1, changePct: 0 });
    expect(o.kpis.conversion.value).toBe(50);
    expect(o.kpis.liabilityPaise).toBe(50000);
    expect(o.series).toHaveLength(365);
    expect(o.series.reduce((s, d) => s + d.commissionPaise, 0)).toBe(60000);
    expect(o.tiers.find((t) => t.id === 'starter')?.affiliates).toBe(2);
  });

  it('reports no comparison when nothing existed before the range', () => {
    const o = affiliateOverview({ affiliates: [aff('n', { applied_at: ago(1) })], referrals: [], commissions: [], payouts: [], tiers }, { from: now.getTime() - 6 * DAY, to: now.getTime() }, now);
    expect(o.kpis.totalAffiliates.changePct).toBeNull();
    expect(o.kpis.conversion.value).toBeNull();
  });
});

describe('validateTiers', () => {
  it('accepts the default ladder', () => expect(validateTiers(tiers)).toBeNull());
  it.each([
    [[], 'Add at least one tier.'],
    [[{ ...tiers[0], min_conversions: 1 }, tiers[1], tiers[2]], 'The first tier must start at 0 conversions.'],
    [[tiers[0], { ...tiers[1], min_conversions: 7 }, tiers[2]], 'Growth must start at 6 conversions.'],
    [[tiers[0], tiers[1], { ...tiers[2], max_conversions: 99 }], 'Elite: the last tier has no upper limit.'],
    [[tiers[0], { ...tiers[1], rate: 95 }, tiers[2]], 'Growth: rate must be a whole number from 1 to 90.'],
    [[tiers[0], { ...tiers[1], id: 'starter' }, tiers[2]], 'Tier id "starter" is used twice.'],
  ])('rejects bad ladders', (list, msg) => expect(validateTiers(list as never)).toBe(msg));
});

function makeRepo(over: Record<string, jest.Mock> = {}) {
  return {
    tiers: jest.fn().mockResolvedValue(tiers),
    affiliates: jest.fn().mockResolvedValue([aff('a')]),
    affiliate: jest.fn().mockResolvedValue(aff('a')),
    referrals: jest.fn().mockResolvedValue([]),
    commissions: jest.fn().mockResolvedValue([]),
    payouts: jest.fn().mockResolvedValue([]),
    payout: jest.fn().mockResolvedValue({ id: 'p1', affiliate_id: 'a', amount_paise: 150000, status: 'pending' }),
    transitionPayout: jest.fn().mockImplementation((_id, _from, patch) => Promise.resolve({ id: 'p1', ...patch })),
    addPaid: jest.fn().mockResolvedValue(undefined),
    audit: jest.fn().mockResolvedValue(undefined),
    activity: jest.fn().mockResolvedValue([]),
    people: jest.fn().mockResolvedValue(new Map()),
    profileByEmail: jest.fn().mockResolvedValue({ id: 'u9', email: 'new@x.com' }),
    hasAffiliate: jest.fn().mockResolvedValue(false),
    refCodeTaken: jest.fn().mockResolvedValue(false),
    createAffiliate: jest.fn().mockResolvedValue({ id: 'a9' }),
    updateAffiliate: jest.fn().mockResolvedValue(true),
    replaceTiers: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
}
const email = { sendAffiliateApproved: jest.fn().mockResolvedValue(undefined) };
const actor = { id: 'admin', email: 'admin@x.com' };
const svc = (repo = makeRepo()) => new AffiliatesAdminService(repo as never, email as never);

describe('AffiliatesAdminService', () => {
  it('range: presets, custom dates and bad input', () => {
    const n = now.getTime();
    expect(AffiliatesAdminService.range({ days: '7' }, n).from).toBe(Math.floor(n / DAY) * DAY - 6 * DAY);
    expect(AffiliatesAdminService.range({ days: 'nope' }, n).from).toBe(Math.floor(n / DAY) * DAY - 29 * DAY);
    expect(AffiliatesAdminService.range({ from: '2026-11-01', to: '2026-11-10' }, n)).toEqual({ from: Date.parse('2026-11-01'), to: Date.parse('2026-11-10') + DAY - 1 });
    expect(() => AffiliatesAdminService.range({ from: '2026-11-10', to: '2026-11-01' }, n)).toThrow(BadRequestException);
    expect(() => AffiliatesAdminService.range({ from: '2020-01-01', to: '2026-01-01' }, n)).toThrow(BadRequestException);
  });

  it('overview caches the dataset and adds payouts', async () => {
    const repo = makeRepo({ payouts: jest.fn().mockResolvedValue([{ id: 'p1', affiliate_id: 'a', amount_paise: 5, status: 'pending', created_at: ago(1), payment_method: 'upi' }]) });
    const s = svc(repo);
    const o = await s.overview({ days: '30' });
    await s.overview({ days: '7' });
    expect(repo.affiliates).toHaveBeenCalledTimes(1);
    expect(o.payouts[0]).toMatchObject({ id: 'p1', currency: 'INR', affiliate: { email: 'a@x.com' } });
    expect(o.tiersConfigurable).toBe(true);
    expect(o.recentReferrals).toEqual([]);
    await s.overview({ days: '7', fresh: '1' });
    expect(repo.affiliates).toHaveBeenCalledTimes(2);
  });

  it('overview lists recent referrals with the referred user and earnings', async () => {
    const repo = makeRepo({
      referrals: jest.fn().mockResolvedValue([
        { id: 'r1', affiliate_id: 'a', referred_user_id: 'x', status: 'converted', plan_id: 'pro', created_at: ago(3), converted_at: ago(2) },
        { id: 'r2', affiliate_id: 'gone', referred_user_id: 'y', status: 'signed_up', plan_id: null, created_at: ago(1), converted_at: null },
      ]),
      commissions: jest.fn().mockResolvedValue([
        { id: 'c1', affiliate_id: 'a', referral_id: 'r1', amount_paise: 300, commission_rate: 30, plan_id: 'pro', status: 'pending', created_at: ago(2) },
        { id: 'c2', affiliate_id: 'a', referral_id: 'r1', amount_paise: 999, commission_rate: 30, plan_id: 'pro', status: 'rejected', created_at: ago(2) },
      ]),
      people: jest.fn().mockResolvedValue(new Map([['x', { email: 'x@x.com', full_name: null, avatar_url: null, subscription_tier: 'pro' }]])),
    });
    const o = await svc(repo).overview({});
    expect(o.recentReferrals.map((r) => r.id)).toEqual(['r2', 'r1']);
    expect(o.recentReferrals[0]).toMatchObject({ affiliate: null, email: null, revenuePaise: 0 });
    expect(o.recentReferrals[1]).toMatchObject({ email: 'x@x.com', affiliate: { ref_code: 'codea' }, revenuePaise: 1000, commissionPaise: 300 });
  });

  it('falls back to built-in tiers before the migration', async () => {
    const o = await svc(makeRepo({ tiers: jest.fn().mockResolvedValue(null) })).tiers();
    expect(o.configurable).toBe(false);
    expect(o.tiers.map((t) => t.rate)).toEqual([30, 35, 40]);
  });

  it('details joins referred users and per-referral revenue', async () => {
    const repo = makeRepo({
      referrals: jest.fn().mockResolvedValue([{ id: 'r1', affiliate_id: 'a', referred_user_id: 'x', status: 'converted', plan_id: 'pro', created_at: ago(3), converted_at: ago(2) }]),
      commissions: jest.fn().mockResolvedValue([{ id: 'c1', affiliate_id: 'a', referral_id: 'r1', amount_paise: 300, commission_rate: 30, plan_id: 'pro', status: 'pending', created_at: ago(2) }]),
      people: jest.fn().mockResolvedValue(new Map([['x', { email: 'x@x.com', full_name: 'X', avatar_url: null, subscription_tier: 'pro' }]])),
    });
    const d = await svc(repo).details('a');
    expect(d.referrals[0]).toMatchObject({ email: 'x@x.com', plan: 'pro', revenuePaise: 1000, commissionPaise: 300 });
    await expect(svc(makeRepo({ affiliate: jest.fn().mockResolvedValue(null) })).details('z')).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('payoutAction', () => {
    it('approves a pending payout and logs it', async () => {
      const repo = makeRepo();
      await expect(svc(repo).payoutAction(actor, 'p1', 'approve', {})).resolves.toEqual({ id: 'p1', status: 'approved' });
      expect(repo.transitionPayout).toHaveBeenCalledWith('p1', ['pending'], expect.objectContaining({ status: 'approved', reviewed_by: 'admin' }));
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'affiliate.payout.approved', target_id: 'p1' }));
    });

    it('needs a reference to mark paid, then adds to the paid total', async () => {
      const repo = makeRepo({ payout: jest.fn().mockResolvedValue({ id: 'p1', affiliate_id: 'a', amount_paise: 150000, status: 'approved' }) });
      await expect(svc(repo).payoutAction(actor, 'p1', 'paid', {})).rejects.toBeInstanceOf(BadRequestException);
      await svc(repo).payoutAction(actor, 'p1', 'paid', { reference: 'UTR123' });
      expect(repo.addPaid).toHaveBeenCalledWith('a', 150000);
      expect(repo.transitionPayout).toHaveBeenCalledWith('p1', ['approved', 'processing'], expect.objectContaining({ reference: 'UTR123', paid_at: expect.any(String) }));
    });

    it('refuses invalid moves, missing reasons and races', async () => {
      await expect(svc().payoutAction(actor, 'p1', 'paid', { reference: 'x' })).rejects.toBeInstanceOf(ConflictException);
      await expect(svc().payoutAction(actor, 'p1', 'reject', {})).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc(makeRepo({ payout: jest.fn().mockResolvedValue(null) })).payoutAction(actor, 'p1', 'approve', {})).rejects.toBeInstanceOf(NotFoundException);
      const raced = makeRepo({ transitionPayout: jest.fn().mockResolvedValue(null) });
      await expect(svc(raced).payoutAction(actor, 'p1', 'approve', {})).rejects.toBeInstanceOf(ConflictException);
      expect(raced.audit).not.toHaveBeenCalled();
    });

    it('fails the request if the audit record cannot be written', async () => {
      const repo = makeRepo({ audit: jest.fn().mockRejectedValue(new Error('db down')) });
      await expect(svc(repo).payoutAction(actor, 'p1', 'approve', {})).rejects.toThrow('db down');
    });
  });

  it('create: needs an existing user, refuses duplicates, checks codes', async () => {
    const repo = makeRepo();
    await expect(svc(repo).create(actor, { email: 'new@x.com', refCode: 'Promo_1', rateOverride: 45 })).resolves.toEqual({ id: 'a9', ref_code: 'promo_1' });
    expect(repo.createAffiliate).toHaveBeenCalledWith(expect.objectContaining({ commission_rate: 45, commission_rate_override: 45 }));
    expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'affiliate.created' }));
    await expect(svc(makeRepo({ profileByEmail: jest.fn().mockResolvedValue(null) })).create(actor, { email: 'q@x.com' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc(makeRepo({ hasAffiliate: jest.fn().mockResolvedValue(true) })).create(actor, { email: 'q@x.com' })).rejects.toBeInstanceOf(ConflictException);
    await expect(svc().create(actor, { email: 'q@x.com', refCode: 'a b' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc(makeRepo({ refCodeTaken: jest.fn().mockResolvedValue(true) })).create(actor, { email: 'q@x.com', refCode: 'taken' })).rejects.toBeInstanceOf(ConflictException);
    const generated = makeRepo({ refCodeTaken: jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false) });
    const r = await svc(generated).create(actor, { email: 'q@x.com' });
    expect(r.ref_code).toMatch(/^u9/);
    expect(generated.createAffiliate).toHaveBeenCalledWith(expect.objectContaining({ commission_rate: 30, commission_rate_override: null }));
  });

  it('update: override sets the rate; clearing it returns to the tier rate', async () => {
    const repo = makeRepo({ referrals: jest.fn().mockResolvedValue(Array.from({ length: 7 }, (_, i) => ({ affiliate_id: 'a', status: 'converted', converted_at: ago(i) }))) });
    await svc(repo).update(actor, 'a', { rateOverride: 50, email: ' e@x.com ' });
    expect(repo.updateAffiliate).toHaveBeenLastCalledWith('a', { email: 'e@x.com', commission_rate_override: 50, commission_rate: 50 });
    await svc(repo).update(actor, 'a', { rateOverride: null, channelUrl: '' });
    expect(repo.updateAffiliate).toHaveBeenLastCalledWith('a', { channel_url: null, commission_rate_override: null, commission_rate: 35 });
    await expect(svc(repo).update(actor, 'a', {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc(makeRepo({ affiliate: jest.fn().mockResolvedValue(null) })).update(actor, 'a', { email: 'x@x.com' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('setStatus: approve, suspend, reactivate', async () => {
    const pending = makeRepo({ affiliate: jest.fn().mockResolvedValue(aff('a', { status: 'pending', approved_at: null })) });
    await svc(pending).setStatus(actor, 'a', 'active');
    expect(pending.updateAffiliate).toHaveBeenCalledWith('a', { status: 'active', approved_at: expect.any(String) });
    expect(pending.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'affiliate.approved' }));
    const repo = makeRepo();
    await svc(repo).setStatus(actor, 'a', 'suspended');
    expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'affiliate.suspended' }));
    await expect(svc(repo).setStatus(actor, 'a', 'active')).rejects.toBeInstanceOf(BadRequestException);
    const susp = makeRepo({ affiliate: jest.fn().mockResolvedValue(aff('a', { status: 'suspended' })) });
    await svc(susp).setStatus(actor, 'a', 'active');
    expect(susp.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'affiliate.reactivated' }));
  });

  it('activity logging is best effort for non-payout actions', async () => {
    const repo = makeRepo({ audit: jest.fn().mockRejectedValue(new Error('x')) });
    await expect(svc(repo).setStatus(actor, 'a', 'suspended')).resolves.toEqual({ id: 'a', status: 'suspended' });
  });

  it('saveTiers validates, saves and re-rates affiliates without an override', async () => {
    const repo = makeRepo({
      affiliates: jest.fn().mockResolvedValue([aff('a'), aff('b', { commission_rate_override: 20 })]),
      referrals: jest.fn().mockResolvedValue([{ affiliate_id: 'a', status: 'converted', converted_at: ago(1) }]),
    });
    const next = [{ ...tiers[0], rate: 32 }, tiers[1], tiers[2]];
    await expect(svc(repo).saveTiers(actor, next)).resolves.toEqual({ tiers: next, affiliatesUpdated: 1 });
    expect(repo.updateAffiliate).toHaveBeenCalledTimes(1);
    expect(repo.updateAffiliate).toHaveBeenCalledWith('a', { commission_rate: 32 });
    await expect(svc(repo).saveTiers(actor, [])).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc(makeRepo({ tiers: jest.fn().mockResolvedValue(null) })).saveTiers(actor, tiers)).rejects.toThrow('045');
  });
});

describe('AffiliatesAdminController', () => {
  const service = {
    overview: jest.fn().mockResolvedValue({ ok: 1 }), tiers: jest.fn().mockResolvedValue({ t: 1 }), saveTiers: jest.fn().mockResolvedValue({}),
    payoutAction: jest.fn().mockResolvedValue({}), create: jest.fn().mockResolvedValue({}), details: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}), setStatus: jest.fn().mockResolvedValue({}),
  };
  const c = new AffiliatesAdminController(service as never);
  const user = { sub: 'u1', email: 'e@x.com' };
  it('passes the acting admin and inputs through', async () => {
    expect((await c.overview('7', undefined, undefined, '1')).data).toEqual({ ok: 1 });
    expect(service.overview).toHaveBeenCalledWith({ days: '7', from: undefined, to: undefined, fresh: '1' });
    await c.tiers();
    await c.saveTiers(user, { tiers });
    expect(service.saveTiers).toHaveBeenCalledWith({ id: 'u1', email: 'e@x.com' }, tiers);
    await c.payoutAction(user, 'p', { action: 'approve', note: 'ok' });
    expect(service.payoutAction).toHaveBeenCalledWith({ id: 'u1', email: 'e@x.com' }, 'p', 'approve', { action: 'approve', note: 'ok' });
    await c.create(user, { email: 'a@b.c' });
    await c.details('a');
    await c.update(user, 'a', { email: 'a@b.c' });
    await c.setStatus(user, 'a', { status: 'suspended' });
    expect(service.setStatus).toHaveBeenCalledWith({ id: 'u1', email: 'e@x.com' }, 'a', 'suspended');
  });
});
