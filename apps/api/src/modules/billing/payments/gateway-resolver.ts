import { Injectable } from '@nestjs/common';
import type { PaymentProviderId, PaymentType, RoutingMode } from './payment-provider';

/** One gateway's admin config, as stored in payment_gateways. */
export type GatewayConfig = {
  provider: PaymentProviderId;
  displayName: string;
  enabled: boolean;
  checkoutEnabled: boolean;
  priority: number;
  supportedCurrencies: string[];
  /** Empty = every country. */
  supportedCountries: string[];
  paymentTypes: PaymentType[];
  refundsEnabled: boolean;
  lastSuccessAt: string | null;
  lastWebhookAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  updatedAt: string | null;
  updatedByEmail: string | null;
};

export type CheckoutContext = {
  /** ISO 3166-1 alpha-2; null when unknown. */
  country: string | null;
  currency: string;
  /** Restrict to one payment type; omitted = any type the plan can be sold as. */
  paymentType?: PaymentType;
};

export type Resolution = {
  /** Eligible providers, the default first. */
  providers: PaymentProviderId[];
  default: PaymentProviderId | null;
  /** The buyer should be offered a choice (auto routing with more than one option). */
  choose: boolean;
};

export type IneligibleReason =
  | 'disabled'
  | 'checkout_disabled'
  | 'not_configured'
  | 'currency'
  | 'country'
  | 'payment_type';

/**
 * Why a gateway cannot take a NEW checkout in this context, or null when it
 * can. `configured` is whether the server holds its credentials.
 */
export function ineligibility(g: GatewayConfig, ctx: CheckoutContext, configured: boolean): IneligibleReason | null {
  if (!g.enabled) return 'disabled';
  if (!g.checkoutEnabled) return 'checkout_disabled';
  if (!configured) return 'not_configured';
  if (!g.supportedCurrencies.map((c) => c.toUpperCase()).includes(ctx.currency.toUpperCase())) return 'currency';
  if (g.supportedCountries.length) {
    // A country-restricted gateway needs a known country inside its list.
    if (!ctx.country || !g.supportedCountries.map((c) => c.toUpperCase()).includes(ctx.country.toUpperCase())) return 'country';
  }
  if (ctx.paymentType ? !g.paymentTypes.includes(ctx.paymentType) : g.paymentTypes.length === 0) return 'payment_type';
  return null;
}

/**
 * Pure routing: which gateways may take this checkout and which is the default.
 * Eligible gateways are ordered by priority (lower first). A routing mode that
 * names a gateway makes it the only option when it is eligible; when it is
 * not, routing falls back to auto so checkout still works.
 */
export function resolveGateways(
  gateways: GatewayConfig[],
  routing: RoutingMode,
  ctx: CheckoutContext,
  isConfigured: (p: PaymentProviderId) => boolean,
): Resolution {
  const eligible = gateways
    .filter((g) => ineligibility(g, ctx, isConfigured(g.provider)) === null)
    .sort((a, b) => a.priority - b.priority || a.provider.localeCompare(b.provider))
    .map((g) => g.provider);

  if (routing !== 'auto' && eligible.includes(routing)) {
    return { providers: [routing], default: routing, choose: false };
  }
  return { providers: eligible, default: eligible[0] ?? null, choose: eligible.length > 1 };
}

/** Injectable wrapper so services can be tested with a stub. */
@Injectable()
export class GatewayResolver {
  resolve(...args: Parameters<typeof resolveGateways>): Resolution {
    return resolveGateways(...args);
  }
}
