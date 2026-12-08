import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AutoReplyService, monthStart } from './auto-reply.service';
import type { SaveAutomationDto } from './dto/auto-reply.dto';

const row = {
  id: 'a1', user_id: 'u1', account_id: 'acc', status: 'draft', media_scope: 'specific_media', ig_media_id: 'm1',
  media_thumbnail_url: 't', media_caption: 'c', media_permalink: 'p', trigger_type: 'keywords', match_mode: 'contains',
  whole_word: false, dm_text: 'hi', button_label: 'Go', public_replies_enabled: true, destination_type: 'url',
  destination_url: 'https://x.com', destination_label: null, link_slug: 'slug', priority: 0, activated_at: null,
  instagram_automation_keywords: [{ keyword: 'pdf', kind: 'include' }, { keyword: 'spam', kind: 'exclude' }],
  instagram_automation_replies: [{ body: 'b', position: 1 }, { body: 'a', position: 0 }],
};

const dto = (over: Partial<SaveAutomationDto> = {}): SaveAutomationDto => ({
  media_scope: 'specific_media', ig_media_id: 'm1', trigger_type: 'keywords', keywords: ['PDF', 'pdf', 'guide'],
  exclude_keywords: ['spam'], dm_text: 'hi', button_label: 'Go', public_replies_enabled: true, public_replies: ['a'],
  destination_type: 'url', destination_url: 'https://x.com', ...over,
});

function setup(tier = 'creator') {
  const repo = {
    getAccount: jest.fn().mockResolvedValue({ id: 'acc' }),
    listAutomations: jest.fn().mockResolvedValue([row, { ...row, id: 'a2', status: 'active', instagram_automation_keywords: undefined, instagram_automation_replies: undefined }]),
    automationStats: jest.fn().mockResolvedValue([{ automation_id: 'a1', matched: '4', sends: '3', views: '1', clicks: '1' }]),
    dmsSentSince: jest.fn().mockResolvedValue(3),
    getAutomation: jest.fn().mockResolvedValue(row),
    getMedia: jest.fn().mockResolvedValue({ ig_media_id: 'm1', thumbnail_url: 'th', caption: 'cap', permalink: 'pl' }),
    insertAutomation: jest.fn().mockResolvedValue({ id: 'new' }),
    updateAutomation: jest.fn(),
    replaceChildren: jest.fn(),
    maxPriority: jest.fn().mockResolvedValue(2),
    deleteAutomation: jest.fn(),
    setPriorities: jest.fn(),
  };
  const accounts = { requireConnected: jest.fn().mockResolvedValue({ account: { id: 'acc' } }) };
  const users = { getById: jest.fn().mockResolvedValue({ subscription_tier: tier }) };
  const config = { get: jest.fn().mockReturnValue('https://api') };
  return { svc: new AutoReplyService(repo as never, accounts as never, users as never, config as never), repo, accounts, users, config };
}

describe('AutoReplyService', () => {
  it('monthStart is the first of the UTC month', () => {
    expect(monthStart(new Date('2026-05-20T12:00:00Z')).toISOString()).toBe('2026-05-01T00:00:00.000Z');
    expect(monthStart().getUTCDate()).toBe(1);
  });

  it('builds the overview with real counts', async () => {
    const { svc } = setup();
    const o = await svc.overview('u1');
    expect(o.usage).toMatchObject({ used: 3, limit: 5000 });
    expect(o.plan).toEqual({ id: 'creator', name: expect.any(String), paid_scopes: true });
    expect(o.stats).toEqual({ automations: 2, active: 1, comments_matched: 4, dms_sent: 3, link_clicks: 1, ctr: 33.3 });
    expect(o.automations[0]).toMatchObject({ keywords: ['pdf'], exclude_keywords: ['spam'], public_replies: ['a', 'b'], tracked_url: 'https://api/api/v1/instagram-auto-reply/r/slug' });
    expect(o.automations[1].stats).toEqual({ matched: 0, sends: 0, views: 0, clicks: 0 });
  });

  it('overview handles no sends and missing config', async () => {
    const { svc, repo, config, users } = setup();
    repo.automationStats.mockResolvedValueOnce([]);
    config.get.mockReturnValue(undefined);
    users.getById.mockResolvedValueOnce(null);
    const o = await svc.overview('u1');
    expect(o.stats.ctr).toBe(0);
    expect(o.plan.paid_scopes).toBe(false);
    expect(o.automations[0].tracked_url).toBe('http://localhost:8080/api/v1/instagram-auto-reply/r/slug');
  });

  it('get throws for unknown automations', async () => {
    const { svc, repo } = setup();
    repo.getAutomation.mockResolvedValueOnce(null);
    await expect(svc.get('u1', 'x')).rejects.toThrow(NotFoundException);
  });

  it('creates an active automation with deduped keywords', async () => {
    const { svc, repo } = setup();
    await svc.create('u1', dto({ activate: true }));
    expect(repo.insertAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'active', priority: 3, ig_media_id: 'm1', media_thumbnail_url: 'th', user_id: 'u1', destination_label: null }),
    );
    expect(repo.replaceChildren).toHaveBeenCalledWith('u1', 'new', [
      { keyword: 'PDF', kind: 'include' },
      { keyword: 'guide', kind: 'include' },
      { keyword: 'spam', kind: 'exclude' },
    ], ['a']);
  });

  it('creates drafts with defaults for any-comment triggers', async () => {
    const { svc, repo } = setup();
    await svc.create('u1', dto({ trigger_type: 'any', keywords: undefined, exclude_keywords: undefined, public_replies_enabled: false, destination_label: 'Guide' }));
    expect(repo.insertAutomation).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft', activated_at: null, match_mode: 'contains', whole_word: false, destination_label: 'Guide', public_replies_enabled: false }));
    expect(repo.replaceChildren).toHaveBeenCalledWith('u1', 'new', [], []);
  });

  it('validates the wizard payload', async () => {
    const { svc, repo } = setup();
    await expect(svc.create('u1', dto({ keywords: [] }))).rejects.toThrow('keyword');
    await expect(svc.create('u1', dto({ public_replies: [] }))).rejects.toThrow('public reply');
    await expect(svc.create('u1', dto({ public_replies: undefined }))).rejects.toThrow(BadRequestException);
    await expect(svc.create('u1', dto({ ig_media_id: undefined }))).rejects.toThrow('Pick a post');
    repo.getMedia.mockResolvedValueOnce(null);
    await expect(svc.create('u1', dto())).rejects.toThrow('Refresh');
    await svc.create('u1', dto({ media_scope: 'all_media', ig_media_id: undefined }));
    expect(repo.insertAutomation).toHaveBeenCalledWith(expect.objectContaining({ ig_media_id: null, media_scope: 'all_media' }));
  });

  it('gates all/next post scopes on the starter plan', async () => {
    const { svc } = setup('starter');
    await expect(svc.create('u1', dto({ media_scope: 'next_media' }))).rejects.toThrow(ForbiddenException);
  });

  it('updates and activates', async () => {
    const { svc, repo } = setup();
    await svc.update('u1', 'a1', dto({ activate: true }));
    expect(repo.updateAutomation).toHaveBeenCalledWith('u1', 'a1', expect.objectContaining({ status: 'active', paused_reason: null }));
    repo.getAutomation.mockResolvedValue({ ...row, status: 'active' });
    await svc.update('u1', 'a1', dto({ activate: true }));
    expect(repo.updateAutomation).toHaveBeenLastCalledWith('u1', 'a1', expect.not.objectContaining({ status: 'active' }));
  });

  it('duplicates as a draft at the bottom', async () => {
    const { svc, repo } = setup();
    await svc.duplicate('u1', 'a1');
    expect(repo.insertAutomation).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft', priority: 3, dm_text: 'hi' }));
    expect(repo.insertAutomation.mock.calls[0][0].link_slug).not.toBe('slug');
    expect(repo.replaceChildren).toHaveBeenCalledWith('u1', 'new', [{ keyword: 'pdf', kind: 'include' }, { keyword: 'spam', kind: 'exclude' }], ['a', 'b']);
  });

  it('sets status', async () => {
    const { svc, repo, accounts } = setup();
    await svc.setStatus('u1', 'a1', 'active');
    expect(accounts.requireConnected).toHaveBeenCalled();
    expect(repo.updateAutomation).toHaveBeenCalledWith('u1', 'a1', expect.objectContaining({ status: 'active', activated_at: expect.any(String) }));
    repo.getAutomation.mockResolvedValue({ ...row, activated_at: 'x' });
    await svc.setStatus('u1', 'a1', 'active');
    expect(repo.updateAutomation).toHaveBeenLastCalledWith('u1', 'a1', { status: 'active', paused_reason: null });
    await svc.setStatus('u1', 'a1', 'archived');
    expect(repo.updateAutomation).toHaveBeenLastCalledWith('u1', 'a1', { status: 'archived', paused_reason: null });
  });

  it('will not resume a paid-scope automation on starter', async () => {
    const { svc, repo } = setup('starter');
    repo.getAutomation.mockResolvedValue({ ...row, media_scope: 'all_media' });
    await expect(svc.setStatus('u1', 'a1', 'active')).rejects.toThrow(ForbiddenException);
    repo.getAutomation.mockResolvedValue(row);
    await expect(svc.setStatus('u1', 'a1', 'active')).resolves.toBeTruthy();
  });

  it('removes and reorders', async () => {
    const { svc, repo } = setup();
    expect(await svc.remove('u1', 'a1')).toEqual({ deleted: true });
    expect(repo.deleteAutomation).toHaveBeenCalledWith('u1', 'a1');
    expect(await svc.reorder('u1', ['a2', 'a1'])).toEqual({ reordered: 2 });
    expect(repo.setPriorities).toHaveBeenCalledWith('u1', ['a2', 'a1']);
    await expect(svc.reorder('u1', ['zzz'])).rejects.toThrow(BadRequestException);
    await expect(svc.reorder('u1', ['a1', 'a1'])).rejects.toThrow(BadRequestException);
  });
});
