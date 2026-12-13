/**
 * Payment provider abstraction.
 *
 * PaymentService picks a provider through GatewayResolver and talks to it only
 * through this interface. A provider implements just what its gateway
 * supports; `capabilities` says which, and callers check it before calling.
 */

export const PAYMENT_PROVIDERS = ['dodo', 'razorpay'] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_TYPES = ['subscription', 'one_time'] as const;
export type PaymentType = (typeof PAYMENT_TYPES)[number];

export const ROUTING_MODES = ['auto', 'dodo', 'razorpay'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

export function isProviderId(v: unknown): v is PaymentProviderId {
  return typeof v === 'string' && (PAYMENT_PROVIDERS as readonly string[]).includes(v);
}

export type BillingPeriod = 'monthly' | 'yearly';

export type CreatePaymentInput = {
  userId: string;
  email: string;
  planId: string;
  billingPeriod: BillingPeriod;
  /** Integer minor units (paise). */
  amountMinor: number;
  currency: string;
  /** Our own reference, stored on the gateway's order. */
  receipt: string;
  notes?: Record<string, string>;
};

/** What the browser needs to open the gateway's checkout. Never contains a secret. */
export type CreatePaymentResult = {
  provider: PaymentProviderId;
  orderId: string;
  amountMinor: number;
  currency: string;
  /** Public key id for the gateway's client-side checkout. */
  publicKey: string;
};

export type VerifyPaymentInput = { orderId: string; paymentId: string; signature: string };

export type ProviderPaymentStatus = {
  paymentId: string;
  orderId: string | null;
  status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded' | 'unknown';
  amountMinor: number;
  currency: string;
};

export type RefundResult = { refundId: string; status: string; amountMinor: number };

/** A verified webhook, normalised. `eventId` is the idempotency key. */
export type ProviderWebhookEvent = {
  eventId: string;
  type: string;
  payload: any;
};

export type ProviderCapabilities = {
  oneTimePayments: boolean;
  subscriptions: boolean;
  refunds: boolean;
  webhooks: boolean;
};

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;

  /** Whether the server has the credentials this provider needs. */
  isConfigured(): boolean;
  /** A cheap authenticated call, for the admin "Test connection" button. */
  testConnection(): Promise<{ ok: boolean; message: string }>;

  createPayment?(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  /** Signature check of a client-reported payment. Pure; no network. */
  verifyPayment?(input: VerifyPaymentInput): boolean;
  getPaymentStatus?(paymentId: string): Promise<ProviderPaymentStatus>;
  /** Capture an authorized payment for exactly this amount. */
  capturePayment?(paymentId: string, amountMinor: number, currency: string): Promise<ProviderPaymentStatus>;
  createSubscription?(input: Record<string, unknown>): Promise<{ url: string }>;
  cancelSubscription?(subscriptionId: string): Promise<unknown>;
  createRefund?(paymentId: string, amountMinor?: number, notes?: Record<string, string>): Promise<RefundResult>;
  /** Verify a webhook against the raw body; throws when the signature is invalid. */
  handleWebhook?(rawBody: string, headers: Record<string, string>): ProviderWebhookEvent;
}
