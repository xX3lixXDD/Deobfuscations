'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const Parser = require(require.resolve('tree-sitter', { paths: [config.discordBotSrc] }));
const Luau = require(require.resolve('tree-sitter-luau', { paths: [config.discordBotSrc] }));

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_AST_NODES = 500_000;
const MAX_CONSTANTS = 100_000;
const MAX_OUTPUT_BYTES = 6 * 1024 * 1024;
const INLINE_STRING_LIMIT = 4096;
const LURAPH_VERSION = /^\s*--\s*This file was protected using Luraph Obfuscator v(14\.(?:7|8))(?:\.\d+)?(?:\s|\[|$)/im;
const LITERAL_TYPES = new Map([
  ['number', 'number'],
  ['string', 'string'],
  ['true', 'boolean'],
  ['false', 'boolean'],
  ['nil', 'nil'],
]);

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Inventory literal tokens in a Luraph wrapper with Tree-sitter only.
 *
 * This does not decode the custom VM constant pool: the reported values are
 * source literals visible in the wrapper, while large encoded strings are only
 * measured and hashed. No Lua/Luau interpreter or recovered code is run.
 */
function inventoryLuraphWrapperConstants(source, { maxInputBytes = MAX_SOURCE_BYTES } = {}) {
  if (typeof source !== 'string' || !source.trim()) throw fail('INPUT_EMPTY');
  const sourceBytes = Buffer.byteLength(source, 'utf8');
  if (sourceBytes > Math.min(maxInputBytes, MAX_SOURCE_BYTES)) throw fail('INPUT_LIMIT');
  const versionMatch = LURAPH_VERSION.exec(source.slice(0, 8192));
  if (!versionMatch) throw fail('LURAPH_VERSION_UNSUPPORTED');

  let parser;
  let tree;
  try {
    parser = new Parser();
    parser.setLanguage(Luau);
    tree = parser.parse(source);
  } catch {
    throw fail('LURAPH_STATIC_PARSE_FAILED');
  }
  if (!tree?.rootNode || tree.rootNode.hasError) throw fail('LURAPH_STATIC_PARSE_FAILED');

  const constants = [];
  const oversizedStrings = [];
  const counts = { number: 0, string: 0, boolean: 0, nil: 0 };
  const stack = [tree.rootNode];
  let visited = 0;
  let truncated = false;
  while (stack.length) {
    const node = stack.pop();
    visited += 1;
    if (visited > MAX_AST_NODES) throw fail('LURAPH_STATIC_LIMIT');

    const kind = LITERAL_TYPES.get(node.type);
    if (kind) {
      counts[kind] += 1;
      const raw = node.text;
      const location = {
        line: node.startPosition.row + 1,
        column: node.startPosition.column + 1,
      };
      if (kind === 'string' && Buffer.byteLength(raw, 'utf8') > INLINE_STRING_LIMIT) {
        oversizedStrings.push({
          ...location,
          bytes: Buffer.byteLength(raw, 'utf8'),
          sha256: sha256(raw),
          omitted: true,
        });
      } else if (constants.length < MAX_CONSTANTS) {
        constants.push({ ...location, kind, raw });
      } else {
        truncated = true;
      }
    }

    for (let index = node.namedChildCount - 1; index >= 0; index -= 1) {
      stack.push(node.namedChild(index));
    }
  }
  const report = {
    schema: 'zigzag/luraph-wrapper-literals/1',
    version: versionMatch[1],
    sourceBytes,
    executed: false,
    mode: 'wrapper-literal-inventory',
    vmConstantPoolDecoded: false,
    captureMode: versionMatch[1] === '14.7' ? 'operator-opt-in; limited v14.7 coverage' : 'not verified for v14.8; static inventory only',
    scope: 'Literal tokens in the wrapper source only; the protected VM/application constant pool is not decoded.',
    parser: 'Tree-sitter Luau',
    counts,
    constants,
    oversizedStrings,
    truncated,
  };
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > MAX_OUTPUT_BYTES) throw fail('OUTPUT_LIMIT');
  return Buffer.from(serialized, 'utf8');
}

module.exports = { inventoryLuraphWrapperConstants };
