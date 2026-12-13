import { DEFAULT_GATEWAYS } from './gateway-config.service';
import { resolveGateways, type GatewayConfig } from './gateway-resolver';
import type { PaymentProviderId } from './payment-provider';

const dodo = (o: Partial<GatewayConfig> = {}): GatewayConfig => ({ ...DEFAULT_GATEWAYS[0], ...o });
const razorpay = (o: Partial<GatewayConfig> = {}): GatewayConfig => ({
  ...DEFAULT_GATEWAYS[1],
  enabled: true,
  checkoutEnabled: true,
  ...o,
});
const allConfigured = () => true;
const IN_INR = { country: 'IN', currency: 'INR' };
const US_INR = { country: 'US', currency: 'INR' };

describe('resolveGateways', () => {
  it('defaults (migration not run) route everyone to Dodo only, as before', () => {
    expect(resolveGateways(DEFAULT_GATEWAYS, 'auto', IN_INR, allConfigured)).toEqual({ providers: ['dodo'], default: 'dodo', choose: false });
  });

  it('scenario 1: Indian buyer with both gateways on gets both, ordered by priority, and may choose', () => {
    const r = resolveGateways([razorpay({ priority: 2 }), dodo({ priority: 1 })], 'auto', IN_INR, allConfigured);
    expect(r).toEqual({ providers: ['dodo', 'razorpay'], default: 'dodo', choose: true });
    const flipped = resolveGateways([razorpay({ priority: 1 }), dodo({ priority: 5 })], 'auto', IN_INR, allConfigured);
    expect(flipped.default).toBe('razorpay');
  });

  it('scenario 2: buyer outside Razorpay\'s countries sees only Dodo', () => {
    expect(resolveGateways([dodo(), razorpay()], 'auto', US_INR, allConfigured).providers).toEqual(['dodo']);
    // Unknown country cannot satisfy a country-restricted gateway.
    expect(resolveGateways([dodo(), razorpay()], 'auto', { country: null, currency: 'INR' }, allConfigured).providers).toEqual(['dodo']);
  });

  it('scenario 3: a disabled gateway (or one with checkout off) is not offered', () => {
    expect(resolveGateways([dodo(), razorpay({ enabled: false })], 'auto', IN_INR, allConfigured).providers).toEqual(['dodo']);
    expect(resolveGateways([dodo(), razorpay({ checkoutEnabled: false })], 'auto', IN_INR, allConfigured).providers).toEqual(['dodo']);
    expect(resolveGateways([dodo({ enabled: false }), razorpay()], 'auto', IN_INR, allConfigured).providers).toEqual(['razorpay']);
  });

  it('scenario 4: forced routing picks that gateway when eligible, and falls back to auto when not', () => {
    expect(resolveGateways([dodo(), razorpay()], 'razorpay', IN_INR, allConfigured)).toEqual({ providers: ['razorpay'], default: 'razorpay', choose: false });
    expect(resolveGateways([dodo(), razorpay()], 'razorpay', US_INR, allConfigured)).toEqual({ providers: ['dodo'], default: 'dodo', choose: false });
    expect(resolveGateways([dodo(), razorpay()], 'dodo', IN_INR, allConfigured).providers).toEqual(['dodo']);
  });

  it('scenario 5: nothing eligible returns no providers and no default', () => {
    const r = resolveGateways([dodo({ enabled: false }), razorpay({ enabled: false })], 'auto', IN_INR, allConfigured);
    expect(r).toEqual({ providers: [], default: null, choose: false });
    // Unsupported currency.
    expect(resolveGateways([dodo(), razorpay()], 'auto', { country: 'IN', currency: 'USD' }, allConfigured).providers).toEqual([]);
  });

  it('scenario 9: a gateway without server credentials (or a Dodo product) is never offered', () => {
    const only = (p: PaymentProviderId) => (id: PaymentProviderId) => id === p;
    expect(resolveGateways([dodo(), razorpay()], 'auto', IN_INR, only('dodo')).providers).toEqual(['dodo']);
    expect(resolveGateways([dodo(), razorpay()], 'razorpay', IN_INR, only('dodo')).default).toBe('dodo');
  });

  it('filters by payment type when one is requested', () => {
    const ctx = { ...IN_INR, paymentType: 'one_time' as const };
    expect(resolveGateways([dodo(), razorpay()], 'auto', ctx, allConfigured).providers).toEqual(['razorpay']);
  });
});
