'use strict';

const { SELECTABLE_BY_ID } = require('./catalog');

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseCommand(content, prefix = '.') {
  const text = String(content || '').trim();
  if (!text.startsWith(prefix)) return null;
  const body = text.slice(prefix.length).trimStart();
  const match = /^([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(body);
  if (!match) return null;
  const rawName = match[1].toLowerCase();
  const args = String(match[2] || '').trim();
  const aliases = { deobfuscate: 'deobf', fetch: 'get' };
  const name = aliases[rawName] || rawName;
  if (!['deobf', 'dump', 'detect', 'rename', 'get', 'help', 'engines', 'lurp'].includes(name)) return null;
  return { name, rawName, args };
}

function parseSelectionId(customId) {
  const match = /^zigzag:v2:choose:([a-f0-9]{20}):([a-z0-9-]+)$/.exec(String(customId || ''));
  if (!match || !SELECTABLE_BY_ID.has(match[2])) return null;
  return { token: match[1], engineId: match[2] };
}

function selectionId(token, engineId) {
  if (!/^[a-f0-9]{20}$/.test(String(token)) || !SELECTABLE_BY_ID.has(engineId)) {
    throw new Error('Invalid ZigZag selection identifier.');
  }
  return `zigzag:v2:choose:${token}:${engineId}`;
}

module.exports = { escapeRegex, parseCommand, parseSelectionId, selectionId };
