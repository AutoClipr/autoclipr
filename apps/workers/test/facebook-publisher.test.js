const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FacebookPublisherService } = require('../dist/publish/facebook-publisher.service');

function withFetch(responses, fn) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const r = responses.shift();
    return { ok: r.ok ?? true, statusText: 'x', json: async () => r.body };
  };
  return fn(calls).finally(() => { global.fetch = original; });
}

function clip() {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), 'clip.mp4');
  fs.writeFileSync(p, Buffer.from('video-bytes'));
  return p;
}

test('facebook reel: start, upload bytes, finish as published, wait', () =>
  withFetch([
    { body: { video_id: 'v1' } },
    { body: { success: true } },
    { body: { success: true } },
    { body: { status: { video_status: 'ready' } } },
  ], async (calls) => {
    const r = await new FacebookPublisherService().uploadReel({ pageToken: 'tok', pageId: 'p1', description: 'Hello', localClipPath: clip() });
    assert.deepEqual(r, { postId: 'v1', postUrl: 'https://www.facebook.com/reel/v1' });
    assert.match(calls[0].url, /\/p1\/video_reels$/);
    assert.equal(new URLSearchParams(calls[0].init.body).get('upload_phase'), 'start');
    assert.equal(calls[1].url, 'https://rupload.facebook.com/video-upload/v21.0/v1');
    assert.equal(calls[1].init.headers.Authorization, 'OAuth tok');
    assert.equal(calls[1].init.headers.file_size, '11');
    const finish = new URLSearchParams(calls[2].init.body);
    assert.equal(finish.get('video_state'), 'PUBLISHED');
    assert.equal(finish.get('description'), 'Hello');
  }));

test('facebook reel: API errors surface', () =>
  withFetch([{ ok: false, body: { error: { message: 'Invalid page' } } }], async () => {
    await assert.rejects(new FacebookPublisherService().uploadReel({ pageToken: 't', pageId: 'p', description: '', localClipPath: clip() }), /Invalid page/);
  }));

test('facebook reel: upload failure and processing error', async () => {
  await withFetch([{ body: { video_id: 'v' } }, { ok: false, body: { error: { message: 'too big' } } }], async () => {
    await assert.rejects(new FacebookPublisherService().uploadReel({ pageToken: 't', pageId: 'p', description: '', localClipPath: clip() }), /too big/);
  });
  await withFetch([
    { body: { video_id: 'v' } }, { body: { success: true } }, { body: { success: true } },
    { body: { status: { processing_phase: { status: 'error', error: { message: 'bad codec' } } } } },
  ], async () => {
    await assert.rejects(new FacebookPublisherService().uploadReel({ pageToken: 't', pageId: 'p', description: '', localClipPath: clip() }), /bad codec/);
  });
});
