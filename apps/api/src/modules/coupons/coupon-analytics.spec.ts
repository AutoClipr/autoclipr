import { DAY_MS, couponOverview, displayStatus, type CouponLite, type RedemptionRow } from './coupon-analytics';

const NOW = Date.UTC(2026, 11, 15, 12);
const ago = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const ahead = (d: number) => new Date(NOW + d * DAY_MS).toISOString();
const c = (o: Partial<CouponLite>): CouponLite => ({ id: 'a', code: 'A', description: null, status: 'active', starts_at: null, expires_at: null, ...o });
const r = (o: Partial<RedemptionRow>): RedemptionRow => ({ couponId: 'a', userId: 'u', planId: 'creator', discountPaise: 1000, originalPaise: 5000, finalPaise: 4000, at: ago(1), ...o });

describe('coupon analytics', () => {
  it('derives scheduled and expired from dates', () => {
    expect(displayStatus(c({ starts_at: ahead(2) }), NOW)).toBe('scheduled');
    expect(displayStatus(c({ expires_at: ago(1) }), NOW)).toBe('expired');
    expect(displayStatus(c({}), NOW)).toBe('active');
    expect(displayStatus(c({ status: 'paused' }), NOW)).toBe('paused');
  });

  it('computes KPIs, series, ranking and plan mix for the window', () => {
    const coupons = [c({ id: 'a', code: 'A', description: 'Launch' }), c({ id: 'b', code: 'B' }), c({ id: 'x', status: 'draft' })];
    const rows = [
      r({ couponId: 'a', at: ago(0) }),
      r({ couponId: 'a', at: ago(3), planId: 'pro' }),
      r({ couponId: 'b', at: ago(5), planId: null, discountPaise: 500, finalPaise: 9000 }),
      r({ couponId: 'gone', at: ago(6) }),
      r({ couponId: 'a', at: ago(40) }), // previous window
      r({ couponId: 'a', at: ago(400) }), // outside both
    ];
    const o = couponOverview(coupons, rows, { current: 8, previous: 4 }, 30, NOW);
    expect(o.kpis.activeCoupons).toBe(2);
    expect(o.kpis.redemptions).toEqual({ value: 4, changePct: 300 });
    expect(o.kpis.discountRupees.value).toBe(35);
    expect(o.kpis.conversionPct).toEqual({ value: 50, changePts: 25 });
    expect(o.series).toHaveLength(30);
    expect(o.series.reduce((s, d) => s + d.redemptions, 0)).toBe(4);
    expect(o.ranking[0]).toMatchObject({ id: 'a', code: 'A', campaign: 'Launch', redemptions: 2 });
    expect(o.ranking.find((x) => x.id === 'gone')?.code).toBe('—');
    expect(o.plans[0]).toEqual({ plan: 'creator', count: 2 });
    expect(o.plans).toContainEqual({ plan: 'unknown', count: 1 });
    expect(o.perCoupon).toEqual({ a: 2, b: 1, gone: 1 });
  });

  it('returns nulls instead of zeros when there is nothing to compare', () => {
    const o = couponOverview([], [], { current: 0, previous: 0 }, 7, NOW);
    expect(o.kpis.redemptions.changePct).toBeNull();
    expect(o.kpis.conversionPct).toEqual({ value: null, changePts: null });
    expect(o.ranking).toEqual([]);
  });
});
