import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EmailService } from '@autoclipr/emails';
import { CouponsService } from '../coupons/coupons.service';
import { CampaignsRepository, ClaimedRecipient } from './campaigns.repository';
import { CampaignsService } from './campaigns.service';
import {
  AUDIENCES, Audience, CampaignRow, CampaignStatus, CouponLite, CustomCampaignsRepository, ListQuery, RecipientRow,
} from './custom-campaigns.repository';

export type Actor = { id: string | null; email: string | null };

export type CampaignInput = {
  name: string;
  description?: string | null;
  subject?: string | null;
  previewText?: string | null;
  headline?: string | null;
  body?: string | null;
  template?: 'announcement' | 'offer';
  couponId?: string | null;
  ctaLabel?: string | null;
  ctaPath?: string | null;
  audience?: Audience;
  recurrence?: 'none' | 'weekly';
  /** draft: save only · schedule: send at sendAt · now: send as soon as the sender runs */
  mode: 'draft' | 'schedule' | 'now';
  sendAt?: string | null;
  timezone?: string | null;
};

const DAY_MS = 24 * 3600 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITABLE: CampaignStatus[] = ['draft', 'scheduled'];
const CANCELLABLE: CampaignStatus[] = ['draft', 'scheduled', 'running'];

export const AUDIENCE_LABEL: Record<Audience, string> = {
  free: 'Free plan users',
  all: 'All eligible users',
  creator: 'Creator plan users',
  pro: 'Pro plan users',
  business: 'Business plan users',
};

/** Why a coupon can't be advertised right now, or null when it can. */
export function couponProblem(c: CouponLite | null | undefined, now = Date.now()): string | null {
  if (!c) return 'The selected coupon no longer exists.';
  if (c.status !== 'active') return `Coupon ${c.code} is ${c.status}.`;
  if (c.starts_at && new Date(c.starts_at).getTime() > now) return `Coupon ${c.code} hasn't started yet.`;
  if (c.expires_at && new Date(c.expires_at).getTime() <= now) return `Coupon ${c.code} has expired.`;
  if (c.max_uses != null && c.used_count >= c.max_uses) return `Coupon ${c.code} has been used up.`;
  return null;
}

export const offerLabel = (c: Pick<CouponLite, 'type' | 'value'>) =>
  c.type === 'percentage' ? `${c.value}% OFF` : c.type === 'free_trial' ? `${c.value} DAYS FREE` : `${c.value} BONUS CREDITS`;

const safePath = (p: string | null | undefined) => (p && p.startsWith('/') && !p.startsWith('//') ? p : null);

/** Validate admin input. Drafts only need a name; anything that will send needs real content. */
export function validateCampaign(i: CampaignInput, now = Date.now()): string | null {
  if (!i.name?.trim()) return 'Give the campaign a name.';
  if (i.audience && !AUDIENCES.includes(i.audience)) return 'Choose a valid audience.';
  if (i.ctaPath && !safePath(i.ctaPath.trim())) return 'The button link must be a path on AutoClipr, like /pricing.';
  if (i.mode === 'draft') return null;
  if (!i.subject?.trim()) return 'Add an email subject.';
  if (!i.body?.trim()) return 'Write the email body.';
  if (!i.audience) return 'Choose an audience.';
  if (i.template === 'offer' && !i.couponId) return 'Pick the coupon this offer advertises.';
  if (i.ctaLabel?.trim() && !i.ctaPath?.trim()) return 'Add a link for the button.';
  if (i.mode === 'schedule') {
    const t = i.sendAt ? new Date(i.sendAt).getTime() : NaN;
    if (Number.isNaN(t)) return 'Choose when to send.';
    if (t < now - 60_000) return 'The send time is in the past.';
    if (t > now + 366 * DAY_MS) return 'Schedule within the next year.';
  }
  return null;
}

type Counts = { recipients: number; sent: number; delivered: number; opened: number; clicked: number; failed: number };
const emptyCounts = (): Counts => ({ recipients: 0, sent: 0, delivered: 0, opened: 0, clicked: 0, failed: 0 });
export function countByCampaign(rows: RecipientRow[]) {
  const map = new Map<string, Counts>();
  for (const r of rows) {
    const c = map.get(r.campaign_id) ?? emptyCounts();
    c.recipients++;
    if (r.sent_at) c.sent++;
    else if (r.error) c.failed++;
    if (r.delivered_at) c.delivered++;
    if (r.opened_at) c.opened++;
    if (r.clicked_at) c.clicked++;
    map.set(r.campaign_id, c);
  }
  return map;
}

@Injectable()
export class CustomCampaignsService {
  private readonly logger = new Logger(CustomCampaignsService.name);
  private ticking = false;
  private lastTick: { at: string; error: string | null } | null = null;

  constructor(
    private readonly repo: CustomCampaignsRepository,
    private readonly recipients: CampaignsRepository,
    private readonly weekend: CampaignsService,
    private readonly coupons: CouponsService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  private cfg() {
    return {
      senderEnabled: this.config.get<boolean>('campaigns.senderEnabled') ?? true,
      saturdayEnabled: this.config.get<boolean>('campaigns.saturdayEnabled') ?? false,
      batchSize: this.config.get<number>('campaigns.batchSize') ?? 500,
      maxPerRun: this.config.get<number>('campaigns.maxPerRun') ?? 5000,
      dailyCap: this.config.get<number>('campaigns.dailyCap') ?? 100,
      apiUrl: this.config.get<string>('apiPublicUrl') ?? 'https://api.autoclipr.com',
      appUrl: this.config.get<string>('webAppUrl') ?? 'https://autoclipr.com',
      webhookSecret: this.config.get<string>('RESEND_WEBHOOK_SECRET') ?? process.env.RESEND_WEBHOOK_SECRET ?? '',
    };
  }

  private async log(actor: Actor, id: string, action: string, next?: unknown, strict = false) {
    try {
      await this.repo.audit({ actor_id: actor.id, actor_email: actor.email, target_id: id, action: `campaign.${action}`, next });
    } catch (err) {
      if (strict) throw err;
      this.logger.warn(`Could not record campaign.${action}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /* ── Reads ─────────────────────────────────────────────────────── */

  async overview(q: { days?: string; from?: string; to?: string }) {
    const now = Date.now();
    let from: number;
    let to = now;
    if (q.from && q.to) {
      from = Date.parse(q.from);
      to = Math.min(now, Date.parse(q.to) + DAY_MS - 1);
      if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new BadRequestException('Choose a valid date range.');
      if (to - from > 366 * DAY_MS) throw new BadRequestException('Choose a range of a year or less.');
    } else {
      const days = [7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
      from = Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;
    }
    const span = to - from;
    const prevFrom = from - span - 1;

    const cfg = this.cfg();
    const [campaigns, rows, deliveredEver, openedEver, featured] = await Promise.all([
      this.repo.all(),
      this.repo.recipientsSince(new Date(prevFrom).toISOString()),
      this.repo.everTracked('delivered_at'),
      this.repo.everTracked('opened_at'),
      this.coupons.getFeatured().catch(() => null),
    ]);
    const deliveryTracked = !!cfg.webhookSecret && deliveredEver;
    const openTracked = !!cfg.webhookSecret && openedEver;
    const t = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN);
    const inR = (iso: string | null, a: number, b: number) => { const x = t(iso); return x >= a && x <= b; };

    const created = (a: number, b: number) => campaigns.filter((c) => inR(c.created_at, a, b)).length;
    const sent = (a: number, b: number) => rows.filter((r) => inR(r.sent_at, a, b));
    const curSent = sent(from, to);
    const prevSent = sent(prevFrom, from - 1);
    const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
    const change = (c: number, p: number) => (p ? Math.round(((c - p) / p) * 1000) / 10 : null);

    const days = Math.max(1, Math.ceil(span / DAY_MS));
    const start = Math.floor(from / DAY_MS) * DAY_MS;
    const series = Array.from({ length: days }, (_, i) => ({ date: new Date(start + i * DAY_MS).toISOString().slice(0, 10), sent: 0, delivered: 0, opened: 0, clicked: 0 }));
    const bump = (iso: string | null, k: 'sent' | 'delivered' | 'opened' | 'clicked') => {
      if (!inR(iso, from, to)) return;
      const s = series[Math.floor((t(iso) - start) / DAY_MS)];
      if (s) s[k]++;
    };
    for (const r of rows) { bump(r.sent_at, 'sent'); bump(r.delivered_at, 'delivered'); bump(r.opened_at, 'opened'); bump(r.clicked_at, 'clicked'); }

    const statusCounts: Record<string, number> = {};
    for (const c of campaigns) {
      const s = c.status === 'pending' ? 'scheduled' : c.status;
      statusCounts[s] = (statusCounts[s] ?? 0) + 1;
    }

    return {
      generatedAt: new Date(now).toISOString(),
      range: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      tracking: { delivery: deliveryTracked, opens: openTracked, clicks: true, webhookConfigured: !!cfg.webhookSecret },
      kpis: {
        campaigns: { value: created(from, to), total: campaigns.length, changePct: change(created(from, to), created(prevFrom, from - 1)) },
        sent: { value: curSent.length, changePct: change(curSent.length, prevSent.length) },
        deliveryRate: deliveryTracked ? { value: pct(curSent.filter((r) => r.delivered_at).length, curSent.length), changePts: null } : null,
        openRate: openTracked
          ? (() => {
              const d = curSent.filter((r) => r.delivered_at);
              const pd = prevSent.filter((r) => r.delivered_at);
              const cur = pct(d.filter((r) => r.opened_at).length, d.length);
              const prev = pct(pd.filter((r) => r.opened_at).length, pd.length);
              return { value: cur, changePts: cur != null && prev != null ? Math.round((cur - prev) * 10) / 10 : null };
            })()
          : null,
        clickRate: { value: pct(curSent.filter((r) => r.clicked_at).length, curSent.length) },
      },
      series,
      statusCounts,
      system: {
        senderEnabled: cfg.senderEnabled,
        lastTick: this.lastTick,
        dailyCap: cfg.dailyCap,
        timezone: 'UTC',
      },
      automation: {
        name: 'Weekend offer',
        enabled: cfg.saturdayEnabled,
        schedule: 'Fri–Mon at 09:00 UTC',
        nextRuns: nextWaveRuns(new Date(now), 8),
        featuredCoupon: featured ? { code: featured.code, description: featured.description } : null,
      },
      calendar: campaigns.map((c) => ({
        id: c.id, name: c.name, status: c.status, type: c.type, recurrence: c.recurrence ?? 'none',
        at: c.send_at ?? `${c.scheduled_for}T09:00:00.000Z`,
      })),
    };
  }

  async list(raw: Record<string, string | undefined>) {
    const size = [10, 25, 50].includes(Number(raw.size)) ? Number(raw.size) : 10;
    const q: ListQuery = {
      q: raw.q?.trim().slice(0, 100) || undefined,
      status: raw.status && raw.status !== 'all' ? raw.status : undefined,
      type: ['automated', 'one_time', 'recurring'].includes(raw.type ?? '') ? raw.type : undefined,
      coupon: raw.coupon === 'with' || raw.coupon === 'without' ? raw.coupon : undefined,
      from: raw.from && /^\d{4}-\d{2}-\d{2}$/.test(raw.from) ? raw.from : undefined,
      to: raw.to && /^\d{4}-\d{2}-\d{2}$/.test(raw.to) ? raw.to : undefined,
      sort: (['newest', 'oldest', 'name', 'volume'] as const).find((s) => s === raw.sort) ?? 'newest',
      page: Math.max(1, Number(raw.page) || 1),
      size,
    };
    // "Highest volume" needs counts for every match, so it sorts in memory.
    if (q.sort === 'volume') {
      const all = await this.repo.list({ ...q, sort: 'newest', page: 1, size: 5000 });
      const counts = countByCampaign(await this.repo.recipientsFor(all.rows.map((r) => r.id)));
      const sorted = [...all.rows].sort((a, b) => (counts.get(b.id)?.sent ?? 0) - (counts.get(a.id)?.sent ?? 0));
      const slice = sorted.slice((q.page - 1) * size, q.page * size);
      return { rows: await this.decorate(slice, counts), total: all.total, page: q.page, size };
    }
    const { rows, total } = await this.repo.list(q);
    return { rows: await this.decorate(rows), total, page: q.page, size };
  }

  private async decorate(rows: CampaignRow[], known?: Map<string, Counts>) {
    const counts = known ?? countByCampaign(await this.repo.recipientsFor(rows.map((r) => r.id)));
    const coupons = new Map((await this.repo.coupons([...new Set(rows.map((r) => r.coupon_id).filter((x): x is string => !!x))])).map((c) => [c.id, c]));
    return rows.map((r) => ({
      ...summary(r),
      coupon: r.coupon_id ? coupons.get(r.coupon_id)?.code ?? null : null,
      stats: counts.get(r.id) ?? emptyCounts(),
    }));
  }

  async details(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Campaign not found.');
    const c = await this.repo.get(id);
    if (!c) throw new NotFoundException('Campaign not found.');
    const [rows, activity, coupon, featured] = await Promise.all([
      this.repo.recipientsFor([id]),
      this.repo.activity(id),
      c.coupon_id ? this.repo.coupons([c.coupon_id]).then((x) => x[0] ?? null) : Promise.resolve(null),
      c.type === 'custom' ? Promise.resolve(null) : this.coupons.getFeatured().catch(() => null),
    ]);
    const stats = countByCampaign(rows).get(id) ?? emptyCounts();

    // Sends per day, for the execution history.
    const perDay = new Map<string, number>();
    for (const r of rows) if (r.sent_at) perDay.set(r.sent_at.slice(0, 10), (perDay.get(r.sent_at.slice(0, 10)) ?? 0) + 1);

    const timeline: { at: string; label: string; detail?: string; tone?: 'ok' | 'warn' | 'bad' }[] = [
      { at: c.created_at, label: c.type === 'custom' ? 'Campaign created' : 'Weekend offer wave opened' },
      ...activity.filter((a) => a.action !== 'campaign.created').map((a) => ({ at: a.created_at, label: ACTIVITY_LABEL[a.action] ?? a.action, detail: a.actor_email ?? undefined })),
      ...(c.started_at ? [{ at: c.started_at, label: 'Sending started' }] : []),
      ...[...perDay.entries()].map(([day, n]) => ({ at: `${day}T23:59:59.000Z`, label: `${n} email${n === 1 ? '' : 's'} sent`, detail: day })),
      ...(c.status === 'completed' && c.completed_at ? [{ at: c.completed_at, label: 'Campaign completed', tone: 'ok' as const }] : []),
      ...(c.status === 'skipped' ? [{ at: c.completed_at ?? c.created_at, label: 'Campaign skipped', detail: c.skip_reason ?? undefined, tone: 'warn' as const }] : []),
      ...(c.status === 'failed' ? [{ at: c.completed_at ?? c.updated_at ?? c.created_at, label: 'Campaign failed', detail: c.last_error ?? undefined, tone: 'bad' as const }] : []),
      ...(c.cancelled_at ? [{ at: c.cancelled_at, label: 'Campaign cancelled', tone: 'warn' as const }] : []),
    ].sort((a, b) => a.at.localeCompare(b.at));

    let couponCheck: { ok: boolean; message: string } | null = null;
    if (c.type === 'custom' && c.template === 'offer') {
      const p = couponProblem(coupon);
      couponCheck = { ok: !p, message: p ?? `Coupon ${coupon!.code} is active and can be advertised.` };
    } else if (c.type !== 'custom') {
      couponCheck = featured
        ? { ok: true, message: `Coupon ${featured.code} is currently featured (${featured.description}). The next run will advertise it.` }
        : { ok: false, message: 'There is still no active public coupon. The next run will be skipped too.' };
    }

    const recommendation =
      c.status === 'skipped'
        ? c.type === 'custom'
          ? 'Choose another coupon or extend this one, then retry the campaign.'
          : 'Activate a public coupon (or make an active coupon public) before the next Fri–Mon run.'
        : c.status === 'failed'
          ? 'Check the email provider settings, then retry. Recipients who already got the email will not get it again.'
          : null;

    return {
      campaign: { ...summary(c), coupon: coupon ? { id: coupon.id, code: coupon.code, label: offerLabel(coupon) } : null },
      stats,
      couponCheck,
      recommendation,
      timeline,
    };
  }

  async estimate(audience: string) {
    if (!AUDIENCES.includes(audience as Audience)) throw new BadRequestException('Choose a valid audience.');
    return { audience, label: AUDIENCE_LABEL[audience as Audience], count: await this.repo.countAudience(audience as Audience) };
  }

  /** Coupons that can be advertised right now. */
  async eligibleCoupons() {
    const list = await this.repo.coupons();
    return list.filter((c) => !couponProblem(c)).map((c) => ({ id: c.id, code: c.code, label: offerLabel(c), visibility: c.visibility, expires_at: c.expires_at, description: c.description }));
  }

  /** Render an email for previews. Uses the same template the sender uses. */
  async render(i: Partial<CampaignInput> & { campaignId?: string }) {
    if (i.campaignId) {
      const c = await this.repo.get(i.campaignId);
      if (!c) throw new NotFoundException('Campaign not found.');
      if (c.type !== 'custom') {
        const featured = await this.coupons.getFeatured().catch(() => null);
        if (!featured) return { subject: null, html: null, text: null, note: 'No active public coupon, so this run would be skipped and nothing would be sent.' };
        const r = this.email.renderWeekendOffer({
          userName: 'there', couponCode: featured.code, offerLabel: offerLabel(featured as never), planName: 'Creator', expiresOn: null, upgradeUrl: '',
        });
        return { ...r, note: 'Rendered with the coupon featured right now.' };
      }
      i = fromRow(c);
    }
    const coupon = i.template === 'offer' && i.couponId ? (await this.repo.coupons([i.couponId]))[0] ?? null : null;
    const r = this.email.renderCampaign(this.vars(i, 'there', coupon, i.ctaPath ? `${this.cfg().appUrl}${safePath(i.ctaPath) ?? '/'}` : null));
    return { ...r, note: i.template === 'offer' && !coupon ? 'Pick a coupon to show the code block.' : null };
  }

  private vars(i: Partial<CampaignInput>, userName: string, coupon: CouponLite | null, ctaUrl: string | null) {
    return {
      template: (i.template ?? 'announcement') as 'announcement' | 'offer',
      subject: i.subject?.trim() || '(no subject)',
      previewText: i.previewText?.trim() ?? '',
      headline: i.headline?.trim() || i.subject?.trim() || '',
      body: i.body ?? '',
      userName,
      ctaLabel: i.ctaLabel?.trim() || null,
      ctaUrl: i.ctaLabel?.trim() ? ctaUrl : null,
      coupon: coupon ? { code: coupon.code, offerLabel: offerLabel(coupon), expiresOn: coupon.expires_at ? new Date(coupon.expires_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null } : null,
    };
  }

  /* ── Writes ────────────────────────────────────────────────────── */

  private toRow(i: CampaignInput): Partial<CampaignRow> {
    const sendAt = i.mode === 'now' ? new Date().toISOString() : i.mode === 'schedule' && i.sendAt ? new Date(i.sendAt).toISOString() : null;
    return {
      name: i.name.trim().slice(0, 120),
      description: i.description?.trim() || null,
      subject: i.subject?.trim() || null,
      preview_text: i.previewText?.trim() || null,
      headline: i.headline?.trim() || null,
      body: i.body ?? null,
      template: i.template ?? 'announcement',
      coupon_id: i.template === 'offer' ? i.couponId ?? null : null,
      cta_label: i.ctaLabel?.trim() || null,
      cta_path: safePath(i.ctaPath?.trim()),
      audience: i.audience ?? 'free',
      recurrence: i.recurrence ?? 'none',
      send_at: sendAt,
      timezone: i.timezone?.slice(0, 64) || null,
      scheduled_for: (sendAt ?? new Date().toISOString()).slice(0, 10),
      status: i.mode === 'draft' ? 'draft' : 'scheduled',
    };
  }

  private async checkCoupon(i: CampaignInput) {
    if (i.mode === 'draft' || i.template !== 'offer' || !i.couponId) return;
    const [coupon] = await this.repo.coupons([i.couponId]);
    const p = couponProblem(coupon);
    if (p) throw new BadRequestException(p);
  }

  /**
   * Create a campaign. `idempotencyKey` becomes the campaign id, so a double
   * click (or a retried request) on "Send now" creates and sends one campaign.
   */
  async create(actor: Actor, i: CampaignInput & { idempotencyKey?: string }) {
    const problem = validateCampaign(i);
    if (problem) throw new BadRequestException(problem);
    if (i.idempotencyKey && !UUID.test(i.idempotencyKey)) throw new BadRequestException('Invalid idempotency key.');
    if (i.idempotencyKey) {
      const existing = await this.repo.get(i.idempotencyKey);
      if (existing) return summary(existing);
    }
    await this.checkCoupon(i);
    const row = await this.repo.insert({ ...this.toRow(i), ...(i.idempotencyKey ? { id: i.idempotencyKey } : {}), type: 'custom', created_by: actor.id });
    await this.log(actor, row.id, 'created', { status: row.status, send_at: row.send_at, audience: row.audience });
    if (i.mode === 'now') {
      await this.log(actor, row.id, 'send_now', null, true);
      this.kick();
    } else if (i.mode === 'schedule') await this.log(actor, row.id, 'scheduled', { send_at: row.send_at });
    return summary(row);
  }

  async update(actor: Actor, id: string, i: CampaignInput) {
    const c = await this.mustCustom(id);
    if (!EDITABLE.includes(c.status)) throw new ConflictException(`A ${c.status} campaign can't be edited. Duplicate it instead.`);
    const problem = validateCampaign(i);
    if (problem) throw new BadRequestException(problem);
    await this.checkCoupon(i);
    const row = await this.repo.transition(id, EDITABLE, this.toRow(i));
    if (!row) throw new ConflictException('This campaign started sending while you were editing it.');
    await this.log(actor, id, 'updated', { status: row.status, send_at: row.send_at });
    if (i.mode === 'now') {
      await this.log(actor, id, 'send_now', null, true);
      this.kick();
    }
    return summary(row);
  }

  async sendNow(actor: Actor, id: string) {
    const c = await this.mustCustom(id);
    const problem = validateCampaign({ ...fromRow(c), mode: 'now' });
    if (problem) throw new BadRequestException(problem);
    await this.checkCoupon({ ...fromRow(c), mode: 'now' });
    const row = await this.repo.transition(id, EDITABLE, { status: 'scheduled', send_at: new Date().toISOString(), scheduled_for: new Date().toISOString().slice(0, 10) });
    if (!row) throw new ConflictException(`This campaign is already ${c.status}. It won't be sent twice.`);
    await this.log(actor, id, 'send_now', null, true);
    this.kick();
    return summary(row);
  }

  async cancel(actor: Actor, id: string) {
    const c = await this.mustCustom(id);
    const row = await this.repo.transition(id, CANCELLABLE, { status: 'cancelled', cancelled_at: new Date().toISOString() });
    if (!row) throw new ConflictException(`A ${c.status} campaign can't be cancelled.`);
    await this.log(actor, id, 'cancelled', { previous: c.status });
    return summary(row);
  }

  async retry(actor: Actor, id: string) {
    const c = await this.mustCustom(id);
    await this.checkCoupon({ ...fromRow(c), mode: 'now' });
    const row = await this.repo.transition(id, ['failed', 'skipped'], { status: 'scheduled', send_at: new Date().toISOString(), skip_reason: null, last_error: null, completed_at: null });
    if (!row) throw new ConflictException(`A ${c.status} campaign can't be retried.`);
    await this.log(actor, id, 'retried', null, true);
    this.kick();
    return summary(row);
  }

  async duplicate(actor: Actor, id: string) {
    const c = await this.repo.get(id);
    if (!c) throw new NotFoundException('Campaign not found.');
    if (c.type !== 'custom') throw new BadRequestException('The weekend offer runs automatically and can\'t be duplicated.');
    const row = await this.repo.insert({ ...this.toRow({ ...fromRow(c), name: `Copy of ${c.name}`.slice(0, 120), mode: 'draft' }), type: 'custom', created_by: actor.id });
    await this.log(actor, row.id, 'created', { duplicated_from: id });
    return summary(row);
  }

  /** Send the rendered email to the signed-in admin only. Nothing is recorded as a recipient. */
  async sendTest(actor: Actor, i: Partial<CampaignInput> & { campaignId?: string }) {
    if (!actor.email) throw new BadRequestException('Your admin account has no email address.');
    let input = i;
    if (i.campaignId) input = fromRow(await this.mustCustom(i.campaignId));
    if (!input.subject?.trim() || !input.body?.trim()) throw new BadRequestException('Add a subject and body first.');
    const coupon = input.template === 'offer' && input.couponId ? (await this.repo.coupons([input.couponId]))[0] ?? null : null;
    const ctaUrl = input.ctaPath ? `${this.cfg().appUrl}${safePath(input.ctaPath) ?? '/'}` : null;
    const vars = this.vars(input, 'there', coupon, ctaUrl);
    const ok = await this.email.sendCampaign(actor.email, { ...vars, subject: `[Test] ${vars.subject}` });
    if (!ok) throw new BadRequestException('The email provider rejected the test email.');
    if (i.campaignId) await this.log(actor, i.campaignId, 'test_sent', { to: actor.email });
    return { sentTo: actor.email };
  }

  private async mustCustom(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Campaign not found.');
    const c = await this.repo.get(id);
    if (!c) throw new NotFoundException('Campaign not found.');
    if (c.type !== 'custom') throw new BadRequestException('The weekend offer is automated. Use Run now on it instead.');
    return c;
  }

  /* ── Sender ────────────────────────────────────────────────────── */

  /** Start a send pass soon, without making the admin's request wait for it. */
  private kick() {
    setTimeout(() => void this.tick(), 0);
  }

  @Cron('*/5 * * * *', { name: 'custom-campaign-sender', timeZone: 'UTC' })
  async tick(): Promise<void> {
    if (!this.cfg().senderEnabled || this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.repo.due(new Date().toISOString());
      for (const c of due) await this.process(c);
      this.lastTick = { at: new Date().toISOString(), error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastTick = { at: new Date().toISOString(), error: msg };
      this.logger.error(`Campaign sender failed: ${msg}`);
    } finally {
      this.ticking = false;
    }
  }

  /** One send pass for one campaign: claim-then-send under a lease, within the daily cap. */
  async process(c: CampaignRow): Promise<void> {
    if (!(await this.repo.lease(c.id, LEASE_MS))) return;
    try {
      let current = c;
      if (c.status === 'scheduled') {
        const started = await this.repo.transition(c.id, ['scheduled'], { status: 'running', started_at: new Date().toISOString() });
        if (!started) return;
        current = started;
      }

      let coupon: CouponLite | null = null;
      if (current.template === 'offer') {
        coupon = (await this.repo.coupons(current.coupon_id ? [current.coupon_id] : []))[0] ?? null;
        const problem = couponProblem(coupon);
        if (problem) {
          await this.repo.transition(c.id, ['running'], { status: 'skipped', skip_reason: problem, completed_at: new Date().toISOString() });
          await this.scheduleNext(current);
          return;
        }
      }

      const { dailyCap, batchSize, maxPerRun, apiUrl } = this.cfg();
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      let budget = Math.max(0, dailyCap - (await this.repo.sentSince(dayStart.toISOString())));
      if (budget === 0) return; // resumes tomorrow

      const unsubscribed = await this.recipients.unsubscribedEmails();
      const deliver = async (r: ClaimedRecipient) => {
        const ok = await this.email.sendCampaign(r.email, this.vars(fromRow(current), r.full_name?.trim() || 'there', coupon, trackedUrl(apiUrl, current, r.user_id, coupon)));
        if (ok) await this.recipients.markSent(r.id);
        else await this.recipients.markFailed(r.id, 'Email provider rejected the send').catch(() => undefined);
        budget--;
      };

      for (const r of await this.recipients.findUnsent(c.id, budget)) {
        if (budget <= 0) break;
        await deliver(r);
      }

      let exhausted = false;
      for (let offset = 0; offset < maxPerRun && budget > 0; offset += batchSize) {
        const fresh = await this.repo.get(c.id);
        if (fresh?.status !== 'running') return; // cancelled
        const users = await this.repo.audiencePage((current.audience ?? 'free') as Audience, offset, batchSize);
        const sendable = users.filter((u) => !unsubscribed.has(u.email.toLowerCase()));
        const claimed = await this.recipients.claimRecipients(c.id, sendable.slice(0, budget));
        for (const r of claimed) {
          if (budget <= 0) break;
          await deliver(r);
        }
        if (users.length < batchSize) { exhausted = true; break; }
      }

      if (exhausted && budget > 0) {
        const stats = countByCampaign(await this.repo.recipientsFor([c.id])).get(c.id) ?? emptyCounts();
        const failed = stats.sent === 0 && stats.failed > 0;
        const done = await this.repo.transition(c.id, ['running'], {
          status: failed ? 'failed' : 'completed',
          completed_at: new Date().toISOString(),
          ...(failed ? { last_error: 'Every send was rejected by the email provider.' } : {}),
        });
        if (done) await this.scheduleNext(current);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Campaign ${c.id} send pass failed: ${msg}`);
      await this.repo.patch(c.id, { last_error: msg.slice(0, 500) }).catch(() => undefined);
    } finally {
      await this.repo.release(c.id).catch(() => undefined);
    }
  }

  /** A weekly campaign books its next occurrence once, 7 days after this one. */
  private async scheduleNext(c: CampaignRow) {
    if (c.recurrence !== 'weekly' || c.next_occurrence_id || !c.send_at) return;
    const at = new Date(new Date(c.send_at).getTime() + 7 * DAY_MS);
    while (at.getTime() < Date.now()) at.setTime(at.getTime() + 7 * DAY_MS);
    const next = await this.repo.insert({
      ...this.toRow({ ...fromRow(c), mode: 'schedule', sendAt: at.toISOString() }),
      type: 'custom',
      created_by: c.created_by,
    });
    await this.repo.patch(c.id, { next_occurrence_id: next.id });
    await this.log({ id: null, email: 'system' }, next.id, 'scheduled', { send_at: next.send_at, recurring_from: c.id });
  }

  /** Weekend offer "Run now", with the audit trail the new UI expects. */
  async runWeekendOffer(actor: Actor) {
    const result = await this.weekend.run({ dryRun: false });
    if (result.campaignId) await this.log(actor, result.campaignId, 'run_now', { sent: result.sent, failed: result.failed, skipReason: result.skipReason ?? null });
    return result;
  }
}

const ACTIVITY_LABEL: Record<string, string> = {
  'campaign.created': 'Campaign created',
  'campaign.updated': 'Campaign edited',
  'campaign.scheduled': 'Campaign scheduled',
  'campaign.send_now': 'Send now confirmed',
  'campaign.cancelled': 'Campaign cancelled',
  'campaign.retried': 'Retry requested',
  'campaign.test_sent': 'Test email sent',
  'campaign.run_now': 'Run now triggered',
};

function trackedUrl(apiUrl: string, c: CampaignRow, userId: string, coupon: CouponLite | null) {
  const path = safePath(c.cta_path);
  if (!c.cta_label || !path) return null;
  const next = coupon && path.startsWith('/pricing') ? `${path}${path.includes('?') ? '&' : '?'}coupon=${encodeURIComponent(coupon.code)}` : path;
  return `${apiUrl}/api/v1/campaign-click?c=${c.id}&u=${userId}&next=${encodeURIComponent(next)}`;
}

function fromRow(c: CampaignRow): CampaignInput {
  return {
    name: c.name,
    description: c.description,
    subject: c.subject,
    previewText: c.preview_text,
    headline: c.headline,
    body: c.body,
    template: c.template ?? 'announcement',
    couponId: c.coupon_id,
    ctaLabel: c.cta_label,
    ctaPath: c.cta_path,
    audience: c.audience ?? 'free',
    recurrence: c.recurrence ?? 'none',
    mode: c.status === 'draft' ? 'draft' : 'schedule',
    sendAt: c.send_at,
    timezone: c.timezone,
  };
}

function summary(c: CampaignRow) {
  const { locked_until: _l, ...rest } = c;
  return {
    ...rest,
    status: c.status === 'pending' ? 'scheduled' : c.status,
    kind: c.type === 'custom' ? (c.recurrence === 'weekly' ? 'recurring' : 'one_time') : 'automated',
    audience_label: c.type === 'custom' ? AUDIENCE_LABEL[(c.audience ?? 'free') as Audience] : 'Free plan users',
  };
}

/** The next weekend-offer run times: 09:00 UTC on Fri, Sat, Sun and Mon. */
export function nextWaveRuns(now: Date, n: number): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9));
  if (d.getTime() <= now.getTime()) d.setUTCDate(d.getUTCDate() + 1);
  while (out.length < n) {
    if ([5, 6, 0, 1].includes(d.getUTCDay())) out.push(d.toISOString());
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
