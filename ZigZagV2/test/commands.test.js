'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand, parseSelectionId, selectionId } = require('../src/commands');

test('recognizes the independent ZigZag command set and aliases', () => {
  assert.deepEqual(parseCommand('.deobf https://files.example/script.lua'), {
    name: 'deobf', rawName: 'deobf', args: 'https://files.example/script.lua',
  });
  assert.equal(parseCommand('.fetch https://files.example/script.lua').name, 'get');
  assert.equal(parseCommand('.deobfuscate').name, 'deobf');
  assert.equal(parseCommand('.detect sample.lua').name, 'detect');
  assert.equal(parseCommand('.dump').name, 'dump');
  assert.deepEqual(parseCommand('.lurp'), { name: 'lurp', rawName: 'lurp', args: '' });
  assert.equal(parseCommand('.lurp https://files.example/script.lua').args, 'https://files.example/script.lua');
  assert.equal(parseCommand('.wYnFuscate sample.lua'), null);
  assert.equal(parseCommand('ordinary chat'), null);
  assert.equal(parseCommand('.deobf', '!'), null);
});

test('selection custom IDs are bounded and map only to registered engines or dumpers', () => {
  const token = '0123456789abcdefabcd';
  const id = selectionId(token, 'prometheus');
  assert.deepEqual(parseSelectionId(id), { token, engineId: 'prometheus' });
  const dumperId = selectionId(token, 'luraph-constants');
  assert.deepEqual(parseSelectionId(dumperId), { token, engineId: 'luraph-constants' });
  assert.equal(parseSelectionId(`zigzag:v2:choose:${token}:arena-env`), null);
  assert.throws(() => selectionId('not-a-token', 'prometheus'));
});
