import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { planFor } from '../../common/plans';
import { UsersRepository } from '../users/users.repository';
import { MONTHLY_DM_LIMITS, PAID_SCOPES } from './auto-reply.constants';
import { AutoReplyRepository, type AutomationRow, type AutomationStatsRow } from './auto-reply.repository';
import type { SaveAutomationDto } from './dto/auto-reply.dto';
import { InstagramAccountService } from './instagram-account.service';

export type AutomationView = Omit<AutomationRow, 'instagram_automation_keywords' | 'instagram_automation_replies'> & {
  keywords: string[];
  exclude_keywords: string[];
  public_replies: string[];
  tracked_url: string;
  stats: { matched: number; sends: number; views: number; clicks: number };
};

/** First instant of the current UTC month: the usage meter resets then. */
export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const ratio = (clicks: number, sends: number) => (sends > 0 ? Math.round((clicks / sends) * 1000) / 10 : 0);

@Injectable()
export class AutoReplyService {
  constructor(
    private readonly repo: AutoReplyRepository,
    private readonly accounts: InstagramAccountService,
    private readonly usersRepo: UsersRepository,
    private readonly config: ConfigService,
  ) {}

  trackedUrl(slug: string): string {
    const base = this.config.get<string>('apiPublicUrl') ?? 'http://localhost:8080';
    return `${base}/api/v1/instagram-auto-reply/r/${slug}`;
  }

  private async tier(userId: string) {
    return planFor((await this.usersRepo.getById(userId))?.subscription_tier);
  }

  /** Everything the dashboard page needs in one call. */
  async overview(userId: string) {
    const [account, plan, rows, statRows] = await Promise.all([
      this.repo.getAccount(userId),
      this.tier(userId),
      this.repo.listAutomations(userId),
      this.repo.automationStats(userId),
    ]);
    const start = monthStart();
    const used = await this.repo.dmsSentSince(userId, start.toISOString());
    const byId = new Map<string, AutomationStatsRow>(statRows.map((s) => [s.automation_id, s]));
    const automations = rows.map((row) => this.toView(row, byId.get(row.id)));

    const totals = automations.reduce(
      (acc, a) => ({
        matched: acc.matched + a.stats.matched,
        sends: acc.sends + a.stats.sends,
        clicks: acc.clicks + a.stats.clicks,
      }),
      { matched: 0, sends: 0, clicks: 0 },
    );
    const resets = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));

    return {
      account,
      plan: { id: plan.id, name: plan.name, paid_scopes: plan.id !== 'starter' },
      usage: { used, limit: MONTHLY_DM_LIMITS[plan.id], resets_at: resets.toISOString() },
      stats: {
        automations: automations.filter((a) => a.status !== 'archived').length,
        active: automations.filter((a) => a.status === 'active').length,
        comments_matched: totals.matched,
        dms_sent: totals.sends,
        link_clicks: totals.clicks,
        ctr: ratio(totals.clicks, totals.sends),
      },
      automations,
    };
  }

  private toView(row: AutomationRow, stats?: AutomationStatsRow): AutomationView {
    const { instagram_automation_keywords: kws = [], instagram_automation_replies: replies = [], ...rest } = row;
    return {
      ...rest,
      keywords: kws.filter((k) => k.kind === 'include').map((k) => k.keyword),
      exclude_keywords: kws.filter((k) => k.kind === 'exclude').map((k) => k.keyword),
      public_replies: [...replies].sort((a, b) => a.position - b.position).map((r) => r.body),
      tracked_url: this.trackedUrl(row.link_slug),
      stats: {
        matched: Number(stats?.matched ?? 0),
        sends: Number(stats?.sends ?? 0),
        views: Number(stats?.views ?? 0),
        clicks: Number(stats?.clicks ?? 0),
      },
    };
  }

  async get(userId: string, id: string): Promise<AutomationView> {
    const row = await this.repo.getAutomation(userId, id);
    if (!row) throw new NotFoundException('Automation not found');
    return this.toView(row);
  }

  /** Validates the wizard payload and resolves the selected post. */
  private async prepare(userId: string, dto: SaveAutomationDto) {
    const { account } = await this.accounts.requireConnected(userId);
    const plan = await this.tier(userId);
    if ((PAID_SCOPES as readonly string[]).includes(dto.media_scope) && plan.id === 'starter') {
      throw new ForbiddenException('Upgrade your plan to reply on all posts or your next post.');
    }

    const keywords = unique(dto.keywords ?? []);
    const exclude = unique(dto.exclude_keywords ?? []);
    if (dto.trigger_type === 'keywords' && keywords.length === 0) {
      throw new BadRequestException('Add at least one keyword.');
    }
    const replies = dto.public_replies_enabled ? (dto.public_replies ?? []) : [];
    if (dto.public_replies_enabled && replies.length === 0) {
      throw new BadRequestException('Add at least one public reply or turn public replies off.');
    }

    let media: { ig_media_id: string | null; media_thumbnail_url: string | null; media_caption: string | null; media_permalink: string | null } = {
      ig_media_id: null,
      media_thumbnail_url: null,
      media_caption: null,
      media_permalink: null,
    };
    if (dto.media_scope === 'specific_media') {
      if (!dto.ig_media_id) throw new BadRequestException('Pick a post or reel.');
      const found = await this.repo.getMedia(account.id, dto.ig_media_id);
      if (!found) throw new BadRequestException('That post is not on your connected account. Refresh your posts.');
      media = {
        ig_media_id: found.ig_media_id,
        media_thumbnail_url: found.thumbnail_url,
        media_caption: found.caption,
        media_permalink: found.permalink,
      };
    }

    const fields: Partial<AutomationRow> = {
      account_id: account.id,
      media_scope: dto.media_scope,
      ...media,
      trigger_type: dto.trigger_type,
      match_mode: dto.match_mode ?? 'contains',
      whole_word: dto.whole_word ?? false,
      dm_text: dto.dm_text,
      button_label: dto.button_label,
      public_replies_enabled: !!dto.public_replies_enabled,
      destination_type: dto.destination_type,
      destination_url: dto.destination_url,
      destination_label: dto.destination_label || null,
    };
    const children = [
      ...(dto.trigger_type === 'keywords' ? keywords.map((keyword) => ({ keyword, kind: 'include' as const })) : []),
      ...exclude.map((keyword) => ({ keyword, kind: 'exclude' as const })),
    ];
    return { fields, children, replies };
  }

  async create(userId: string, dto: SaveAutomationDto): Promise<AutomationView> {
    const { fields, children, replies } = await this.prepare(userId, dto);
    const row = await this.repo.insertAutomation({
      ...fields,
      user_id: userId,
      status: dto.activate ? 'active' : 'draft',
      activated_at: dto.activate ? new Date().toISOString() : null,
      link_slug: crypto.randomBytes(6).toString('base64url'),
      priority: (await this.repo.maxPriority(userId)) + 1,
    });
    await this.repo.replaceChildren(userId, row.id, children, replies);
    return this.get(userId, row.id);
  }

  async update(userId: string, id: string, dto: SaveAutomationDto): Promise<AutomationView> {
    const existing = await this.get(userId, id);
    const { fields, children, replies } = await this.prepare(userId, dto);
    const activate = dto.activate && existing.status !== 'active';
    await this.repo.updateAutomation(userId, id, {
      ...fields,
      ...(activate ? { status: 'active', paused_reason: null, activated_at: new Date().toISOString() } : {}),
    });
    await this.repo.replaceChildren(userId, id, children, replies);
    return this.get(userId, id);
  }

  async duplicate(userId: string, id: string): Promise<AutomationView> {
    const src = await this.get(userId, id);
    const row = await this.repo.insertAutomation({
      user_id: userId,
      account_id: src.account_id,
      status: 'draft',
      media_scope: src.media_scope,
      ig_media_id: src.ig_media_id,
      media_thumbnail_url: src.media_thumbnail_url,
      media_caption: src.media_caption,
      media_permalink: src.media_permalink,
      trigger_type: src.trigger_type,
      match_mode: src.match_mode,
      whole_word: src.whole_word,
      dm_text: src.dm_text,
      button_label: src.button_label,
      public_replies_enabled: src.public_replies_enabled,
      destination_type: src.destination_type,
      destination_url: src.destination_url,
      destination_label: src.destination_label,
      link_slug: crypto.randomBytes(6).toString('base64url'),
      priority: (await this.repo.maxPriority(userId)) + 1,
    });
    await this.repo.replaceChildren(
      userId,
      row.id,
      [
        ...src.keywords.map((keyword) => ({ keyword, kind: 'include' as const })),
        ...src.exclude_keywords.map((keyword) => ({ keyword, kind: 'exclude' as const })),
      ],
      src.public_replies,
    );
    return this.get(userId, row.id);
  }

  async setStatus(userId: string, id: string, status: 'active' | 'paused' | 'archived'): Promise<AutomationView> {
    const existing = await this.get(userId, id);
    if (status === 'active') {
      await this.accounts.requireConnected(userId);
      const plan = await this.tier(userId);
      if ((PAID_SCOPES as readonly string[]).includes(existing.media_scope) && plan.id === 'starter') {
        throw new ForbiddenException('Upgrade your plan to reply on all posts or your next post.');
      }
    }
    await this.repo.updateAutomation(userId, id, {
      status,
      paused_reason: null,
      ...(status === 'active' && !existing.activated_at ? { activated_at: new Date().toISOString() } : {}),
    });
    return this.get(userId, id);
  }

  async remove(userId: string, id: string): Promise<{ deleted: true }> {
    await this.get(userId, id);
    await this.repo.deleteAutomation(userId, id);
    return { deleted: true };
  }

  /** `ids` in the new order, highest priority first. Unknown ids are rejected. */
  async reorder(userId: string, ids: string[]): Promise<{ reordered: number }> {
    const owned = new Set((await this.repo.listAutomations(userId)).map((a) => a.id));
    if (ids.some((id) => !owned.has(id)) || new Set(ids).size !== ids.length) {
      throw new BadRequestException('Unknown or repeated automation in the new order.');
    }
    await this.repo.setPriorities(userId, ids);
    return { reordered: ids.length };
  }
}

function unique(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter((k) => {
    const key = k.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
