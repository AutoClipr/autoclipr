import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  COMMISSION_HOLD_DAYS,
  MIN_PAYOUT_PAISE,
  PAYOUT_METHODS,
  affiliateBalances,
} from './affiliate-program';
import { EmailService } from '@autoclipr/emails';
import { UsersRepository } from '../users/users.repository';
import { AffiliatesRepository } from './affiliates.repository';
import { PLAN_IDS, planPricePaise } from '../../common/plans';

// Plan prices in paise (INR)
const PLAN_PRICES_PAISE: Record<string, { monthly: number; yearly: number }> = Object.fromEntries(
  PLAN_IDS.map((id) => [id, { monthly: planPricePaise(id, 'monthly'), yearly: planPricePaise(id, 'yearly') }]),
);

function generateRefCode(userId: string): string {
  // Take first 8 chars of UUID (without dashes) as a deterministic-ish code
  const base = userId.replace(/-/g, '').slice(0, 8).toLowerCase();
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base}${suffix}`;
}

@Injectable()
export class AffiliatesService {
  private readonly logger = new Logger(AffiliatesService.name);

  constructor(
    private readonly repo: AffiliatesRepository,
    private readonly email: EmailService,
    private readonly usersRepo: UsersRepository,
  ) {}

  /** Called from the public marketing page — sends confirmation email, no account created */
  async sendInquiryConfirmation(email: string, channelUrl: string): Promise<void> {
    await this.email.sendAffiliateApplicationReceived(email, channelUrl);
    this.logger.log(`Affiliate inquiry confirmation sent to ${email}`);
  }

  async apply(userId: string, email: string, channelUrl: string) {
    const existing = await this.repo.findByUserId(userId);
    if (existing) throw new ConflictException('You already have an affiliate application.');

    // Ensure profiles row exists — FK constraint requires it (OAuth users may not have one yet)
    await this.usersRepo.ensureProfile(userId, email);

    const refCode = generateRefCode(userId);
    const affiliate = await this.repo.create(userId, refCode, email, channelUrl);

    // Send instant approval email with their live referral link
    try {
      await this.email.sendAffiliateApproved(email, refCode, channelUrl);
    } catch (e: any) {
      this.logger.warn(`Failed to send affiliate approval email: ${e.message}`);
    }

    this.logger.log(`Affiliate auto-approved: userId=${userId} refCode=${refCode}`);
    return affiliate;
  }

  async getMyDashboard(userId: string) {
    const affiliate = await this.repo.findByUserId(userId);
    if (!affiliate) throw new NotFoundException('No affiliate account found.');

    const [referrals, commissions, payouts, tiers] = await Promise.all([
      this.repo.getReferrals(affiliate.id),
      this.repo.getCommissions(affiliate.id),
      this.repo.getPayouts(affiliate.id),
      this.repo.getTiers(),
    ]);

    const balances = affiliateBalances(commissions, payouts);

    return {
      affiliate,
      referrals,
      commissions,
      payouts,
      stats: {
        total_clicks: affiliate.total_clicks,
        total_referrals: affiliate.total_referrals,
        total_conversions: affiliate.total_conversions,
        total_earnings_paise: affiliate.total_earnings_paise,
        pending_earnings_paise: balances.pending_paise,
        paid_out_paise: balances.paid_out_paise,
        requested_paise: balances.requested_paise,
        available_paise: balances.available_paise,
        commission_rate: affiliate.commission_rate,
      },
      program: {
        tiers,
        min_payout_paise: MIN_PAYOUT_PAISE,
        commission_hold_days: COMMISSION_HOLD_DAYS,
        payout_methods: PAYOUT_METHODS,
      },
    };
  }

  /** Commission tiers currently in force. */
  tiers() {
    return this.repo.getTiers();
  }

  async trackSignup(refCode: string, newUserId: string): Promise<void> {
    const affiliate = await this.repo.findByRefCode(refCode);
    if (!affiliate) {
      this.logger.debug(`No active affiliate for ref_code=${refCode}`);
      return;
    }
    if (affiliate.user_id === newUserId) return; // don't self-refer

    await this.repo.trackReferral(affiliate.id, newUserId);
    this.logger.log(`Referral tracked: affiliate=${affiliate.id} -> user=${newUserId}`);
  }

  async awardCommission(
    referredUserId: string,
    planId: string,
    billingPeriod: 'monthly' | 'yearly',
    transactionId: string,
  ): Promise<void> {
    if (planId === 'starter') return; // free plan, no commission

    const referral = await this.repo.findReferralByUser(referredUserId);
    if (!referral) return; // user was not referred

    const prices = PLAN_PRICES_PAISE[planId];
    if (!prices) return;

    const amountPaise = prices[billingPeriod];
    if (!amountPaise) return;

    const { affiliate } = referral;
    const rate = affiliate.commission_rate_override ?? affiliate.commission_rate;

    await this.repo.createCommission(
      affiliate.id,
      referral.id,
      amountPaise,
      rate,
      planId,
      billingPeriod,
      transactionId,
    );

    // Auto-upgrade commission rate based on total conversions
    const conversions = (affiliate.total_conversions ?? 0) + 1;
    await this.repo.updateCommissionRate(affiliate.id, conversions, affiliate.commission_rate_override ?? null);

    this.logger.log(
      `Commission awarded: affiliate=${affiliate.id} plan=${planId} paise=${Math.round((amountPaise * rate) / 100)}`,
    );
  }

  async requestPayout(userId: string, amountPaise: number, method: string, details: string) {
    const affiliate = await this.repo.findByUserId(userId);
    if (!affiliate) throw new NotFoundException('No affiliate account found.');
    if (affiliate.status !== 'active') throw new BadRequestException('Affiliate account is not active.');

    if (amountPaise < MIN_PAYOUT_PAISE) {
      throw new BadRequestException(`Minimum payout is ₹${(MIN_PAYOUT_PAISE / 100).toLocaleString('en-IN')}.`);
    }

    const [commissions, payouts] = await Promise.all([
      this.repo.getCommissions(affiliate.id),
      this.repo.getPayouts(affiliate.id),
    ]);
    // One open request at a time, so the same earnings can't be requested twice.
    if (payouts.some((p) => p.status === 'pending' || p.status === 'processing')) {
      throw new ConflictException('You already have a payout request in progress.');
    }
    const { available_paise } = affiliateBalances(commissions, payouts);
    if (amountPaise > available_paise) {
      throw new BadRequestException('Requested amount exceeds your available balance.');
    }

    return this.repo.createPayout(affiliate.id, amountPaise, method, details);
  }
}
