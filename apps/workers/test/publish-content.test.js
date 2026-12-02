const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contentFor } = require('../dist/publish/publish.service');

test('no composer content keeps the old title-only behaviour', () => {
  assert.deepEqual(contentFor('youtube', {}, 'Clip'), { title: 'Clip' });
  assert.deepEqual(contentFor('instagram', {}, 'Clip'), { title: 'Clip' });
});

test('YouTube gets its own title, description + hashtags, privacy and audience', () => {
  assert.deepEqual(
    contentFor('youtube', { youtube: { title: ' My title ', description: 'Desc', hashtags: ['AI', '#Shorts'], privacy: 'unlisted', made_for_kids: true } }, 'Clip'),
    { title: 'My title', caption: 'Desc\n\n#AI #Shorts', privacy: 'unlisted', madeForKids: true },
  );
  assert.equal(contentFor('youtube', { youtube: { title: '' } }, 'Clip').title, 'Clip');
  assert.equal(contentFor('youtube', { youtube: { title: 'T' } }, 'Clip').caption, undefined);
});

test('Instagram gets caption + hashtags and the cover frame; YouTube text is not reused', () => {
  assert.deepEqual(
    contentFor('instagram', { youtube: { title: 'YT' }, instagram: { caption: 'Hello', hashtags: ['reels'], cover_offset_ms: 2000 } }, 'Clip'),
    { title: 'Clip', caption: 'Hello\n\n#reels', coverOffsetMs: 2000 },
  );
  assert.equal(contentFor('instagram', { instagram: { caption: '', hashtags: ['only'] } }, 'Clip').caption, '#only');
});

test('facebook: description plus hashtags becomes the Reel text', () => {
  const { contentFor } = require('../dist/publish/publish.service');
  assert.deepEqual(contentFor('facebook', { facebook: { description: 'Watch this', hashtags: ['Reels', '#ai'] } }, 'Fallback'), {
    title: 'Fallback',
    caption: 'Watch this\n\n#Reels #ai',
  });
  assert.deepEqual(contentFor('facebook', {}, 'Fallback'), { title: 'Fallback' });
});
