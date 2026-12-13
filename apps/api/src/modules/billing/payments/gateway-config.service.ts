import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { SupabaseAdminService } from '../../../database/supabase-admin.service';
import type { GatewayConfig } from './gateway-resolver';
import {
  PAYMENT_TYPES,
  ROUTING_MODES,
  isProviderId,
  type PaymentProviderId,
  type PaymentType,
  type RoutingMode,
} from './payment-provider';

export type Actor = { id: string | null; email: string | null };

export type GatewayPatch = {
  enabled?: unknown;
  checkoutEnabled?: unknown;
  priority?: unknown;
  supportedCurrencies?: unknown;
  supportedCountries?: unknown;
  paymentTypes?: unknown;
  refundsEnabled?: unknown;
};

type Row = {
  provider: string;
  display_name: string;
  enabled: boolean;
  checkout_enabled: boolean;
  priority: number;
  supported_currencies: string[] | null;
  supported_countries: string[] | null;
  payment_types: string[] | null;
  refunds_enabled: boolean;
  last_success_at: string | null;
  last_webhook_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  updated_at: string | null;
  updated_by_email: string | null;
};

type Snapshot = { gateways: GatewayConfig[]; routing: RoutingMode; at: number; degraded: boolean };

/** Each API instance re-reads at most this often; an admin change on this instance clears it at once. */
const CACHE_MS = 15_000;

const empty = { lastSuccessAt: null, lastWebhookAt: null, lastError: null, lastErrorAt: null, lastTestAt: null, lastTestOk: null, updatedAt: null, updatedByEmail: null };

/**
 * Used when the 054 migration has not been run or the table cannot be read:
 * exactly the pre-Razorpay behaviour (Dodo only).
 */
export const DEFAULT_GATEWAYS: GatewayConfig[] = [
  { provider: 'dodo', displayName: 'Dodo Payments', enabled: true, checkoutEnabled: true, priority: 1, supportedCurrencies: ['INR'], supportedCountries: [], paymentTypes: ['subscription'], refundsEnabled: false, ...empty },
  { provider: 'razorpay', displayName: 'Razorpay', enabled: false, checkoutEnabled: false, priority: 2, supportedCurrencies: ['INR'], supportedCountries: ['IN'], paymentTypes: ['one_time'], refundsEnabled: true, ...empty },
];

const ISO2 = /^[A-Z]{2}$/;
const ISO4217 = /^[A-Z]{3}$/;

function toConfig(r: Row): GatewayConfig {
  return {
    provider: r.provider as PaymentProviderId,
    displayName: r.display_name,
    enabled: !!r.enabled,
    checkoutEnabled: !!r.checkout_enabled,
    priority: r.priority,
    supportedCurrencies: r.supported_currencies ?? [],
    supportedCountries: r.supported_countries ?? [],
    paymentTypes: (r.payment_types ?? []).filter((t): t is PaymentType => (PAYMENT_TYPES as readonly string[]).includes(t)),
    refundsEnabled: !!r.refunds_enabled,
    lastSuccessAt: r.last_success_at,
    lastWebhookAt: r.last_webhook_at,
    lastError: r.last_error,
    lastErrorAt: r.last_error_at,
    lastTestAt: r.last_test_at,
    lastTestOk: r.last_test_ok,
    updatedAt: r.updated_at,
    updatedByEmail: r.updated_by_email,
  };
}

function codeList(v: unknown, re: RegExp, field: string): string[] {
  if (!Array.isArray(v) || v.length > 250) throw new BadRequestException(`${field} must be a list.`);
  const out = [...new Set(v.map((x) => String(x).trim().toUpperCase()))];
  const bad = out.find((c) => !re.test(c));
  if (bad) throw new BadRequestException(`${field}: "${bad}" is not a valid code.`);
  return out;
}

/** Validate an admin patch into DB columns. Exported for tests. */
export function patchToColumns(patch: GatewayPatch): Record<string, unknown> {
  const cols: Record<string, unknown> = {};
  const bool = (v: unknown, field: string) => {
    if (typeof v !== 'boolean') throw new BadRequestException(`${field} must be true or false.`);
    return v;
  };
  if (patch.enabled !== undefined) cols.enabled = bool(patch.enabled, 'enabled');
  if (patch.checkoutEnabled !== undefined) cols.checkout_enabled = bool(patch.checkoutEnabled, 'checkoutEnabled');
  if (patch.refundsEnabled !== undefined) cols.refunds_enabled = bool(patch.refundsEnabled, 'refundsEnabled');
  if (patch.priority !== undefined) {
    const n = Number(patch.priority);
    if (!Number.isInteger(n) || n < 1 || n > 1000) throw new BadRequestException('priority must be a whole number from 1 to 1000.');
    cols.priority = n;
  }
  if (patch.supportedCurrencies !== undefined) {
    const list = codeList(patch.supportedCurrencies, ISO4217, 'supportedCurrencies');
    if (!list.length) throw new BadRequestException('At least one currency is required.');
    cols.supported_currencies = list;
  }
  if (patch.supportedCountries !== undefined) cols.supported_countries = codeList(patch.supportedCountries, ISO2, 'supportedCountries');
  if (patch.paymentTypes !== undefined) {
    if (!Array.isArray(patch.paymentTypes)) throw new BadRequestException('paymentTypes must be a list.');
    const list = [...new Set(patch.paymentTypes.map(String))];
    if (!list.length || list.some((t) => !(PAYMENT_TYPES as readonly string[]).includes(t))) {
      throw new BadRequestException(`paymentTypes must be some of: ${PAYMENT_TYPES.join(', ')}.`);
    }
    cols.payment_types = list;
  }
  if (!Object.keys(cols).length) throw new BadRequestException('Nothing to change.');
  return cols;
}

/**
 * Central payment-gateway configuration (Admin → Feature Management →
 * Payment Gateways). Read by checkout on every request through a short
 * cache; any admin change clears the cache and is audit-logged.
 */
@Injectable()
export class GatewayConfigService {
  private readonly logger = new Logger(GatewayConfigService.name);
  private snapshot: Snapshot | null = null;

  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  invalidate(): void {
    this.snapshot = null;
  }

  private async load(): Promise<Snapshot> {
    if (this.snapshot && Date.now() - this.snapshot.at < CACHE_MS) return this.snapshot;
    try {
      const [g, s] = await Promise.all([
        this.db.from('payment_gateways').select('*'),
        this.db.from('payment_settings').select('key, value').eq('key', 'default_routing').maybeSingle(),
      ]);
      if (g.error) throw new Error(g.error.message);
      const rows = ((g.data ?? []) as Row[]).filter((r) => isProviderId(r.provider)).map(toConfig);
      // A provider without a row keeps its safe default.
      const gateways = DEFAULT_GATEWAYS.map((d) => rows.find((r) => r.provider === d.provider) ?? d);
      const raw = (s.data as { value?: unknown } | null)?.value;
      const routing = (ROUTING_MODES as readonly string[]).includes(raw as string) ? (raw as RoutingMode) : 'auto';
      this.snapshot = { gateways, routing, at: Date.now(), degraded: false };
    } catch (err) {
      this.logger.warn(`payment_gateways unreadable, using defaults (Dodo only): ${err instanceof Error ? err.message : String(err)}`);
      this.snapshot = { gateways: DEFAULT_GATEWAYS, routing: 'auto', at: Date.now(), degraded: true };
    }
    return this.snapshot;
  }

  async getAll(): Promise<{ gateways: GatewayConfig[]; routing: RoutingMode; degraded: boolean }> {
    const s = await this.load();
    return { gateways: s.gateways, routing: s.routing, degraded: s.degraded };
  }

  async get(provider: PaymentProviderId): Promise<GatewayConfig> {
    const s = await this.load();
    const g = s.gateways.find((x) => x.provider === provider);
    if (!g) throw new NotFoundException(`Unknown payment gateway: ${provider}`);
    return g;
  }

  async update(actor: Actor, provider: string, patch: GatewayPatch): Promise<GatewayConfig> {
    if (!isProviderId(provider)) throw new NotFoundException(`Unknown payment gateway: ${provider}`);
    const cols = patchToColumns(patch ?? {});
    const previous = await this.get(provider);
    const { error } = await this.db
      .from('payment_gateways')
      .update({ ...cols, updated_at: new Date().toISOString(), updated_by: actor.id, updated_by_email: actor.email })
      .eq('provider', provider);
    if (error) throw new BadRequestException(`Could not save: ${error.message}`);
    this.invalidate();
    const next = await this.get(provider);
    await this.audit(actor, provider, 'gateway.update', pick(previous, cols), pick(next, cols));
    return next;
  }

  async setRouting(actor: Actor, mode: unknown): Promise<RoutingMode> {
    if (!(ROUTING_MODES as readonly string[]).includes(mode as string)) {
      throw new BadRequestException(`routing must be one of: ${ROUTING_MODES.join(', ')}.`);
    }
    const previous = (await this.load()).routing;
    const { error } = await this.db
      .from('payment_settings')
      .upsert({ key: 'default_routing', value: mode, updated_at: new Date().toISOString(), updated_by: actor.id, updated_by_email: actor.email });
    if (error) throw new BadRequestException(`Could not save: ${error.message}`);
    this.invalidate();
    await this.audit(actor, null, 'routing.update', { routing: previous }, { routing: mode });
    return mode as RoutingMode;
  }

  async auditLog(limit = 50) {
    const { data } = await this.db
      .from('payment_gateway_audit_log')
      .select('id, provider, action, previous, next, actor_email, created_at')
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 200));
    return data ?? [];
  }

  /** Health bookkeeping. Never throws: a stats write must not fail a payment. */
  async recordHealth(
    provider: PaymentProviderId,
    fields: Partial<Record<'last_success_at' | 'last_webhook_at' | 'last_error' | 'last_error_at' | 'last_test_at' | 'last_test_ok', unknown>>,
  ): Promise<void> {
    try {
      const { error } = await this.db.from('payment_gateways').update(fields).eq('provider', provider);
      if (error) throw new Error(error.message);
      this.invalidate();
    } catch (err) {
      this.logger.warn(`Could not record ${provider} health: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async recordTest(actor: Actor, provider: PaymentProviderId, ok: boolean, message: string): Promise<void> {
    await this.recordHealth(provider, { last_test_at: new Date().toISOString(), last_test_ok: ok });
    await this.audit(actor, provider, 'gateway.test_connection', null, { ok, message });
  }

  private async audit(actor: Actor, provider: string | null, action: string, previous: unknown, next: unknown): Promise<void> {
    try {
      const a = await this.db.from('payment_gateway_audit_log').insert({ provider, action, previous, next, actor_id: actor.id, actor_email: actor.email });
      if (a.error) throw new Error(a.error.message);
      const b = await this.db.from('admin_audit_log').insert({
        actor_id: actor.id, actor_email: actor.email, target_id: null, action: `payments.${action}`,
        previous: { provider, ...(previous as object) }, next: { provider, ...(next as object) },
      });
      if (b.error) throw new Error(b.error.message);
    } catch (err) {
      this.logger.error(`Payment config change (${action}) not fully audited: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const COLUMN_TO_FIELD: Record<string, keyof GatewayConfig> = {
  enabled: 'enabled',
  checkout_enabled: 'checkoutEnabled',
  priority: 'priority',
  supported_currencies: 'supportedCurrencies',
  supported_countries: 'supportedCountries',
  payment_types: 'paymentTypes',
  refunds_enabled: 'refundsEnabled',
};

function pick(g: GatewayConfig, cols: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(cols).map((c) => [COLUMN_TO_FIELD[c], g[COLUMN_TO_FIELD[c]]]));
}
