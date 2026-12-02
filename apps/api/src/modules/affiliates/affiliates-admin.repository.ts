import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import type { CommissionTier } from './affiliate-program';
import type { AffiliateRow, CommissionRow, PayoutRow, ReferralRow } from './affiliate-analytics';

export type AdminPayout = PayoutRow & {
  payment_method: string;
  payment_details: string | null;
  paid_at: string | null;
  reviewed_at: string | null;
  admin_note: string | null;
  reference: string | null;
};

const PAGE = 1000;

/** Data access for the admin affiliate pages. Uses the service role. */
@Injectable()
export class AffiliatesAdminRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  /** Read every row of a query in pages of 1,000 (Supabase's row cap). */
  private async all<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data as T[] | null) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  async affiliates(): Promise<AffiliateRow[]> {
    const rows = await this.all<Omit<AffiliateRow, 'full_name' | 'avatar_url'>>((f, t) =>
      this.db.from('affiliates')
        // '*' rather than a column list, so the page still loads before
        // migration 045 adds commission_rate_override (it then reads as null).
        .select('*')
        .order('applied_at', { ascending: false }).range(f, t));
    const people = await this.people(rows.map((r) => r.user_id).filter((x): x is string => !!x));
    return rows.map((r) => ({
      ...r,
      commission_rate_override: r.commission_rate_override ?? null,
      email: r.email ?? (r.user_id ? people.get(r.user_id)?.email ?? null : null),
      full_name: r.user_id ? people.get(r.user_id)?.full_name ?? null : null,
      avatar_url: r.user_id ? people.get(r.user_id)?.avatar_url ?? null : null,
    }));
  }

  async affiliate(id: string): Promise<AffiliateRow | null> {
    return (await this.affiliates()).find((a) => a.id === id) ?? null;
  }

  referrals(affiliateId?: string): Promise<ReferralRow[]> {
    return this.all<ReferralRow>((f, t) => {
      let q = this.db.from('referrals').select('id, affiliate_id, referred_user_id, status, plan_id, created_at, converted_at');
      if (affiliateId) q = q.eq('affiliate_id', affiliateId);
      return q.order('created_at', { ascending: false }).range(f, t);
    });
  }

  commissions(affiliateId?: string): Promise<CommissionRow[]> {
    return this.all<CommissionRow>((f, t) => {
      let q = this.db.from('affiliate_commissions').select('id, affiliate_id, referral_id, amount_paise, commission_rate, plan_id, status, created_at');
      if (affiliateId) q = q.eq('affiliate_id', affiliateId);
      return q.order('created_at', { ascending: false }).range(f, t);
    });
  }

  payouts(affiliateId?: string): Promise<AdminPayout[]> {
    return this.all<AdminPayout>((f, t) => {
      let q = this.db.from('affiliate_payouts').select('*');
      if (affiliateId) q = q.eq('affiliate_id', affiliateId);
      return q.order('created_at', { ascending: false }).range(f, t);
    });
  }

  async payout(id: string): Promise<AdminPayout | null> {
    const { data, error } = await this.db.from('affiliate_payouts').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as AdminPayout | null) ?? null;
  }

  /** Move a payout from one status to another; returns null if it was no longer in `from`. */
  async transitionPayout(id: string, from: string[], patch: Record<string, unknown>): Promise<AdminPayout | null> {
    const { data, error } = await this.db
      .from('affiliate_payouts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .in('status', from)
      .select('*');
    if (error) throw new Error(error.message);
    return ((data as AdminPayout[] | null) ?? [])[0] ?? null;
  }

  async addPaid(affiliateId: string, paise: number) {
    const { data, error } = await this.db.from('affiliates').select('total_paid_paise').eq('id', affiliateId).single();
    if (error) throw new Error(error.message);
    const { error: e2 } = await this.db
      .from('affiliates')
      .update({ total_paid_paise: Number((data as { total_paid_paise: number }).total_paid_paise ?? 0) + paise, updated_at: new Date().toISOString() })
      .eq('id', affiliateId);
    if (e2) throw new Error(e2.message);
  }

  async people(ids: string[]) {
    const map = new Map<string, { email: string | null; full_name: string | null; avatar_url: string | null; subscription_tier: string | null }>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 200) {
      const { data, error } = await this.db
        .from('profiles')
        .select('id, email, full_name, avatar_url, subscription_tier')
        .in('id', unique.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const p of (data ?? []) as { id: string; email: string | null; full_name: string | null; avatar_url: string | null; subscription_tier: string | null }[]) map.set(p.id, p);
    }
    return map;
  }

  async profileByEmail(email: string): Promise<{ id: string; email: string } | null> {
    const { data, error } = await this.db.from('profiles').select('id, email').ilike('email', email).limit(1);
    if (error) throw new Error(error.message);
    return ((data ?? []) as { id: string; email: string }[])[0] ?? null;
  }

  async hasAffiliate(userId: string) {
    const { data, error } = await this.db.from('affiliates').select('id').eq('user_id', userId).limit(1);
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0;
  }

  async refCodeTaken(code: string) {
    const { data, error } = await this.db.from('affiliates').select('id').eq('ref_code', code).limit(1);
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0;
  }

  async createAffiliate(row: { user_id: string; ref_code: string; email: string; channel_url: string | null; commission_rate: number; commission_rate_override: number | null }) {
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('affiliates')
      .insert({ ...row, status: 'active', approved_at: now })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    return data as { id: string };
  }

  async updateAffiliate(id: string, patch: Record<string, unknown>) {
    const { data, error } = await this.db
      .from('affiliates')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id');
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown[]).length > 0;
  }

  /** Tiers from the table, or null if the table is missing or empty (migration 045 not run). */
  async tiers(): Promise<CommissionTier[] | null> {
    const { data, error } = await this.db
      .from('affiliate_commission_tiers')
      .select('id, name, min_conversions, max_conversions, rate')
      .order('min_conversions', { ascending: true });
    if (error || !data?.length) return null;
    return data as CommissionTier[];
  }

  async replaceTiers(tiers: CommissionTier[]) {
    const now = new Date().toISOString();
    const { error } = await this.db
      .from('affiliate_commission_tiers')
      .upsert(tiers.map((t, i) => ({ ...t, sort: i + 1, updated_at: now })), { onConflict: 'id' });
    if (error) throw new Error(error.message);
    const keep = tiers.map((t) => t.id);
    const { error: e2 } = await this.db
      .from('affiliate_commission_tiers')
      .delete()
      .not('id', 'in', `(${keep.map((k) => `"${k}"`).join(',')})`);
    if (e2) throw new Error(e2.message);
  }

  async audit(entry: { actor_id: string | null; actor_email: string | null; target_id: string | null; action: string; previous?: unknown; next?: unknown }) {
    const { error } = await this.db.from('admin_audit_log').insert({ ...entry, previous: entry.previous ?? null, next: entry.next ?? null });
    if (error) throw new Error(error.message);
  }

  async activity(targetIds: string[]) {
    if (!targetIds.length) return [];
    const { data, error } = await this.db
      .from('admin_audit_log')
      .select('action, actor_email, target_id, previous, next, created_at')
      .in('target_id', targetIds)
      .like('action', 'affiliate%')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    return data ?? [];
  }
}
