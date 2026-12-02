import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { FREE_TIERS } from './campaigns.repository';

export type Audience = 'free' | 'all' | 'creator' | 'pro' | 'business';
export const AUDIENCES: Audience[] = ['free', 'all', 'creator', 'pro', 'business'];

export type CampaignStatus = 'draft' | 'scheduled' | 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';

export interface CampaignRow {
  id: string;
  name: string;
  type: string;
  coupon_id: string | null;
  status: CampaignStatus;
  scheduled_for: string;
  skip_reason: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  description: string | null;
  subject: string | null;
  preview_text: string | null;
  headline: string | null;
  body: string | null;
  template: 'announcement' | 'offer' | null;
  cta_label: string | null;
  cta_path: string | null;
  audience: Audience | null;
  recurrence: 'none' | 'weekly';
  send_at: string | null;
  timezone: string | null;
  created_by: string | null;
  updated_at: string | null;
  cancelled_at: string | null;
  next_occurrence_id: string | null;
  locked_until: string | null;
  last_error: string | null;
}

export interface CouponLite {
  id: string;
  code: string;
  type: 'percentage' | 'free_trial' | 'free_credits';
  value: number;
  status: string;
  visibility: string;
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  used_count: number;
  applicable_plans: string[];
  description: string | null;
}

export interface RecipientRow {
  campaign_id: string;
  sent_at: string | null;
  delivered_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  error: string | null;
}

export type ListQuery = {
  q?: string;
  status?: string;
  type?: string;
  coupon?: 'with' | 'without';
  from?: string;
  to?: string;
  sort: 'newest' | 'oldest' | 'name' | 'volume';
  page: number;
  size: number;
};

const PAGE = 1000;
const RECIPIENT_COLS = 'campaign_id, sent_at, delivered_at, opened_at, clicked_at, error';

/** Data access for admin campaign management. Service role only. */
@Injectable()
export class CustomCampaignsRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() {
    return this.supabase.getClient();
  }

  private async pages<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data as T[] | null) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  /** Profiles query for an audience, with the same opt-out rules as the weekend offer. */
  private audienceQuery(audience: Audience, head = false) {
    let q = this.db
      .from('profiles')
      .select(head ? '*' : 'id, email, full_name', head ? { count: 'exact', head: true } : undefined)
      .not('email', 'is', null)
      .neq('email', '')
      .or('email_notifications_enabled.is.null,email_notifications_enabled.eq.true');
    if (audience === 'free') q = q.in('subscription_tier', [...FREE_TIERS]);
    else if (audience !== 'all') q = q.eq('subscription_tier', audience);
    return q;
  }

  async countAudience(audience: Audience): Promise<number> {
    const { count, error } = await this.audienceQuery(audience, true);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  async audiencePage(audience: Audience, offset: number, limit: number): Promise<{ id: string; email: string; full_name: string | null }[]> {
    const { data, error } = await this.audienceQuery(audience).order('created_at', { ascending: true }).range(offset, offset + limit - 1);
    if (error) throw new Error(error.message);
    return (data as unknown as { id: string; email: string; full_name: string | null }[]) ?? [];
  }

  async get(id: string): Promise<CampaignRow | null> {
    const { data, error } = await this.db.from('email_campaigns').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as CampaignRow | null) ?? null;
  }

  async insert(row: Partial<CampaignRow>): Promise<CampaignRow> {
    const { data, error } = await this.db.from('email_campaigns').insert(row).select('*').single();
    if (error) throw new Error(error.message);
    return data as CampaignRow;
  }

  /** Update only if the campaign is still in one of `from`; returns null when it was not. */
  async transition(id: string, from: CampaignStatus[], patch: Partial<CampaignRow>): Promise<CampaignRow | null> {
    const { data, error } = await this.db
      .from('email_campaigns')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .in('status', from)
      .select('*');
    if (error) throw new Error(error.message);
    return ((data as CampaignRow[] | null) ?? [])[0] ?? null;
  }

  async patch(id: string, patch: Partial<CampaignRow>): Promise<void> {
    const { error } = await this.db.from('email_campaigns').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error(error.message);
  }

  /** Take the sender lease for `ms`; false if another process holds it. */
  async lease(id: string, ms: number): Promise<boolean> {
    const now = new Date();
    const { data, error } = await this.db
      .from('email_campaigns')
      .update({ locked_until: new Date(now.getTime() + ms).toISOString() })
      .eq('id', id)
      .or(`locked_until.is.null,locked_until.lt.${now.toISOString()}`)
      .select('id');
    if (error) throw new Error(error.message);
    return ((data as unknown[] | null) ?? []).length > 0;
  }

  async release(id: string): Promise<void> {
    const { error } = await this.db.from('email_campaigns').update({ locked_until: null }).eq('id', id);
    if (error) throw new Error(error.message);
  }

  /** Admin campaigns whose send time has come. */
  async due(now: string): Promise<CampaignRow[]> {
    const { data, error } = await this.db
      .from('email_campaigns')
      .select('*')
      .eq('type', 'custom')
      .in('status', ['scheduled', 'running'])
      .lte('send_at', now)
      .order('send_at', { ascending: true })
      .limit(20);
    if (error) throw new Error(error.message);
    return (data as CampaignRow[]) ?? [];
  }

  /** Every campaign (the table is small: one row per campaign). */
  all(): Promise<CampaignRow[]> {
    return this.pages<CampaignRow>((f, t) => this.db.from('email_campaigns').select('*').order('scheduled_for', { ascending: false }).range(f, t));
  }

  async list(q: ListQuery): Promise<{ rows: CampaignRow[]; total: number }> {
    let query = this.db.from('email_campaigns').select('*', { count: 'exact' });
    if (q.q) query = query.ilike('name', `%${q.q.replace(/[%_,()]/g, ' ')}%`);
    if (q.status) query = q.status === 'scheduled' ? query.in('status', ['scheduled', 'pending']) : query.eq('status', q.status);
    if (q.type) query = q.type === 'automated' ? query.neq('type', 'custom') : q.type === 'recurring' ? query.eq('type', 'custom').eq('recurrence', 'weekly') : query.eq('type', 'custom').eq('recurrence', 'none');
    if (q.coupon === 'with') query = query.not('coupon_id', 'is', null);
    if (q.coupon === 'without') query = query.is('coupon_id', null);
    if (q.from) query = query.gte('scheduled_for', q.from);
    if (q.to) query = query.lte('scheduled_for', q.to);
    if (q.sort === 'name') query = query.order('name', { ascending: true });
    else query = query.order('scheduled_for', { ascending: q.sort === 'oldest' }).order('created_at', { ascending: q.sort === 'oldest' });
    const { data, error, count } = await query.range((q.page - 1) * q.size, q.page * q.size - 1);
    if (error) throw new Error(error.message);
    return { rows: (data as CampaignRow[]) ?? [], total: count ?? 0 };
  }

  recipientsFor(campaignIds: string[]): Promise<RecipientRow[]> {
    if (!campaignIds.length) return Promise.resolve([]);
    return this.pages<RecipientRow>((f, t) => this.db.from('email_campaign_recipients').select(RECIPIENT_COLS).in('campaign_id', campaignIds).range(f, t));
  }

  /** Recipient rows with any activity since `since` (for the chart and KPIs). */
  recipientsSince(since: string): Promise<RecipientRow[]> {
    return this.pages<RecipientRow>((f, t) =>
      this.db.from('email_campaign_recipients').select(RECIPIENT_COLS).or(`sent_at.gte.${since},created_at.gte.${since}`).range(f, t));
  }

  /** Whether the provider has ever reported a delivery / an open. */
  async everTracked(field: 'delivered_at' | 'opened_at'): Promise<boolean> {
    const { data, error } = await this.db.from('email_campaign_recipients').select('id').not(field, 'is', null).limit(1);
    if (error) throw new Error(error.message);
    return ((data as unknown[] | null) ?? []).length > 0;
  }

  /** Emails sent today across every campaign: the provider's quota is account-wide. */
  async sentSince(iso: string): Promise<number> {
    const { count, error } = await this.db.from('email_campaign_recipients').select('*', { count: 'exact', head: true }).gte('sent_at', iso);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  async coupons(ids?: string[]): Promise<CouponLite[]> {
    if (ids && !ids.length) return [];
    let q = this.db
      .from('coupons')
      .select('id, code, type, value, status, visibility, starts_at, expires_at, max_uses, used_count, applicable_plans, description');
    if (ids) q = q.in('id', ids);
    else q = q.eq('status', 'active');
    const { data, error } = await q.order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data as CouponLite[]) ?? [];
  }

  async audit(entry: { actor_id: string | null; actor_email: string | null; target_id: string | null; action: string; previous?: unknown; next?: unknown }) {
    const { error } = await this.db.from('admin_audit_log').insert({ ...entry, previous: entry.previous ?? null, next: entry.next ?? null });
    if (error) throw new Error(error.message);
  }

  async activity(id: string) {
    const { data, error } = await this.db
      .from('admin_audit_log')
      .select('action, actor_email, next, created_at')
      .eq('target_id', id)
      .like('action', 'campaign.%')
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) throw new Error(error.message);
    return (data ?? []) as { action: string; actor_email: string | null; next: unknown; created_at: string }[];
  }
}
