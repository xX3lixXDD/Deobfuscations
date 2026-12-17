'use strict';

/**
 * `.ping` and `.status`: what the bot can answer about itself without running an
 * engine, downloading anything, or touching a user's file.
 *
 * The status view is a catalogue with two inputs: the maturity of each engine as
 * it is written down here, and whether the files that engine needs are present
 * in this checkout. A vendored engine that is missing downgrades its command to
 * `development` instead of promising an answer the deployment cannot give. The
 * catalogue is deliberately short — one line per command — so the reply fits in
 * a single message.
 */

const fs = require('node:fs');
const path = require('node:path');

/** working → the engine answers; partial → answers with known gaps; development → not usable yet. */
const STATES = Object.freeze(['working', 'partial', 'development']);

const ROOT = path.resolve(__dirname, '../..');

/**
 * `requires` is a path relative to the repository root (or an absolute one). A
 * missing path downgrades the entry to `development` and says why.
 */
const CATALOG = Object.freeze([
  // ── Static deobfuscators ────────────────────────────────────────────────
  { command: '.hec', label: 'Hercules', state: 'working', requires: 'Hercules' },
  { command: '.irv', label: 'IronVeil V1', state: 'working', requires: 'IronVeil' },
  { command: '.ib2', label: 'IronBrew 2', state: 'partial', requires: 'IronBrew2' },
  { command: '.ms3', label: 'MoonSec V3', state: 'working', requires: 'MoonSec' },
  { command: '.ms2', label: 'MoonSec V2', state: 'partial', requires: 'MoonSec' },
  { command: '.clyd', label: 'Clyde V2', state: 'working', requires: 'Clyde' },
  { command: '.lus', label: 'Luast', state: 'working', requires: 'Luast' },
  { command: '.wrd', label: 'WeAreDevs', state: 'working', requires: 'WeAreDevs-Deobfuscator' },
  { command: '.gofenv', label: 'Goofyscator Env Logger (.gof14 alias)', state: 'partial', requires: path.join('DiscordBot', 'src', 'goofy-env.js') },
  { command: '.gof', label: 'Goofy', state: 'working', requires: 'GoofyScrator' },
  { command: '.77', label: '77Fuscator', state: 'working', requires: '77Fuscator' },
  { command: '.rbx', label: 'rbx.lol', state: 'working', requires: 'rbx.lol' },
  { command: '.obs', label: 'Obscura VM', state: 'working', requires: path.join('DiscordBot', 'src', 'obscura-vm.js') },
  { command: '.lob', label: 'LuaObfuscator', state: 'partial', requires: 'LuaObfuscator-Deobfuscator' },
  { command: '.xh', label: 'XHider', state: 'partial', requires: 'XHider' },
  { command: '.psu', label: 'PSU', state: 'partial', requires: 'PSU' },
  { command: '.exf', label: 'ExFuscator', state: 'partial', requires: 'ExFuscator' },
  { command: '.eat', label: 'Eatfuscator', state: 'partial', requires: 'Eatfuscator' },
  { command: '.azt', label: 'AZT', state: 'partial', requires: 'AZT' },
  { command: '.phs', label: 'PHS1XO', state: 'partial' },
  { command: '.25ms', label: '25ms', state: 'partial', requires: '25ms' },
  { command: '.lph', label: 'Luraph 14.x', state: 'partial', requires: 'Luraph' },
  { command: '.wyn', label: 'wYnFuscate', state: 'partial' },

  // ── Dumpers and runtime observation ─────────────────────────────────────
  { command: '.detect', label: 'Static detection', state: 'working' },
  { command: '.lbc', label: 'Luau bytecode', state: 'partial', requires: 'Decompliers' },
  { command: '.luac', label: 'Lua bytecode (unluac)', state: 'partial', requires: 'Decompliers' },
  { command: '.dump', label: 'Arena Env trace', state: 'partial', requires: path.join('Env', 'run.js') },
  { command: '.names', label: 'Runtime Luau Names Logger', state: 'partial', requires: path.join('Env', 'luau-name-logger.js') },
  { command: '.snv', label: 'SnowVeil dumper', state: 'partial', requires: path.join('DiscordBot', 'src', 'snowveil-dumper.js') },
  { command: '.mnv', label: 'MoonVeil 1.4.x', state: 'partial', requires: 'MoonVeil', probe: moonveilProbe },

  // ── Helpers ────────────────────────────────────────────────────────────
  { command: '.rename', label: 'Rename + format', state: 'working', requires: 'Renamer' },
  { command: '.format', label: 'Formatter', state: 'working' },
  { command: '.reconstruct', label: 'Reconstruction', state: 'working' },
]);

/** Whether `.mnv` can actually run here: the CLI is built and `luau` is present. */
function moonveilProbe() {
  try {
    const state = require('./moonveil-engine').availability();
    if (state.available) return { available: true, note: null };
    const note = {
      disabled: 'needs MOONVEIL_CS_ENABLED=1',
      'not-built': 'needs a built MoonVeil CLI',
      'no-luau': 'needs the luau interpreter',
    }[state.reason] || `needs ${state.reason}`;
    // The fallback is a different engine with a different flag; naming it here
    // is the difference between ".mnv is broken" and ".mnv answers with the
    // vendored analyzers instead of a reading of its own".
    try {
      const external = require('./moonveil-v2/external-analysis');
      if (external.enabled() && fs.existsSync(external.EXTERNAL)) {
        return { available: false, note: `${note}; reads with the vendored analyzers instead` };
      }
    } catch {}
    return { available: false, note };
  } catch {
    return null;
  }
}

const SECTIONS = Object.freeze([
  { title: 'Deobfuscators', commands: ['.hec', '.irv', '.ib2', '.ms3', '.ms2', '.clyd', '.lus', '.wrd', '.gof', '.77', '.rbx', '.obs', '.lob', '.xh', '.psu', '.exf', '.eat', '.azt', '.phs', '.25ms', '.lph', '.wyn'] },
  { title: 'Dumpers and runtime', commands: ['.gofenv', '.detect', '.lbc', '.luac', '.dump', '.names', '.snv', '.mnv'] },
  { title: 'Helpers', commands: ['.rename', '.format', '.reconstruct'] },
]);

/** One line of the catalogue, with its state resolved against this checkout. */
function resolveEntry(entry, { root = ROOT, exists = fs.existsSync } = {}) {
  const requiredPath = entry.requires ? path.resolve(root, entry.requires) : null;
  const available = requiredPath ? Boolean(exists(requiredPath)) : true;
  // A probe answers a question the file list cannot: whether a runtime engine is
  // switched on and has its interpreter. It never changes the maturity of the
  // command, it adds the one line that explains what is missing here.
  const probed = typeof entry.probe === 'function' ? entry.probe() : null;
  return {
    command: entry.command,
    label: entry.label,
    state: available ? entry.state : 'development',
    missing: available ? null : entry.requires,
    note: available && probed && !probed.available ? probed.note : null,
  };
}

/**
 * Build the whole report. Nothing here touches the network or another process,
 * so `.status` cannot stall the queue.
 */
function buildStatusReport({ root = ROOT, exists = fs.existsSync, extra = [] } = {}) {
  const byCommand = new Map(CATALOG.map(entry => [entry.command, entry]));
  for (const entry of extra) byCommand.set(entry.command, entry);
  const sections = SECTIONS.map(section => ({
    title: section.title,
    entries: section.commands
      .map(command => byCommand.get(command))
      .filter(Boolean)
      .map(entry => resolveEntry(entry, { root, exists })),
  })).filter(section => section.entries.length);
  const counts = { working: 0, partial: 0, development: 0 };
  for (const section of sections) for (const entry of section.entries) counts[entry.state] += 1;
  return { sections, counts };
}

// Plain ASCII: the bot's icons come from the emoji pack, never from source.
const STATE_MARK = Object.freeze({ working: '[ok]', partial: '[part]', development: '[dev]' });
const STATE_WORD = Object.freeze({ working: 'working', partial: 'partial', development: 'in development' });

/**
 * Plain text, bounded: Discord rejects a message over 2000 characters, so the
 * list is truncated rather than making the whole reply fail.
 */
function formatStatusReport(report, { maxLength = 1900 } = {}) {
  const lines = [
    `**Engine status** — ${report.counts.working} working · ${report.counts.partial} partial · ${report.counts.development} in development`,
    '',
  ];
  for (const section of report.sections) {
    lines.push(`**${section.title}**`);
    let width = 0;
    for (const entry of section.entries) width = Math.max(width, entry.command.length);
    for (const entry of section.entries) {
      const missing = entry.missing ? ` — needs ${entry.missing}` : entry.note ? ` — ${entry.note}` : '';
      lines.push(`${STATE_MARK[entry.state]} \`${entry.command.padEnd(width)}\` ${entry.label} · ${STATE_WORD[entry.state]}${missing}`);
    }
    lines.push('');
  }
  lines.push('[ok] answers · [part] answers with known gaps · [dev] in development / not usable in this deployment');
  lines.push('A status is the engine\'s coverage, not a promise about a specific file.');
  let text = lines.join('\n').trimEnd();
  if (text.length > maxLength) {
    const notice = '\n… list truncated; ask an administrator for the full table.';
    text = `${text.slice(0, Math.max(0, maxLength - notice.length)).trimEnd()}${notice}`.slice(0, maxLength);
  }
  return text;
}

/** Seconds, minutes and hours in the shape a person reads quickly. */
function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * `.ping` reports what the bot can measure about itself: the gateway heartbeat,
 * how long this reply took, how long it has been up, and how busy the single
 * worker is. No engine runs, so a slow engine never makes `.ping` slow.
 */
function measurePing({ client = null, receivedAt = null, now = Date.now, queue = null, cooldownMs = 0 } = {}) {
  const gateway = Number.isFinite(client?.ws?.ping) && client.ws.ping >= 0 ? Math.round(client.ws.ping) : null;
  const roundTrip = Number.isFinite(receivedAt) ? Math.max(0, now() - receivedAt) : null;
  const uptime = Number.isFinite(client?.uptime) && client.uptime >= 0
    ? client.uptime
    : (typeof process.uptime === 'function' ? process.uptime() * 1000 : null);
  const stats = typeof queue?.stats === 'function' ? queue.stats() : null;
  return {
    gateway,
    roundTrip,
    uptimeMs: uptime,
    queue: stats ? { running: Boolean(stats.running), waiting: Number(stats.waiting) || 0, maxWaiting: Number(stats.maxWaiting) || 0 } : null,
    cooldownMs: Number(cooldownMs) || 0,
  };
}

function formatPing(ping) {
  const parts = [
    `Gateway ${ping.gateway === null ? 'n/a' : `${ping.gateway} ms`}`,
    `round trip ${ping.roundTrip === null ? 'n/a' : `${ping.roundTrip} ms`}`,
  ];
  if (Number.isFinite(ping.uptimeMs)) parts.push(`up ${formatDuration(ping.uptimeMs)}`);
  if (ping.queue) {
    const busy = ping.queue.running ? 'busy' : 'idle';
    parts.push(`worker ${busy}, ${ping.queue.waiting}/${ping.queue.maxWaiting} waiting`);
  }
  if (ping.cooldownMs > 0) parts.push(`cooldown ${formatDuration(ping.cooldownMs)}`);
  return `Pong — ${parts.join(' · ')}`;
}

module.exports = {
  CATALOG, SECTIONS, STATES,
  resolveEntry, buildStatusReport, formatStatusReport, formatDuration,
  measurePing, formatPing,
};
