import { Injectable, Logger } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

function parseAmountPaise(amount: string | null | undefined): number {
  if (!amount || amount === 'Free') return 0;
  const num = parseFloat(amount.replace(/[₹$,\s]/g, ''));
  return isNaN(num) ? 0 : Math.round(num * 100);
}

@Injectable()
export class AdminRepository {
  private readonly logger = new Logger(AdminRepository.name);

  constructor(private readonly supabase: SupabaseAdminService) {}

  private get db() { return this.supabase.getClient(); }

  // ─── Users ───────────────────────────────────────────────────────────────

  async getOnlineUsers() {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { count } = await this.db
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .gte('last_seen_at', fiveMinutesAgo);
    return count ?? 0;
  }

  async getUserCounts() {
    const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
    const [r1, r2, r3] = await Promise.all([
      this.db.from('profiles').select('*', { count: 'exact', head: true }),
      this.db.from('profiles').select('*', { count: 'exact', head: true })
        .not('subscription_tier', 'in', '("free","starter")'),
      this.db.from('profiles').select('*', { count: 'exact', head: true })
        .gte('created_at', today),
    ]);
    return { total: r1.count ?? 0, paid: r2.count ?? 0, today: r3.count ?? 0 };
  }

  /**
   * Sign-ups per calendar month (UTC) for the last 6 months, current month
   * included. Months with no sign-ups are returned as 0 so the chart's
   * timeline stays continuous. `paid` = of those sign-ups, how many are on a
   * paid plan now.
   */
  async getUserGrowthByMonth(now = new Date()) {
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));

    const { data } = await this.db
      .from('profiles')
      .select('created_at, subscription_tier')
      .gte('created_at', start.toISOString())
      .order('created_at');

    const months = new Map<string, { key: string; month: string; total: number; paid: number }>();
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
      const key = d.toISOString().slice(0, 7);
      months.set(key, { key, month: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`, total: 0, paid: 0 });
    }
    for (const u of data ?? []) {
      const bucket = months.get(String(u.created_at).slice(0, 7));
      if (!bucket) continue;
      bucket.total++;
      const tier = u.subscription_tier as string | null;
      if (tier && !['free', 'starter'].includes(tier)) bucket.paid++;
    }
    return [...months.values()];
  }

  /**
   * Newest accounts, with how each one signed up. The method lives on the
   * Supabase auth user (app_metadata.provider = the first sign-in method:
   * "email", "google", "phone"; `providers` = every method linked since).
   */
  async getRecentUsers(limit = 10) {
    const { data } = await this.db
      .from('profiles')
      .select('id, email, full_name, subscription_tier, credits, created_at, country')
      .order('created_at', { ascending: false })
      .limit(limit);
    return this.withSignupMethods((data ?? []) as { id: string }[]);
  }

  /**
   * One page of users, newest first, optionally filtered by email or name
   * (case-insensitive). Returns the page plus the total matching count.
   */
  async listUsers(opts: { page: number; pageSize: number; q?: string }) {
    const from = (opts.page - 1) * opts.pageSize;
    let query = this.db
      .from('profiles')
      .select('id, email, full_name, subscription_tier, credits, created_at, country', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, from + opts.pageSize - 1);
    // Strip characters that have meaning in PostgREST filters / LIKE patterns.
    const q = (opts.q ?? '').replace(/[%_,()*\\]/g, ' ').trim();
    if (q) query = query.or(`email.ilike.%${q}%,full_name.ilike.%${q}%`);
    const { data, count, error } = await query;
    if (error) throw new Error(error.message);
    return { items: await this.withSignupMethods((data ?? []) as { id: string }[]), total: count ?? 0 };
  }

  private withSignupMethods<T extends { id: string }>(rows: T[]) {
    return Promise.all(
      rows.map(async (row) => {
        try {
          const { data: auth } = await this.db.auth.admin.getUserById(row.id);
          const meta = (auth?.user?.app_metadata ?? {}) as { provider?: string; providers?: string[] };
          return { ...row, signup_method: meta.provider ?? null, providers: meta.providers ?? (meta.provider ? [meta.provider] : []) };
        } catch {
          return { ...row, signup_method: null, providers: [] as string[] };
        }
      }),
    );
  }



  // ─── Revenue ─────────────────────────────────────────────────────────────

  async getRevenueSummary() {
    const { data } = await this.db
      .from('billing_transactions')
      .select('amount, billing_period, payment_date, plan_id')
      .eq('status', 'paid');

    const transactions = data ?? [];
    const totalPaise = transactions.reduce((s, t) => s + parseAmountPaise(t.amount as string | null), 0);

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const monthly = transactions
      .filter((t) => (t.payment_date as string | null) != null && (t.payment_date as string) >= thirtyDaysAgo)
      .reduce((s, t) => s + parseAmountPaise(t.amount as string | null), 0);

    const byMonth: Record<string, number> = {};
    transactions.forEach((t) => {
      if (!t.payment_date) return;
      // YYYY-MM (UTC): sortable, and the web formats it for display.
      const m = new Date(t.payment_date as string).toISOString().slice(0, 7);
      byMonth[m] = (byMonth[m] ?? 0) + parseAmountPaise(t.amount as string | null);
    });

    const byPlan: Record<string, number> = {};
    transactions.forEach((t) => {
      const plan = (t.plan_id as string | null) ?? 'unknown';
      byPlan[plan] = (byPlan[plan] ?? 0) + parseAmountPaise(t.amount as string | null);
    });

    return { totalPaise, monthlyPaise: monthly, byMonth, byPlan, transactionCount: transactions.length };
  }

  async getRecentTransactions(limit = 10) {
    const { data } = await this.db
      .from('billing_transactions')
      .select('id, invoice_number, plan_id, amount, billing_period, payment_date, user_id')
      .order('payment_date', { ascending: false })
      .limit(limit);
    return data ?? [];
  }

  /** Paid transactions, newest first, with the payer's email/name. Search matches invoice, plan or period. */
  async listTransactions(opts: { page: number; pageSize: number; q?: string }) {
    const from = (opts.page - 1) * opts.pageSize;
    let query = this.db
      .from('billing_transactions')
      .select('id, invoice_number, plan_id, amount, billing_period, payment_date, user_id', { count: 'exact' })
      .eq('status', 'paid')
      .order('payment_date', { ascending: false })
      .range(from, from + opts.pageSize - 1);
    const q = (opts.q ?? '').replace(/[%_,()*\\]/g, ' ').trim();
    if (q) query = query.or(`invoice_number.ilike.%${q}%,plan_id.ilike.%${q}%,billing_period.ilike.%${q}%`);
    const { data, count, error } = await query;
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { user_id: string | null }[];
    const ids = [...new Set(rows.map((r) => r.user_id).filter((v): v is string => !!v))];
    const people: Record<string, { email: string | null; full_name: string | null }> = {};
    if (ids.length) {
      const { data: profiles } = await this.db.from('profiles').select('id, email, full_name').in('id', ids);
      (profiles ?? []).forEach((p) => {
        people[p.id as string] = { email: (p.email as string | null) ?? null, full_name: (p.full_name as string | null) ?? null };
      });
    }
    const items = rows.map((r) => ({ ...r, email: (r.user_id && people[r.user_id]?.email) || null, full_name: (r.user_id && people[r.user_id]?.full_name) || null }));
    return { items, total: count ?? 0 };
  }

  /** One customer for the transaction popup: profile, current subscription, every transaction. */
  async getCustomerBilling(userId: string) {
    const [profile, sub, tx] = await Promise.all([
      this.db.from('profiles').select('id, email, full_name, subscription_tier, credits, created_at, country').eq('id', userId).maybeSingle(),
      this.db.from('user_subscriptions').select('plan_id, status, current_period_end, cancelled_at, created_at').eq('user_id', userId).maybeSingle(),
      this.db
        .from('billing_transactions')
        .select('id, invoice_number, plan_id, amount, billing_period, payment_date, status')
        .eq('user_id', userId)
        .order('payment_date', { ascending: false })
        .limit(200),
    ]);
    if (!profile.data) return null;
    const [withMethod] = await this.withSignupMethods([profile.data as { id: string }]);
    const transactions = tx.data ?? [];
    const paidPaise = transactions.filter((t) => t.status === 'paid').reduce((s, t) => s + parseAmountPaise(t.amount as string | null), 0);
    return { user: withMethod, subscription: sub.data ?? null, transactions, totalPaidRupees: Math.round(paidPaise / 100) };
  }

  // ─── Subscriptions ───────────────────────────────────────────────────────

  async getSubscriptionStats() {
    const { data: subs } = await this.db
      .from('user_subscriptions')
      .select('status, plan_id');

    const all = subs ?? [];
    const active = all.filter((s) => s.status === 'active');
    const byPlan: Record<string, number> = {};
    active.forEach((s) => {
      const plan = (s.plan_id as string | null) ?? 'unknown';
      byPlan[plan] = (byPlan[plan] ?? 0) + 1;
    });

    return {
      active: active.length,
      cancelled: all.filter((s) => s.status === 'cancelled').length,
      byPlan,
    };
  }

  // ─── Videos & Clips ──────────────────────────────────────────────────────

  async getVideoStats() {
    const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();

    const [r1, r2, sizeRes] = await Promise.all([
      this.db.from('videos').select('*', { count: 'exact', head: true }),
      this.db.from('videos').select('*', { count: 'exact', head: true }).gte('created_at', today),
      this.db.from('videos').select('file_size_bytes, duration_seconds').not('file_size_bytes', 'is', null),
    ]);

    const sizeData = sizeRes.data ?? [];
    const totalBytes = sizeData.reduce((s, v) => s + ((v.file_size_bytes as number | null) ?? 0), 0);
    const totalDuration = sizeData.reduce((s, v) => s + ((v.duration_seconds as number | null) ?? 0), 0);
    const avgDuration = sizeData.length > 0 ? Math.round(totalDuration / sizeData.length) : 0;

    return { total: r1.count ?? 0, today: r2.count ?? 0, totalBytes, avgDurationSecs: avgDuration };
  }

  /**
   * Deletion counts, split by who did it.
   *
   * Read from video_deletions rather than videos: a deleted video's row is
   * hard-deleted, so this table is the only surviving record. Anything removed
   * before that table existed is not counted — there is no way to recover it.
   */
  async getVideoDeletionStats() {
    const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();

    const [totalRes, todayRes, retentionRes] = await Promise.all([
      this.db.from('video_deletions').select('*', { count: 'exact', head: true }),
      this.db
        .from('video_deletions')
        .select('*', { count: 'exact', head: true })
        .gte('deleted_at', today),
      this.db
        .from('video_deletions')
        .select('*', { count: 'exact', head: true })
        .eq('reason', 'retention'),
    ]);

    const total = totalRes.count ?? 0;
    const byRetention = retentionRes.count ?? 0;

    return {
      total,
      today: todayRes.count ?? 0,
      byRetention,
      // Everything not attributed to the sweep was the owner's own doing.
      byUser: Math.max(0, total - byRetention),
    };
  }

  /**
   * Deletion-notice emails sent by the Starter retention sweep.
   *
   * Counted from retention_notices rather than videos.retention_warning_sent_at:
   * a warned video is deleted a grace period later and takes its stamp with it,
   * so the stamp can only ever show pending warnings, never a running total.
   */
  async getRetentionNoticeStats() {
    const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();

    const [totalRes, todayRes, coverageRes] = await Promise.all([
      this.db.from('retention_notices').select('*', { count: 'exact', head: true }),
      this.db
        .from('retention_notices')
        .select('*', { count: 'exact', head: true })
        .gte('sent_at', today),
      this.db.from('retention_notices').select('video_count'),
    ]);

    const videosCovered = (coverageRes.data ?? []).reduce(
      (sum, row) => sum + ((row.video_count as number | null) ?? 0),
      0,
    );

    return {
      total: totalRes.count ?? 0,
      today: todayRes.count ?? 0,
      videosCovered,
    };
  }

  async getClipStats() {
    const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
    const [r1, r2] = await Promise.all([
      this.db.from('clips').select('*', { count: 'exact', head: true }),
      this.db.from('clips').select('*', { count: 'exact', head: true }).gte('created_at', today),
    ]);
    return { total: r1.count ?? 0, today: r2.count ?? 0 };
  }

  /** Clip counts grouped by user, joined with profile name/email, sorted highest first. */
  async getClipsByUser(limit = 50) {
    const { data: clips } = await this.db.from('clips').select('user_id');
    const rows = clips ?? [];

    const counts = new Map<string, number>();
    for (const row of rows) {
      const userId = row.user_id as string;
      counts.set(userId, (counts.get(userId) ?? 0) + 1);
    }

    const topUserIds = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([userId]) => userId);

    if (topUserIds.length === 0) return [];

    const { data: profiles } = await this.db
      .from('profiles')
      .select('id, email, full_name, subscription_tier')
      .in('id', topUserIds);

    const profileMap = new Map((profiles ?? []).map((p) => [p.id as string, p]));

    return topUserIds.map((userId) => {
      const profile = profileMap.get(userId);
      return {
        userId,
        email: (profile?.email as string) ?? 'Unknown',
        fullName: (profile?.full_name as string | null) ?? null,
        subscriptionTier: (profile?.subscription_tier as string) ?? 'free',
        clipCount: counts.get(userId) ?? 0,
      };
    });
  }

  // ─── Affiliates ──────────────────────────────────────────────────────────

  async getAffiliateStats() {
    const { data: affiliates } = await this.db
      .from('affiliates')
      .select('id, status, total_referrals, total_conversions, total_earnings_paise, email, ref_code')
      .order('total_conversions', { ascending: false });

    const all = affiliates ?? [];
    const active = all.filter((a) => a.status === 'active');
    const totalReferrals = all.reduce((s, a) => s + ((a.total_referrals as number | null) ?? 0), 0);
    const totalRevenuePaise = all.reduce((s, a) => s + ((a.total_earnings_paise as number | null) ?? 0), 0);
    const top = all.slice(0, 5).map((a) => ({
      email: (a.email as string | null) ?? (a.ref_code as string | null) ?? '',
      conversions: (a.total_conversions as number | null) ?? 0,
      earningsPaise: (a.total_earnings_paise as number | null) ?? 0,
    }));

    return { total: all.length, active: active.length, totalReferrals, totalRevenuePaise, top };
  }

  // ─── Audit Logs ──────────────────────────────────────────────────────────

  async getAuditLogs(limit = 100, days = 30) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const [signupsRes, videosRes, billingRes, pubsRes, channelsRes, connectionsRes, failedJobsRes] =
      await Promise.all([
        // New user signups
        this.db
          .from('profiles')
          .select('id, email, full_name, subscription_tier, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // Video uploads
        this.db
          .from('videos')
          .select('id, user_id, title, status, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // Billing / payment events
        this.db
          .from('billing_transactions')
          .select('id, user_id, plan_id, amount, status, payment_date, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // Clip publications
        this.db
          .from('clip_publications')
          .select('id, user_id, platform, status, error_message, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // YouTube channels connected
        this.db
          .from('youtube_channels')
          .select('id, user_id, channel_name, channel_url, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // Platform connections (YouTube OAuth, Instagram, etc.)
        this.db
          .from('platform_connections')
          .select('id, user_id, platform, account_name, auth_status, created_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),

        // Failed processing jobs
        this.db
          .from('processing_jobs')
          .select('id, user_id, job_type, status, error_message, created_at')
          .eq('status', 'failed')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .limit(limit),
      ]);

    type AuditEntry = {
      id: string;
      ts: string;
      actor: string;
      action: string;
      detail: string;
      category: 'user' | 'video' | 'billing' | 'publish' | 'channel' | 'error';
      severity: 'info' | 'success' | 'warning' | 'error';
    };

    const entries: AuditEntry[] = [];

    for (const s of signupsRes.data ?? []) {
      entries.push({
        id: `signup-${s.id}`,
        ts: s.created_at as string,
        actor: (s.email as string) ?? 'Unknown',
        action: 'User signed up',
        detail: `${(s.full_name as string) ?? 'No name'} · tier: ${(s.subscription_tier as string) ?? 'free'}`,
        category: 'user',
        severity: 'info',
      });
    }

    for (const v of videosRes.data ?? []) {
      const status = v.status as string;
      entries.push({
        id: `video-${v.id}`,
        ts: v.created_at as string,
        actor: v.user_id as string,
        action: `Video ${status === 'failed' ? 'failed' : 'uploaded'}`,
        detail: (v.title as string) ?? 'Untitled',
        category: 'video',
        severity: status === 'failed' ? 'error' : 'info',
      });
    }

    for (const b of billingRes.data ?? []) {
      entries.push({
        id: `billing-${b.id}`,
        ts: (b.payment_date as string) ?? (b.created_at as string),
        actor: b.user_id as string,
        action: 'Payment received',
        detail: `${b.amount} · plan: ${b.plan_id}`,
        category: 'billing',
        severity: 'success',
      });
    }

    for (const p of pubsRes.data ?? []) {
      const status = p.status as string;
      entries.push({
        id: `pub-${p.id}`,
        ts: p.created_at as string,
        actor: p.user_id as string,
        action: `Clip ${status === 'posted' ? 'published' : status === 'failed' ? 'publish failed' : 'queued for publish'}`,
        detail: `Platform: ${p.platform}${p.error_message ? ` · ${p.error_message}` : ''}`,
        category: 'publish',
        severity: status === 'failed' ? 'error' : status === 'posted' ? 'success' : 'info',
      });
    }

    for (const c of channelsRes.data ?? []) {
      entries.push({
        id: `channel-${c.id}`,
        ts: c.created_at as string,
        actor: c.user_id as string,
        action: 'YouTube channel connected',
        detail: (c.channel_name as string) ?? (c.channel_url as string),
        category: 'channel',
        severity: 'info',
      });
    }

    for (const conn of connectionsRes.data ?? []) {
      entries.push({
        id: `conn-${conn.id}`,
        ts: conn.created_at as string,
        actor: conn.user_id as string,
        action: `${conn.platform} account connected`,
        detail: (conn.account_name as string) ?? `auth: ${conn.auth_status}`,
        category: 'channel',
        severity: 'info',
      });
    }

    for (const j of failedJobsRes.data ?? []) {
      entries.push({
        id: `job-${j.id}`,
        ts: j.created_at as string,
        actor: j.user_id as string,
        action: `Job failed: ${j.job_type}`,
        detail: (j.error_message as string) ?? 'No error message',
        category: 'error',
        severity: 'error',
      });
    }

    // Sort by timestamp descending and cap
    entries.sort((a, b) => (a.ts > b.ts ? -1 : 1));

    return {
      entries: entries.slice(0, limit),
      total: entries.length,
    };
  }

  // ─── Analytics ───────────────────────────────────────────────────────────

  async getAnalytics(days = 30) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const [signupsRes, videosRes, clipsRes, jobsRes, pubsRes] = await Promise.all([
      this.db.from('profiles').select('created_at').gte('created_at', since).order('created_at'),
      this.db.from('videos').select('created_at, status').gte('created_at', since).order('created_at'),
      this.db.from('clips').select('created_at, status, ai_score').gte('created_at', since).order('created_at'),
      this.db.from('processing_jobs').select('created_at, status, job_type').gte('created_at', since),
      this.db.from('clip_publications').select('created_at, status, platform').gte('created_at', since),
    ]);

    // Build daily buckets
    function bucketByDay<T extends { created_at: string }>(
      rows: T[],
      key: (r: T) => number = () => 1,
    ): { date: string; value: number }[] {
      const map = new Map<string, number>();
      for (const r of rows) {
        const d = (r.created_at as string).slice(0, 10);
        map.set(d, (map.get(d) ?? 0) + key(r));
      }
      // Fill all days in range
      const result: { date: string; value: number }[] = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        result.push({ date: d, value: map.get(d) ?? 0 }); // YYYY-MM-DD (UTC); sorts correctly across years
      }
      return result;
    }

    const signupsByDay = bucketByDay(signupsRes.data ?? []);
    const videosByDay  = bucketByDay(videosRes.data ?? []);
    const clipsByDay   = bucketByDay(clipsRes.data ?? []);

    // Clip status distribution
    const clipStatusMap: Record<string, number> = {};
    for (const c of clipsRes.data ?? []) {
      const s = (c.status as string) ?? 'unknown';
      clipStatusMap[s] = (clipStatusMap[s] ?? 0) + 1;
    }

    // Video status distribution
    const videoStatusMap: Record<string, number> = {};
    for (const v of videosRes.data ?? []) {
      const s = (v.status as string) ?? 'unknown';
      videoStatusMap[s] = (videoStatusMap[s] ?? 0) + 1;
    }

    // Processing job breakdown by type
    const jobTypeMap: Record<string, number> = {};
    const jobStatusMap: Record<string, number> = {};
    for (const j of jobsRes.data ?? []) {
      const t = (j.job_type as string) ?? 'unknown';
      const s = (j.status as string) ?? 'unknown';
      jobTypeMap[t] = (jobTypeMap[t] ?? 0) + 1;
      jobStatusMap[s] = (jobStatusMap[s] ?? 0) + 1;
    }

    // Publications by platform + status
    const pubPlatformMap: Record<string, number> = {};
    const pubStatusMap: Record<string, number> = {};
    for (const p of pubsRes.data ?? []) {
      const platform = (p.platform as string) ?? 'unknown';
      const status   = (p.status as string) ?? 'unknown';
      pubPlatformMap[platform] = (pubPlatformMap[platform] ?? 0) + 1;
      pubStatusMap[status]     = (pubStatusMap[status] ?? 0) + 1;
    }

    // Avg viral score of completed clips
    const scoredClips = (clipsRes.data ?? []).filter((c) => (c.ai_score as number | null) != null);
    const avgScore = scoredClips.length > 0
      ? +(scoredClips.reduce((s, c) => s + ((c.ai_score as number) ?? 0), 0) / scoredClips.length * 100).toFixed(1)
      : null;

    return {
      days,
      signupsByDay,
      videosByDay,
      clipsByDay,
      clipStatus: Object.entries(clipStatusMap).map(([name, value]) => ({ name, value })),
      videoStatus: Object.entries(videoStatusMap).map(([name, value]) => ({ name, value })),
      jobTypes: Object.entries(jobTypeMap).map(([name, value]) => ({ name, value })),
      jobStatus: Object.entries(jobStatusMap).map(([name, value]) => ({ name, value })),
      publications: Object.entries(pubPlatformMap).map(([name, value]) => ({ name, value })),
      pubStatus: Object.entries(pubStatusMap).map(([name, value]) => ({ name, value })),
      avgViralScore: avgScore,
      totals: {
        signups: signupsRes.data?.length ?? 0,
        videos:  videosRes.data?.length ?? 0,
        clips:   clipsRes.data?.length ?? 0,
        jobs:    jobsRes.data?.length ?? 0,
        pubs:    pubsRes.data?.length ?? 0,
      },
    };
  }

  // ─── Top Creators (connected user channels) ──────────────────────────────

  async getTopCreators(limit = 50) {
    // Fetch connected channels with user email
    const { data: channels } = await this.db
      .from('youtube_channels')
      .select('id, user_id, channel_name, channel_url, thumbnail_url, is_trial_channel, created_at')
      .order('created_at', { ascending: false })
      .limit(200);

    if (!channels || channels.length === 0) return [];

    const userIds = [...new Set((channels as { user_id: string }[]).map((c) => c.user_id))];

    // Fetch profiles (email + tier) for those users
    const { data: profiles } = await this.db
      .from('profiles')
      .select('id, email, subscription_tier, credits')
      .in('id', userIds);

    // Count videos per user
    const { data: videoCounts } = await this.db
      .from('videos')
      .select('user_id')
      .in('user_id', userIds);

    // Count clips per user
    const { data: clipCounts } = await this.db
      .from('clips')
      .select('user_id')
      .in('user_id', userIds);

    const profileMap = new Map((profiles ?? []).map((p) => [p.id as string, p]));
    const videoMap = new Map<string, number>();
    const clipMap = new Map<string, number>();

    for (const v of videoCounts ?? []) {
      const uid = v.user_id as string;
      videoMap.set(uid, (videoMap.get(uid) ?? 0) + 1);
    }
    for (const c of clipCounts ?? []) {
      const uid = c.user_id as string;
      clipMap.set(uid, (clipMap.get(uid) ?? 0) + 1);
    }

    const result = (channels as {
      id: string;
      user_id: string;
      channel_name: string;
      channel_url: string;
      thumbnail_url: string | null;
      is_trial_channel: boolean;
      created_at: string;
    }[]).map((ch) => {
      const profile = profileMap.get(ch.user_id);
      return {
        id: ch.id,
        channelName: ch.channel_name,
        channelUrl: ch.channel_url,
        thumbnailUrl: ch.thumbnail_url,
        isTrial: ch.is_trial_channel,
        connectedAt: ch.created_at,
        userEmail: (profile?.email as string | null) ?? null,
        tier: (profile?.subscription_tier as string | null) ?? 'free',
        credits: (profile?.credits as number | null) ?? 0,
        videoCount: videoMap.get(ch.user_id) ?? 0,
        clipCount: clipMap.get(ch.user_id) ?? 0,
      };
    });

    // Sort by clip count desc
    result.sort((a, b) => b.clipCount - a.clipCount);
    return result.slice(0, limit);
  }

  // ─── Errors ──────────────────────────────────────────────────────────────

  async getRecentErrors(limit = 50) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [jobsRes, pubsRes, failedVideosRes] = await Promise.all([
      // Failed processing jobs with error messages.
      // processing_jobs has no updated_at column — completed_at is the
      // timestamp written when a job is marked failed.
      this.db
        .from('processing_jobs')
        .select('id, job_type, error_message, attempts, created_at, completed_at')
        .eq('status', 'failed')
        .not('error_message', 'is', null)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(limit),

      // Failed clip publications
      this.db
        .from('clip_publications')
        .select('id, platform, error_message, created_at, updated_at')
        .eq('status', 'failed')
        .not('error_message', 'is', null)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(limit),

      // Videos stuck in failed state
      this.db
        .from('videos')
        .select('id, title, status, created_at, updated_at')
        .eq('status', 'failed')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(limit),
    ]);

    // Each source degrades independently — one bad query shouldn't blank the
    // whole page. But it must not vanish silently either: a stale column name
    // here previously dropped every worker error from this list with no
    // outward sign that anything was wrong.
    for (const [source, res] of [
      ['processing_jobs', jobsRes],
      ['clip_publications', pubsRes],
      ['videos', failedVideosRes],
    ] as const) {
      if (res.error) {
        this.logger.error(
          `getRecentErrors: ${source} query failed — results omitted: ${res.error.message}`,
        );
      }
    }

    type ErrorEntry = {
      id: string;
      level: 'error' | 'warning' | 'info';
      message: string;
      service: string;
      count: number;
      lastSeen: string;
    };

    const entries: ErrorEntry[] = [];

    // Group repeated processing job errors by message
    const jobErrors = new Map<string, { count: number; lastSeen: string; id: string; service: string }>();
    for (const j of jobsRes.data ?? []) {
      const msg = (j.error_message as string) ?? 'Unknown error';
      const service = (j.job_type as string) ?? 'worker';
      const key = `${service}::${msg}`;
      const existing = jobErrors.get(key);
      const ts = (j.completed_at as string) ?? (j.created_at as string);
      if (!existing || ts > existing.lastSeen) {
        jobErrors.set(key, { count: (existing?.count ?? 0) + 1, lastSeen: ts, id: j.id as string, service });
      } else {
        existing.count++;
      }
    }
    for (const [key, v] of jobErrors) {
      const msg = key.split('::').slice(1).join('::');
      entries.push({ id: v.id, level: 'error', message: msg, service: v.service, count: v.count, lastSeen: v.lastSeen });
    }

    // Group publication errors by message+platform
    const pubErrors = new Map<string, { count: number; lastSeen: string; id: string; platform: string }>();
    for (const p of pubsRes.data ?? []) {
      const msg = (p.error_message as string) ?? 'Publish failed';
      const platform = (p.platform as string) ?? 'platform';
      const key = `${platform}::${msg}`;
      const existing = pubErrors.get(key);
      const ts = (p.updated_at as string) ?? (p.created_at as string);
      if (!existing || ts > existing.lastSeen) {
        pubErrors.set(key, { count: (existing?.count ?? 0) + 1, lastSeen: ts, id: p.id as string, platform });
      } else {
        existing.count++;
      }
    }
    for (const [key, v] of pubErrors) {
      const msg = key.split('::').slice(1).join('::');
      entries.push({ id: v.id, level: 'warning', message: `[${v.platform}] ${msg}`, service: 'publishing', count: v.count, lastSeen: v.lastSeen });
    }

    // Failed videos (no error_message column, just count)
    const failedVideos = failedVideosRes.data ?? [];
    if (failedVideos.length > 0) {
      entries.push({
        id: 'failed-videos',
        level: 'warning',
        message: `${failedVideos.length} video(s) stuck in failed status`,
        service: 'video-processor',
        count: failedVideos.length,
        lastSeen: (failedVideos[0]?.updated_at as string) ?? (failedVideos[0]?.created_at as string) ?? new Date().toISOString(),
      });
    }

    // Sort by lastSeen desc
    entries.sort((a, b) => (a.lastSeen > b.lastSeen ? -1 : 1));

    return {
      entries: entries.slice(0, limit),
      summary: {
        errors: entries.filter((e) => e.level === 'error').length,
        warnings: entries.filter((e) => e.level === 'warning').length,
        total: entries.length,
      },
    };
  }

  // ─── Credit usage ────────────────────────────────────────────────────────

  async getCreditUsageStats() {
    const { data } = await this.db
      .from('credit_transactions')
      .select('amount, created_at')
      .lt('amount', 0);

    const totalUsed = (data ?? []).reduce((s, t) => s + Math.abs((t.amount as number | null) ?? 0), 0);
    return { totalCreditsUsed: totalUsed, totalTransactions: (data ?? []).length };
  }

  // ─── Executive dashboard (real data only) ───────────────────────────────

  /** Rows created since `since` (ISO) for daily bucketing. */
  async createdSince(table: 'profiles' | 'videos' | 'clips', since: string) {
    const { data } = await this.db.from(table).select('created_at').gte('created_at', since).limit(100000);
    return (data ?? []).map((r) => r.created_at as string);
  }

  /** Credit debits (amount < 0) since `since`, from the credit ledger. */
  async creditDebitsSince(since: string) {
    const { data } = await this.db.from('credit_transactions').select('amount, created_at').lt('amount', 0).gte('created_at', since).limit(100000);
    return (data ?? []).map((r) => ({ at: r.created_at as string, credits: Math.abs((r.amount as number) ?? 0) }));
  }

  /** Paid billing transactions since `since`. */
  async paymentsSince(since: string) {
    const { data } = await this.db.from('billing_transactions').select('amount, payment_date').eq('status', 'paid').gte('payment_date', since).limit(100000);
    return (data ?? []).map((r) => ({ at: r.payment_date as string, paise: parseAmountPaise(r.amount as string) }));
  }

  /**
   * Paid subscriptions (any status) with the user's latest paid charge, so
   * MRR can be normalised from what each customer actually pays.
   */
  async paidSubscriptions() {
    const { data: subs } = await this.db
      .from('user_subscriptions')
      .select('user_id, plan_id, status, current_period_end, cancelled_at, cancellation_effective_at, created_at')
      .not('plan_id', 'in', '("starter","free")');
    const rows = subs ?? [];
    const ids = rows.map((r) => r.user_id as string);
    const latest: Record<string, { paise: number; period: string }> = {};
    if (ids.length) {
      const { data: tx } = await this.db
        .from('billing_transactions')
        .select('user_id, amount, billing_period, payment_date')
        .eq('status', 'paid')
        .in('user_id', ids)
        .order('payment_date', { ascending: false });
      for (const t of tx ?? []) {
        const uid = t.user_id as string;
        if (!latest[uid]) latest[uid] = { paise: parseAmountPaise(t.amount as string), period: (t.billing_period as string) ?? 'monthly' };
      }
    }
    return rows.map((r) => ({
      userId: r.user_id as string,
      plan: r.plan_id as string,
      status: r.status as string,
      periodEnd: (r.current_period_end as string | null) ?? null,
      cancelledAt: ((r.cancellation_effective_at ?? r.cancelled_at) as string | null) ?? null,
      lastCharge: latest[r.user_id as string] ?? null,
    }));
  }

  /**
   * Everything the subscription analytics need: paid-plan subscriptions,
   * every billing transaction of those customers, and their names/emails.
   */
  async subscriptionDataset() {
    const { data: subs, error } = await this.db
      .from('user_subscriptions')
      .select('user_id, plan_id, status, created_at, current_period_end, cancel_at_period_end, cancellation_requested_at, cancellation_effective_at, cancelled_at, cancellation_reason')
      .not('plan_id', 'in', '("starter","free")')
      .limit(100000);
    if (error) throw new Error(error.message);
    const { data: tx, error: txErr } = await this.db
      .from('billing_transactions')
      .select('user_id, plan_id, amount, billing_period, status, payment_date, period_end, invoice_number')
      .limit(200000);
    if (txErr) throw new Error(txErr.message);
    const ids = [...new Set([...(subs ?? []).map((r) => r.user_id as string), ...(tx ?? []).map((r) => r.user_id as string)])];
    const people: Record<string, { email: string | null; full_name: string | null }> = {};
    for (let i = 0; i < ids.length; i += 500) {
      const { data } = await this.db.from('profiles').select('id, email, full_name').in('id', ids.slice(i, i + 500));
      for (const p of data ?? []) people[p.id as string] = { email: (p.email as string) ?? null, full_name: (p.full_name as string) ?? null };
    }
    return {
      subs: (subs ?? []).map((r) => ({
        userId: r.user_id as string,
        plan: r.plan_id as string,
        status: r.status as string,
        createdAt: r.created_at as string,
        periodEnd: (r.current_period_end as string | null) ?? null,
        cancelAtPeriodEnd: !!r.cancel_at_period_end,
        cancelRequestedAt: (r.cancellation_requested_at as string | null) ?? null,
        endedAt: ((r.cancellation_effective_at ?? r.cancelled_at) as string | null) ?? null,
        reason: (r.cancellation_reason as string | null) ?? null,
      })),
      txs: (tx ?? []).map((t) => ({
        userId: t.user_id as string,
        plan: t.plan_id as string,
        paise: parseAmountPaise(t.amount as string),
        period: ((t.billing_period as string) === 'yearly' ? 'yearly' : 'monthly') as 'monthly' | 'yearly',
        status: (t.status as string) ?? 'paid',
        paidAt: t.payment_date as string,
        periodEnd: (t.period_end as string | null) ?? null,
        invoice: (t.invoice_number as string | null) ?? null,
      })),
      people,
    };
  }

  /** Counts of billing transactions by status (paid, refunded, failed …). */
  async transactionStatusCounts() {
    const { data } = await this.db.from('billing_transactions').select('status').limit(100000);
    const out: Record<string, number> = {};
    for (const r of data ?? []) out[(r.status as string) ?? 'unknown'] = (out[(r.status as string) ?? 'unknown'] ?? 0) + 1;
    return out;
  }

  /** Live queue state and the last 24 h of job outcomes. */
  async jobHealth() {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const [queued, processing, recent] = await Promise.all([
      this.db.from('processing_jobs').select('*', { count: 'exact', head: true }).eq('status', 'queued'),
      this.db.from('processing_jobs').select('*', { count: 'exact', head: true }).eq('status', 'processing'),
      this.db.from('processing_jobs').select('status, started_at, completed_at').gte('created_at', since).limit(20000),
    ]);
    const rows = recent.data ?? [];
    const done = rows.filter((r) => r.status === 'completed' && r.started_at && r.completed_at);
    const avgMs = done.length
      ? done.reduce((s, r) => s + (new Date(r.completed_at as string).getTime() - new Date(r.started_at as string).getTime()), 0) / done.length
      : null;
    return {
      queued: queued.count ?? 0,
      processing: processing.count ?? 0,
      completed24h: rows.filter((r) => r.status === 'completed').length,
      failed24h: rows.filter((r) => r.status === 'failed').length,
      avgProcessingSecs: avgMs == null ? null : Math.round(avgMs / 1000),
    };
  }

  /** Users who uploaded at least one video / got at least one clip (funnel). */
  async activationCounts() {
    const [v, c] = await Promise.all([
      this.db.from('videos').select('user_id').limit(200000),
      this.db.from('clips').select('user_id').limit(500000),
    ]);
    return {
      withVideo: new Set((v.data ?? []).map((r) => r.user_id as string)).size,
      withClip: new Set((c.data ?? []).map((r) => r.user_id as string)).size,
    };
  }

  /**
   * AI feature usage from what was actually produced: clips with a saved
   * hook, and enhancement settings on generation jobs since `since`.
   */
  async aiUsage(since: string) {
    const [hooks, jobs] = await Promise.all([
      this.db.from('clips').select('*', { count: 'exact', head: true }).not('hook', 'is', null),
      this.db.from('processing_jobs').select('payload').gte('created_at', since).not('payload->enhancements', 'is', null).limit(20000),
    ]);
    const enhancements: Record<string, number> = {};
    for (const j of jobs.data ?? []) {
      const fx = (j.payload as { enhancements?: Record<string, unknown> } | null)?.enhancements ?? {};
      for (const k of Object.keys(fx)) if (fx[k] != null) enhancements[k] = (enhancements[k] ?? 0) + 1;
    }
    // A missing hook column (migration 040 not run) reads as "not tracked".
    return { hooks: hooks.error ? null : (hooks.count ?? 0), enhancementJobs: enhancements };
  }
}
