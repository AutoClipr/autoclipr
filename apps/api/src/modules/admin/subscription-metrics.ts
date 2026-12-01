/**
 * Subscription analytics, computed from real rows only.
 *
 * MRR comes from paid charges: a paid billing transaction covers the time from
 * its payment date to its period end (or one month / one year later when the
 * period end wasn't recorded). At any moment, a customer's MRR is the charge
 * covering that moment, monthly as is and yearly ÷ 12. Because every figure
 * below uses that one rule, the MRR bridge reconciles exactly:
 *   starting + new + expansion − contraction − churned = ending.
 */

export const DAY_MS = 24 * 3600 * 1000;

export type SubTx = {
  userId: string;
  plan: string;
  paise: number;
  period: 'monthly' | 'yearly';
  status: string;
  paidAt: string;
  periodEnd: string | null;
  invoice: string | null;
};

export type SubRow = {
  userId: string;
  plan: string;
  status: string;
  createdAt: string;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelRequestedAt: string | null;
  endedAt: string | null;
  reason: string | null;
};

export const SUBSCRIPTION_DEFINITIONS: Record<string, string> = {
  mrr: 'Sum of each customer\'s paid charge that covers today: monthly charges as is, yearly ÷ 12.',
  arr: 'MRR × 12.',
  activeSubscriptions: 'Customers with a paid charge covering today.',
  newSubscriptions: 'Customers whose first paid charge falls in the selected period.',
  churn: 'Customers paying at the start of the period who are no longer paying at the end ÷ customers paying at the start.',
  arpu: 'MRR ÷ customers paying today.',
  revenueRetention: '(Starting MRR + expansion − contraction − churned MRR) ÷ starting MRR, for customers paying at the start.',
  customerRetention: '100% − customer churn.',
  pastDue: 'Subscriptions the payment provider put on hold after a failed renewal.',
  upcomingRenewals: 'Active subscriptions that renew in the next 7 days and are not set to cancel.',
  totalRevenue: 'Cash collected: paid charges in the month.',
};

const PLAN_RANK: Record<string, number> = { starter: 0, creator: 1, pro: 2, business: 3 };
export const PLAN_ORDER = ['starter', 'creator', 'pro', 'business'];

/** Monthly value of one charge, in paise. */
export const monthlyPaise = (t: Pick<SubTx, 'paise' | 'period'>) => (t.period === 'yearly' ? t.paise / 12 : t.paise);

function coverageEnd(t: SubTx): number {
  const start = new Date(t.paidAt).getTime();
  const end = t.periodEnd ? new Date(t.periodEnd).getTime() : NaN;
  if (Number.isFinite(end) && end > start) return end;
  return start + (t.period === 'yearly' ? 365 : 30) * DAY_MS;
}

/** Each customer's charge covering `at` (latest payment wins), as monthly paise. */
export function mrrByCustomer(txs: SubTx[], at: number): Map<string, { paise: number; plan: string; period: SubTx['period'] }> {
  const out = new Map<string, { paise: number; plan: string; period: SubTx['period']; paidAt: number }>();
  for (const t of txs) {
    if (t.status !== 'paid') continue;
    const start = new Date(t.paidAt).getTime();
    if (!(start <= at && at < coverageEnd(t))) continue;
    const cur = out.get(t.userId);
    if (!cur || start > cur.paidAt) out.set(t.userId, { paise: monthlyPaise(t), plan: t.plan, period: t.period, paidAt: start });
  }
  return out;
}

const sum = (m: Map<string, { paise: number }>) => [...m.values()].reduce((s, v) => s + v.paise, 0);

/** MRR movement between two moments, per customer. Reconciles by construction. */
export function mrrBridge(txs: SubTx[], from: number, to: number) {
  const a = mrrByCustomer(txs, from);
  const b = mrrByCustomer(txs, to);
  let fresh = 0, expansion = 0, contraction = 0, churned = 0;
  let churnedCustomers = 0;
  for (const [id, v] of b) {
    const before = a.get(id)?.paise ?? 0;
    if (!before) fresh += v.paise;
    else if (v.paise > before) expansion += v.paise - before;
    else if (v.paise < before) contraction += before - v.paise;
  }
  for (const [id, v] of a) {
    if (!b.has(id)) {
      churned += v.paise;
      churnedCustomers++;
    }
  }
  return {
    starting: sum(a),
    new: fresh,
    expansion,
    contraction,
    churned,
    ending: sum(b),
    startCustomers: a.size,
    endCustomers: b.size,
    churnedCustomers,
  };
}

export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
export const change = (cur: number, prev: number) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

const monthStart = (y: number, m: number) => Date.UTC(y, m, 1);

/** Last `n` calendar months (UTC), oldest first; the current month is partial. */
export function monthGrid(n: number, now: number) {
  const d = new Date(now);
  return Array.from({ length: n }, (_, i) => {
    const offset = n - 1 - i;
    const start = monthStart(d.getUTCFullYear(), d.getUTCMonth() - offset);
    const next = monthStart(d.getUTCFullYear(), d.getUTCMonth() - offset + 1);
    return { key: new Date(start).toISOString().slice(0, 7), start, end: Math.min(next, now), partial: offset === 0 };
  });
}

/** Monthly MRR / revenue / net new MRR / churn for 24 months (12 shown + 12 for comparison). */
export function monthlySeries(txs: SubTx[], now: number) {
  const months = monthGrid(24, now);
  return months.map((m) => {
    const bridge = mrrBridge(txs, m.start, m.end - 1);
    const revenue = txs.filter((t) => t.status === 'paid' && new Date(t.paidAt).getTime() >= m.start && new Date(t.paidAt).getTime() < m.end).reduce((s, t) => s + t.paise, 0);
    return {
      month: m.key,
      partial: m.partial,
      mrr: bridge.ending,
      revenue,
      netNewMrr: bridge.ending - bridge.starting,
      churnPct: pct(bridge.churnedCustomers, bridge.startCustomers),
    };
  });
}

/** Upgrades / downgrades: consecutive paid charges of one customer on a different plan. */
export function planMoves(txs: SubTx[], since: number) {
  const byUser = new Map<string, SubTx[]>();
  for (const t of txs.filter((x) => x.status === 'paid')) byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t]);
  const out: Record<string, { upgrades: number; downgrades: number }> = {};
  for (const list of byUser.values()) {
    list.sort((a, b) => a.paidAt.localeCompare(b.paidAt));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      if (new Date(cur.paidAt).getTime() < since || prev.plan === cur.plan) continue;
      const up = (PLAN_RANK[cur.plan] ?? 0) > (PLAN_RANK[prev.plan] ?? 0);
      const slot = (out[cur.plan] ??= { upgrades: 0, downgrades: 0 });
      if (up) slot.upgrades++;
      else slot.downgrades++;
    }
  }
  return out;
}

/** Display status of one subscription row. */
export function subscriptionStatus(s: SubRow, now: number): 'active' | 'past_due' | 'cancelling' | 'cancelled' | 'expired' {
  if (s.status === 'on_hold') return 'past_due';
  const ended = s.periodEnd && new Date(s.periodEnd).getTime() <= now;
  if (s.status === 'active' && !ended) return s.cancelAtPeriodEnd ? 'cancelling' : 'active';
  if (s.status === 'cancelled' || s.cancelRequestedAt) return 'cancelled';
  return 'expired';
}

export function analytics(subs: SubRow[], txs: SubTx[], rangeDays: number, now: number) {
  const from = now - rangeDays * DAY_MS;
  const prevFrom = from - rangeDays * DAY_MS;
  const cur = mrrBridge(txs, from, now);
  const prev = mrrBridge(txs, prevFrom, from);
  const today = mrrByCustomer(txs, now);
  const mrr = cur.ending;

  // First paid charge per customer → new subscriptions in each window.
  const first = new Map<string, number>();
  for (const t of txs) {
    if (t.status !== 'paid') continue;
    const at = new Date(t.paidAt).getTime();
    if (!first.has(t.userId) || at < first.get(t.userId)!) first.set(t.userId, at);
  }
  const firstIn = (a: number, b: number) => [...first.values()].filter((t) => t >= a && t < b).length;
  const newCur = firstIn(from, now + 1);
  const newPrev = firstIn(prevFrom, from);

  const churn = pct(cur.churnedCustomers, cur.startCustomers);
  const churnPrev = pct(prev.churnedCustomers, prev.startCustomers);
  const arpu = today.size ? mrr / today.size : 0;
  const arpuPrev = prev.endCustomers ? prev.ending / prev.endCustomers : 0;

  const series = monthlySeries(txs, now);

  // Health.
  const status = subs.map((s) => ({ s, st: subscriptionStatus(s, now) }));
  const lastCharge = new Map<string, SubTx>();
  for (const t of [...txs].filter((x) => x.status === 'paid').sort((a, b) => a.paidAt.localeCompare(b.paidAt))) lastCharge.set(t.userId, t);
  const atRisk = status.filter((x) => x.st === 'past_due');
  const in7 = now + 7 * DAY_MS;
  const renewals = status.filter((x) => x.st === 'active' && x.s.periodEnd && new Date(x.s.periodEnd).getTime() <= in7);
  const cancelledInRange = status.filter((x) => x.s.endedAt && new Date(x.s.endedAt).getTime() >= from && new Date(x.s.endedAt).getTime() <= now);
  const expiringSoon = status.filter((x) => x.st === 'cancelling' && x.s.periodEnd && new Date(x.s.periodEnd).getTime() <= in7);
  const failedTx = txs.filter((t) => t.status === 'failed' && new Date(t.paidAt).getTime() >= from);

  // Plans.
  const moves = planMoves(txs, from);
  const plans = PLAN_ORDER.filter((p) => p !== 'starter').map((plan) => {
    const customers = [...today.values()].filter((v) => v.plan === plan);
    const planMrr = customers.reduce((s, v) => s + v.paise, 0);
    return {
      plan,
      active: customers.length,
      mrrPaise: Math.round(planMrr),
      contributionPct: pct(planMrr, mrr),
      monthly: customers.filter((v) => v.period === 'monthly').length,
      yearly: customers.filter((v) => v.period === 'yearly').length,
      upgrades: moves[plan]?.upgrades ?? 0,
      downgrades: moves[plan]?.downgrades ?? 0,
    };
  });

  // Retention.
  const startByPlan = mrrByCustomer(txs, from);
  const planChurn = PLAN_ORDER.filter((p) => p !== 'starter').map((plan) => {
    const ids = [...startByPlan].filter(([, v]) => v.plan === plan).map(([id]) => id);
    const lost = ids.filter((id) => !today.has(id)).length;
    return { plan, startCustomers: ids.length, churned: lost, churnPct: pct(lost, ids.length) };
  });
  const ended = cancelledInRange.map((x) => x.s);
  const reasons: Record<string, number> = {};
  for (const s of ended) if (s.reason) reasons[s.reason] = (reasons[s.reason] ?? 0) + 1;
  const nrr = cur.starting ? pct(cur.starting + cur.expansion - cur.contraction - cur.churned, cur.starting) : null;

  // Alerts: only those with matching records.
  const alerts: Array<{ id: string; severity: 'high' | 'medium' | 'low'; title: string; count: number; detail: string; filter?: Record<string, string> }> = [];
  if (atRisk.length) {
    const risk = atRisk.reduce((s, x) => s + (lastCharge.get(x.s.userId) ? monthlyPaise(lastCharge.get(x.s.userId)!) : 0), 0);
    alerts.push({ id: 'past_due', severity: 'high', title: 'Failed payments need recovery', count: atRisk.length, detail: `₹${Math.round(risk / 100).toLocaleString('en-IN')} MRR at risk`, filter: { status: 'past_due' } });
  }
  if (expiringSoon.length) alerts.push({ id: 'expiring', severity: 'medium', title: 'Subscriptions ending within 7 days', count: expiringSoon.length, detail: 'Set to cancel at period end', filter: { status: 'cancelling' } });
  if (churn != null && churnPrev != null && churn > churnPrev && cur.churnedCustomers > 0) {
    alerts.push({ id: 'churn_up', severity: 'medium', title: 'Churn increased', count: cur.churnedCustomers, detail: `${churn}% vs ${churnPrev}% the period before` });
  }
  if (prev.ending > 0 && mrr < prev.ending) {
    alerts.push({ id: 'mrr_down', severity: 'medium', title: 'MRR declined', count: 1, detail: `₹${Math.round((prev.ending - mrr) / 100).toLocaleString('en-IN')} lower than the period before` });
  }
  if (renewals.length) alerts.push({ id: 'renewals', severity: 'low', title: 'Renewals in the next 7 days', count: renewals.length, detail: 'Charges expected soon', filter: { renewal: '7d' } });

  const rupees = (p: number) => Math.round(p / 100);
  return {
    rangeDays,
    generatedAt: new Date(now).toISOString(),
    definitions: SUBSCRIPTION_DEFINITIONS,
    kpis: {
      mrr: { value: rupees(mrr), changePct: change(mrr, prev.ending), spark: series.slice(-12).map((m) => rupees(m.mrr)) },
      active: { value: today.size, newInPeriod: newCur, changePct: change(today.size, prev.endCustomers), newChangePct: change(newCur, newPrev) },
      arr: { value: rupees(mrr * 12), monthlyGrowthPct: (() => { const a = series[series.length - 2]?.mrr ?? 0; return change(mrr, a); })() },
      churn: { value: churn, previous: churnPrev, changePts: churn != null && churnPrev != null ? Math.round((churn - churnPrev) * 10) / 10 : null },
      arpu: { value: today.size ? rupees(arpu) : null, changePct: change(arpu, arpuPrev), spark: series.slice(-12).map((m) => rupees(m.mrr)) },
    },
    bridge: {
      starting: rupees(cur.starting),
      new: rupees(cur.new),
      expansion: rupees(cur.expansion),
      contraction: rupees(cur.contraction),
      churned: rupees(cur.churned),
      ending: rupees(cur.ending),
    },
    series: series.map((m) => ({ ...m, mrr: rupees(m.mrr), arr: rupees(m.mrr * 12), revenue: rupees(m.revenue), netNewMrr: rupees(m.netNewMrr) })),
    health: {
      active: { count: status.filter((x) => x.st === 'active' || x.st === 'cancelling').length, mrr: rupees(mrr) },
      pastDue: {
        count: atRisk.length,
        atRiskMrr: rupees(atRisk.reduce((s, x) => s + (lastCharge.get(x.s.userId) ? monthlyPaise(lastCharge.get(x.s.userId)!) : 0), 0)),
        failedCharges: failedTx.length,
      },
      cancelled: { count: cancelledInRange.length },
      upcomingRenewals: {
        count: renewals.length,
        amount: rupees(renewals.reduce((s, x) => s + (lastCharge.get(x.s.userId)?.paise ?? 0), 0)),
      },
    },
    plans,
    retention: {
      customerRetentionPct: churn == null ? null : Math.round((100 - churn) * 10) / 10,
      revenueRetentionPct: nrr,
      churnTrend: series.slice(-12).map((m) => ({ month: m.month, partial: m.partial, churnPct: m.churnPct })),
      planChurn,
      reasons: Object.entries(reasons).map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      voluntary: ended.filter((s) => !!s.cancelRequestedAt || s.status === 'cancelled').length,
      involuntary: ended.filter((s) => !s.cancelRequestedAt && s.status !== 'cancelled').length,
    },
    alerts,
  };
}

export type SubscriptionListQuery = {
  page: number;
  pageSize: number;
  q?: string;
  plan?: string;
  status?: string;
  cycle?: string;
  payment?: string;
  renewal?: string;
  sort?: 'amount_desc' | 'amount_asc' | 'renewal_asc' | 'renewal_desc' | 'started_desc';
};

export type SubscriptionListRow = {
  userId: string;
  name: string | null;
  email: string | null;
  plan: string;
  cycle: 'monthly' | 'yearly' | null;
  status: ReturnType<typeof subscriptionStatus>;
  amountRupees: number | null;
  startedAt: string;
  nextRenewal: string | null;
  paymentStatus: 'paid' | 'failed' | 'refunded' | 'none';
};

/** Filter, sort and page the subscription table (in memory; the paid-subscription set is small). */
export function listSubscriptions(
  subs: SubRow[],
  txs: SubTx[],
  people: Record<string, { email: string | null; full_name: string | null }>,
  q: SubscriptionListQuery,
  now: number,
) {
  const latest = new Map<string, SubTx>();
  const latestPaid = new Map<string, SubTx>();
  for (const t of [...txs].sort((a, b) => a.paidAt.localeCompare(b.paidAt))) {
    latest.set(t.userId, t);
    if (t.status === 'paid') latestPaid.set(t.userId, t);
  }
  let rows: SubscriptionListRow[] = subs.map((s) => {
    const st = subscriptionStatus(s, now);
    const paid = latestPaid.get(s.userId);
    const last = latest.get(s.userId);
    const payment = !last ? 'none' : last.status === 'paid' ? 'paid' : last.status === 'refunded' ? 'refunded' : last.status === 'failed' ? 'failed' : 'none';
    return {
      userId: s.userId,
      name: people[s.userId]?.full_name ?? null,
      email: people[s.userId]?.email ?? null,
      plan: s.plan,
      cycle: paid?.period ?? null,
      status: st,
      amountRupees: paid ? Math.round(paid.paise / 100) : null,
      startedAt: s.createdAt,
      nextRenewal: st === 'active' ? s.periodEnd : null,
      paymentStatus: st === 'past_due' ? 'failed' : payment,
    };
  });
  const needle = q.q?.trim().toLowerCase();
  if (needle) rows = rows.filter((r) => (r.email ?? '').toLowerCase().includes(needle) || (r.name ?? '').toLowerCase().includes(needle));
  if (q.plan) rows = rows.filter((r) => r.plan === q.plan);
  if (q.status) rows = rows.filter((r) => r.status === q.status);
  if (q.cycle) rows = rows.filter((r) => r.cycle === q.cycle);
  if (q.payment) rows = rows.filter((r) => r.paymentStatus === q.payment);
  if (q.renewal === '7d') rows = rows.filter((r) => r.nextRenewal && new Date(r.nextRenewal).getTime() <= now + 7 * DAY_MS);
  const val = (r: SubscriptionListRow, k: 'amount' | 'renewal') => (k === 'amount' ? r.amountRupees ?? -1 : r.nextRenewal ? new Date(r.nextRenewal).getTime() : Infinity);
  const sorts: Record<string, (a: SubscriptionListRow, b: SubscriptionListRow) => number> = {
    amount_desc: (a, b) => val(b, 'amount') - val(a, 'amount'),
    amount_asc: (a, b) => val(a, 'amount') - val(b, 'amount'),
    renewal_asc: (a, b) => val(a, 'renewal') - val(b, 'renewal'),
    renewal_desc: (a, b) => (val(b, 'renewal') === Infinity ? -1 : val(a, 'renewal') === Infinity ? 1 : val(b, 'renewal') - val(a, 'renewal')),
    started_desc: (a, b) => b.startedAt.localeCompare(a.startedAt),
  };
  rows.sort(sorts[q.sort ?? 'started_desc'] ?? sorts.started_desc);
  const total = rows.length;
  const start = (q.page - 1) * q.pageSize;
  return { items: rows.slice(start, start + q.pageSize), total, page: q.page, pageSize: q.pageSize };
}
