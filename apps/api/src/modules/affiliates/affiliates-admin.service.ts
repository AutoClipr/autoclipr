import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EmailService } from '@autoclipr/emails';
import { COMMISSION_TIERS, CommissionTier, rateForConversions } from './affiliate-program';
import { affiliateOverview, affiliateTotals, revenueOf } from './affiliate-analytics';
import { AffiliatesAdminRepository } from './affiliates-admin.repository';

export type Actor = { id: string | null; email: string | null };
export type PayoutAction = 'approve' | 'processing' | 'paid' | 'reject' | 'fail';

const DAY_MS = 24 * 3600 * 1000;
const CACHE_MS = 60_000;

/** Which statuses each payout action may start from, and where it leads. */
export const PAYOUT_TRANSITIONS: Record<PayoutAction, { from: string[]; to: string }> = {
  approve: { from: ['pending'], to: 'approved' },
  processing: { from: ['approved'], to: 'processing' },
  paid: { from: ['approved', 'processing'], to: 'paid' },
  reject: { from: ['pending', 'approved'], to: 'rejected' },
  fail: { from: ['processing'], to: 'failed' },
};

/** Check tiers form one ladder: starts at 0, no gaps or overlaps, open-ended last tier. */
export function validateTiers(tiers: CommissionTier[]): string | null {
  if (!tiers.length) return 'Add at least one tier.';
  if (tiers.length > 10) return 'Use 10 tiers or fewer.';
  const ids = new Set<string>();
  const list = [...tiers].sort((a, b) => a.min_conversions - b.min_conversions);
  if (list[0].min_conversions !== 0) return 'The first tier must start at 0 conversions.';
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (!/^[a-z0-9_-]{1,32}$/.test(t.id)) return `Tier id "${t.id}" may only use lowercase letters, numbers, - and _.`;
    if (ids.has(t.id)) return `Tier id "${t.id}" is used twice.`;
    ids.add(t.id);
    if (!t.name.trim()) return 'Every tier needs a name.';
    if (!Number.isInteger(t.rate) || t.rate < 1 || t.rate > 90) return `${t.name}: rate must be a whole number from 1 to 90.`;
    const last = i === list.length - 1;
    if (last && t.max_conversions != null) return `${t.name}: the last tier has no upper limit.`;
    if (!last) {
      if (t.max_conversions == null) return `${t.name}: only the last tier can be open-ended.`;
      if (t.max_conversions < t.min_conversions) return `${t.name}: the upper limit is below the lower one.`;
      if (list[i + 1].min_conversions !== t.max_conversions + 1) return `${list[i + 1].name} must start at ${t.max_conversions + 1} conversions.`;
    }
  }
  return null;
}

@Injectable()
export class AffiliatesAdminService {
  private readonly logger = new Logger(AffiliatesAdminService.name);
  private cache: { at: number; data: Awaited<ReturnType<AffiliatesAdminService['load']>> } | null = null;

  constructor(
    private readonly repo: AffiliatesAdminRepository,
    private readonly email: EmailService,
  ) {}

  private async tiersOrDefault(): Promise<{ tiers: CommissionTier[]; configurable: boolean }> {
    const tiers = await this.repo.tiers();
    return tiers ? { tiers, configurable: true } : { tiers: COMMISSION_TIERS.map((t) => ({ ...t })), configurable: false };
  }

  private async load() {
    const [affiliates, referrals, commissions, payouts, t] = await Promise.all([
      this.repo.affiliates(),
      this.repo.referrals(),
      this.repo.commissions(),
      this.repo.payouts(),
      this.tiersOrDefault(),
    ]);
    return { affiliates, referrals, commissions, payouts, tiers: t.tiers, configurable: t.configurable };
  }

  private async dataset(fresh = false) {
    if (!fresh && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.data;
    const data = await this.load();
    this.cache = { at: Date.now(), data };
    return data;
  }

  private invalidate() {
    this.cache = null;
  }

  /** Range from ?days= (7/30/90/365) or ?from=&to= (ISO dates, at most 2 years). */
  static range(q: { days?: string; from?: string; to?: string }, now = Date.now()) {
    if (q.from && q.to) {
      const from = new Date(q.from).getTime();
      const to = new Date(q.to).getTime() + DAY_MS - 1;
      if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new BadRequestException('Choose a valid date range.');
      if (to - from > 731 * DAY_MS) throw new BadRequestException('Choose a range of two years or less.');
      return { from, to: Math.min(to, now) };
    }
    const days = [7, 30, 90, 365].includes(Number(q.days)) ? Number(q.days) : 30;
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    return { from: today - (days - 1) * DAY_MS, to: now };
  }

  async overview(q: { days?: string; from?: string; to?: string; fresh?: string }) {
    const range = AffiliatesAdminService.range(q);
    const data = await this.dataset(q.fresh === '1');
    return {
      ...affiliateOverview(data, range, new Date()),
      tiersConfigurable: data.configurable,
      payouts: this.payoutRows(data),
      recentReferrals: await this.recentReferrals(data),
    };
  }

  /** The latest 200 referrals across all affiliates, with the referred user and what they paid. */
  private async recentReferrals(data: Awaited<ReturnType<AffiliatesAdminService['load']>>) {
    const latest = [...data.referrals].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 200);
    if (!latest.length) return [];
    const ids = new Set(latest.map((r) => r.id));
    const sums = new Map<string, { revenuePaise: number; commissionPaise: number }>();
    for (const c of data.commissions) {
      if (c.status === 'rejected' || !ids.has(c.referral_id)) continue;
      const s = sums.get(c.referral_id) ?? { revenuePaise: 0, commissionPaise: 0 };
      s.revenuePaise += revenueOf(c);
      s.commissionPaise += c.amount_paise;
      sums.set(c.referral_id, s);
    }
    const people = await this.repo.people(latest.map((r) => r.referred_user_id));
    const byId = new Map(data.affiliates.map((a) => [a.id, a]));
    return latest.map((r) => {
      const p = people.get(r.referred_user_id);
      const a = byId.get(r.affiliate_id);
      return {
        id: r.id,
        affiliate_id: r.affiliate_id,
        affiliate: a ? { name: a.full_name, email: a.email, ref_code: a.ref_code } : null,
        email: p?.email ?? null,
        plan: r.plan_id ?? null,
        signed_up_at: r.created_at,
        converted_at: r.converted_at,
        ...(sums.get(r.id) ?? { revenuePaise: 0, commissionPaise: 0 }),
      };
    });
  }

  private payoutRows(data: Awaited<ReturnType<AffiliatesAdminService['load']>>) {
    const byId = new Map(data.affiliates.map((a) => [a.id, a]));
    return data.payouts.map((p) => {
      const a = byId.get(p.affiliate_id);
      return {
        id: p.id,
        affiliate_id: p.affiliate_id,
        affiliate: a ? { name: a.full_name, email: a.email, ref_code: a.ref_code, avatar_url: a.avatar_url } : null,
        amount_paise: p.amount_paise,
        currency: 'INR',
        status: p.status,
        payment_method: p.payment_method,
        payment_details: p.payment_details,
        admin_note: p.admin_note ?? null,
        reference: p.reference ?? null,
        reviewed_at: p.reviewed_at ?? null,
        paid_at: p.paid_at,
        created_at: p.created_at,
      };
    });
  }

  async details(id: string) {
    const affiliate = await this.repo.affiliate(id);
    if (!affiliate) throw new NotFoundException('Affiliate not found.');
    const [referrals, commissions, payouts, t] = await Promise.all([
      this.repo.referrals(id),
      this.repo.commissions(id),
      this.repo.payouts(id),
      this.tiersOrDefault(),
    ]);
    const people = await this.repo.people(referrals.map((r) => r.referred_user_id));
    const byReferral = new Map<string, { revenuePaise: number; commissionPaise: number; payments: number }>();
    for (const c of commissions) {
      if (c.status === 'rejected') continue;
      const s = byReferral.get(c.referral_id) ?? { revenuePaise: 0, commissionPaise: 0, payments: 0 };
      s.revenuePaise += revenueOf(c);
      s.commissionPaise += c.amount_paise;
      s.payments++;
      byReferral.set(c.referral_id, s);
    }
    const activity = await this.repo.activity([id, ...payouts.map((p) => p.id)]);
    return {
      affiliate,
      stats: affiliateTotals(affiliate, referrals, commissions, payouts, t.tiers, new Date()),
      referrals: referrals.map((r) => {
        const p = people.get(r.referred_user_id);
        return {
          id: r.id,
          email: p?.email ?? null,
          name: p?.full_name ?? null,
          plan: r.plan_id ?? (p?.subscription_tier && p.subscription_tier !== 'free' ? p.subscription_tier : null),
          signed_up_at: r.created_at,
          converted_at: r.converted_at,
          status: r.status,
          ...(byReferral.get(r.id) ?? { revenuePaise: 0, commissionPaise: 0, payments: 0 }),
        };
      }),
      payouts: payouts.map((p) => ({ id: p.id, amount_paise: p.amount_paise, status: p.status, payment_method: p.payment_method, created_at: p.created_at, paid_at: p.paid_at })),
      tiers: t.tiers,
      activity,
    };
  }

  private async log(actor: Actor, targetId: string | null, action: string, previous?: unknown, next?: unknown) {
    try {
      await this.repo.audit({ actor_id: actor.id, actor_email: actor.email, target_id: targetId, action, previous, next });
    } catch (err) {
      this.logger.warn(`Could not record ${action}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async create(actor: Actor, dto: { email: string; channelUrl?: string; refCode?: string; rateOverride?: number | null }) {
    const profile = await this.repo.profileByEmail(dto.email.trim());
    if (!profile) throw new NotFoundException('No AutoClipr account uses this email. Ask them to sign up first.');
    if (await this.repo.hasAffiliate(profile.id)) throw new ConflictException('This user is already an affiliate.');

    let code = dto.refCode?.trim().toLowerCase();
    if (code) {
      if (!/^[a-z0-9_-]{3,32}$/.test(code)) throw new BadRequestException('Codes use 3–32 lowercase letters, numbers, - or _.');
      if (await this.repo.refCodeTaken(code)) throw new ConflictException('That affiliate code is taken.');
    } else {
      do code = profile.id.replace(/-/g, '').slice(0, 8) + Math.random().toString(36).slice(2, 6);
      while (await this.repo.refCodeTaken(code));
    }
    const { tiers } = await this.tiersOrDefault();
    const override = dto.rateOverride ?? null;
    const created = await this.repo.createAffiliate({
      user_id: profile.id,
      ref_code: code,
      email: profile.email,
      channel_url: dto.channelUrl?.trim() || null,
      commission_rate: override ?? rateForConversions(0, tiers),
      commission_rate_override: override,
    });
    await this.log(actor, created.id, 'affiliate.created', null, { email: profile.email, ref_code: code, rate_override: override });
    try {
      await this.email.sendAffiliateApproved(profile.email, code, dto.channelUrl ?? '');
    } catch (e) {
      this.logger.warn(`Affiliate welcome email failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.invalidate();
    return { id: created.id, ref_code: code };
  }

  async update(actor: Actor, id: string, dto: { email?: string; channelUrl?: string | null; rateOverride?: number | null }) {
    const before = await this.repo.affiliate(id);
    if (!before) throw new NotFoundException('Affiliate not found.');
    const patch: Record<string, unknown> = {};
    if (dto.email !== undefined) patch.email = dto.email.trim();
    if (dto.channelUrl !== undefined) patch.channel_url = dto.channelUrl?.trim() || null;
    if (dto.rateOverride !== undefined) {
      patch.commission_rate_override = dto.rateOverride;
      // The rate used for the next commission: the override, or the tier rate again.
      if (dto.rateOverride != null) patch.commission_rate = dto.rateOverride;
      else {
        const [{ tiers }, referrals] = await Promise.all([this.tiersOrDefault(), this.repo.referrals(id)]);
        patch.commission_rate = rateForConversions(referrals.filter((r) => r.converted_at || r.status === 'converted').length, tiers);
      }
    }
    if (!Object.keys(patch).length) throw new BadRequestException('Nothing to change.');
    await this.repo.updateAffiliate(id, patch);
    const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, (before as Record<string, unknown>)[k] ?? null]));
    await this.log(actor, id, 'affiliate.updated', previous, patch);
    this.invalidate();
    return { id };
  }

  async setStatus(actor: Actor, id: string, status: 'active' | 'suspended') {
    const before = await this.repo.affiliate(id);
    if (!before) throw new NotFoundException('Affiliate not found.');
    if (before.status === status) throw new BadRequestException(`This affiliate is already ${status}.`);
    const patch: Record<string, unknown> = { status };
    if (status === 'active' && !before.approved_at) patch.approved_at = new Date().toISOString();
    await this.repo.updateAffiliate(id, patch);
    const action = status === 'suspended' ? 'affiliate.suspended' : before.status === 'pending' ? 'affiliate.approved' : 'affiliate.reactivated';
    await this.log(actor, id, action, { status: before.status }, { status });
    this.invalidate();
    return { id, status };
  }

  async payoutAction(actor: Actor, id: string, action: PayoutAction, body: { note?: string; reference?: string }) {
    const rule = PAYOUT_TRANSITIONS[action];
    if (!rule) throw new BadRequestException('Unknown payout action.');
    const before = await this.repo.payout(id);
    if (!before) throw new NotFoundException('Payout not found.');
    if (!rule.from.includes(before.status)) {
      throw new ConflictException(`A ${before.status} payout can't be moved to ${rule.to}.`);
    }
    if (action === 'paid' && !body.reference?.trim()) {
      throw new BadRequestException('Enter the payment reference (UTR, PayPal transaction ID) before marking it paid.');
    }
    if ((action === 'reject' || action === 'fail') && !body.note?.trim()) {
      throw new BadRequestException('Add a reason.');
    }
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: rule.to, reviewed_at: now, reviewed_by: actor.id };
    if (body.note?.trim()) patch.admin_note = body.note.trim();
    if (action === 'paid') {
      patch.paid_at = now;
      patch.reference = body.reference!.trim();
    }
    const after = await this.repo.transitionPayout(id, rule.from, patch);
    if (!after) throw new ConflictException('This payout changed while you were looking at it. Refresh and try again.');
    if (action === 'paid') await this.repo.addPaid(before.affiliate_id, before.amount_paise);
    // Payout actions must leave a record; the audit write is not best-effort here.
    await this.repo.audit({
      actor_id: actor.id,
      actor_email: actor.email,
      target_id: id,
      action: `affiliate.payout.${rule.to}`,
      previous: { status: before.status },
      next: { status: rule.to, amount_paise: before.amount_paise, affiliate_id: before.affiliate_id, note: patch.admin_note ?? null, reference: patch.reference ?? null },
    });
    this.invalidate();
    return { id, status: rule.to };
  }

  async tiers() {
    const t = await this.tiersOrDefault();
    return { tiers: t.tiers, configurable: t.configurable };
  }

  async saveTiers(actor: Actor, tiers: CommissionTier[]) {
    const current = await this.repo.tiers();
    if (!current) throw new BadRequestException('Run migration 045_affiliate_admin.sql before editing tiers.');
    const clean = tiers.map((t) => ({ id: t.id.trim(), name: t.name.trim(), min_conversions: t.min_conversions, max_conversions: t.max_conversions ?? null, rate: t.rate }));
    const problem = validateTiers(clean);
    if (problem) throw new BadRequestException(problem);
    await this.repo.replaceTiers(clean);

    // Re-rate affiliates without an override so their next commission uses the new ladder.
    const [affiliates, referrals] = await Promise.all([this.repo.affiliates(), this.repo.referrals()]);
    const conversions = new Map<string, number>();
    for (const r of referrals) if (r.converted_at || r.status === 'converted') conversions.set(r.affiliate_id, (conversions.get(r.affiliate_id) ?? 0) + 1);
    let changed = 0;
    for (const a of affiliates) {
      if (a.commission_rate_override != null) continue;
      const rate = rateForConversions(conversions.get(a.id) ?? 0, clean);
      if (rate !== a.commission_rate) {
        await this.repo.updateAffiliate(a.id, { commission_rate: rate });
        changed++;
      }
    }
    await this.log(actor, null, 'affiliate.tiers.updated', current, clean);
    this.invalidate();
    return { tiers: clean, affiliatesUpdated: changed };
  }
}
