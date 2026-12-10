import { ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import { AutoReplyWebhookService } from './auto-reply-webhook.service';

function setup(cfg: Record<string, string | undefined> = {}) {
  const config = { get: jest.fn((k: string) => ({ metaAppSecret: 'secret', instagramWebhookVerifyToken: 'verify', ...cfg })[k]) };
  const repo = {
    markSeen: jest.fn().mockResolvedValue(undefined),
    getAutomationBySlug: jest.fn().mockResolvedValue({ id: 'a1', user_id: 'u1', destination_url: 'https://dest' }),
    insertClick: jest.fn().mockResolvedValue(undefined),
  };
  const queue = { add: jest.fn() };
  return { svc: new AutoReplyWebhookService(config as never, repo as never, queue as never), repo, queue };
}

describe('AutoReplyWebhookService', () => {
  it('answers the verification challenge', () => {
    const { svc } = setup();
    expect(svc.verifyChallenge('subscribe', 'verify', '123')).toBe('123');
    expect(() => svc.verifyChallenge('subscribe', 'wrong', '123')).toThrow(ForbiddenException);
    expect(() => svc.verifyChallenge('unsubscribe', 'verify', '1')).toThrow(ForbiddenException);
    expect(() => svc.verifyChallenge('subscribe', 'verify', undefined)).toThrow(ForbiddenException);
    expect(() => setup({ instagramWebhookVerifyToken: '' }).svc.verifyChallenge('subscribe', '', '1')).toThrow(ForbiddenException);
  });

  it('verifies X-Hub-Signature-256', () => {
    const { svc } = setup();
    const body = Buffer.from('{"a":1}');
    const sig = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
    expect(svc.verifySignature(body, sig)).toBe(true);
    expect(svc.verifySignature(body, 'sha256=00')).toBe(false);
    expect(svc.verifySignature(body, `sha256=${'0'.repeat(64)}`)).toBe(false);
    expect(svc.verifySignature(undefined, sig)).toBe(false);
    expect(svc.verifySignature(body, undefined)).toBe(false);
    expect(setup({ metaAppSecret: undefined }).svc.verifySignature(body, sig)).toBe(false);
  });

  it('accepts webhooks signed with the Facebook app secret', () => {
    const body = Buffer.from('{"a":1}');
    const fbSig = `sha256=${crypto.createHmac('sha256', 'fbsecret').update(body).digest('hex')}`;
    expect(setup({ facebookAppSecret: 'fbsecret' }).svc.verifySignature(body, fbSig)).toBe(true);
    expect(setup().svc.verifySignature(body, fbSig)).toBe(false);
  });

  it('queues comments and records read receipts', async () => {
    const { svc, queue, repo } = setup();
    const result = await svc.handle({
      object: 'instagram',
      entry: [
        {
          id: 'ig1',
          time: 1700000000,
          changes: [
            { field: 'comments', value: { id: 'c1', text: 'pdf', from: { id: 'f1', username: 'fan' }, media: { id: 'm1' } } },
            { field: 'comments', value: { id: 'c2', parent_id: 'c1' } },
            { field: 'mentions', value: { id: 'x' } },
            { field: 'comments' },
          ],
          messaging: [{ read: { mid: 'mid1' }, timestamp: 1700000000000 }, { read: {} }, {}],
        },
        { changes: [{ field: 'comments', value: { id: 'nope' } }] },
        { id: 'ig2' },
      ],
    });
    expect(result).toEqual({ queued: 2, seen: 1 });
    expect(queue.add).toHaveBeenCalledWith(
      'comment',
      { igUserId: 'ig1', commentId: 'c1', mediaId: 'm1', text: 'pdf', fromId: 'f1', fromUsername: 'fan', parentId: null, receivedAt: '2023-11-14T22:13:20.000Z' },
      expect.objectContaining({ jobId: 'ig-comment-ig1-c1', attempts: 5 }),
    );
    expect(queue.add.mock.calls[1][1]).toMatchObject({ text: '', fromId: null, mediaId: null, parentId: 'c1' });
    expect(repo.markSeen).toHaveBeenCalledWith(['mid1'], '2023-11-14T22:13:20.000Z');
  });

  it('ignores other objects and survives markSeen errors', async () => {
    const { svc, repo } = setup();
    expect(await svc.handle({ object: 'page' })).toEqual({ queued: 0, seen: 0 });
    expect(await svc.handle({ object: 'instagram' })).toEqual({ queued: 0, seen: 0 });
    repo.markSeen.mockRejectedValueOnce(new Error('db'));
    expect(await svc.handle({ object: 'instagram', entry: [{ id: 'ig', messaging: [{ read: { mid: 'm' } }] }] })).toEqual({ queued: 0, seen: 1 });
  });

  it('tracks people, not link-preview bots', async () => {
    const { svc, repo } = setup();
    expect(await svc.trackClick('slug', { ip: '1.2.3.4', userAgent: 'Mozilla/5.0 Instagram', referer: 'r' })).toBe('https://dest');
    expect(repo.insertClick).toHaveBeenCalledWith(expect.objectContaining({ automation_id: 'a1', user_id: 'u1', visitor_hash: expect.stringMatching(/^[a-f0-9]{64}$/) }));
    repo.insertClick.mockClear();
    await svc.trackClick('slug', { ip: '1.2.3.4', userAgent: 'facebookexternalhit/1.1', referer: undefined });
    expect(repo.insertClick).not.toHaveBeenCalled();
    await svc.trackClick('slug', { ip: undefined, userAgent: undefined, referer: undefined });
    expect(repo.insertClick).toHaveBeenCalledWith(expect.objectContaining({ visitor_hash: null, user_agent: null, referer: null }));
    repo.insertClick.mockRejectedValueOnce(new Error('db'));
    expect(await setup({ metaAppSecret: undefined }).svc.trackClick('slug', { ip: '1', userAgent: 'x', referer: undefined })).toBe('https://dest');
    repo.getAutomationBySlug.mockResolvedValueOnce(null);
    expect(await svc.trackClick('missing', { ip: '1', userAgent: 'x', referer: undefined })).toBeNull();
  });

  it('logs click insert failures without failing the redirect', async () => {
    const { svc, repo } = setup();
    repo.insertClick.mockRejectedValueOnce(new Error('db'));
    expect(await svc.trackClick('slug', { ip: '1', userAgent: 'x', referer: undefined })).toBe('https://dest');
  });
});
