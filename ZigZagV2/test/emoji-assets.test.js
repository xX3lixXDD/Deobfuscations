'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EMOJI_TOKENS, getEmojiTokens } = require('../src/emoji-assets');

test('uses the two uploaded Discord Bot emojis inline with the requested mapping', () => {
  assert.deepEqual(getEmojiTokens(), {
    loading: '<a:43798:1582649813466488906>',
    success: '<a:43799:1582649832353304586>',
  });
  assert.equal(Object.isFrozen(EMOJI_TOKENS), true);
});

test('keeps the supplied WebP source images in the bot assets folder', () => {
  const assetsDir = path.join(__dirname, '..', 'assets');
  for (const name of ['syncrypt-loading.webp', 'syncrypt-success.webp']) {
    const image = fs.readFileSync(path.join(assetsDir, name));
    assert.equal(image.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(image.subarray(8, 12).toString('ascii'), 'WEBP');
    assert.ok(image.length < 256 * 1024);
  }
});
