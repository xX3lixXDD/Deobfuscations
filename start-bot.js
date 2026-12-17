'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const APP_ROOT = '/app';
const BOT_ENTRYPOINTS = Object.freeze({
  arena: path.join(APP_ROOT, 'src', 'index.js'),
  zigzag: path.join(APP_ROOT, 'ZigZagV2', 'src', 'index.js'),
});

function nonEmpty(value) {
  const normalized = String(value ?? '').trim();
  return normalized || null;
}

function getLaunchConfig(sourceEnv = process.env) {
  // Node reads Railway's literal hyphenated variable directly; BOT_TYPE is a
  // fallback for platforms that reject hyphens in environment variable names.
  const botType = [sourceEnv['BOT-TYPE'], sourceEnv.BOT_TYPE]
    .map(nonEmpty)
    .filter(Boolean)
    .map(value => value.toLowerCase())[0] || 'arena';
  const entrypoint = BOT_ENTRYPOINTS[botType];
  if (!entrypoint) {
    throw Object.assign(new Error(`Unknown bot type '${botType}'. Set BOT-TYPE=arena or BOT-TYPE=zigzag.`), { exitCode: 64 });
  }

  const env = { ...sourceEnv };
  if (botType === 'arena') {
    const token = nonEmpty(env.ARENA_DISCORD_TOKEN);
    if (token) env.DISCORD_TOKEN = token;
    const safeMode = nonEmpty(env.ARENA_SAFE_MODE);
    if (safeMode) env.SAFE_MODE = safeMode;
  } else {
    const token = nonEmpty(env.ZIGZAG_DISCORD_TOKEN) || nonEmpty(env.DISCORD_TOKEN);
    if (!token) {
      throw Object.assign(new Error('BOT-TYPE=zigzag requires ZIGZAG_DISCORD_TOKEN (or DISCORD_TOKEN).'), { exitCode: 78 });
    }
    env.DISCORD_TOKEN = token;
    env.TOOLS_ROOT = nonEmpty(env.TOOLS_ROOT) || path.join(APP_ROOT, 'tools');
    env.ZIGZAG_DISCORD_BOT_SRC = nonEmpty(env.ZIGZAG_DISCORD_BOT_SRC) || path.join(APP_ROOT, 'src');
    env.ZIGZAG_DISCORD_BOT_NODE_MODULES = nonEmpty(env.ZIGZAG_DISCORD_BOT_NODE_MODULES) || path.join(APP_ROOT, 'node_modules');
    env.SAFE_MODE = nonEmpty(env.ZIGZAG_SAFE_MODE) || nonEmpty(env.SAFE_MODE) || '1';
    // The shared Arena image enables MoonVeil for Arena. ZigZag has a dedicated
    // opt-in so turning SAFE_MODE off for `.dump` does not silently enable it.
    env.MOONVEIL_CS_ENABLED = nonEmpty(env.ZIGZAG_MOONVEIL_CS_ENABLED) || '0';
    const guildIds = nonEmpty(env.ZIGZAG_ALLOWED_GUILD_IDS);
    if (guildIds) env.ALLOWED_GUILD_IDS = guildIds;
    const prefix = nonEmpty(env.ZIGZAG_BOT_PREFIX);
    if (prefix) env.BOT_PREFIX = prefix;
  }

  return Object.freeze({ botType, entrypoint, env });
}

function startBot(sourceEnv = process.env) {
  const launch = getLaunchConfig(sourceEnv);
  const child = spawn(process.execPath, [launch.entrypoint], {
    env: launch.env,
    stdio: 'inherit',
  });

  const signalHandlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const handler = () => {
      if (!child.killed) child.kill(signal);
    };
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }

  child.once('error', error => {
    console.error(`Could not start ${launch.botType} bot (${error.code || 'SPAWN_FAILED'}).`);
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    for (const [name, handler] of signalHandlers) process.removeListener(name, handler);
    process.exitCode = signal
      ? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)
      : (code ?? 1);
  });
  return child;
}

if (require.main === module) {
  try {
    startBot();
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  }
}

module.exports = { BOT_ENTRYPOINTS, getLaunchConfig, startBot };
