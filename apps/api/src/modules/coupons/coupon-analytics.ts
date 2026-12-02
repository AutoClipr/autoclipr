/**
 * Coupon analytics from real redemption rows. A redemption is recorded only
 * after its payment is confirmed, so every row here is a paid, discounted
 * checkout.
 */

export const DAY_MS = 24 * 3600 * 1000;

export type RedemptionRow = {
  couponId: string;
  userId: string | null;
  planId: string | null;
  discountPaise: number;
  originalPaise: number;
  finalPaise: number;
  at: string;
};

export type CouponLite = { id: string; code: string; description: string | null; status: string; starts_at: string | null; expires_at: string | null };

export const COUPON_DEFINITIONS: Record<string, string> = {
  activeCoupons: 'Coupons that can be redeemed right now: active, started, not expired and not used up.',
  redemptions: 'Coupon uses recorded after a confirmed payment, in the selected period.',
  discountGiven: 'Sum of the discount on each redemption in the selected period.',
  conversion: 'Paid checkouts in the period that used a coupon ÷ all paid checkouts in the period.',
  revenue: 'What customers paid after the discount (final amount), summed over redemptions.',
};

const pctChange = (cur: number, prev: number) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

/** Status shown in the admin: a started-in-future active coupon is "scheduled". */
export function displayStatus(c: Pick<CouponLite, 'status' | 'starts_at' | 'expires_at'>, now: number): string {
  if (c.status === 'active') {
    if (c.expires_at && new Date(c.expires_at).getTime() <= now) return 'expired';
    if (c.starts_at && new Date(c.starts_at).getTime() > now) return 'scheduled';
  }
  return c.status;
}

export function couponOverview(
  coupons: CouponLite[],
  rows: RedemptionRow[],
  paidCheckouts: { current: number; previous: number },
  rangeDays: number,
  now: number,
) {
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const from = todayStart - (rangeDays - 1) * DAY_MS;
  const prevFrom = from - rangeDays * DAY_MS;
  const t = (r: RedemptionRow) => new Date(r.at).getTime();
  const cur = rows.filter((r) => t(r) >= from && t(r) <= now);
  const prev = rows.filter((r) => t(r) >= prevFrom && t(r) < from);
  const discount = (list: RedemptionRow[]) => list.reduce((s, r) => s + r.discountPaise, 0);

  const series = Array.from({ length: rangeDays }, (_, i) => ({ date: new Date(from + i * DAY_MS).toISOString().slice(0, 10), redemptions: 0, discountPaise: 0 }));
  for (const r of cur) {
    const i = Math.floor((t(r) - from) / DAY_MS);
    if (series[i]) {
      series[i].redemptions++;
      series[i].discountPaise += r.discountPaise;
    }
  }

  const byCoupon = new Map<string, { redemptions: number; discountPaise: number; revenuePaise: number }>();
  for (const r of cur) {
    const s = byCoupon.get(r.couponId) ?? { redemptions: 0, discountPaise: 0, revenuePaise: 0 };
    s.redemptions++;
    s.discountPaise += r.discountPaise;
    s.revenuePaise += r.finalPaise;
    byCoupon.set(r.couponId, s);
  }
  const lookup = new Map(coupons.map((c) => [c.id, c]));
  const ranking = [...byCoupon.entries()]
    .map(([id, s]) => ({ id, code: lookup.get(id)?.code ?? '—', campaign: lookup.get(id)?.description ?? null, ...s }))
    .sort((a, b) => b.redemptions - a.redemptions || b.revenuePaise - a.revenuePaise)
    .slice(0, 5);

  const plans: Record<string, number> = {};
  for (const r of cur) plans[r.planId ?? 'unknown'] = (plans[r.planId ?? 'unknown'] ?? 0) + 1;

  const conv = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
  const convCur = conv(cur.length, paidCheckouts.current);
  const convPrev = conv(prev.length, paidCheckouts.previous);

  return {
    rangeDays,
    generatedAt: new Date(now).toISOString(),
    definitions: COUPON_DEFINITIONS,
    kpis: {
      activeCoupons: coupons.filter((c) => displayStatus(c, now) === 'active').length,
      redemptions: { value: cur.length, changePct: pctChange(cur.length, prev.length) },
      discountRupees: { value: Math.round(discount(cur) / 100), changePct: pctChange(discount(cur), discount(prev)) },
      conversionPct: { value: convCur, changePts: convCur != null && convPrev != null ? Math.round((convCur - convPrev) * 10) / 10 : null },
    },
    series: series.map((s) => ({ date: s.date, redemptions: s.redemptions, discountRupees: Math.round(s.discountPaise / 100) })),
    ranking: ranking.map((r) => ({ ...r, discountRupees: Math.round(r.discountPaise / 100), revenueRupees: Math.round(r.revenuePaise / 100) })),
    plans: Object.entries(plans).map(([plan, count]) => ({ plan, count })).sort((a, b) => b.count - a.count),
    /** Per-coupon redemption counts in the period, for the list's sort. */
    perCoupon: Object.fromEntries([...byCoupon.entries()].map(([id, s]) => [id, s.redemptions])),
  };
}
