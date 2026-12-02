import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

export type CouponType = 'percentage' | 'free_trial' | 'free_credits';
export type CouponStatus = 'draft' | 'active' | 'paused' | 'expired' | 'exhausted';
export type CouponVisibility = 'public' | 'private';

export interface Coupon {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  status: CouponStatus;
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  used_count: number;
  max_uses_per_user: number;
  applicable_plans: string[];
  visibility: CouponVisibility;
  dodo_discount_id: string | null;
  description: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CouponRedemption {
  id: string;
  coupon_id: string;
  user_id: string | null;
  plan_id: string | null;
  discount_paise: number;
  redeemed_at: string;
}

@Injectable()
export class CouponsRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  /**
   * Codes are matched case-insensitively, matching the unique index on
   * upper(code) — a user typing "creator20" must find CREATOR20.
   */
  async findByCode(code: string): Promise<Coupon | null> {
    const { data, error } = await this.db
      .from('coupons')
      .select('*')
      .ilike('code', code.trim())
      .maybeSingle();

    if (error) throw new Error(error.message);
    return (data as Coupon) ?? null;
  }

  async findById(id: string): Promise<Coupon | null> {
    const { data, error } = await this.db
      .from('coupons')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return (data as Coupon) ?? null;
  }

  async list(): Promise<Coupon[]> {
    const { data, error } = await this.db
      .from('coupons')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as Coupon[]) ?? [];
  }

  /**
   * The best coupon worth advertising publicly, or null.
   *
   * Private codes are excluded on purpose — the whole point of that flag is
   * that they are handed out deliberately, never broadcast. Exhausted and
   * out-of-window coupons are excluded too, so a banner never offers a code
   * that will be rejected at checkout.
   */
  async findFeatured(): Promise<Coupon | null> {
    const now = new Date().toISOString();

    const { data, error } = await this.db
      .from('coupons')
      .select('*')
      .eq('status', 'active')
      .eq('visibility', 'public')
      .or(`starts_at.is.null,starts_at.lte.${now}`)
      .or(`expires_at.is.null,expires_at.gt.${now}`)
      // Best offer first, so a 30% code outranks a 10% one.
      .order('value', { ascending: false })
      .limit(10);

    if (error) throw new Error(error.message);

    const usable = (data as Coupon[] | null)?.find(
      (c) => c.max_uses === null || c.used_count < c.max_uses,
    );
    return usable ?? null;
  }

  async create(entry: Partial<Coupon>): Promise<Coupon> {
    const { data, error } = await this.db
      .from('coupons')
      .insert(entry)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return data as Coupon;
  }

  async update(id: string, patch: Partial<Coupon>): Promise<Coupon> {
    const { data, error } = await this.db
      .from('coupons')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return data as Coupon;
  }

  /** Codes already taken, for generation to avoid. Cheap: codes are short. */
  async existingCodes(): Promise<Set<string>> {
    const { data, error } = await this.db.from('coupons').select('code');
    if (error) throw new Error(error.message);
    return new Set((data ?? []).map((r) => String(r.code).toUpperCase()));
  }

  async delete(id: string): Promise<void> {
    const { error } = await this.db.from('coupons').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  /** How many times this user has already redeemed this coupon. */
  async countUserRedemptions(couponId: string, userId: string): Promise<number> {
    const { count, error } = await this.db
      .from('coupon_redemptions')
      .select('*', { count: 'exact', head: true })
      .eq('coupon_id', couponId)
      .eq('user_id', userId);

    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  /**
   * Claim one use of the coupon.
   *
   * Delegates to the RPC rather than reading then writing: a shared public
   * code is exactly the race that let users overspend credits — N concurrent
   * requests all read used_count, all see room, and all proceed. The RPC's
   * conditional UPDATE serialises them.
   *
   * Returns the new used_count, or null if the claim was refused (exhausted,
   * inactive, outside its window, or the user is at their per-user limit).
   */
  async redeemAtomic(
    couponId: string,
    userId: string,
    planId: string,
    discountPaise: number,
  ): Promise<number | null> {
    const { data, error } = await this.db.rpc('redeem_coupon_atomic', {
      p_coupon_id: couponId,
      p_user_id: userId,
      p_plan_id: planId,
      p_discount_paise: discountPaise,
    });

    if (error) throw new Error(error.message);
    return (data as number | null) ?? null;
  }

  async listRedemptions(couponId: string, limit = 100): Promise<CouponRedemption[]> {
    const { data, error } = await this.db
      .from('coupon_redemptions')
      .select('*')
      .eq('coupon_id', couponId)
      .order('redeemed_at', { ascending: false })
      .limit(limit);

    if (error) throw new Error(error.message);
    return (data as CouponRedemption[]) ?? [];
  }

  /** Totals for the admin detail view: how many redemptions, worth how much. */
  async getRedemptionSummary(couponId: string): Promise<{
    redemptions: number;
    discountPaise: number;
  }> {
    const { data, error } = await this.db
      .from('coupon_redemptions')
      .select('discount_paise')
      .eq('coupon_id', couponId);

    if (error) throw new Error(error.message);

    const rows = data ?? [];
    return {
      redemptions: rows.length,
      discountPaise: rows.reduce(
        (sum, r) => sum + ((r.discount_paise as number | null) ?? 0),
        0,
      ),
    };
  }

  /** Redemptions since `since` (all coupons), newest first. */
  async redemptionsSince(since: string) {
    const { data, error } = await this.db
      .from('coupon_redemptions')
      .select('coupon_id, user_id, plan_id, discount_paise, original_amount_paise, final_amount_paise, redeemed_at')
      .gte('redeemed_at', since)
      .order('redeemed_at', { ascending: false })
      .limit(100000);
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => ({
      couponId: r.coupon_id as string,
      userId: (r.user_id as string | null) ?? null,
      planId: (r.plan_id as string | null) ?? null,
      discountPaise: Number(r.discount_paise ?? 0),
      originalPaise: Number(r.original_amount_paise ?? 0),
      finalPaise: Number(r.final_amount_paise ?? 0),
      at: r.redeemed_at as string,
    }));
  }

  /** Paid billing transactions in [from, to). */
  async paidCheckoutCount(from: string, to: string): Promise<number> {
    const { count, error } = await this.db
      .from('billing_transactions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'paid')
      .gte('payment_date', from)
      .lt('payment_date', to);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  /** Name and email for the given users. */
  async people(ids: string[]): Promise<Record<string, { email: string | null; full_name: string | null }>> {
    const out: Record<string, { email: string | null; full_name: string | null }> = {};
    const unique = [...new Set(ids.filter(Boolean))];
    for (let i = 0; i < unique.length; i += 500) {
      const { data, error } = await this.db.from('profiles').select('id, email, full_name').in('id', unique.slice(i, i + 500));
      if (error) throw new Error(error.message);
      for (const p of data ?? []) out[p.id as string] = { email: (p.email as string | null) ?? null, full_name: (p.full_name as string | null) ?? null };
    }
    return out;
  }

  /** Every redemption of one coupon with amounts, newest first. */
  async redemptionHistory(couponId: string, limit = 5000) {
    const { data, error } = await this.db
      .from('coupon_redemptions')
      .select('id, user_id, plan_id, discount_paise, original_amount_paise, final_amount_paise, currency, redeemed_at')
      .eq('coupon_id', couponId)
      .order('redeemed_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  /** Record an admin action on a coupon in the shared admin audit log. */
  async audit(entry: { actor_id: string | null; actor_email: string | null; target_id: string; action: string; previous?: unknown; next?: unknown }) {
    const { error } = await this.db.from('admin_audit_log').insert({ ...entry, previous: entry.previous ?? null, next: entry.next ?? null });
    if (error) throw new Error(error.message);
  }

  /** Admin actions recorded for one coupon, newest first. */
  async activity(couponId: string) {
    const { data, error } = await this.db
      .from('admin_audit_log')
      .select('action, actor_email, previous, next, created_at')
      .eq('target_id', couponId)
      .like('action', 'coupon.%')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    return data ?? [];
  }
}
