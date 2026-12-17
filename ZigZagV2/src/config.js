'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

function parseEnvLine(line) {
  const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
  if (!match) return null;
  let value = match[2];
  if (value.length >= 2 && value[0] === '"' && value.at(-1) === '"') {
    value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  } else if (value.length >= 2 && value[0] === "'" && value.at(-1) === "'") {
    value = value.slice(1, -1);
  } else {
    value = value.replace(/\s+#.*$/, '').trim();
  }
  return [match[1], value];
}

function loadEnvFile(filePath = path.resolve(__dirname, '../.env')) {
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const line of text.split(/\r?\n/)) {
    const pair = parseEnvLine(line);
    if (pair && process.env[pair[0]] === undefined) process.env[pair[0]] = pair[1];
  }
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) return fallback;
  return Math.min(parsed, maximum);
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseCsv(value) {
  return new Set(String(value || '').split(',').map(item => item.trim()).filter(Boolean));
}

loadEnvFile();

const repoRoot = path.resolve(__dirname, '../..');
const toolsRoot = path.resolve(process.env.TOOLS_ROOT || repoRoot);
const discordBotSrc = path.resolve(process.env.ZIGZAG_DISCORD_BOT_SRC || path.join(toolsRoot, 'DiscordBot', 'src'));
const discordBotNodeModules = path.resolve(process.env.ZIGZAG_DISCORD_BOT_NODE_MODULES || path.join(toolsRoot, 'DiscordBot', 'node_modules'));
const safeMode = parseBoolean(process.env.SAFE_MODE, true);

// The shared runner reads these independently. Defaults fit the standalone
// ZigZag image; the combined Arena image may point at its existing /app/src and
// /app/node_modules without copying a second DiscordBot checkout.
process.env.TOOLS_ROOT ||= toolsRoot;
process.env.SAFE_MODE = safeMode ? '1' : '0';
process.env.MOONVEIL_CS_ENABLED ??= '0';
// MoonVeil in safe mode is answered by the vendored static inspection: the
// interpreter-backed runtime stays off here, so without this flag a MoonVeil
// upload has no path at all and the command refuses. Default it on the way the
// combined image and .env.example already do; an explicit `0` opts out.
process.env.MOONVEIL_EXTERNAL_ANALYSIS ??= '1';
process.env.NODE_PATH = [
  discordBotNodeModules,
  process.env.NODE_PATH || '',
].filter(Boolean).join(path.delimiter);
Module._initPaths();

const prefix = String(process.env.BOT_PREFIX || '.');
if (!prefix || prefix.length > 4 || /\s/.test(prefix)) throw new Error('BOT_PREFIX must be 1–4 non-space characters.');

const config = Object.freeze({
  token: String(process.env.DISCORD_TOKEN || '').trim(),
  prefix,
  allowedGuildIds: parseCsv(process.env.ALLOWED_GUILD_IDS),
  repoRoot,
  toolsRoot,
  discordBotSrc,
  safeMode,
  maxInputBytes: boundedInteger(process.env.MAX_INPUT_BYTES, 4 * 1024 * 1024, 1024, 8 * 1024 * 1024),
  maxOutputBytes: boundedInteger(process.env.MAX_OUTPUT_BYTES, 8 * 1024 * 1024, 1024, 16 * 1024 * 1024),
  // Matches the Arena bot's default so both bots give an engine (and MoonVeil's
  // runtime dump in particular) the same ceiling for the same sample.
  processTimeoutMs: boundedInteger(process.env.PROCESS_TIMEOUT_MS, 150000, 1000, 180000),
  maxConcurrentJobs: boundedInteger(process.env.MAX_CONCURRENT_JOBS, 2, 1, 6),
  maxQueuedJobs: boundedInteger(process.env.MAX_QUEUED_JOBS, 12, 0, 48),
  maxPendingSelections: 12,
  maxPendingBytes: 16 * 1024 * 1024,
  selectionTtlMs: 5 * 60 * 1000,
});

module.exports = Object.freeze({ ...config, helpers: Object.freeze({ parseEnvLine, loadEnvFile, boundedInteger, parseBoolean, parseCsv }) });
