import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type {
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentProvider,
  ProviderCapabilities,
  ProviderPaymentStatus,
  ProviderWebhookEvent,
  RefundResult,
  VerifyPaymentInput,
} from './payment-provider';

const API = 'https://api.razorpay.com/v1';

export class RazorpaySignatureError extends Error {}

/** Constant-time HMAC-SHA256 hex comparison. */
export function hmacMatches(data: string, secret: string, signature: string): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac('sha256', secret).update(data).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Razorpay via its REST API (no SDK). One-time payments through Orders:
 * the backend creates the order (integer paise), the browser opens Razorpay
 * Checkout with the order id and public key id, and the backend verifies the
 * returned signature and the payment's status before anything is granted.
 */
@Injectable()
export class RazorpayPaymentProvider implements PaymentProvider {
  readonly id = 'razorpay' as const;
  readonly displayName = 'Razorpay';
  readonly capabilities: ProviderCapabilities = {
    oneTimePayments: true,
    subscriptions: false,
    refunds: true,
    webhooks: true,
  };
  private readonly logger = new Logger(RazorpayPaymentProvider.name);

  constructor(private readonly config: ConfigService) {}

  private get keyId() {
    return this.config.get<string>('RAZORPAY_KEY_ID') ?? '';
  }
  private get keySecret() {
    return this.config.get<string>('RAZORPAY_KEY_SECRET') ?? '';
  }
  private get webhookSecret() {
    return this.config.get<string>('RAZORPAY_WEBHOOK_SECRET') ?? '';
  }

  isConfigured(): boolean {
    return !!(this.keyId && this.keySecret && this.webhookSecret);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => null)) as any;
    if (!res.ok) {
      const msg = json?.error?.description ?? `HTTP ${res.status}`;
      throw new Error(`Razorpay ${method} ${path.split('?')[0]} failed: ${msg}`);
    }
    return json as T;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    if (!this.keyId || !this.keySecret) return { ok: false, message: 'RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set.' };
    try {
      await this.request('GET', '/orders?count=1');
      const mode = this.keyId.startsWith('rzp_live_') ? 'live' : 'test';
      const hook = this.webhookSecret ? '' : ' RAZORPAY_WEBHOOK_SECRET is not set, so webhooks will be rejected.';
      return { ok: !!this.webhookSecret, message: `Connected to Razorpay (${mode} mode).${hook}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 100) {
      throw new Error(`Invalid Razorpay amount: ${input.amountMinor}`);
    }
    const order = await this.request<{ id: string; amount: number; currency: string }>('POST', '/orders', {
      amount: input.amountMinor,
      currency: input.currency,
      receipt: input.receipt.slice(0, 40),
      notes: { user_id: input.userId, plan_id: input.planId, billing_period: input.billingPeriod, ...(input.notes ?? {}) },
    });
    return { provider: 'razorpay', orderId: order.id, amountMinor: order.amount, currency: order.currency, publicKey: this.keyId };
  }

  /** Checkout signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
  verifyPayment(input: VerifyPaymentInput): boolean {
    return hmacMatches(`${input.orderId}|${input.paymentId}`, this.keySecret, input.signature);
  }

  async getPaymentStatus(paymentId: string): Promise<ProviderPaymentStatus> {
    const p = await this.request<{ id: string; order_id: string | null; status: string; amount: number; currency: string }>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}`,
    );
    const known = ['created', 'authorized', 'captured', 'failed', 'refunded'];
    return {
      paymentId: p.id,
      orderId: p.order_id ?? null,
      status: (known.includes(p.status) ? p.status : 'unknown') as ProviderPaymentStatus['status'],
      amountMinor: p.amount,
      currency: p.currency,
    };
  }

  async capturePayment(paymentId: string, amountMinor: number, currency: string): Promise<ProviderPaymentStatus> {
    try {
      await this.request('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountMinor, currency });
    } catch (err) {
      // Already captured (auto-capture, or a parallel capture): fine, re-read below.
      this.logger.warn(`Capture of ${paymentId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return this.getPaymentStatus(paymentId);
  }

  async createRefund(paymentId: string, amountMinor?: number, notes?: Record<string, string>): Promise<RefundResult> {
    const r = await this.request<{ id: string; status: string; amount: number }>(
      'POST',
      `/payments/${encodeURIComponent(paymentId)}/refund`,
      { ...(amountMinor ? { amount: amountMinor } : {}), ...(notes ? { notes } : {}) },
    );
    return { refundId: r.id, status: r.status, amountMinor: r.amount };
  }

  /**
   * Verify X-Razorpay-Signature against the exact raw body (re-serialised JSON
   * would not match). The event id header is the idempotency key.
   */
  handleWebhook(rawBody: string, headers: Record<string, string>): ProviderWebhookEvent {
    const signature = headers['x-razorpay-signature'] ?? '';
    if (!hmacMatches(rawBody, this.webhookSecret, signature)) {
      throw new RazorpaySignatureError('Invalid Razorpay webhook signature');
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new RazorpaySignatureError('Webhook body is not JSON');
    }
    const type: string = payload?.event ?? '';
    // Razorpay sends x-razorpay-event-id on every delivery, identical on retries.
    const eventId =
      headers['x-razorpay-event-id'] ||
      `${type}:${payload?.payload?.payment?.entity?.id ?? payload?.payload?.refund?.entity?.id ?? payload?.payload?.order?.entity?.id ?? ''}:${payload?.created_at ?? ''}`;
    return { eventId, type, payload };
  }
}
