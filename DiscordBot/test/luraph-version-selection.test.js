'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {LURAPH_SELECTABLE_VERSIONS, isLuraphVersionSelectable} = require('../src/index');

test('Luraph v14.8 is enabled consistently in both panel and button handler', () => {
  assert.deepEqual(LURAPH_SELECTABLE_VERSIONS, ['14.7', '14.8', '15.0']);
  assert.ok(LURAPH_SELECTABLE_VERSIONS.includes('14.8'));
  assert.ok(!LURAPH_SELECTABLE_VERSIONS.includes('14.9'));
  assert.equal(isLuraphVersionSelectable('14.8', '14.8'), true);
  assert.equal(isLuraphVersionSelectable('14.8', '14.7'), false);
  assert.equal(isLuraphVersionSelectable('14.9', '14.9'), false);
});
