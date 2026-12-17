'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const config = require('../src/config');

test('configuration defaults to safe mode and caps size/process limits', () => {
  assert.equal(config.helpers.parseBoolean(undefined, true), true);
  assert.equal(process.env.SAFE_MODE, config.safeMode ? '1' : '0');
  assert.equal(config.maxInputBytes, 4 * 1024 * 1024);
  assert.equal(config.helpers.boundedInteger('999999999', 10, 1, 100), 100);
  assert.deepEqual(config.helpers.parseEnvLine('TOKEN="a b"'), ['TOKEN', 'a b']);
});

test('MoonVeil static inspection defaults on, and an explicit opt-out survives', () => {
  // A fresh process per case: config.js applies the default exactly once, at
  // load, and this file has already loaded it.
  const script = 'require("./src/config"); process.stdout.write(String(process.env.MOONVEIL_EXTERNAL_ANALYSIS));';
  const base = { ...process.env };
  delete base.MOONVEIL_EXTERNAL_ANALYSIS;
  const run = extra => spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...base, ...extra },
    encoding: 'utf8',
  });
  const on = run({});
  assert.equal(on.status, 0, on.stderr);
  assert.equal(on.stdout.trim(), '1', 'a checkout without a .env still gets static inspection');
  const off = run({ MOONVEIL_EXTERNAL_ANALYSIS: '0' });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(off.stdout.trim(), '0', 'an explicit opt-out is not overwritten');
});
