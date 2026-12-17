'use strict';
// "You mean this command?" — a bounded edit-distance guess. It never runs the
// guessed command on its own: the answer is a button the author must press.
const COMMAND_LABELS = Object.freeze({
  '.get': 'Get', '.deobf': 'Deobf', '.help': 'Help', '.support': 'Support',
  '.ping': 'Ping', '.status': 'Status', '.detect': 'Detect', '.dump': 'Dump', '.hook': 'Hook', '.loader': 'Loader Cracker',
  '.emojis': 'Emojis', '.guard': 'Guard', '.dev': 'Dev', '.set-up': 'Setup',
  '.update': 'Update', '.cd': 'Countdown', '.decomplier': 'Decompiler',
  '.luac': 'Lua Bytecode', '.lbc': 'Luau Bytecode', '.psu': 'PSU', '.ib2': 'IronBrew 2',
  '.irv': 'IronVeil', '.gof': 'Goofy', '.azt': 'AZT', '.phs': 'PHS1XO',
  '.eat': 'Eatfuscator', '.lph': 'Luraph', '.xh': 'XHider', '.exf': 'ExFuscator',
  '.exfenv': 'ExFuscator Env', '.lus': 'Luast', '.77': '77Fuscator',
  '.77deobf': '77Fuscator', '.hec': 'Hercules', '.25ms': '25ms',
  '.ms3': 'MoonSec V3', '.msc': 'MoonSec V3', '.ms2': 'MoonSec V2',
  '.clyd': 'Clyde', '.rbx': 'rbx.lol', '.wrd': 'WeAreDevs', '.lob': 'LuaObfuscator',
  '.snv': 'SnowVeil', '.mnv': 'MoonVeil', '.mnv2': 'MoonVeil 2',
  '.rename': 'Rename', '.names': 'Runtime Names Logger', '.format': 'Format', '.reconstruct': 'Reconstruct',
  '.obs': 'Obscura', '.obsc': 'Obscura', '.decor': 'Decor',
});

const MAX_TOKEN = 24;
const MAX_DISTANCE = 2;

function distance(left, right) {
  const a = left.toLowerCase(), b = right.toLowerCase();
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > MAX_DISTANCE) return MAX_TOKEN;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let beforePrevious = null;
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
      if (beforePrevious && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

function suggestionFor(content) {
  const text = String(content || '').trim();
  const token = text.split(/\s+/)[0];
  if (!token || token.length < 3 || token[0] !== '.') return null;
  const typed = token.toLowerCase();
  if (Object.hasOwn(COMMAND_LABELS, typed)) return null;
  if (typed.length > MAX_TOKEN) return null;
  let best = null;
  for (const [command, label] of Object.entries(COMMAND_LABELS)) {
    const cost = distance(typed, command);
    if (cost > MAX_DISTANCE) continue;
    if (command[1] !== typed[1]) continue;
    if (!best || cost < best.distance || (cost === best.distance && command.length < best.command.length)) {
      best = { command, label, distance: cost };
    }
  }
  if (!best) return null;
  const rest = text.split(/\s+/).slice(1).join(' ');
  return {
    typed: token,
    command: best.command,
    label: best.label,
    distance: best.distance,
    corrected: best.command + (rest ? ' ' + rest : ''),
    question: 'You mean ' + best.label + ' Command?',
  };
}

module.exports = {COMMAND_LABELS, distance, suggestionFor};
