import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import {
  CustomCampaignsService, countByCampaign, couponProblem, nextWaveRuns, offerLabel, validateCampaign,
} from './custom-campaigns.service';
import { CustomCampaignsController } from './custom-campaigns.controller';
import { CustomCampaignsRepository } from './custom-campaigns.repository';
import { createMockSupabaseClient, mockQueryBuilder, mockSupabaseAdminService } from '../../test-utils/supabase-mock';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const ID = '11111111-1111-4111-8111-111111111111';
const COUPON = { id: '22222222-2222-4222-8222-222222222222', code: 'SAVE20', type: 'percentage' as const, value: 20, status: 'active', visibility: 'public', starts_at: null, expires_at: null, max_uses: null, used_count: 0, applicable_plans: [], description: null };

const row = (over: Record<string, unknown> = {}) => ({
  id: ID, name: 'Launch', type: 'custom', coupon_id: null, status: 'scheduled', scheduled_for: '2026-12-02', skip_reason: null,
  started_at: null, completed_at: null, created_at: '2026-12-01T00:00:00Z', description: null, subject: 'Hi {{name}}', preview_text: 'pre',
  headline: null, body: 'Body', template: 'announcement', cta_label: 'Upgrade', cta_path: '/pricing', audience: 'free', recurrence: 'none',
  send_at: '2026-12-02T11:00:00Z', timezone: 'Asia/Kolkata', created_by: 'admin', updated_at: null, cancelled_at: null,
  next_occurrence_id: null, locked_until: null, last_error: null, ...over,
});

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Launch', subject: 'Hello', body: 'Body', audience: 'free' as const, template: 'announcement' as const, mode: 'schedule' as const,
  sendAt: new Date(NOW + 3600_000).toISOString(), ...over,
});

describe('pure helpers', () => {
  it('couponProblem explains why a coupon cannot be advertised', () => {
    expect(couponProblem(COUPON, NOW)).toBeNull();
    expect(couponProblem(null, NOW)).toMatch(/no longer exists/);
    expect(couponProblem({ ...COUPON, status: 'paused' }, NOW)).toBe('Coupon SAVE20 is paused.');
    expect(couponProblem({ ...COUPON, starts_at: '2027-01-01' }, NOW)).toMatch(/hasn't started/);
    expect(couponProblem({ ...COUPON, expires_at: '2026-01-01' }, NOW)).toMatch(/expired/);
    expect(couponProblem({ ...COUPON, max_uses: 5, used_count: 5 }, NOW)).toMatch(/used up/);
  });

  it('offerLabel', () => {
    expect(offerLabel(COUPON)).toBe('20% OFF');
    expect(offerLabel({ type: 'free_trial', value: 7 })).toBe('7 DAYS FREE');
    expect(offerLabel({ type: 'free_credits', value: 50 })).toBe('50 BONUS CREDITS');
  });

  it('validateCampaign', () => {
    expect(validateCampaign(input(), NOW)).toBeNull();
    expect(validateCampaign({ name: 'x', mode: 'draft' }, NOW)).toBeNull();
    expect(validateCampaign({ name: ' ', mode: 'draft' }, NOW)).toMatch(/name/);
    expect(validateCampaign(input({ audience: 'vip' }), NOW)).toMatch(/audience/);
    expect(validateCampaign(input({ ctaPath: 'https://evil.com' }), NOW)).toMatch(/path on AutoClipr/);
    expect(validateCampaign(input({ subject: '' }), NOW)).toMatch(/subject/);
    expect(validateCampaign(input({ body: '' }), NOW)).toMatch(/body/);
    expect(validateCampaign(input({ audience: undefined }), NOW)).toMatch(/audience/);
    expect(validateCampaign(input({ template: 'offer' }), NOW)).toMatch(/coupon/);
    expect(validateCampaign(input({ ctaLabel: 'Go' }), NOW)).toMatch(/link/);
    expect(validateCampaign(input({ sendAt: null }), NOW)).toMatch(/when/);
    expect(validateCampaign(input({ sendAt: '2020-01-01T00:00:00Z' }), NOW)).toMatch(/past/);
    expect(validateCampaign(input({ sendAt: '2030-01-01T00:00:00Z' }), NOW)).toMatch(/year/);
    expect(validateCampaign(input({ mode: 'now', sendAt: null }), NOW)).toBeNull();
  });

  it('countByCampaign counts each stage; unsent rows with an error are failures', () => {
    const m = countByCampaign([
      { campaign_id: 'a', sent_at: 'x', delivered_at: 'x', opened_at: 'x', clicked_at: null, error: null },
      { campaign_id: 'a', sent_at: null, delivered_at: null, opened_at: null, clicked_at: null, error: 'boom' },
      { campaign_id: 'a', sent_at: null, delivered_at: null, opened_at: null, clicked_at: null, error: null },
    ]);
    expect(m.get('a')).toEqual({ recipients: 3, sent: 1, delivered: 1, opened: 1, clicked: 0, failed: 1 });
  });

  it('nextWaveRuns lists Fri–Mon 09:00 UTC', () => {
    const runs = nextWaveRuns(new Date('2026-12-02T12:00:00Z'), 4); // a Wednesday
    expect(runs).toEqual(['2026-12-04T09:00:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-06T09:00:00.000Z', '2026-12-07T09:00:00.000Z']);
    expect(nextWaveRuns(new Date('2026-12-04T08:00:00Z'), 1)).toEqual(['2026-12-04T09:00:00.000Z']);
  });
});

function makeRepo(over: Record<string, jest.Mock> = {}) {
  return {
    all: jest.fn().mockResolvedValue([]),
    recipientsSince: jest.fn().mockResolvedValue([]),
    everTracked: jest.fn().mockResolvedValue(false),
    list: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
    recipientsFor: jest.fn().mockResolvedValue([]),
    coupons: jest.fn().mockResolvedValue([COUPON]),
    get: jest.fn().mockResolvedValue(row()),
    insert: jest.fn().mockImplementation((r) => Promise.resolve({ ...row(), ...r })),
    transition: jest.fn().mockImplementation((_id, _from, p) => Promise.resolve({ ...row(), ...p })),
    patch: jest.fn().mockResolvedValue(undefined),
    lease: jest.fn().mockResolvedValue(true),
    release: jest.fn().mockResolvedValue(undefined),
    due: jest.fn().mockResolvedValue([]),
    sentSince: jest.fn().mockResolvedValue(0),
    audiencePage: jest.fn().mockResolvedValue([]),
    countAudience: jest.fn().mockResolvedValue(42),
    audit: jest.fn().mockResolvedValue(undefined),
    activity: jest.fn().mockResolvedValue([]),
    ...over,
  };
}
function makeDeps(repo = makeRepo(), cfg: Record<string, unknown> = {}) {
  const recipients = {
    unsubscribedEmails: jest.fn().mockResolvedValue(new Set(['out@x.com'])),
    findUnsent: jest.fn().mockResolvedValue([]),
    claimRecipients: jest.fn().mockImplementation((_c, users) => Promise.resolve(users.map((u: { id: string; email: string; full_name: string | null }) => ({ id: `r-${u.id}`, user_id: u.id, email: u.email, full_name: u.full_name })))),
    markSent: jest.fn().mockResolvedValue(undefined),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const weekend = { run: jest.fn().mockResolvedValue({ campaignId: ID, sent: 3, failed: 0 }) };
  const coupons = { getFeatured: jest.fn().mockResolvedValue({ code: 'WKND', type: 'percentage', value: 25, description: '25% off', applicablePlans: [] }) };
  const email = {
    sendCampaign: jest.fn().mockResolvedValue(true),
    renderCampaign: jest.fn().mockReturnValue({ subject: 's', html: '<p/>', text: 't' }),
    renderWeekendOffer: jest.fn().mockReturnValue({ subject: 'w', html: '<w/>', text: 'w' }),
  };
  const values: Record<string, unknown> = { 'campaigns.dailyCap': 100, 'campaigns.batchSize': 2, 'campaigns.maxPerRun': 10, apiPublicUrl: 'https://api.x', webAppUrl: 'https://app.x', RESEND_WEBHOOK_SECRET: '', ...cfg };
  const config = { get: jest.fn((k: string) => values[k]) };
  const svc = new CustomCampaignsService(repo as never, recipients as never, weekend as never, coupons as never, email as never, config as never);
  return { svc, repo, recipients, weekend, coupons, email };
}
const actor = { id: 'admin', email: 'admin@x.com' };

describe('CustomCampaignsService', () => {
  beforeAll(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
  afterAll(() => jest.useRealTimers());

  describe('overview', () => {
    it('reports "not tracked" without webhook data and computes sends from real rows', async () => {
      const repo = makeRepo({
        all: jest.fn().mockResolvedValue([row({ created_at: new Date(NOW - 86400000).toISOString() }), row({ id: 'b', status: 'pending', created_at: '2020-01-01' })]),
        recipientsSince: jest.fn().mockResolvedValue([
          { campaign_id: ID, sent_at: new Date(NOW - 3600_000).toISOString(), delivered_at: null, opened_at: null, clicked_at: new Date(NOW).toISOString(), error: null },
          { campaign_id: ID, sent_at: new Date(NOW - 40 * 86400000).toISOString(), delivered_at: null, opened_at: null, clicked_at: null, error: null },
        ]),
      });
      const { svc } = makeDeps(repo);
      const o = await svc.overview({ days: '30' });
      expect(o.kpis.campaigns).toMatchObject({ value: 1, total: 2 });
      expect(o.kpis.sent).toEqual({ value: 1, changePct: 0 });
      expect(o.kpis.deliveryRate).toBeNull();
      expect(o.kpis.openRate).toBeNull();
      expect(o.kpis.clickRate.value).toBe(100);
      expect(o.series).toHaveLength(30);
      expect(o.statusCounts).toEqual({ scheduled: 2 });
      expect(o.automation.featuredCoupon).toEqual({ code: 'WKND', description: '25% off' });
      expect(o.calendar).toHaveLength(2);
    });

    it('computes delivery and open rates once the webhook has reported', async () => {
      const sent = new Date(NOW - 3600_000).toISOString();
      const repo = makeRepo({
        everTracked: jest.fn().mockResolvedValue(true),
        recipientsSince: jest.fn().mockResolvedValue([
          { campaign_id: ID, sent_at: sent, delivered_at: sent, opened_at: sent, clicked_at: null, error: null },
          { campaign_id: ID, sent_at: sent, delivered_at: sent, opened_at: null, clicked_at: null, error: null },
        ]),
      });
      const { svc } = makeDeps(repo, { RESEND_WEBHOOK_SECRET: 'whsec' });
      const o = await svc.overview({ from: '2026-11-25', to: '2026-12-02' });
      expect(o.kpis.deliveryRate?.value).toBe(100);
      expect(o.kpis.openRate?.value).toBe(50);
      await expect(svc.overview({ from: '2026-12-05', to: '2026-12-01' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.overview({ from: '2024-01-01', to: '2026-12-01' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('list passes clean filters and decorates rows', async () => {
    const repo = makeRepo({
      list: jest.fn().mockResolvedValue({ rows: [row({ coupon_id: COUPON.id, status: 'pending' })], total: 1 }),
      recipientsFor: jest.fn().mockResolvedValue([{ campaign_id: ID, sent_at: 'x', delivered_at: null, opened_at: null, clicked_at: null, error: null }]),
    });
    const { svc } = makeDeps(repo);
    const r = await svc.list({ q: ' launch ', status: 'all', type: 'recurring', coupon: 'with', from: '2026-01-01', to: 'bad', sort: 'oldest', page: '2', size: '25' });
    expect(repo.list).toHaveBeenCalledWith({ q: 'launch', status: undefined, type: 'recurring', coupon: 'with', from: '2026-01-01', to: undefined, sort: 'oldest', page: 2, size: 25 });
    expect(r.rows[0]).toMatchObject({ status: 'scheduled', coupon: 'SAVE20', kind: 'one_time', stats: { sent: 1 } });
    expect(r.rows[0]).not.toHaveProperty('locked_until');
  });

  it('list sorts by volume in memory', async () => {
    const repo = makeRepo({
      list: jest.fn().mockResolvedValue({ rows: [row({ id: 'a' }), row({ id: 'b', type: 'saturday_offer' })], total: 2 }),
      recipientsFor: jest.fn().mockResolvedValue([{ campaign_id: 'b', sent_at: 'x', delivered_at: null, opened_at: null, clicked_at: null, error: null }]),
    });
    const r = await makeDeps(repo).svc.list({ sort: 'volume' });
    expect(r.rows.map((x) => x.id)).toEqual(['b', 'a']);
    expect(r.rows[0].kind).toBe('automated');
  });

  describe('details', () => {
    it('builds the timeline and coupon check for a skipped weekend offer', async () => {
      const repo = makeRepo({
        get: jest.fn().mockResolvedValue(row({ created_at: '2026-11-27T00:00:00Z', type: 'saturday_offer', status: 'skipped', skip_reason: 'No active public coupon to advertise', completed_at: '2026-11-27T09:00:00Z' })),
        recipientsFor: jest.fn().mockResolvedValue([{ campaign_id: ID, sent_at: '2026-11-28T09:00:00Z', delivered_at: null, opened_at: null, clicked_at: null, error: null }]),
        activity: jest.fn().mockResolvedValue([{ action: 'campaign.run_now', actor_email: 'a@x.com', next: null, created_at: '2026-11-27T08:00:00Z' }]),
      });
      const d = await makeDeps(repo).svc.details(ID);
      expect(d.couponCheck).toMatchObject({ ok: true });
      expect(d.recommendation).toMatch(/public coupon/);
      expect(d.timeline.map((t) => t.label)).toEqual(['Weekend offer wave opened', 'Run now triggered', 'Campaign skipped', '1 email sent']);
    });

    it('flags an unusable coupon on a custom offer and recommends retry', async () => {
      const repo = makeRepo({
        get: jest.fn().mockResolvedValue(row({ template: 'offer', coupon_id: COUPON.id, status: 'failed', last_error: 'x', cancelled_at: '2026-12-01T00:00:00Z' })),
        coupons: jest.fn().mockResolvedValue([{ ...COUPON, expires_at: '2026-01-01' }]),
      });
      const d = await makeDeps(repo).svc.details(ID);
      expect(d.couponCheck).toEqual({ ok: false, message: 'Coupon SAVE20 has expired.' });
      expect(d.recommendation).toMatch(/retry/);
      expect(d.campaign.coupon?.code).toBe('SAVE20');
    });

    it('404s on bad ids', async () => {
      await expect(makeDeps().svc.details('nope')).rejects.toBeInstanceOf(NotFoundException);
      await expect(makeDeps(makeRepo({ get: jest.fn().mockResolvedValue(null) })).svc.details(ID)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('estimate and eligible coupons', async () => {
    const repo = makeRepo({ coupons: jest.fn().mockResolvedValue([COUPON, { ...COUPON, id: 'x', status: 'active', expires_at: '2020-01-01' }]) });
    const { svc } = makeDeps(repo);
    expect(await svc.estimate('pro')).toEqual({ audience: 'pro', label: 'Pro plan users', count: 42 });
    await expect(svc.estimate('vip')).rejects.toBeInstanceOf(BadRequestException);
    expect((await svc.eligibleCoupons()).map((c) => c.code)).toEqual(['SAVE20']);
  });

  it('render: custom content, a saved campaign, and the weekend offer', async () => {
    const { svc, email } = makeDeps();
    const a = await svc.render({ template: 'offer', subject: 'S', body: 'B' });
    expect(a.note).toMatch(/Pick a coupon/);
    await svc.render({ campaignId: ID });
    expect(email.renderCampaign).toHaveBeenLastCalledWith(expect.objectContaining({ ctaUrl: 'https://app.x/pricing', userName: 'there' }));

    const w = makeDeps(makeRepo({ get: jest.fn().mockResolvedValue(row({ type: 'saturday_offer' })) }));
    expect((await w.svc.render({ campaignId: ID })).html).toBe('<w/>');
    w.coupons.getFeatured.mockResolvedValue(null);
    expect((await w.svc.render({ campaignId: ID })).html).toBeNull();
    await expect(makeDeps(makeRepo({ get: jest.fn().mockResolvedValue(null) })).svc.render({ campaignId: ID })).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('create', () => {
    it('saves a scheduled campaign and logs it', async () => {
      const { svc, repo } = makeDeps();
      const c = await svc.create(actor, input());
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ type: 'custom', status: 'scheduled', audience: 'free', created_by: 'admin' }));
      expect(c.kind).toBe('one_time');
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'campaign.scheduled' }));
    });

    it('is idempotent on the key and validates coupons', async () => {
      const { svc, repo } = makeDeps();
      await svc.create(actor, input({ idempotencyKey: ID }));
      expect(repo.insert).not.toHaveBeenCalled();
      await expect(svc.create(actor, input({ idempotencyKey: 'x' }))).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.create(actor, input({ name: '' }))).rejects.toBeInstanceOf(BadRequestException);
      repo.coupons.mockResolvedValue([{ ...COUPON, status: 'paused' }]);
      await expect(svc.create(actor, input({ template: 'offer', couponId: COUPON.id }))).rejects.toThrow('paused');
    });

    it('send now creates with a key and starts the sender', async () => {
      const repo = makeRepo({ get: jest.fn().mockResolvedValue(null) });
      const { svc } = makeDeps(repo);
      const spy = jest.spyOn(svc, 'tick').mockResolvedValue(undefined);
      await svc.create(actor, input({ mode: 'now', idempotencyKey: ID, sendAt: null }));
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ id: ID, status: 'scheduled' }));
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'campaign.send_now' }));
      jest.runOnlyPendingTimers();
      expect(spy).toHaveBeenCalled();
    });
  });

  describe('state changes', () => {
    it('update only while draft or scheduled', async () => {
      const { svc, repo } = makeDeps();
      jest.spyOn(svc, 'tick').mockResolvedValue(undefined);
      await svc.update(actor, ID, input({ mode: 'now' }));
      expect(repo.transition).toHaveBeenCalledWith(ID, ['draft', 'scheduled'], expect.any(Object));
      repo.get.mockResolvedValue(row({ status: 'running' }));
      await expect(svc.update(actor, ID, input())).rejects.toBeInstanceOf(ConflictException);
      repo.get.mockResolvedValue(row());
      repo.transition.mockResolvedValue(null);
      await expect(svc.update(actor, ID, input())).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.update(actor, ID, input({ body: '' }))).rejects.toBeInstanceOf(BadRequestException);
    });

    it('sendNow refuses a second send', async () => {
      const { svc, repo } = makeDeps();
      jest.spyOn(svc, 'tick').mockResolvedValue(undefined);
      await svc.sendNow(actor, ID);
      repo.transition.mockResolvedValue(null);
      await expect(svc.sendNow(actor, ID)).rejects.toThrow("won't be sent twice");
      repo.get.mockResolvedValue(row({ body: '' }));
      await expect(svc.sendNow(actor, ID)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('cancel, retry and duplicate', async () => {
      const { svc, repo } = makeDeps();
      jest.spyOn(svc, 'tick').mockResolvedValue(undefined);
      expect((await svc.cancel(actor, ID)).status).toBe('cancelled');
      await svc.retry(actor, ID);
      expect(repo.transition).toHaveBeenLastCalledWith(ID, ['failed', 'skipped'], expect.objectContaining({ status: 'scheduled' }));
      await svc.duplicate(actor, ID);
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ name: 'Copy of Launch', status: 'draft' }));
      repo.transition.mockResolvedValue(null);
      await expect(svc.cancel(actor, ID)).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.retry(actor, ID)).rejects.toBeInstanceOf(ConflictException);
      repo.get.mockResolvedValue(row({ type: 'saturday_offer' }));
      await expect(svc.duplicate(actor, ID)).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.cancel(actor, ID)).rejects.toBeInstanceOf(BadRequestException);
      repo.get.mockResolvedValue(null);
      await expect(svc.duplicate(actor, ID)).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.cancel(actor, 'bad')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sendTest only emails the admin', async () => {
      const { svc, email, repo } = makeDeps();
      expect(await svc.sendTest(actor, { campaignId: ID })).toEqual({ sentTo: 'admin@x.com' });
      expect(email.sendCampaign).toHaveBeenCalledWith('admin@x.com', expect.objectContaining({ subject: '[Test] Hi {{name}}' }));
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'campaign.test_sent' }));
      await expect(svc.sendTest({ id: 'a', email: null }, {})).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.sendTest(actor, { subject: '' })).rejects.toBeInstanceOf(BadRequestException);
      email.sendCampaign.mockResolvedValue(false);
      await expect(svc.sendTest(actor, { subject: 's', body: 'b' })).rejects.toThrow('rejected');
    });

    it('runWeekendOffer logs the run', async () => {
      const { svc, repo } = makeDeps();
      await svc.runWeekendOffer(actor);
      expect(repo.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'campaign.run_now', target_id: ID }));
    });

    it('activity logging is best effort except where strict', async () => {
      const { svc } = makeDeps(makeRepo({ audit: jest.fn().mockRejectedValue(new Error('db')) }));
      await expect(svc.cancel(actor, ID)).resolves.toBeTruthy();
      await expect(svc.sendNow(actor, ID)).rejects.toThrow('db');
    });
  });

  describe('sender', () => {
    const users = [{ id: 'u1', email: 'a@x.com', full_name: 'Ann Lee' }, { id: 'u2', email: 'out@x.com', full_name: null }];

    it('sends to the audience, skips unsubscribes, completes when exhausted', async () => {
      const repo = makeRepo({
        due: jest.fn().mockResolvedValue([row()]),
        get: jest.fn().mockResolvedValue(row({ status: 'running' })),
        audiencePage: jest.fn().mockResolvedValueOnce(users).mockResolvedValueOnce([]),
        recipientsFor: jest.fn().mockResolvedValue([{ campaign_id: ID, sent_at: 'x', delivered_at: null, opened_at: null, clicked_at: null, error: null }]),
      });
      const { svc, recipients, email } = makeDeps(repo);
      await svc.tick();
      expect(recipients.claimRecipients).toHaveBeenCalledWith(ID, [users[0]]);
      expect(email.sendCampaign).toHaveBeenCalledWith('a@x.com', expect.objectContaining({ userName: 'Ann Lee', ctaUrl: expect.stringContaining('campaign-click?c=') }));
      expect(recipients.markSent).toHaveBeenCalledWith('r-u1');
      expect(repo.transition).toHaveBeenLastCalledWith(ID, ['running'], expect.objectContaining({ status: 'completed' }));
      expect(repo.release).toHaveBeenCalledWith(ID);
    });

    it('marks failed when every send was rejected and books the next weekly run', async () => {
      const repo = makeRepo({
        get: jest.fn().mockResolvedValue(row({ status: 'running' })),
        audiencePage: jest.fn().mockResolvedValue([users[0]]),
        recipientsFor: jest.fn().mockResolvedValue([{ campaign_id: ID, sent_at: null, delivered_at: null, opened_at: null, clicked_at: null, error: 'x' }]),
      });
      const { svc, email, recipients } = makeDeps(repo);
      email.sendCampaign.mockResolvedValue(false);
      await svc.process(row({ status: 'running', recurrence: 'weekly' }) as never);
      expect(recipients.markFailed).toHaveBeenCalled();
      expect(repo.transition).toHaveBeenLastCalledWith(ID, ['running'], expect.objectContaining({ status: 'failed' }));
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ send_at: '2026-12-09T11:00:00.000Z', status: 'scheduled' }));
      expect(repo.patch).toHaveBeenCalledWith(ID, expect.objectContaining({ next_occurrence_id: expect.any(String) }));
    });

    it('skips an offer whose coupon is no longer usable', async () => {
      const repo = makeRepo({ coupons: jest.fn().mockResolvedValue([{ ...COUPON, expires_at: '2020-01-01' }]) });
      const { svc, email } = makeDeps(repo);
      await svc.process(row({ status: 'running', template: 'offer', coupon_id: COUPON.id }) as never);
      expect(repo.transition).toHaveBeenLastCalledWith(ID, ['running'], expect.objectContaining({ status: 'skipped', skip_reason: 'Coupon SAVE20 has expired.' }));
      expect(email.sendCampaign).not.toHaveBeenCalled();
    });

    it('respects the lease, the daily cap and cancellation', async () => {
      const locked = makeDeps(makeRepo({ lease: jest.fn().mockResolvedValue(false) }));
      await locked.svc.process(row() as never);
      expect(locked.repo.transition).not.toHaveBeenCalled();

      const capped = makeDeps(makeRepo({ sentSince: jest.fn().mockResolvedValue(100) }));
      await capped.svc.process(row({ status: 'running' }) as never);
      expect(capped.email.sendCampaign).not.toHaveBeenCalled();

      const cancelled = makeDeps(makeRepo({ get: jest.fn().mockResolvedValue(row({ status: 'cancelled' })) }));
      await cancelled.svc.process(row({ status: 'running' }) as never);
      expect(cancelled.repo.audiencePage).not.toHaveBeenCalled();

      const raced = makeDeps(makeRepo({ transition: jest.fn().mockResolvedValue(null) }));
      await raced.svc.process(row() as never);
      expect(raced.repo.audiencePage).not.toHaveBeenCalled();
    });

    it('finishes leftovers first and records errors without throwing', async () => {
      const repo = makeRepo({ get: jest.fn().mockResolvedValue(row({ status: 'running' })), audiencePage: jest.fn().mockRejectedValue(new Error('db down')) });
      const { svc, recipients } = makeDeps(repo);
      recipients.findUnsent.mockResolvedValue([{ id: 'old', user_id: 'u9', email: 'o@x.com', full_name: null }]);
      await svc.process(row({ status: 'running' }) as never);
      expect(recipients.markSent).toHaveBeenCalledWith('old');
      expect(repo.patch).toHaveBeenCalledWith(ID, { last_error: 'db down' });
      expect(repo.release).toHaveBeenCalled();
    });

    it('tick is a no-op when disabled and records failures', async () => {
      const off = makeDeps(makeRepo(), { 'campaigns.senderEnabled': false });
      await off.svc.tick();
      expect(off.repo.due).not.toHaveBeenCalled();
      const bad = makeDeps(makeRepo({ due: jest.fn().mockRejectedValue(new Error('x')) }));
      await bad.svc.tick();
      expect((await bad.svc.overview({})).system.lastTick?.error).toBe('x');
    });
  });
});

describe('CustomCampaignsController', () => {
  it('delegates with the acting admin', async () => {
    const service = Object.fromEntries(
      ['overview', 'list', 'estimate', 'eligibleCoupons', 'render', 'sendTest', 'runWeekendOffer', 'create', 'details', 'update', 'sendNow', 'cancel', 'retry', 'duplicate']
        .map((k) => [k, jest.fn().mockResolvedValue({ ok: k })]),
    );
    const c = new CustomCampaignsController(service as never);
    const u = { sub: 'a', email: 'e@x.com' };
    const a = { id: 'a', email: 'e@x.com' };
    expect((await c.overview('7')).data).toEqual({ ok: 'overview' });
    await c.search({ q: 'x' });
    await c.estimate('free');
    await c.eligibleCoupons();
    await c.render({});
    await c.test(u, {});
    await c.runWeekend(u);
    await c.create(u, { name: 'n', mode: 'draft' });
    await c.details(ID);
    await c.update(u, ID, { name: 'n', mode: 'draft' });
    await c.sendNow(u, ID);
    await c.cancel(u, ID);
    await c.retry(u, ID);
    await c.duplicate(u, ID);
    expect(service.duplicate).toHaveBeenCalledWith(a, ID);
    expect(service.create).toHaveBeenCalledWith(a, { name: 'n', mode: 'draft' });
  });
});

describe('CustomCampaignsRepository', () => {
  let client: ReturnType<typeof createMockSupabaseClient>;
  let repo: CustomCampaignsRepository;
  const q = (r: { data?: unknown; error?: unknown; count?: number }) => {
    const b = mockQueryBuilder({ data: r.data ?? null, error: (r.error as never) ?? null, count: r.count } as never);
    b.like = jest.fn(() => b);
    b.lte = jest.fn(() => b);
    b.gte = jest.fn(() => b);
    b.is = jest.fn(() => b);
    return b;
  };
  beforeEach(() => {
    client = createMockSupabaseClient();
    repo = new CustomCampaignsRepository(mockSupabaseAdminService(client) as never);
  });

  it('audience queries filter by plan', async () => {
    const free = q({ count: 7 });
    client.from.mockReturnValueOnce(free);
    expect(await repo.countAudience('free')).toBe(7);
    expect(free.in).toHaveBeenCalledWith('subscription_tier', ['starter', 'free']);
    const pro = q({ data: [{ id: 'u' }] });
    client.from.mockReturnValueOnce(pro);
    expect(await repo.audiencePage('pro', 0, 10)).toEqual([{ id: 'u' }]);
    expect(pro.eq).toHaveBeenCalledWith('subscription_tier', 'pro');
    const all = q({ data: null });
    client.from.mockReturnValueOnce(all);
    expect(await repo.audiencePage('all', 0, 10)).toEqual([]);
    expect(all.eq).not.toHaveBeenCalled();
    client.from.mockReturnValueOnce(q({ error: { message: 'c' } }));
    await expect(repo.countAudience('all')).rejects.toThrow('c');
    client.from.mockReturnValueOnce(q({ error: { message: 'p' } }));
    await expect(repo.audiencePage('all', 0, 1)).rejects.toThrow('p');
  });

  it('get, insert, transition, patch, lease, release, due', async () => {
    client.from.mockReturnValueOnce(q({ data: { id: 'a' } }));
    expect(await repo.get('a')).toEqual({ id: 'a' });
    client.from.mockReturnValueOnce(q({ error: { message: 'g' } }));
    await expect(repo.get('a')).rejects.toThrow('g');
    client.from.mockReturnValueOnce(q({ data: { id: 'n' } }));
    expect(await repo.insert({})).toEqual({ id: 'n' });
    client.from.mockReturnValueOnce(q({ error: { message: 'i' } }));
    await expect(repo.insert({})).rejects.toThrow('i');
    client.from.mockReturnValueOnce(q({ data: [{ id: 't' }] }));
    expect(await repo.transition('t', ['draft'], {})).toEqual({ id: 't' });
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.transition('t', ['draft'], {})).toBeNull();
    client.from.mockReturnValueOnce(q({ error: { message: 't' } }));
    await expect(repo.transition('t', [], {})).rejects.toThrow('t');
    client.from.mockReturnValueOnce(q({}));
    await repo.patch('a', {});
    client.from.mockReturnValueOnce(q({ error: { message: 'pa' } }));
    await expect(repo.patch('a', {})).rejects.toThrow('pa');
    client.from.mockReturnValueOnce(q({ data: [{ id: 'a' }] }));
    expect(await repo.lease('a', 1000)).toBe(true);
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.lease('a', 1000)).toBe(false);
    client.from.mockReturnValueOnce(q({ error: { message: 'l' } }));
    await expect(repo.lease('a', 1)).rejects.toThrow('l');
    client.from.mockReturnValueOnce(q({}));
    await repo.release('a');
    client.from.mockReturnValueOnce(q({ error: { message: 'r' } }));
    await expect(repo.release('a')).rejects.toThrow('r');
    client.from.mockReturnValueOnce(q({ data: [{ id: 'd' }] }));
    expect(await repo.due('now')).toEqual([{ id: 'd' }]);
    client.from.mockReturnValueOnce(q({ error: { message: 'd' } }));
    await expect(repo.due('now')).rejects.toThrow('d');
  });

  it('list applies every filter', async () => {
    const b = q({ data: [{ id: 'x' }], count: 1 });
    client.from.mockReturnValue(b);
    expect(await repo.list({ q: 'sat%', status: 'scheduled', type: 'automated', coupon: 'with', from: '2026-01-01', to: '2026-12-31', sort: 'name', page: 2, size: 10 })).toEqual({ rows: [{ id: 'x' }], total: 1 });
    expect(b.ilike).toHaveBeenCalledWith('name', '%sat %');
    expect(b.in).toHaveBeenCalledWith('status', ['scheduled', 'pending']);
    expect(b.range).toHaveBeenCalledWith(10, 19);
    await repo.list({ status: 'failed', type: 'recurring', coupon: 'without', sort: 'oldest', page: 1, size: 10 });
    await repo.list({ type: 'one_time', sort: 'newest', page: 1, size: 10 });
    client.from.mockReturnValueOnce(q({ error: { message: 'x' } }));
    await expect(repo.list({ sort: 'newest', page: 1, size: 10 })).rejects.toThrow('x');
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.list({ sort: 'newest', page: 1, size: 10 })).toEqual({ rows: [], total: 0 });
  });

  it('recipients, tracking, coupons, audit, activity', async () => {
    expect(await repo.recipientsFor([])).toEqual([]);
    client.from.mockReturnValueOnce(q({ data: [{ campaign_id: 'a' }] }));
    expect(await repo.recipientsFor(['a'])).toHaveLength(1);
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.recipientsSince('2026-01-01')).toEqual([]);
    client.from.mockReturnValueOnce(q({ data: [] }));
    expect(await repo.all()).toEqual([]);
    client.from.mockReturnValueOnce(q({ error: { message: 'pg' } }));
    await expect(repo.all()).rejects.toThrow('pg');
    client.from.mockReturnValueOnce(q({ data: [{ id: 1 }] }));
    expect(await repo.everTracked('opened_at')).toBe(true);
    client.from.mockReturnValueOnce(q({ error: { message: 'e' } }));
    await expect(repo.everTracked('opened_at')).rejects.toThrow('e');
    client.from.mockReturnValueOnce(q({ count: 3 }));
    expect(await repo.sentSince('x')).toBe(3);
    client.from.mockReturnValueOnce(q({ error: { message: 's' } }));
    await expect(repo.sentSince('x')).rejects.toThrow('s');
    expect(await repo.coupons([])).toEqual([]);
    client.from.mockReturnValueOnce(q({ data: [COUPON] }));
    expect(await repo.coupons(['a'])).toEqual([COUPON]);
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.coupons()).toEqual([]);
    client.from.mockReturnValueOnce(q({ error: { message: 'co' } }));
    await expect(repo.coupons()).rejects.toThrow('co');
    client.from.mockReturnValueOnce(q({}));
    await repo.audit({ actor_id: null, actor_email: null, target_id: 'a', action: 'x' });
    client.from.mockReturnValueOnce(q({ error: { message: 'au' } }));
    await expect(repo.audit({ actor_id: null, actor_email: null, target_id: 'a', action: 'x' })).rejects.toThrow('au');
    client.from.mockReturnValueOnce(q({ data: null }));
    expect(await repo.activity('a')).toEqual([]);
    client.from.mockReturnValueOnce(q({ error: { message: 'ac' } }));
    await expect(repo.activity('a')).rejects.toThrow('ac');
  });
});
