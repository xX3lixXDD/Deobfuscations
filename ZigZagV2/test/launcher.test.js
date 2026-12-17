'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BOT_ENTRYPOINTS, getLaunchConfig } = require('../../start-bot');

const launcherPath = path.resolve(__dirname, '../../start-bot.js');

function env(overrides = {}) {
  return {
    'BOT-TYPE': undefined,
    BOT_TYPE: undefined,
    DISCORD_TOKEN: undefined,
    ARENA_DISCORD_TOKEN: undefined,
    ZIGZAG_DISCORD_TOKEN: undefined,
    SAFE_MODE: undefined,
    ARENA_SAFE_MODE: undefined,
    ZIGZAG_SAFE_MODE: undefined,
    MOONVEIL_CS_ENABLED: undefined,
    ZIGZAG_MOONVEIL_CS_ENABLED: undefined,
    TOOLS_ROOT: undefined,
    ZIGZAG_DISCORD_BOT_SRC: undefined,
    ZIGZAG_DISCORD_BOT_NODE_MODULES: undefined,
    ALLOWED_GUILD_IDS: undefined,
    ZIGZAG_ALLOWED_GUILD_IDS: undefined,
    BOT_PREFIX: undefined,
    ZIGZAG_BOT_PREFIX: undefined,
    ...overrides,
  };
}

test('launcher defaults to Arena and allows an Arena-specific token', () => {
  const selection = getLaunchConfig(env({ ARENA_DISCORD_TOKEN: 'arena-test-token' }));
  assert.equal(selection.botType, 'arena');
  assert.equal(selection.entrypoint, BOT_ENTRYPOINTS.arena);
  assert.equal(selection.env.DISCORD_TOKEN, 'arena-test-token');
});

test('launcher selects ZigZag from BOT-TYPE and keeps execution features safe by default', () => {
  const selection = getLaunchConfig(env({
    'BOT-TYPE': ' ZIGZAG ',
    ZIGZAG_DISCORD_TOKEN: 'zigzag-test-token',
  }));
  assert.equal(selection.botType, 'zigzag');
  assert.equal(selection.entrypoint, '/app/ZigZagV2/src/index.js');
  assert.equal(selection.env.DISCORD_TOKEN, 'zigzag-test-token');
  assert.equal(selection.env.TOOLS_ROOT, '/app/tools');
  assert.equal(selection.env.ZIGZAG_DISCORD_BOT_SRC, '/app/src');
  assert.equal(selection.env.ZIGZAG_DISCORD_BOT_NODE_MODULES, '/app/node_modules');
  assert.equal(selection.env.SAFE_MODE, '1');
  assert.equal(selection.env.MOONVEIL_CS_ENABLED, '0');
});

test('launcher accepts BOT_TYPE as a shell-safe alias and applies ZigZag-specific settings', () => {
  const selection = getLaunchConfig(env({
    BOT_TYPE: 'zigzag',
    DISCORD_TOKEN: 'generic-token',
    ZIGZAG_SAFE_MODE: '0',
    ZIGZAG_MOONVEIL_CS_ENABLED: '1',
    ZIGZAG_ALLOWED_GUILD_IDS: 'guild-a,guild-b',
    ZIGZAG_BOT_PREFIX: '!',
  }));
  assert.equal(selection.entrypoint, BOT_ENTRYPOINTS.zigzag);
  assert.equal(selection.env.DISCORD_TOKEN, 'generic-token');
  assert.equal(selection.env.SAFE_MODE, '0');
  assert.equal(selection.env.MOONVEIL_CS_ENABLED, '1');
  assert.equal(selection.env.ALLOWED_GUILD_IDS, 'guild-a,guild-b');
  assert.equal(selection.env.BOT_PREFIX, '!');
});

test('hyphenated BOT-TYPE takes precedence over the BOT_TYPE alias', () => {
  const selection = getLaunchConfig(env({
    'BOT-TYPE': 'arena',
    BOT_TYPE: 'zigzag',
    DISCORD_TOKEN: 'arena-token',
  }));
  assert.equal(selection.botType, 'arena');
  assert.equal(selection.entrypoint, BOT_ENTRYPOINTS.arena);
});

test('Node entrypoint receives Railway BOT-TYPE with its literal hyphen', () => {
  const childEnv = { ...process.env, 'BOT-TYPE': 'zigzag' };
  delete childEnv.BOT_TYPE;
  delete childEnv.DISCORD_TOKEN;
  delete childEnv.ZIGZAG_DISCORD_TOKEN;
  const result = spawnSync(process.execPath, [launcherPath], { env: childEnv, encoding: 'utf8' });
  assert.equal(result.status, 78);
  assert.match(result.stderr, /BOT-TYPE=zigzag requires ZIGZAG_DISCORD_TOKEN/);
});

test('launcher fails clearly for missing ZigZag token and unknown bot types', () => {
  assert.throws(
    () => getLaunchConfig(env({ 'BOT-TYPE': 'zigzag' })),
    error => error.exitCode === 78 && /ZIGZAG_DISCORD_TOKEN/.test(error.message),
  );
  assert.throws(
    () => getLaunchConfig(env({ 'BOT-TYPE': 'other', DISCORD_TOKEN: 'unused' })),
    error => error.exitCode === 64 && /BOT-TYPE=arena or BOT-TYPE=zigzag/.test(error.message),
  );
});
