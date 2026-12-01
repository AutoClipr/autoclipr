import {
  DAY_MS,
  analytics,
  change,
  listSubscriptions,
  monthGrid,
  mrrBridge,
  mrrByCustomer,
  pct,
  planMoves,
  subscriptionStatus,
  type SubRow,
  type SubTx,
} from './subscription-metrics';

const NOW = Date.UTC(2026, 11, 15, 12);
const ago = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const ahead = (d: number) => new Date(NOW + d * DAY_MS).toISOString();

const tx = (o: Partial<SubTx>): SubTx => ({
  userId: 'u1', plan: 'creator', paise: 59900, period: 'monthly', status: 'paid', paidAt: ago(5), periodEnd: null, invoice: null, ...o,
});
const sub = (o: Partial<SubRow>): SubRow => ({
  userId: 'u1', plan: 'creator', status: 'active', createdAt: ago(100), periodEnd: ahead(20),
  cancelAtPeriodEnd: false, cancelRequestedAt: null, endedAt: null, reason: null, ...o,
});

describe('subscription-metrics', () => {
  it('pct and change handle zero bases', () => {
    expect(pct(1, 4)).toBe(25);
    expect(pct(1, 0)).toBeNull();
    expect(change(110, 100)).toBe(10);
    expect(change(5, 0)).toBeNull();
  });

  it('normalises yearly charges and uses the latest charge covering a moment', () => {
    const m = mrrByCustomer(
      [
        tx({ userId: 'a', paise: 120000, period: 'yearly', paidAt: ago(10) }),
        tx({ userId: 'b', paise: 1000, paidAt: ago(40) }), // covered 30 days → lapsed
        tx({ userId: 'c', paise: 1000, paidAt: ago(20) }),
        tx({ userId: 'c', paise: 2000, paidAt: ago(2) }),
        tx({ userId: 'd', status: 'refunded' }),
        tx({ userId: 'e', paidAt: ago(50), periodEnd: ahead(5) }), // explicit period end
      ],
      NOW,
    );
    expect(m.get('a')?.paise).toBe(10000);
    expect(m.has('b')).toBe(false);
    expect(m.get('c')?.paise).toBe(2000);
    expect(m.has('d')).toBe(false);
    expect(m.has('e')).toBe(true);
  });

  it('builds an MRR bridge that reconciles', () => {
    const txs = [
      tx({ userId: 'stay', paise: 1000, paidAt: ago(40), periodEnd: ahead(30) }),
      tx({ userId: 'up', paise: 1000, paidAt: ago(35) }),
      tx({ userId: 'up', paise: 3000, paidAt: ago(3) }),
      tx({ userId: 'down', paise: 3000, paidAt: ago(35) }),
      tx({ userId: 'down', paise: 1000, paidAt: ago(3) }),
      tx({ userId: 'gone', paise: 2000, paidAt: ago(45) }),
      tx({ userId: 'new', paise: 500, paidAt: ago(1) }),
    ];
    const b = mrrBridge(txs, NOW - 30 * DAY_MS, NOW);
    expect(b).toMatchObject({ starting: 7000, new: 500, expansion: 2000, contraction: 2000, churned: 2000 });
    expect(b.starting + b.new + b.expansion - b.contraction - b.churned).toBe(b.ending);
    const b2 = mrrBridge(txs, NOW - 20 * DAY_MS, NOW);
    expect(b2.starting + b2.new + b2.expansion - b2.contraction - b2.churned).toBe(b2.ending);
    expect(b2.churnedCustomers).toBe(1); // "gone" lapsed after 30 days
  });

  it('builds a month grid ending with the partial current month', () => {
    const g = monthGrid(3, NOW);
    expect(g.map((m) => m.key)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(g[2].partial).toBe(true);
    expect(g[2].end).toBe(NOW);
  });

  it('counts upgrades and downgrades between consecutive charges', () => {
    const moves = planMoves(
      [
        tx({ userId: 'a', plan: 'creator', paidAt: ago(40) }),
        tx({ userId: 'a', plan: 'pro', paidAt: ago(5) }),
        tx({ userId: 'b', plan: 'business', paidAt: ago(40) }),
        tx({ userId: 'b', plan: 'pro', paidAt: ago(4) }),
        tx({ userId: 'c', plan: 'creator', paidAt: ago(400) }),
        tx({ userId: 'c', plan: 'pro', paidAt: ago(300) }), // before the window
        tx({ userId: 'd', plan: 'pro', paidAt: ago(3), status: 'failed' }),
      ],
      NOW - 30 * DAY_MS,
    );
    expect(moves).toEqual({ pro: { upgrades: 1, downgrades: 1 } });
  });

  it('derives display status', () => {
    expect(subscriptionStatus(sub({ status: 'on_hold' }), NOW)).toBe('past_due');
    expect(subscriptionStatus(sub({}), NOW)).toBe('active');
    expect(subscriptionStatus(sub({ cancelAtPeriodEnd: true }), NOW)).toBe('cancelling');
    expect(subscriptionStatus(sub({ status: 'cancelled', periodEnd: ago(1) }), NOW)).toBe('cancelled');
    expect(subscriptionStatus(sub({ status: 'active', periodEnd: ago(1) }), NOW)).toBe('expired');
    expect(subscriptionStatus(sub({ status: 'expired', cancelRequestedAt: ago(9), periodEnd: ago(1) }), NOW)).toBe('cancelled');
  });

  describe('analytics', () => {
    const subs = [
      sub({ userId: 'a', plan: 'creator', periodEnd: ahead(3) }),
      sub({ userId: 'b', plan: 'pro', status: 'on_hold' }),
      sub({ userId: 'c', plan: 'pro', cancelAtPeriodEnd: true, periodEnd: ahead(2) }),
      sub({ userId: 'd', plan: 'creator', status: 'cancelled', periodEnd: ago(5), endedAt: ago(5), cancelRequestedAt: ago(20), reason: 'too_expensive' }),
      sub({ userId: 'e', plan: 'creator', status: 'expired', periodEnd: ago(6), endedAt: ago(6) }),
    ];
    const txs = [
      tx({ userId: 'a', paidAt: ago(27), paise: 59900 }),
      tx({ userId: 'a', paidAt: ago(57), paise: 59900 }),
      tx({ userId: 'b', plan: 'pro', paidAt: ago(45), paise: 99900 }),
      tx({ userId: 'b', plan: 'pro', paidAt: ago(2), status: 'failed', paise: 99900 }),
      tx({ userId: 'c', plan: 'pro', paidAt: ago(28), paise: 1198800, period: 'yearly', periodEnd: ahead(2) }),
      tx({ userId: 'd', paidAt: ago(35), paise: 59900 }),
      tx({ userId: 'e', paidAt: ago(36), paise: 59900 }),
    ];

    it('computes KPIs, bridge, health, plans, retention and alerts from the rows', () => {
      const r = analytics(subs, txs, 30, NOW);
      expect(r.kpis.mrr.value).toBe(599 + 999); // a monthly + c yearly ÷ 12
      expect(r.kpis.active.value).toBe(2);
      expect(r.kpis.arr.value).toBe((599 + 999) * 12);
      const b = r.bridge;
      expect(b.starting + b.new + b.expansion - b.contraction - b.churned).toBe(b.ending);
      expect(r.kpis.churn.value).not.toBeNull();
      expect(r.health.pastDue).toMatchObject({ count: 1, failedCharges: 1 });
      expect(r.health.pastDue.atRiskMrr).toBe(999);
      expect(r.health.cancelled.count).toBe(2);
      expect(r.health.upcomingRenewals.count).toBe(1);
      expect(r.plans.find((p) => p.plan === 'pro')).toMatchObject({ active: 1, yearly: 1, monthly: 0 });
      expect(r.retention.reasons).toEqual([{ reason: 'too_expensive', count: 1 }]);
      expect(r.retention).toMatchObject({ voluntary: 1, involuntary: 1 });
      expect(r.alerts.map((a) => a.id)).toEqual(expect.arrayContaining(['past_due', 'expiring', 'renewals']));
      expect(r.series).toHaveLength(24);
      expect(r.series[23].partial).toBe(true);
    });

    it('reports unavailable metrics as null and raises no alerts without data', () => {
      const r = analytics([], [], 30, NOW);
      expect(r.kpis.churn.value).toBeNull();
      expect(r.kpis.arpu.value).toBeNull();
      expect(r.kpis.mrr.changePct).toBeNull();
      expect(r.retention.revenueRetentionPct).toBeNull();
      expect(r.retention.customerRetentionPct).toBeNull();
      expect(r.alerts).toEqual([]);
    });

    it('flags churn increases and MRR declines', () => {
      const t = [
        tx({ userId: 'x', paidAt: ago(70), paise: 1000 }),
        tx({ userId: 'x', paidAt: ago(40), paise: 1000 }),
        tx({ userId: 'y', paidAt: ago(70), paise: 1000 }),
        tx({ userId: 'y', paidAt: ago(40), paise: 1000 }),
        tx({ userId: 'y', paidAt: ago(10), paise: 1000 }),
      ];
      const r = analytics([], t, 30, NOW);
      expect(r.alerts.map((a) => a.id)).toEqual(expect.arrayContaining(['churn_up', 'mrr_down']));
    });
  });

  describe('listSubscriptions', () => {
    const subs = [
      sub({ userId: 'a', plan: 'creator', createdAt: ago(10), periodEnd: ahead(3) }),
      sub({ userId: 'b', plan: 'pro', status: 'on_hold', createdAt: ago(20) }),
      sub({ userId: 'c', plan: 'pro', createdAt: ago(30), periodEnd: ahead(200) }),
    ];
    const txs = [
      tx({ userId: 'a', paise: 59900 }),
      tx({ userId: 'b', plan: 'pro', paise: 99900, paidAt: ago(40) }),
      tx({ userId: 'c', plan: 'pro', paise: 1198800, period: 'yearly' }),
      tx({ userId: 'c', status: 'refunded', paidAt: ago(1) }),
    ];
    const people = { a: { email: 'amy@x.com', full_name: 'Amy' }, b: { email: 'bob@x.com', full_name: null }, c: { email: null, full_name: 'Cy' } };
    const list = (q: object) => listSubscriptions(subs, txs, people, { page: 1, pageSize: 20, ...q }, NOW);

    it('maps rows and sorts newest first by default', () => {
      const r = list({});
      expect(r.total).toBe(3);
      expect(r.items.map((x) => x.userId)).toEqual(['a', 'b', 'c']);
      expect(r.items[1]).toMatchObject({ status: 'past_due', paymentStatus: 'failed', nextRenewal: null });
      expect(r.items[2]).toMatchObject({ cycle: 'yearly', amountRupees: 11988, paymentStatus: 'refunded' });
    });

    it('filters by search, plan, status, cycle, payment and renewal window', () => {
      expect(list({ q: 'AMY' }).items.map((x) => x.userId)).toEqual(['a']);
      expect(list({ q: 'cy' }).items.map((x) => x.userId)).toEqual(['c']);
      expect(list({ plan: 'pro' }).total).toBe(2);
      expect(list({ status: 'past_due' }).total).toBe(1);
      expect(list({ cycle: 'yearly' }).total).toBe(1);
      expect(list({ payment: 'paid' }).items.map((x) => x.userId)).toEqual(['a']);
      expect(list({ renewal: '7d' }).items.map((x) => x.userId)).toEqual(['a']);
    });

    it('sorts by amount and renewal, and pages', () => {
      expect(list({ sort: 'amount_desc' }).items.map((x) => x.userId)).toEqual(['c', 'b', 'a']);
      expect(list({ sort: 'amount_asc' }).items.map((x) => x.userId)).toEqual(['a', 'b', 'c']);
      expect(list({ sort: 'renewal_asc' }).items.map((x) => x.userId)).toEqual(['a', 'c', 'b']);
      expect(list({ sort: 'renewal_desc' }).items.map((x) => x.userId)).toEqual(['c', 'a', 'b']);
      expect(list({ sort: 'started_desc', page: 2, pageSize: 2 }).items.map((x) => x.userId)).toEqual(['c']);
    });
  });
});
