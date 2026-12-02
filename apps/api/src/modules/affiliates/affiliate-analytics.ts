/**
 * Admin affiliate analytics, computed from real rows only:
 * affiliates, referrals (sign-ups via a referral link) and
 * affiliate_commissions (one row per paid charge by a referred user).
 *
 * - A "successful referral" is a referral that converted (paid at least once).
 * - Revenue generated is the charge each commission was taken from:
 *   amount_paise × 100 ÷ commission_rate.
 * - Link clicks are not stored per day, so conversion is measured from
 *   sign-up to first payment, not from visit to payment.
 */

import { CommissionTier, affiliateBalances, tierFor } from './affiliate-program';

export const DAY_MS = 24 * 3600 * 1000;

export type AffiliateRow = {
  id: string;
  user_id: string | null;
  ref_code: string;
  status: string;
  commission_rate: number;
  commission_rate_override: number | null;
  email: string | null;
  channel_url: string | null;
  applied_at: string;
  approved_at: string | null;
  full_name: string | null;
  avatar_url: string | null;
};
export type ReferralRow = { id: string; affiliate_id: string; referred_user_id: string; status: string; plan_id: string | null; created_at: string; converted_at: string | null };
export type CommissionRow = { id: string; affiliate_id: string; referral_id: string; amount_paise: number; commission_rate: number; plan_id: string | null; status: string; created_at: string };
export type PayoutRow = { id: string; affiliate_id: string; amount_paise: number; status: string; created_at: string };

export const AFFILIATE_DEFINITIONS: Record<string, string> = {
  totalAffiliates: 'Affiliate accounts that existed at the end of the selected period.',
  activeAffiliates: 'Affiliates whose account status is active right now.',
  referrals: 'Referred users who made their first payment in the selected period.',
  conversion: 'Of the users who signed up through a referral link in the period, the share who have paid. Link visits are not stored per day, so this starts at sign-up.',
  liability: 'Commission earned (including commission still in the 30-day hold) that has not been paid out yet.',
  revenue: 'What referred customers paid, before commission.',
  commission: 'Commission earned on those payments (rejected commissions excluded).',
};

/** Revenue behind one commission row. */
export const revenueOf = (c: Pick<CommissionRow, 'amount_paise' | 'commission_rate'>) =>
  c.commission_rate > 0 ? Math.round((c.amount_paise * 100) / c.commission_rate) : 0;

const pctChange = (cur: number, prev: number) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);
const ratio = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
const within = (iso: string | null, from: number, to: number) => {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return t >= from && t <= to;
};

/** Lifetime figures for each affiliate, for the table and the profile drawer. */
export function affiliateTotals(
  a: AffiliateRow,
  referrals: ReferralRow[],
  commissions: CommissionRow[],
  payouts: PayoutRow[],
  tiers: CommissionTier[],
  now: Date,
) {
  const refs = referrals.filter((r) => r.affiliate_id === a.id);
  const coms = commissions.filter((c) => c.affiliate_id === a.id && c.status !== 'rejected');
  const pays = payouts.filter((p) => p.affiliate_id === a.id);
  const conversions = refs.filter((r) => r.status === 'converted' || r.converted_at).length;
  const balances = affiliateBalances(coms, pays, now);
  const earned = coms.reduce((s, c) => s + c.amount_paise, 0);
  const tier = tierFor(conversions, tiers);
  const sorted = [...tiers].sort((x, y) => x.min_conversions - y.min_conversions);
  const next = tier ? sorted.find((t) => t.min_conversions > tier.min_conversions) ?? null : null;
  return {
    referrals: refs.length,
    conversions,
    conversionPct: ratio(conversions, refs.length),
    revenuePaise: coms.reduce((s, c) => s + revenueOf(c), 0),
    commissionPaise: earned,
    paidOutPaise: balances.paid_out_paise,
    requestedPaise: balances.requested_paise,
    availablePaise: balances.available_paise,
    holdPaise: balances.pending_paise,
    /** Earned but not paid out yet. */
    unpaidPaise: Math.max(0, earned - balances.paid_out_paise),
    tierId: tier?.id ?? null,
    nextTier: next ? { id: next.id, name: next.name, needed: Math.max(0, next.min_conversions - conversions) } : null,
    effectiveRate: a.commission_rate_override ?? a.commission_rate,
  };
}

export function affiliateOverview(
  input: { affiliates: AffiliateRow[]; referrals: ReferralRow[]; commissions: CommissionRow[]; payouts: PayoutRow[]; tiers: CommissionTier[] },
  range: { from: number; to: number },
  now: Date,
) {
  const { affiliates, referrals, commissions, payouts, tiers } = input;
  const span = range.to - range.from;
  const prev = { from: range.from - span - 1, to: range.from - 1 };
  const live = commissions.filter((c) => c.status !== 'rejected');

  const existedBy = (t: number) => affiliates.filter((a) => new Date(a.applied_at).getTime() <= t).length;
  const successful = (r: { from: number; to: number }) => referrals.filter((x) => within(x.converted_at, r.from, r.to)).length;
  const conv = (r: { from: number; to: number }) => {
    const signed = referrals.filter((x) => within(x.created_at, r.from, r.to));
    return { pct: ratio(signed.filter((x) => x.converted_at).length, signed.length), signups: signed.length };
  };
  const hasPrevData = affiliates.some((a) => new Date(a.applied_at).getTime() <= prev.to);

  const rows = affiliates.map((a) => ({ ...a, ...affiliateTotals(a, referrals, commissions, payouts, tiers, now) }));
  const liability = rows.reduce((s, r) => s + r.unpaidPaise, 0);
  const totalNow = existedBy(range.to);
  const active = affiliates.filter((a) => a.status === 'active').length;
  const curConv = conv(range);
  const prevConv = conv(prev);
  const curSucc = successful(range);
  const prevSucc = successful(prev);

  // Daily series for the last 365 days; the client slices 7D/30D/90D/12M.
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const start = today - 364 * DAY_MS;
  const series = Array.from({ length: 365 }, (_, i) => ({
    date: new Date(start + i * DAY_MS).toISOString().slice(0, 10),
    referrals: 0, signups: 0, signupsConverted: 0, revenuePaise: 0, commissionPaise: 0,
  }));
  const idx = (iso: string | null) => (iso ? Math.floor((new Date(iso).getTime() - start) / DAY_MS) : -1);
  for (const r of referrals) {
    const s = series[idx(r.created_at)];
    if (s) { s.signups++; if (r.converted_at) s.signupsConverted++; }
    const c = series[idx(r.converted_at)];
    if (c) c.referrals++;
  }
  for (const c of live) {
    const s = series[idx(c.created_at)];
    if (s) { s.revenuePaise += revenueOf(c); s.commissionPaise += c.amount_paise; }
  }

  const tierCounts = new Map<string, number>();
  for (const r of rows) if (r.tierId) tierCounts.set(r.tierId, (tierCounts.get(r.tierId) ?? 0) + 1);

  return {
    generatedAt: now.toISOString(),
    range: { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() },
    definitions: AFFILIATE_DEFINITIONS,
    kpis: {
      totalAffiliates: { value: totalNow, changePct: hasPrevData ? pctChange(totalNow, existedBy(prev.to)) : null },
      activeAffiliates: { value: active, sharePct: ratio(active, affiliates.length) },
      referrals: { value: curSucc, changePct: pctChange(curSucc, prevSucc) },
      conversion: { value: curConv.pct, signups: curConv.signups, changePts: curConv.pct != null && prevConv.pct != null ? Math.round((curConv.pct - prevConv.pct) * 10) / 10 : null },
      liabilityPaise: liability,
      pendingPayouts: payouts.filter((p) => ['pending', 'approved', 'processing'].includes(p.status)).length,
    },
    totals: {
      revenuePaise: live.reduce((s, c) => s + revenueOf(c), 0),
      commissionPaise: live.reduce((s, c) => s + c.amount_paise, 0),
    },
    series,
    tiers: [...tiers].sort((a, b) => a.min_conversions - b.min_conversions).map((t) => ({ ...t, affiliates: tierCounts.get(t.id) ?? 0 })),
    affiliates: rows,
  };
}
