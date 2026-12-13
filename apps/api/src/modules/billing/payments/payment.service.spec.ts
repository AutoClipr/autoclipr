import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { DEFAULT_GATEWAYS } from './gateway-config.service';
import { GatewayResolver } from './gateway-resolver';
import { PaymentService } from './payment.service';
import { RazorpayPaymentProvider, hmacMatches } from './razorpay-payment.provider';

/* ── A tiny in-memory stand-in for the Supabase query builder ───────── */

type Rec = Record<string, any>;
function fakeDb(tables: Record<string, Rec[]>, unique: Record<string, string[]> = {}) {
  const from = (table: string) => {
    tables[table] ??= [];
    const rows = tables[table];
    const filters: ((r: Rec) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' | 'insert' = 'select';
    let patch: Rec = {};
    let selected = false;
    const matching = () => rows.filter((r) => filters.every((f) => f(r)));
    const run = () => {
      if (op === 'update') {
        const hit = matching();
        hit.forEach((r) => Object.assign(r, patch));
        return { data: selected ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (op === 'delete') {
        for (const r of matching()) rows.splice(rows.indexOf(r), 1);
        return { data: null, error: null };
      }
      return { data: matching().map((r) => ({ ...r })), error: null };
    };
    const q: any = {
      select: () => ((selected = true), q),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      order: () => q,
      limit: () => q,
      update: (p: Rec) => ((op = 'update'), (patch = p), q),
      delete: () => ((op = 'delete'), q),
      insert: (r: Rec) => {
        const keys = unique[table];
        if (keys && rows.some((x) => keys.every((k) => x[k] === r[k]))) {
          return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
        }
        rows.push({ ...r });
        return Promise.resolve({ data: null, error: null });
      },
      maybeSingle: () => Promise.resolve({ data: run().data?.[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { getClient: () => ({ from }) };
}

const KEY_SECRET = 'test_key_secret';
const WEBHOOK_SECRET = 'test_webhook_secret';
const sign = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('hex');

function setup() {
  const tables: Record<string, Rec[]> = {
    payment_orders: [
      {
        id: 'po_1', user_id: 'user-1', provider: 'razorpay', provider_order_id: 'order_ABC', provider_payment_id: null,
        plan_id: 'creator', billing_period: 'monthly', amount_minor: 59900, currency: 'INR', coupon_code: null,
        status: 'created', activated_at: null, refunded_amount_minor: 0,
      },
    ],
    payment_webhook_events: [],
    profiles: [{ id: 'user-1', country: 'IN' }],
  };
  const db = fakeDb(tables, { payment_webhook_events: ['provider', 'event_id'] });
  const env: Record<string, string> = { RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET };
  const razorpay = new RazorpayPaymentProvider({ get: (k: string) => env[k] } as any);
  jest.spyOn(razorpay, 'getPaymentStatus').mockResolvedValue({
    paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'captured', amountMinor: 59900, currency: 'INR',
  });
  const gatewaysState = {
    gateways: [DEFAULT_GATEWAYS[0], { ...DEFAULT_GATEWAYS[1], enabled: true, checkoutEnabled: true }],
    routing: 'auto',
    degraded: false,
  };
  const gateways = {
    getAll: jest.fn(async () => gatewaysState),
    get: jest.fn(async (p: string) => gatewaysState.gateways.find((g) => g.provider === p)),
    recordHealth: jest.fn().mockResolvedValue(undefined),
  };
  const subscriptions = {
    activateOneTimePurchase: jest.fn().mockResolvedValue(undefined),
    createCheckoutUrl: jest.fn().mockResolvedValue('https://checkout.dodo/abc'),
    hasActivePaidSubscription: jest.fn().mockResolvedValue(null),
    revokeForRefund: jest.fn().mockResolvedValue(true),
  };
  const dodo = { hasProduct: jest.fn().mockReturnValue(true) };
  const dodoProvider = { isConfigured: () => true, capabilities: { refunds: false } };
  const service = new PaymentService(
    gateways as any, new GatewayResolver(), dodoProvider as any, razorpay, dodo as any, subscriptions as any, db as any, {} as any,
  );
  return { service, tables, subscriptions, razorpay, gateways, gatewaysState };
}

function webhook(event: string, payment: Rec, eventId = 'evt_1') {
  const body = JSON.stringify({ event, payload: { payment: { entity: payment } }, created_at: 1 });
  return { body, headers: { 'x-razorpay-signature': sign(body, WEBHOOK_SECRET), 'x-razorpay-event-id': eventId } };
}
const captured = { id: 'pay_XYZ', order_id: 'order_ABC', status: 'captured', amount: 59900, currency: 'INR' };

describe('Razorpay signatures', () => {
  it('hmacMatches accepts only the exact HMAC', () => {
    expect(hmacMatches('a|b', 's', sign('a|b', 's'))).toBe(true);
    expect(hmacMatches('a|b', 's', sign('a|c', 's'))).toBe(false);
    expect(hmacMatches('a|b', 's', 'short')).toBe(false);
    expect(hmacMatches('a|b', '', sign('a|b', ''))).toBe(false);
  });

  it('verifyPayment checks order_id|payment_id against the key secret', () => {
    const { razorpay } = setup();
    const signature = sign('order_ABC|pay_XYZ', KEY_SECRET);
    expect(razorpay.verifyPayment({ orderId: 'order_ABC', paymentId: 'pay_XYZ', signature })).toBe(true);
    expect(razorpay.verifyPayment({ orderId: 'order_OTHER', paymentId: 'pay_XYZ', signature })).toBe(false);
  });

  it('a webhook with a bad signature, or a re-serialised body, is rejected', async () => {
    const { service, subscriptions } = setup();
    const { body, headers } = webhook('payment.captured', captured);
    await expect(service.handleRazorpayWebhook(body, { ...headers, 'x-razorpay-signature': sign(body, 'wrong') })).rejects.toBeInstanceOf(UnauthorizedException);
    const reformatted = JSON.stringify(JSON.parse(body), null, 2);
    await expect(service.handleRazorpayWebhook(reformatted, headers)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(subscriptions.activateOneTimePurchase).not.toHaveBeenCalled();
  });
});

describe('PaymentService (Razorpay)', () => {
  it('verify: valid signature + captured payment activates the plan once', async () => {
    const { service, subscriptions, tables } = setup();
    const input = { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sign('order_ABC|pay_XYZ', KEY_SECRET) };
    await expect(service.verifyRazorpayPayment('user-1', input)).resolves.toEqual({ status: 'activated', planId: 'creator' });
    await expect(service.verifyRazorpayPayment('user-1', input)).resolves.toEqual({ status: 'activated', planId: 'creator' });
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', planId: 'creator', amountMinor: 59900, providerPaymentId: 'pay_XYZ' }));
    expect(tables.payment_orders[0]).toMatchObject({ status: 'paid', provider_payment_id: 'pay_XYZ' });
  });

  it('verify: forged signature, another user\'s order or a mismatched amount grant nothing', async () => {
    const { service, subscriptions, razorpay } = setup();
    const good = { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sign('order_ABC|pay_XYZ', KEY_SECRET) };
    await expect(service.verifyRazorpayPayment('user-1', { ...good, signature: sign('order_ABC|pay_XYZ', 'guess') })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.verifyRazorpayPayment('user-2', good)).rejects.toBeInstanceOf(ForbiddenException);
    (razorpay.getPaymentStatus as jest.Mock).mockResolvedValueOnce({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'captured', amountMinor: 100, currency: 'INR' });
    await expect(service.verifyRazorpayPayment('user-1', good)).rejects.toBeInstanceOf(ForbiddenException);
    expect(subscriptions.activateOneTimePurchase).not.toHaveBeenCalled();
  });

  it('verify: an authorized payment is captured and activated', async () => {
    const { service, subscriptions, razorpay } = setup();
    (razorpay.getPaymentStatus as jest.Mock).mockResolvedValueOnce({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'authorized', amountMinor: 59900, currency: 'INR' });
    const capture = jest.spyOn(razorpay, 'capturePayment').mockResolvedValue({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'captured', amountMinor: 59900, currency: 'INR' });
    const input = { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sign('order_ABC|pay_XYZ', KEY_SECRET) };
    await expect(service.verifyRazorpayPayment('user-1', input)).resolves.toEqual({ status: 'activated', planId: 'creator' });
    expect(capture).toHaveBeenCalledWith('pay_XYZ', 59900, 'INR');
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
  });

  it('verify: a payment that cannot be captured yet stays pending', async () => {
    const { service, subscriptions, razorpay } = setup();
    (razorpay.getPaymentStatus as jest.Mock).mockResolvedValueOnce({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'authorized', amountMinor: 59900, currency: 'INR' });
    jest.spyOn(razorpay, 'capturePayment').mockRejectedValue(new Error('network'));
    const input = { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sign('order_ABC|pay_XYZ', KEY_SECRET) };
    await expect(service.verifyRazorpayPayment('user-1', input)).resolves.toEqual({ status: 'pending', planId: 'creator' });
    expect(subscriptions.activateOneTimePurchase).not.toHaveBeenCalled();
  });

  it('scenario 6: the same webhook delivered twice is applied once', async () => {
    const { service, subscriptions, tables } = setup();
    const { body, headers } = webhook('payment.captured', captured);
    await expect(service.handleRazorpayWebhook(body, headers)).resolves.toEqual({ duplicate: false });
    await expect(service.handleRazorpayWebhook(body, headers)).resolves.toEqual({ duplicate: true });
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
    expect(tables.payment_webhook_events).toHaveLength(1);
    expect(tables.payment_webhook_events[0]).toMatchObject({ status: 'processed' });
  });

  it('scenario 7: payment.captured and order.paid (different events, same payment) and the verify call grant credits once', async () => {
    const { service, subscriptions } = setup();
    const a = webhook('payment.captured', captured, 'evt_a');
    const b = webhook('order.paid', captured, 'evt_b');
    await service.handleRazorpayWebhook(a.body, a.headers);
    await service.handleRazorpayWebhook(b.body, b.headers);
    await service.verifyRazorpayPayment('user-1', { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sign('order_ABC|pay_XYZ', KEY_SECRET) });
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
  });

  it('a failed activation releases the claim and the event, so the retry succeeds', async () => {
    const { service, subscriptions, tables } = setup();
    subscriptions.activateOneTimePurchase.mockRejectedValueOnce(new Error('db down'));
    const { body, headers } = webhook('payment.captured', captured);
    await expect(service.handleRazorpayWebhook(body, headers)).rejects.toThrow('db down');
    expect(tables.payment_webhook_events).toHaveLength(0);
    expect(tables.payment_orders[0].activated_at).toBeNull();
    await expect(service.handleRazorpayWebhook(body, headers)).resolves.toEqual({ duplicate: false });
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(2);
    expect(tables.payment_orders[0].activated_at).not.toBeNull();
  });

  it('webhooks still settle payments while Razorpay is disabled for checkout', async () => {
    const { service, subscriptions, gatewaysState } = setup();
    gatewaysState.gateways[1] = { ...gatewaysState.gateways[1], enabled: false, checkoutEnabled: false };
    const { body, headers } = webhook('payment.captured', captured);
    await service.handleRazorpayWebhook(body, headers);
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
  });

  it('payment.failed marks a pending order failed', async () => {
    const { service, tables } = setup();
    const { body, headers } = webhook('payment.failed', { ...captured, status: 'failed' });
    await service.handleRazorpayWebhook(body, headers);
    expect(tables.payment_orders[0].status).toBe('failed');
  });
});

describe('PaymentService checkout routing', () => {
  it('Dodo checkout goes through the unchanged SubscriptionsService path and keeps { url }', async () => {
    const { service, subscriptions, gatewaysState } = setup();
    gatewaysState.gateways[1] = { ...gatewaysState.gateways[1], enabled: false };
    const res = await service.startCheckout('user-1', 'a@b.c', { planId: 'creator', billingPeriod: 'monthly', couponCode: 'X1Y2', country: 'IN' });
    expect(res).toEqual({ provider: 'dodo', url: 'https://checkout.dodo/abc' });
    expect(subscriptions.createCheckoutUrl).toHaveBeenCalledWith('user-1', 'a@b.c', 'creator', 'monthly', 'X1Y2', 'IN');
  });

  it('refuses a provider that is not eligible, and explains when none is', async () => {
    const { service, gatewaysState } = setup();
    await expect(service.startCheckout('user-1', 'a@b.c', { planId: 'creator', billingPeriod: 'monthly', country: 'US', provider: 'razorpay' })).rejects.toThrow('not available');
    gatewaysState.gateways = gatewaysState.gateways.map((g) => ({ ...g, enabled: false }));
    const opts = await service.checkoutOptions('user-1', 'creator', 'monthly');
    expect(opts.providers).toEqual([]);
    expect(opts.message).toMatch(/isn't available/);
  });
});

describe('PaymentService refundable transactions', () => {
  it('lists a paid Razorpay payment by its billing transaction, with the amount left', async () => {
    const { service, tables } = setup();
    Object.assign(tables.payment_orders[0], { status: 'partially_refunded', provider_payment_id: 'pay_XYZ', refunded_amount_minor: 9900 });
    tables.billing_transactions = [{ id: 'tx_1', user_id: 'user-1', provider_payment_id: 'pay_XYZ' }];
    await expect(service.refundableForUser('user-1')).resolves.toEqual([
      { transactionId: 'tx_1', orderId: 'po_1', provider: 'razorpay', remainingMinor: 50000 },
    ]);
    await expect(service.refundableForUser('user-2')).resolves.toEqual([]);
  });

  it('lists nothing while refunds are switched off for the gateway', async () => {
    const { service, tables, gatewaysState } = setup();
    Object.assign(tables.payment_orders[0], { status: 'paid', provider_payment_id: 'pay_XYZ' });
    tables.billing_transactions = [{ id: 'tx_1', user_id: 'user-1', provider_payment_id: 'pay_XYZ' }];
    gatewaysState.gateways[1] = { ...gatewaysState.gateways[1], refundsEnabled: false };
    await expect(service.refundableForUser('user-1')).resolves.toEqual([]);
  });
});

describe('PaymentService refund.processed', () => {
  function refundEvent(amount: number, id: string) {
    const body = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id, payment_id: 'pay_XYZ', amount } } } });
    return { body, headers: { 'x-razorpay-signature': sign(body, WEBHOOK_SECRET), 'x-razorpay-event-id': `evt_${id}` } };
  }

  it('revokes the plan on a full refund, not on a partial one', async () => {
    const { service, subscriptions, tables } = setup();
    Object.assign(tables.payment_orders[0], { status: 'paid', provider_payment_id: 'pay_XYZ', activated_at: 'x' });
    tables.billing_transactions = [{ id: 'tx_1', user_id: 'user-1', provider_payment_id: 'pay_XYZ', status: 'paid' }];

    const partial = refundEvent(10000, 'rfnd_1');
    await service.handleRazorpayWebhook(partial.body, partial.headers);
    expect(tables.payment_orders[0].status).toBe('partially_refunded');
    expect(subscriptions.revokeForRefund).not.toHaveBeenCalled();

    const rest = refundEvent(49900, 'rfnd_2');
    await service.handleRazorpayWebhook(rest.body, rest.headers);
    expect(tables.payment_orders[0].status).toBe('refunded');
    expect(tables.billing_transactions[0].status).toBe('refunded');
    expect(subscriptions.revokeForRefund).toHaveBeenCalledWith('user-1', 'pay_XYZ');
  });
});

describe('PaymentService extra Razorpay events', () => {
  it('payment.authorized captures the payment and activates once', async () => {
    const { service, subscriptions, razorpay } = setup();
    const capture = jest.spyOn(razorpay, 'capturePayment').mockResolvedValue({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'captured', amountMinor: 59900, currency: 'INR' });
    const ev = webhook('payment.authorized', { ...captured, status: 'authorized' }, 'evt_auth');
    await service.handleRazorpayWebhook(ev.body, ev.headers);
    const cap = webhook('payment.captured', captured, 'evt_cap');
    await service.handleRazorpayWebhook(cap.body, cap.headers);
    expect(capture).toHaveBeenCalledWith('pay_XYZ', 59900, 'INR');
    expect(subscriptions.activateOneTimePurchase).toHaveBeenCalledTimes(1);
  });

  it('payment.authorized that cannot be captured is released for retry', async () => {
    const { service, subscriptions, razorpay, tables } = setup();
    jest.spyOn(razorpay, 'capturePayment').mockResolvedValue({ paymentId: 'pay_XYZ', orderId: 'order_ABC', status: 'authorized', amountMinor: 59900, currency: 'INR' });
    const ev = webhook('payment.authorized', { ...captured, status: 'authorized' }, 'evt_auth');
    await expect(service.handleRazorpayWebhook(ev.body, ev.headers)).rejects.toThrow('still authorized');
    expect(tables.payment_webhook_events).toHaveLength(0);
    expect(subscriptions.activateOneTimePurchase).not.toHaveBeenCalled();
  });

  it('refund.created changes nothing; refund.failed is recorded as a gateway error', async () => {
    const { service, tables, gateways } = setup();
    const ev = (event: string, id: string) => {
      const body = JSON.stringify({ event, payload: { refund: { entity: { id, payment_id: 'pay_XYZ', amount: 59900 } } } });
      return { body, headers: { 'x-razorpay-signature': sign(body, WEBHOOK_SECRET), 'x-razorpay-event-id': `evt_${event}` } };
    };
    const created = ev('refund.created', 'rfnd_1');
    await service.handleRazorpayWebhook(created.body, created.headers);
    expect(tables.payment_orders[0].status).toBe('created');
    const failed = ev('refund.failed', 'rfnd_1');
    await service.handleRazorpayWebhook(failed.body, failed.headers);
    expect(gateways.recordHealth).toHaveBeenCalledWith('razorpay', expect.objectContaining({ last_error: expect.stringContaining('rfnd_1') }));
  });
});
