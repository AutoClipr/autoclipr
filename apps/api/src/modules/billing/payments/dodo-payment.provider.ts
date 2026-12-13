import { Injectable } from '@nestjs/common';
import { DodoService } from '../dodo.service';
import type { PaymentProvider, ProviderCapabilities, ProviderWebhookEvent } from './payment-provider';

/**
 * Dodo Payments behind the PaymentProvider interface.
 *
 * A thin adapter: every call goes to the existing DodoService, whose checkout,
 * subscription and webhook logic is unchanged. Subscription activation,
 * renewals and cancellation still run through SubscriptionsService exactly as
 * before; this class only lets PaymentService treat Dodo as one provider among
 * several (eligibility, health, test connection).
 */
@Injectable()
export class DodoPaymentProvider implements PaymentProvider {
  readonly id = 'dodo' as const;
  readonly displayName = 'Dodo Payments';
  readonly capabilities: ProviderCapabilities = {
    oneTimePayments: false,
    subscriptions: true,
    // Dodo refunds are issued from the Dodo dashboard; we store no Dodo payment ids.
    refunds: false,
    webhooks: true,
  };

  constructor(private readonly dodo: DodoService) {}

  isConfigured(): boolean {
    return this.dodo.isConfigured();
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    if (!this.isConfigured()) return { ok: false, message: 'DODO_API_KEY is not set.' };
    try {
      await this.dodo.ping();
      return { ok: true, message: 'Connected to Dodo Payments.' };
    } catch (err) {
      return { ok: false, message: `Dodo API call failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  async createSubscription(input: Record<string, unknown>): Promise<{ url: string }> {
    const url = await this.dodo.createCheckoutUrl(input as Parameters<DodoService['createCheckoutUrl']>[0]);
    return { url };
  }

  async cancelSubscription(subscriptionId: string): Promise<unknown> {
    return this.dodo.scheduleCancellation(subscriptionId);
  }

  handleWebhook(rawBody: string, headers: Record<string, string>): ProviderWebhookEvent {
    const event = this.dodo.verifyWebhook(rawBody, headers);
    return { eventId: headers['webhook-id'] ?? '', type: event?.event_type ?? event?.type ?? '', payload: event };
  }
}
