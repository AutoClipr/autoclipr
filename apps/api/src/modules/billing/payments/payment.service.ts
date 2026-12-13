import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { SupabaseAdminService } from '../../../database/supabase-admin.service';
import { PAID_PLAN_IDS, PLANS, type PlanId, planPricePaise } from '../../../common/plans';
import { CouponsService } from '../../coupons/coupons.service';
import { DodoService } from '../dodo.service';
import { SubscriptionsService } from '../subscriptions.service';
import { DodoPaymentProvider } from './dodo-payment.provider';
import { GatewayConfigService, type Actor } from './gateway-config.service';
import { GatewayResolver, ineligibility, type GatewayConfig } from './gateway-resolver';
import {
  isProviderId,
  type BillingPeriod,
  type PaymentProvider,
  type PaymentProviderId,
  type PaymentType,
} from './payment-provider';
import { RazorpayPaymentProvider, RazorpaySignatureError } from './razorpay-payment.provider';

type OrderRow = {
  id: string;
  user_id: string;
  provider: string;
  provider_order_id: string;
  provider_payment_id: string | null;
  plan_id: string;
  billing_period: BillingPeriod;
  amount_minor: number;
  currency: string;
  coupon_code: string | null;
  status: string;
  activated_at: string | null;
  refunded_amount_minor: number;
};

const ORDER_COLUMNS =
  'id, user_id, provider, provider_order_id, provider_payment_id, plan_id, billing_period, amount_minor, currency, coupon_code, status, activated_at, refunded_amount_minor';

const DESCRIPTIONS: Record<PaymentProviderId, { label: string; description: string; paymentType: PaymentType }> = {
  dodo: { label: 'Card (auto-renewing)', description: 'International cards. Renews automatically; cancel any time.', paymentType: 'subscription' },
  razorpay: { label: 'UPI, cards & netbanking', description: 'Pay once with Razorpay for this billing period. Does not auto-renew.', paymentType: 'one_time' },
};

export const NO_GATEWAY_MESSAGE =
  "Online payment isn't available for your region right now. Please try again later or contact support.";

export type CheckoutRequest = {
  planId: string;
  billingPeriod: BillingPeriod;
  couponCode?: string;
  country?: string;
  provider?: string;
};

export type CheckoutResponse =
  | { provider: 'dodo'; url: string }
  | {
      provider: 'razorpay';
      orderId: string;
      keyId: string;
      amount: number;
      currency: string;
      name: string;
      description: string;
      prefill: { email: string };
    };

/**
 * Entry point for checkout and payment events across gateways. Picks a
 * provider with GatewayResolver from the central config, and routes payment
 * events and refunds to the provider that took the payment, whether or not
 * that gateway is still enabled for new checkouts.
 */
@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly providers: Record<PaymentProviderId, PaymentProvider>;

  constructor(
    private readonly gateways: GatewayConfigService,
    private readonly resolver: GatewayResolver,
    dodoProvider: DodoPaymentProvider,
    private readonly razorpay: RazorpayPaymentProvider,
    private readonly dodo: DodoService,
    private readonly subscriptions: SubscriptionsService,
    private readonly supabase: SupabaseAdminService,
    @Inject(forwardRef(() => CouponsService))
    private readonly coupons: CouponsService,
  ) {
    this.providers = { dodo: dodoProvider, razorpay };
  }

  private get db() {
    return this.supabase.getClient();
  }

  provider(id: PaymentProviderId): PaymentProvider {
    return this.providers[id];
  }

  /* ── Eligibility ─────────────────────────────────────────────────── */

  /** Dodo also needs a product for this plan/period, exactly as before. */
  private configuredFor(planId: string, period: BillingPeriod) {
    return (p: PaymentProviderId) =>
      p === 'dodo' ? this.dodo.hasProduct(planId, period) : this.providers[p].isConfigured();
  }

  private async userCountry(userId: string, requested?: string): Promise<string | null> {
    const fromRequest = requested?.toUpperCase();
    if (fromRequest && /^[A-Z]{2}$/.test(fromRequest)) return fromRequest;
    const { data } = await this.db.from('profiles').select('country').eq('id', userId).maybeSingle();
    const c = (data as { country?: string | null } | null)?.country;
    return c && /^[A-Z]{2}$/.test(c) ? c : null;
  }

  async checkoutOptions(userId: string, planId: string, period: BillingPeriod, country?: string) {
    if (!PAID_PLAN_IDS.includes(planId as PlanId)) throw new BadRequestException('Unknown plan');
    const { gateways, routing } = await this.gateways.getAll();
    const ctx = { country: await this.userCountry(userId, country), currency: PLANS[planId as PlanId].currency };
    const r = this.resolver.resolve(gateways, routing, ctx, this.configuredFor(planId, period));
    return {
      providers: r.providers.map((id) => ({ id, ...DESCRIPTIONS[id] })),
      default: r.default,
      choose: r.choose,
      message: r.providers.length ? null : NO_GATEWAY_MESSAGE,
    };
  }

  /* ── Checkout ────────────────────────────────────────────────────── */

  async startCheckout(userId: string, email: string, req: CheckoutRequest): Promise<CheckoutResponse> {
    const period: BillingPeriod = req.billingPeriod === 'yearly' ? 'yearly' : 'monthly';
    if (!PAID_PLAN_IDS.includes(req.planId as PlanId)) throw new BadRequestException('Unknown plan');
    const options = await this.checkoutOptions(userId, req.planId, period, req.country);

    let chosen: PaymentProviderId | null = options.default;
    if (req.provider) {
      if (!isProviderId(req.provider) || !options.providers.some((p) => p.id === req.provider)) {
        throw new BadRequestException('That payment method is not available for this purchase.');
      }
      chosen = req.provider;
    }
    if (!chosen) throw new BadRequestException(NO_GATEWAY_MESSAGE);

    if (chosen === 'dodo') {
      // The existing Dodo checkout, unchanged.
      const url = await this.subscriptions.createCheckoutUrl(userId, email, req.planId, period, req.couponCode, req.country);
      return { provider: 'dodo', url };
    }
    return this.createRazorpayOrder(userId, email, req.planId, period, req.couponCode);
  }

  private async createRazorpayOrder(
    userId: string,
    email: string,
    planId: string,
    period: BillingPeriod,
    couponCode?: string,
  ): Promise<CheckoutResponse> {
    const plan = PLANS[planId as PlanId];
    const current = await this.subscriptions.hasActivePaidSubscription(userId);
    if (current) {
      throw new ConflictException(
        current.plan_id === planId
          ? `You're already on the ${plan.name} plan.`
          : 'You already have an active plan. You can switch when it ends or from your current provider.',
      );
    }

    // The amount is computed here, never taken from the client.
    let amountMinor = planPricePaise(planId, period);
    let appliedCoupon: string | null = null;
    if (couponCode?.trim()) {
      const coupon = await this.coupons.validate(couponCode, planId, period, userId);
      if (coupon.type === 'free_trial') {
        throw new BadRequestException('Free-trial coupons need an auto-renewing card checkout. Choose the card option instead.');
      }
      if (coupon.type === 'percentage') amountMinor = Math.max(0, amountMinor - Math.round(coupon.discountPaise));
      appliedCoupon = coupon.code;
    }
    amountMinor = Math.round(amountMinor);
    if (amountMinor < 100) throw new BadRequestException('This amount cannot be charged online.');

    let order;
    try {
      order = await this.razorpay.createPayment({
        userId,
        email,
        planId,
        billingPeriod: period,
        amountMinor,
        currency: plan.currency,
        receipt: `ac_${userId.slice(0, 8)}_${Date.now()}`,
        ...(appliedCoupon ? { notes: { coupon_code: appliedCoupon } } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Razorpay order failed for ${userId}: ${msg}`);
      await this.gateways.recordHealth('razorpay', { last_error: msg.slice(0, 500), last_error_at: new Date().toISOString() });
      throw new BadGatewayException('Could not start Razorpay checkout. Please try again.');
    }

    const { error } = await this.db.from('payment_orders').insert({
      user_id: userId,
      provider: 'razorpay',
      provider_order_id: order.orderId,
      plan_id: planId,
      billing_period: period,
      amount_minor: order.amountMinor,
      currency: order.currency,
      coupon_code: appliedCoupon,
    });
    if (error) {
      this.logger.error(`Could not store Razorpay order ${order.orderId}: ${error.message}`);
      throw new BadGatewayException('Could not start Razorpay checkout. Please try again.');
    }

    return {
      provider: 'razorpay',
      orderId: order.orderId,
      keyId: order.publicKey,
      amount: order.amountMinor,
      currency: order.currency,
      name: 'AutoClipr',
      description: `${plan.name} plan, ${period === 'yearly' ? '1 year' : '1 month'}`,
      prefill: { email },
    };
  }

  /* ── Razorpay verification ───────────────────────────────────────── */

  private async findOrder(filter: Partial<Pick<OrderRow, 'provider_order_id' | 'provider_payment_id' | 'id' | 'user_id'>>, provider: PaymentProviderId = 'razorpay') {
    let q = this.db.from('payment_orders').select(ORDER_COLUMNS).eq('provider', provider);
    for (const [k, v] of Object.entries(filter)) q = q.eq(k, v as string);
    const { data } = await q.maybeSingle();
    return (data as OrderRow | null) ?? null;
  }

  /**
   * Called by the browser after Razorpay Checkout succeeds. Nothing is granted
   * on the client's word: the signature is checked with our key secret, then
   * the payment is fetched from Razorpay and must be captured, for this order,
   * for the stored amount.
   */
  async verifyRazorpayPayment(userId: string, input: { orderId: string; paymentId: string; signature: string }) {
    if (!this.razorpay.verifyPayment(input)) {
      this.logger.warn(`Razorpay signature mismatch: user=${userId} order=${input.orderId}`);
      throw new ForbiddenException('Payment could not be verified.');
    }
    const order = await this.findOrder({ provider_order_id: input.orderId, user_id: userId });
    if (!order) throw new ForbiddenException('This payment does not belong to your account.');
    if (order.activated_at) return { status: 'activated' as const, planId: order.plan_id };

    const status = await this.razorpay.getPaymentStatus(input.paymentId).catch((err) => {
      this.logger.error(`Razorpay status fetch failed for ${input.paymentId}: ${err instanceof Error ? err.message : String(err)}`);
      throw new BadGatewayException('We could not confirm the payment yet. It will be applied automatically once confirmed.');
    });
    this.assertPaymentMatches(order, status);
    let current: { status: string } = status;
    if (current.status === 'authorized') current = await this.captureForOrder(order, input.paymentId);
    if (current.status === 'authorized') return { status: 'pending' as const, planId: order.plan_id };
    if (current.status !== 'captured') throw new ForbiddenException('This payment was not completed.');

    await this.activateOrder(order, input.paymentId);
    return { status: 'activated' as const, planId: order.plan_id };
  }

  /**
   * Capture an authorized payment for the order's stored amount, so plans
   * activate without relying on Razorpay's auto-capture setting. A failed
   * capture leaves the payment authorized (pending) for a later retry.
   */
  private async captureForOrder(order: OrderRow, paymentId: string) {
    const after = await this.razorpay.capturePayment(paymentId, order.amount_minor, order.currency).catch((err) => {
      this.logger.error(`Capture failed for ${paymentId}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    if (!after) return { status: 'authorized' as const };
    this.assertPaymentMatches(order, after);
    return after;
  }

  private assertPaymentMatches(order: OrderRow, p: { orderId: string | null; amountMinor: number; currency: string }) {
    if (p.orderId !== order.provider_order_id || p.amountMinor !== order.amount_minor || p.currency !== order.currency) {
      this.logger.warn(`Razorpay payment does not match order ${order.provider_order_id}`);
      throw new ForbiddenException('Payment details do not match this order.');
    }
  }

  /**
   * Grant the plan for a verified, captured payment, exactly once: the order
   * row is claimed by setting activated_at where it is still null, so the
   * verify call and the webhook racing each other activate only once. If the
   * grant fails the claim is released so a retry (webhook redelivery or the
   * user's verify) can finish it.
   */
  async activateOrder(order: OrderRow, paymentId: string): Promise<'activated' | 'already'> {
    const now = new Date().toISOString();
    const { data: claimed } = await this.db
      .from('payment_orders')
      .update({ activated_at: now, status: 'paid', provider_payment_id: paymentId, updated_at: now })
      .eq('id', order.id)
      .is('activated_at', null)
      .select('id');
    if (!claimed?.length) return 'already';

    try {
      await this.subscriptions.activateOneTimePurchase({
        userId: order.user_id,
        planId: order.plan_id,
        billingPeriod: order.billing_period,
        provider: 'razorpay',
        providerPaymentId: paymentId,
        providerOrderId: order.provider_order_id,
        amountMinor: order.amount_minor,
        couponCode: order.coupon_code,
      });
    } catch (err) {
      await this.db.from('payment_orders').update({ activated_at: null, status: 'created' }).eq('id', order.id);
      const msg = err instanceof Error ? err.message : String(err);
      await this.gateways.recordHealth('razorpay', { last_error: msg.slice(0, 500), last_error_at: new Date().toISOString() });
      throw err;
    }
    await this.gateways.recordHealth('razorpay', { last_success_at: new Date().toISOString() });
    return 'activated';
  }

  /* ── Webhooks ────────────────────────────────────────────────────── */

  /** Best-effort health stamp for Dodo webhooks; Dodo's own handling is untouched. */
  async noteDodoWebhook(): Promise<void> {
    await this.gateways.recordHealth('dodo', { last_webhook_at: new Date().toISOString() });
  }

  /**
   * Verified against the raw body, then deduplicated on (provider, event_id).
   * Runs whether or not Razorpay is enabled for checkout: payments already
   * taken must still settle.
   */
  async handleRazorpayWebhook(rawBody: string, headers: Record<string, string>): Promise<{ duplicate: boolean }> {
    let event;
    try {
      event = this.razorpay.handleWebhook(rawBody, headers);
    } catch (err) {
      if (err instanceof RazorpaySignatureError) throw new UnauthorizedException('Invalid webhook signature');
      throw err;
    }
    await this.gateways.recordHealth('razorpay', { last_webhook_at: new Date().toISOString() });

    const { error } = await this.db
      .from('payment_webhook_events')
      .insert({ provider: 'razorpay', event_id: event.eventId, event_type: event.type });
    if (error?.code === '23505') {
      this.logger.log(`Skipping duplicate Razorpay webhook ${event.eventId}`);
      return { duplicate: true };
    }
    if (error) throw new Error(`Could not record webhook ${event.eventId}: ${error.message}`);

    try {
      const handled = await this.applyRazorpayEvent(event.type, event.payload);
      await this.db
        .from('payment_webhook_events')
        .update({ status: handled ? 'processed' : 'ignored', processed_at: new Date().toISOString() })
        .eq('provider', 'razorpay')
        .eq('event_id', event.eventId);
    } catch (err) {
      // Forget the event so Razorpay's retry is processed rather than skipped.
      await this.db.from('payment_webhook_events').delete().eq('provider', 'razorpay').eq('event_id', event.eventId);
      throw err;
    }
    return { duplicate: false };
  }

  private async applyRazorpayEvent(type: string, payload: any): Promise<boolean> {
    const payment = payload?.payload?.payment?.entity;
    if (type === 'payment.captured' || type === 'order.paid') {
      const orderId: string | undefined = payment?.order_id ?? payload?.payload?.order?.entity?.id;
      if (!orderId || !payment?.id) return false;
      const order = await this.findOrder({ provider_order_id: orderId });
      if (!order) {
        this.logger.warn(`Razorpay ${type} for unknown order ${orderId}`);
        return false;
      }
      if (payment.status && payment.status !== 'captured') return false;
      this.assertPaymentMatches(order, { orderId, amountMinor: payment.amount, currency: payment.currency });
      await this.activateOrder(order, payment.id);
      return true;
    }
    if (type === 'payment.authorized') {
      if (!payment?.order_id || !payment?.id) return false;
      const order = await this.findOrder({ provider_order_id: payment.order_id });
      if (!order) return false;
      if (order.activated_at) return true;
      this.assertPaymentMatches(order, { orderId: payment.order_id, amountMinor: payment.amount, currency: payment.currency });
      const after = await this.captureForOrder(order, payment.id);
      // Not captured yet: throw so the event is released and Razorpay retries it.
      if (after.status !== 'captured') throw new Error(`Payment ${payment.id} is still ${after.status}`);
      await this.activateOrder(order, payment.id);
      return true;
    }
    if (type === 'refund.created') {
      const refund = payload?.payload?.refund?.entity;
      this.logger.log(`Razorpay refund ${refund?.id ?? '?'} created for ${refund?.payment_id ?? '?'} (${refund?.amount ?? '?'} paise)`);
      return !!refund?.id;
    }
    if (type === 'refund.failed') {
      const refund = payload?.payload?.refund?.entity;
      const msg = `Refund ${refund?.id ?? '?'} for payment ${refund?.payment_id ?? '?'} failed`;
      this.logger.error(msg);
      await this.gateways.recordHealth('razorpay', { last_error: msg, last_error_at: new Date().toISOString() });
      return !!refund?.id;
    }
    if (type === 'payment.failed') {
      if (!payment?.order_id) return false;
      await this.db
        .from('payment_orders')
        .update({ status: 'failed', provider_payment_id: payment.id, updated_at: new Date().toISOString() })
        .eq('provider', 'razorpay')
        .eq('provider_order_id', payment.order_id)
        .eq('status', 'created');
      return true;
    }
    if (type === 'refund.processed') {
      const refund = payload?.payload?.refund?.entity;
      if (!refund?.payment_id) return false;
      const order = await this.findOrder({ provider_payment_id: refund.payment_id });
      if (!order) return false;
      const refunded = Math.min(order.amount_minor, (order.refunded_amount_minor ?? 0) + Number(refund.amount ?? 0));
      const status = refunded >= order.amount_minor ? 'refunded' : 'partially_refunded';
      await this.db
        .from('payment_orders')
        .update({ refunded_amount_minor: refunded, status, updated_at: new Date().toISOString() })
        .eq('id', order.id);
      if (status === 'refunded') {
        await this.db.from('billing_transactions').update({ status: 'refunded' }).eq('provider_payment_id', refund.payment_id);
        // A full refund takes back what the payment bought. A partial refund
        // (goodwill credit) leaves the plan in place.
        await this.subscriptions.revokeForRefund(order.user_id, refund.payment_id);
      }
      return true;
    }
    return false;
  }

  /* ── Refunds ─────────────────────────────────────────────────────── */

  /**
   * Refund through the provider that took the payment, even if that gateway
   * is now disabled for checkout. Amount in minor units; omitted = full.
   */
  async refund(actor: Actor, orderId: string, amountMinor?: number) {
    const { data } = await this.db.from('payment_orders').select(ORDER_COLUMNS).eq('id', orderId).maybeSingle();
    const order = data as OrderRow | null;
    if (!order) throw new NotFoundException('Payment not found.');
    if (!isProviderId(order.provider)) throw new BadRequestException('Unknown payment provider.');
    const provider = this.providers[order.provider];
    const config = await this.gateways.get(order.provider);
    if (!provider.capabilities.refunds || !provider.createRefund) {
      throw new BadRequestException(`${provider.displayName} refunds are issued from its own dashboard.`);
    }
    if (!config.refundsEnabled) throw new BadRequestException(`Refunds are switched off for ${provider.displayName}.`);
    if (!order.provider_payment_id || !['paid', 'partially_refunded'].includes(order.status)) {
      throw new BadRequestException('Only a completed payment can be refunded.');
    }
    const remaining = order.amount_minor - (order.refunded_amount_minor ?? 0);
    if (amountMinor !== undefined && (!Number.isInteger(amountMinor) || amountMinor < 100 || amountMinor > remaining)) {
      throw new BadRequestException(`Refund must be a whole number of paise between 100 and ${remaining}.`);
    }
    let result;
    try {
      result = await provider.createRefund(order.provider_payment_id, amountMinor, { payment_order_id: order.id });
    } catch (err) {
      throw new BadGatewayException(`Refund failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.db.from('admin_audit_log').insert({
      actor_id: actor.id, actor_email: actor.email, target_id: order.user_id, action: 'payments.refund',
      previous: { provider: order.provider, payment_order_id: order.id, status: order.status },
      next: { refund_id: result.refundId, amount_minor: result.amountMinor, status: result.status },
    });
    // The order's refunded amount is updated by the refund.processed webhook.
    return result;
  }

  /**
   * A customer's payments that can be refunded from the admin panel, keyed by
   * billing transaction id. Empty when nothing qualifies or migration 054 is
   * missing; Dodo payments are refunded from Dodo's dashboard.
   */
  async refundableForUser(userId: string) {
    const { data, error } = await this.db
      .from('payment_orders')
      .select(ORDER_COLUMNS)
      .eq('user_id', userId)
      .in('status', ['paid', 'partially_refunded']);
    if (error || !data?.length) return [];
    const orders = (data as OrderRow[]).filter((o) => o.provider_payment_id && isProviderId(o.provider));
    const out: { transactionId: string; orderId: string; provider: PaymentProviderId; remainingMinor: number }[] = [];
    for (const o of orders) {
      const provider = this.providers[o.provider as PaymentProviderId];
      const config = await this.gateways.get(o.provider as PaymentProviderId);
      if (!provider.capabilities.refunds || !config.refundsEnabled) continue;
      const remainingMinor = o.amount_minor - (o.refunded_amount_minor ?? 0);
      if (remainingMinor < 100) continue;
      const { data: tx } = await this.db
        .from('billing_transactions')
        .select('id')
        .eq('provider_payment_id', o.provider_payment_id as string)
        .eq('user_id', userId)
        .maybeSingle();
      const transactionId = (tx as { id: string } | null)?.id;
      if (transactionId) out.push({ transactionId, orderId: o.id, provider: o.provider as PaymentProviderId, remainingMinor });
    }
    return out;
  }

  /* ── Admin ───────────────────────────────────────────────────────── */

  async adminOverview() {
    const { gateways, routing, degraded } = await this.gateways.getAll();
    const rows = await Promise.all(gateways.map(async (g) => this.describe(g)));
    return { gateways: rows.sort((a, b) => a.priority - b.priority), routing, degraded };
  }

  private async describe(g: GatewayConfig) {
    const p = this.providers[g.provider];
    const configured = p.isConfigured();
    const { data } = await this.db
      .from('billing_transactions')
      .select('payment_date')
      .eq('payment_provider', g.provider)
      .order('payment_date', { ascending: false })
      .limit(1);
    const lastTransactionAt = (data as { payment_date: string }[] | null)?.[0]?.payment_date ?? g.lastSuccessAt ?? null;
    // Live for checkout in a generic INR context, ignoring the country filter.
    const live = ineligibility(g, { country: g.supportedCountries[0] ?? null, currency: g.supportedCurrencies[0] ?? 'INR' }, configured) === null;
    const status: 'active' | 'disabled' | 'not_configured' | 'checkout_off' | 'error' = !g.enabled
      ? 'disabled'
      : !configured
        ? 'not_configured'
        : !g.checkoutEnabled
          ? 'checkout_off'
          : g.lastErrorAt && (!g.lastSuccessAt || g.lastErrorAt > g.lastSuccessAt)
            ? 'error'
            : 'active';
    return { ...g, configured, capabilities: p.capabilities, lastTransactionAt, live, status };
  }

  async testConnection(actor: Actor, provider: string) {
    if (!isProviderId(provider)) throw new NotFoundException(`Unknown payment gateway: ${provider}`);
    const result = await this.providers[provider].testConnection();
    await this.gateways.recordTest(actor, provider, result.ok, result.message);
    return result;
  }
}
