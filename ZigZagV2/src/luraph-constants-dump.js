'use strict';

/**
 * Luraph constants capture renderer (v14.7/v14.8).
 *
 * Consumes the protected-loader capture snapshot (`result.protos.json`, written
 * by the archive147 deobfuscator under `--debug`) and renders the exact Lua
 * table shape requested for `.dump` Luraph output:
 *
 *   return {
 *       protos = {
 *           [0] = {
 *               strings = { [0] = "x", [1] = "y", -- x7 },
 *               numbers = { ... }, booleans = { ... },
 *               imports = { [0] = { import = { 0 } }, -- x18 },
 *               closures = { [0] = { closure = 1 } },
 *           },
 *           [1] = { parent = 0, ... },
 *           ...
 *       },
 *       wrapper_values = {
 *           [0] = { strings = {...}, booleans = {...},
 *                   table_aliases = { [0] = { table_alias = 0 } } },
 *           ...
 *       },
 *   }
 *
 * Capture semantics (documented, capture-local — not verified against the
 * original tool that produced the reference shape):
 *   - protos are numbered 0..n in VM creation order (`__seq`);
 *   - `parent` comes from the proto self-table head reference; cyclic
 *     references are rendered as roots (no `parent` key);
 *   - `closures` are the direct children of a proto in that tree;
 *   - `strings`/`numbers`/`booleans` are the proto's own constant tables
 *     (`p`, `H`, `v` fields), deduplicated, first occurrence wins order;
 *   - `imports` are shared constant-pool indices the proto's instruction
 *     streams reference, with `-- xN` counting instruction references;
 *   - `wrapper_values` are table constructors found in the outer wrapper
 *     source (never executed by this renderer) with their direct literals.
 *
 * The capture runs the protected loader inside the isolated archive147
 * harness; that is an execution of untrusted code and is gated at the call
 * site (`SAFE_MODE=0`) and applies the fail-closed OS sandbox.
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const SCALAR_FIELDS = Object.freeze(['p', 'H', 'v']);
const INSTRUCTION_FIELDS = Object.freeze(['d', 'e', 'g', 'F']);
const MAX_RENDER_BYTES = 8 * 1024 * 1024;

function fail(code) {
  const err = new Error(`Luraph constants capture: ${code}`);
  err.code = code;
  return err;
}

// Lua double-quoted string with byte escapes Lua understands (no \uXXXX).
function luaQuote(text) {
  let out = '"';
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 32 || code === 127) out += `\\${String(code).padStart(3, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return value > 0 ? 'math.huge' : (Number.isNaN(value) ? '(0/0)' : '-math.huge');
  return String(value);
}

function formatScalarValue(entry) {
  if (entry.kind === 'string') return luaQuote(entry.value);
  if (entry.kind === 'number') return formatNumber(entry.value);
  if (entry.kind === 'boolean') return entry.value ? 'true' : 'false';
  throw fail('BAD_SCALAR');
}

// Capture values encode Lua strings as {"s": "<hex-bytes>"}; decode to a
// byte-per-char JS string so quoting stays byte-exact.
function decodeCaptureScalar(value) {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && typeof value.s === 'string' && /^[0-9A-Fa-f]*$/.test(value.s) && value.s.length % 2 === 0) {
    const bytes = Buffer.from(value.s, 'hex');
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return text;
  }
  return null;
}

function isScalar(value) {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
  return decodeCaptureScalar(value) !== null;
}

function scalarKind(value) {
  if (typeof value === 'string' || (value && typeof value === 'object' && typeof value.s === 'string')) return 'string';
  if (typeof value === 'number') return 'number';
  return 'boolean';
}

// ---------------------------------------------------------------- capture model

function resolveProtoKey(capture, tableId) {
  const { protos, pid_of_table: pidOf } = capture;
  const pid = pidOf?.[String(tableId)] ?? pidOf?.[tableId];
  if (pid !== undefined && pid !== null && protos[String(pid)]) return String(pid);
  const direct = protos[String(tableId)];
  if (direct && typeof direct === 'object') return String(tableId);
  const prefixed = protos[`t${tableId}`];
  if (prefixed && typeof prefixed === 'object') return `t${tableId}`;
  for (const [key, proto] of Object.entries(protos)) {
    const selfRef = proto?.self;
    if (selfRef && typeof selfRef === 'object' && selfRef.t === tableId) return key;
  }
  return null;
}

function ownTableId(proto, field) {
  const ref = proto?.[field];
  if (ref && typeof ref === 'object' && typeof ref.t === 'number') return ref.t;
  return null;
}

function getTable(capture, tableId) {
  if (tableId === null || tableId === undefined) return null;
  return capture.tables?.[String(tableId)] ?? null;
}

// Self-table head reference: arr[0] of the proto's own `self` table.
function readSelfHead(capture, proto) {
  const selfId = ownTableId(proto, 'self');
  const table = getTable(capture, selfId);
  const head = Array.isArray(table?.arr) ? table.arr[0] : null;
  if (typeof head === 'number' && Number.isFinite(head) && !Number.isNaN(head)) return head;
  return null;
}

/**
 * Build the render model from the capture snapshot.
 * Returns { protos: [{id, parent, children, constants, imports}], payloadRoot }.
 */
function buildCaptureModel(capture) {
  if (!capture || typeof capture !== 'object' || !capture.protos || !capture.tables) {
    throw fail('BAD_CAPTURE');
  }
  const allKeys = Object.keys(capture.protos)
    .filter(key => capture.protos[key] && typeof capture.protos[key] === 'object')
    .sort((a, b) => (Number(capture.protos[a]?.__seq ?? 0) - Number(capture.protos[b]?.__seq ?? 0)));
  if (!allKeys.length) throw fail('BAD_CAPTURE');

  // Payload membership: the VM root (newest-agnostic: smallest `__seq`) holds
  // the registry of payload protos in its `v` constant table; the payload
  // entry itself is the proto created last. Everything else is VM-internal
  // and stays out of the rendered file.
  const vmRoot = allKeys[0];
  const registry = new Set();
  if (vmRoot) {
    const vmVTable = getTable(capture, ownTableId(capture.protos[vmRoot], 'v'));
    for (const [, value] of vmVTable?.kv ?? []) {
      const ref = resolveProtoKey(capture, typeof value?.t === 'number' ? value.t : null);
      if (ref) registry.add(ref);
    }
  }
  const payloadEntry = allKeys.length ? allKeys[allKeys.length - 1] : null;
  let protoKeys = allKeys.filter(key => registry.has(key) || key === payloadEntry);
  if (protoKeys.length < 2) protoKeys = allKeys; // degenerate capture: render everything

  // Display ids follow VM creation order.
  const displayId = new Map(protoKeys.map((key, index) => [key, index]));
  const inPayload = new Set(protoKeys);

  // parent via self-table head, restricted to payload members: a head that
  // points outside the payload (or a loop back to `key`) leaves the proto
  // parentless. A loop that never reaches `key` hangs the proto off the first
  // cycle node so the rendering stays an acyclic forest.
  const headParent = new Map();
  for (const key of protoKeys) {
    const head = readSelfHead(capture, capture.protos[key]);
    if (head === null) continue;
    const target = resolveProtoKey(capture, head);
    if (target && target !== key && inPayload.has(target)) headParent.set(key, target);
  }
  const parentOf = new Map();
  for (const key of protoKeys) {
    const chain = [];
    let cur = headParent.get(key);
    while (cur !== undefined && cur !== key && !chain.includes(cur)) {
      chain.push(cur);
      cur = headParent.get(cur);
    }
    if (cur === key || chain.length === 0) continue; // root: cycle through key, or no parent
    parentOf.set(key, chain[0]);
  }

  const childrenOf = new Map(protoKeys.map(key => [key, []]));
  for (const [key, parent] of parentOf) {
    if (childrenOf.has(parent)) childrenOf.get(parent).push(key);
  }
  for (const kids of childrenOf.values()) {
    kids.sort((a, b) => displayId.get(a) - displayId.get(b));
  }

  // Informational: the parentless proto with the largest subtree.
  const roots = protoKeys.filter(key => !parentOf.has(key));
  const subtreeSize = new Map();
  const sizeOf = (key) => {
    if (subtreeSize.has(key)) return subtreeSize.get(key);
    let total = 1;
    for (const child of childrenOf.get(key) || []) total += sizeOf(child);
    subtreeSize.set(key, total);
    return total;
  };
  let payloadRoot = null;
  if (roots.length) {
    payloadRoot = roots.reduce((best, key) => {
      const size = sizeOf(key);
      const bestSize = sizeOf(best);
      if (size !== bestSize) return size > bestSize ? key : best;
      return Number(capture.protos[key]?.__seq ?? 0) > Number(capture.protos[best]?.__seq ?? 0) ? key : best;
    }, roots[0]);
  }

  const protos = [];
  for (const key of protoKeys) {
    const proto = capture.protos[key];
    const constants = { strings: [], numbers: [], booleans: [] };
    const seen = new Map(); // `${kind}:${value}` -> {kind, value, count}
    const ordered = [];

    const ownIds = new Set();
    for (const field of SCALAR_FIELDS) {
      const tableId = ownTableId(proto, field);
      if (tableId === null) continue;
      // Skip tables that belong to another proto (shared/foreign).
      const owner = resolveProtoKey(capture, tableId);
      if (owner && owner !== key) continue;
      ownIds.add(tableId);
      const table = getTable(capture, tableId);
      if (!table || !Array.isArray(table.kv)) continue;
      const entries = [...table.kv].sort((a, b) => (Number(a[0]) - Number(b[0])));
      for (const [, value] of entries) {
        const decoded = decodeCaptureScalar(value);
        if (decoded === null || typeof decoded === 'object') continue;
        const kind = scalarKind(value);
        const mapKey = `${kind}:${typeof decoded === 'string' ? decoded : String(decoded)}`;
        let bucket = seen.get(mapKey);
        if (!bucket) {
          bucket = { kind, value: decoded, count: 0 };
          seen.set(mapKey, bucket);
          ordered.push(bucket);
        }
        bucket.count += 1;
      }
    }
    for (const bucket of ordered) constants[`${bucket.kind}s` === 'strings' ? 'strings'
      : bucket.kind === 'number' ? 'numbers' : 'booleans'].push(bucket);

    // imports: distinct pool keys of the proto's own constant tables that its
    // instruction streams reference; count = instruction occurrences.
    const poolKeys = new Set();
    for (const field of SCALAR_FIELDS) {
      const tableId = ownTableId(proto, field);
      if (tableId === null || !ownIds.has(tableId)) continue;
      const table = getTable(capture, tableId);
      for (const [keyEntry] of table?.kv ?? []) {
        if (typeof keyEntry === 'number' && Number.isFinite(keyEntry)) poolKeys.add(keyEntry);
      }
    }
    const instructionRefs = new Map();
    for (const field of INSTRUCTION_FIELDS) {
      const tableId = ownTableId(proto, field);
      const table = getTable(capture, tableId);
      for (const operand of table?.arr ?? []) {
        if (typeof operand === 'number' && poolKeys.has(operand)) {
          instructionRefs.set(operand, (instructionRefs.get(operand) ?? 0) + 1);
        }
      }
    }
    const imports = [...instructionRefs.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([poolIndex, count]) => ({ poolIndex, count }));

    protos.push({
      id: displayId.get(key),
      key,
      parent: parentOf.has(key) ? displayId.get(parentOf.get(key)) : null,
      children: (childrenOf.get(key) || []).map(child => displayId.get(child)),
      constants,
      imports,
    });
  }

  return { protos, payloadRoot: payloadRoot ? displayId.get(payloadRoot) : null };
}

// ------------------------------------------------------------- wrapper values

const LITERAL_TYPES = new Set(['number', 'string', 'true', 'false']);
// The wrapper embeds the encoded VM payload as one enormous string literal;
// envelope blobs are not constants and would drown the rendered table.
const WRAPPER_MAX_STRING_CHARS = 4096;

function literalOf(node) {
  const type = node.type;
  if (type === 'number') {
    const raw = node.text.trim();
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return { kind: 'number', value };
  }
  if (type === 'string') return { kind: 'string', value: decodeLuaString(node.text) };
  if (type === 'true') return { kind: 'boolean', value: true };
  if (type === 'false') return { kind: 'boolean', value: false };
  return null;
}

function decodeLuaString(raw) {
  // Tree-sitter gives the quoted source text; decode common escapes. Long
  // brackets ([[...]]) pass through their content.
  const long = raw.match(/^\[\[([\s\S]*)\]\]$/);
  if (long) return long[1];
  const body = raw.slice(1, -1);
  return body.replace(/\\(x[0-9A-Fa-f]{2}|[0-9]{1,3}|.)/g, (match, esc) => {
    if (/^x/.test(esc)) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (/^[0-9]+$/.test(esc)) return String.fromCharCode(parseInt(esc, 10));
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === 'a') return '\x07';
    if (esc === 'b') return '\b';
    if (esc === 'f') return '\f';
    if (esc === 'v') return '\x0b';
    if (esc === 'z') return '';
    if (esc === '\n') return '\n';
    return esc; // \\ \" \' \digits
  });
}

/**
 * Extract wrapper_values entries from the outer wrapper source: one entry per
 * table constructor (source order), holding its direct scalar literals plus
 * `table_alias` references to nested table constructors. Top-level literals
 * (outside every table) become a leading synthetic entry.
 */
function extractWrapperValues(source, { Parser, Luau } = {}) {
  if (!Parser || !Luau) throw fail('PARSER_UNAVAILABLE');
  const parser = new Parser();
  parser.setLanguage(Luau);
  const tree = parser.parse(String(source));
  const root = tree.rootNode;
  if (!root || root.hasError) throw fail('WRAPPER_PARSE');

  const entries = [];
  const tableIdOf = new Map();

  function newEntry() {
    const entry = { strings: [], numbers: [], booleans: [], tableAliases: [], seen: new Map() };
    entries.push(entry);
    return entry;
  }

  function addLiteral(entry, lit) {
    if (lit.kind === 'string' && lit.value.length > WRAPPER_MAX_STRING_CHARS) return;
    const mapKey = `${lit.kind}:${typeof lit.value === 'string' ? lit.value : String(lit.value)}`;
    let bucket = entry.seen.get(mapKey);
    if (!bucket) {
      bucket = { kind: lit.kind, value: lit.value, count: 0 };
      entry.seen.set(mapKey, bucket);
      entry[lit.kind === 'string' ? 'strings' : lit.kind === 'number' ? 'numbers' : 'booleans'].push(bucket);
    }
    bucket.count += 1;
  }

  // Pass 1: assign ids to every table constructor in source order.
  (function assignIds(node) {
    if (node.type === 'table_constructor') {
      tableIdOf.set(node, entries.length);
      newEntry();
    }
    for (let i = 0; i < node.namedChildCount; i += 1) assignIds(node.namedChild(i));
  })(root);

  // Pass 2: one walk per table — register nested-table aliases and collect the
  // table's direct literals (nested tables get their own entries).
  const walked = new Set();
  (function fillById(node) {
    if (node.type === 'table_constructor') {
      const id = tableIdOf.get(node);
      if (id !== undefined && !walked.has(id)) {
        walked.add(id);
        const entry = entries[id];
        for (let i = 0; i < node.namedChildCount; i += 1) {
          const child = node.namedChild(i);
          if (child.type === 'table_constructor') {
            const nestedId = tableIdOf.get(child);
            if (nestedId !== undefined) entry.tableAliases.push(nestedId);
            continue; // nested table has its own entry
          }
          collectLiterals(child, entry);
        }
      }
    }
    for (let i = 0; i < node.namedChildCount; i += 1) fillById(node.namedChild(i));
  })(root);

  function collectLiterals(node, entry) {
    if (LITERAL_TYPES.has(node.type)) {
      const lit = literalOf(node);
      if (lit) addLiteral(entry, lit);
      return;
    }
    if (node.type === 'table_constructor') {
      // Nested table reached through a field: record the alias, its literals
      // belong to the nested table's own entry.
      const nestedId = tableIdOf.get(node);
      if (nestedId !== undefined) entry.tableAliases.push(nestedId);
      return;
    }
    for (let i = 0; i < node.namedChildCount; i += 1) collectLiterals(node.namedChild(i), entry);
  }

  // Top-level literals (outside every table) -> leading synthetic entry.
  const topLevel = { strings: [], numbers: [], booleans: [], tableAliases: [], seen: new Map() };
  for (let i = 0; i < root.namedChildCount; i += 1) {
    const child = root.namedChild(i);
    if (child.type === 'table_constructor') continue;
    collectLiteralsOutside(child, topLevel);
  }
  function collectLiteralsOutside(node, entry) {
    if (LITERAL_TYPES.has(node.type)) {
      const lit = literalOf(node);
      if (lit) addLiteral(entry, lit);
      return;
    }
    if (node.type === 'table_constructor') return;
    for (let i = 0; i < node.namedChildCount; i += 1) collectLiteralsOutside(node.namedChild(i), entry);
  }

  const hasTopLevel = topLevel.strings.length + topLevel.numbers.length + topLevel.booleans.length > 0;
  const result = hasTopLevel ? [topLevel, ...entries] : entries;
  // Re-index table aliases when the synthetic entry shifted ids.
  if (hasTopLevel) {
    for (const entry of result) {
      entry.tableAliases = entry.tableAliases.map(id => id + 1);
    }
  }
  return result.map(entry => ({
    strings: entry.strings,
    numbers: entry.numbers,
    booleans: entry.booleans,
    tableAliases: [...new Set(entry.tableAliases)].sort((a, b) => a - b),
  }));
}

// ------------------------------------------------------------------- renderer

function renderCountSuffix(count) {
  return count > 1 ? `, -- x${count}` : ',';
}

function renderScalarSection(name, buckets, indent) {
  if (!buckets.length) return null;
  const pad = ' '.repeat(indent);
  const lines = [`${pad}${name} = {`];
  buckets.forEach((bucket, index) => {
    lines.push(`${pad}    [${index}] = ${formatScalarValue(bucket)}${renderCountSuffix(bucket.count)}`);
  });
  lines.push(`${pad}},`);
  return lines.join('\n');
}

function renderProtosSection(model, indent) {
  const pad = ' '.repeat(indent);
  const blocks = [];
  for (const proto of model.protos) {
    const lines = [`${pad}[${proto.id}] = {`];
    if (proto.parent !== null) lines.push(`${pad}    parent = ${proto.parent},`);
    const strings = renderScalarSection('strings', proto.constants.strings, indent + 4);
    const numbers = renderScalarSection('numbers', proto.constants.numbers, indent + 4);
    const booleans = renderScalarSection('booleans', proto.constants.booleans, indent + 4);
    for (const section of [strings, numbers, booleans]) if (section) lines.push(section);
    if (proto.imports.length) {
      lines.push(`${pad}    imports = {`);
      proto.imports.forEach((imp, index) => {
        const suffix = imp.count > 1 ? `, -- x${imp.count}` : ',';
        lines.push(`${pad}        [${index}] = { import = { ${imp.poolIndex} } }${suffix}`);
      });
      lines.push(`${pad}    },`);
    }
    if (proto.children.length) {
      lines.push(`${pad}    closures = {`);
      proto.children.forEach((child, index) => {
        lines.push(`${pad}        [${index}] = { closure = ${child} },`);
      });
      lines.push(`${pad}    },`);
    }
    lines.push(`${pad}},`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n');
}

function renderWrapperSection(wrapperValues, indent) {
  const pad = ' '.repeat(indent);
  const blocks = [];
  wrapperValues.forEach((entry, id) => {
    const lines = [`${pad}[${id}] = {`];
    const strings = renderScalarSection('strings', entry.strings, indent + 4);
    const numbers = renderScalarSection('numbers', entry.numbers, indent + 4);
    const booleans = renderScalarSection('booleans', entry.booleans, indent + 4);
    for (const section of [strings, numbers, booleans]) if (section) lines.push(section);
    if (entry.tableAliases.length) {
      lines.push(`${pad}    table_aliases = {`);
      entry.tableAliases.forEach((aliasId, index) => {
        lines.push(`${pad}        [${index}] = { table_alias = ${aliasId} },`);
      });
      lines.push(`${pad}    },`);
    }
    lines.push(`${pad}},`);
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n');
}

const BANNER = '-- Luraph constants capture (v14.7/v14.8).';
const BANNER_NOTE = '-- Capture-based dump: the protected loader ran in the isolated capture harness; indices are capture-local and this file is not recovered source.';

/**
 * Render the target-shape Lua file from a capture model and wrapper values.
 */
function renderConstantsDump({ model, wrapperValues = [] }) {
  if (!model || !Array.isArray(model.protos)) throw fail('BAD_MODEL');
  const lines = [BANNER, BANNER_NOTE, '', 'return {', '    protos = {'];
  if (model.protos.length) lines.push(renderProtosSection(model, 8));
  lines.push('    },');
  if (wrapperValues.length) {
    lines.push('    wrapper_values = {');
    lines.push(renderWrapperSection(wrapperValues, 8));
    lines.push('    },');
  }
  lines.push('}', '');
  const text = lines.join('\n');
  if (Buffer.byteLength(text, 'utf8') > MAX_RENDER_BYTES) throw fail('OUTPUT_LIMIT');
  return text;
}

// ------------------------------------------------------------------- capture

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

/**
 * The real VM constants are only observable while running the protected
 * wrapper. Allow the capture when the operator has explicitly disabled global
 * safe mode; execution is still isolated by the OS sandbox in luraph-sandbox.py.
 * Otherwise keep the non-executing wrapper inventory as a safe fallback.
 */
function luraphCaptureEnabled() {
  return String(process.env.SAFE_MODE || '1').trim() === '0';
}

async function readSnapshot(filePath) {
  // Never follow a symlink a worker may have planted; cap before parsing.
  const handle = await fs.open(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > MAX_SNAPSHOT_BYTES) throw fail('BAD_SNAPSHOT');
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) throw fail('BAD_SNAPSHOT');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw fail('BAD_SNAPSHOT'); }
    const snapshot = JSON.parse(text);
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.protos || !snapshot.tables) throw fail('BAD_SNAPSHOT');
    return snapshot;
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Run the isolated archive147 capture for `source` and render the
 * target-shape constants dump. Throws (code) on any capture problem so the
 * caller can fall back to the static inventory.
 */
async function captureLuraphConstants(source, options = {}) {
  const config = require('./config');
  if (!/^\s*--\s*This file was protected using Luraph Obfuscator v14\.7(?:\.\d+)?(?:\s|\[|$)/im.test(String(source || '').slice(0, 8192))) {
    throw fail('UNSUPPORTED_VERSION');
  }
  if (process.platform !== 'linux') throw fail('UNSUPPORTED_PLATFORM');
  const { runProcess } = require(path.join(config.discordBotSrc, 'process-runner'));
  const sandbox = path.join(config.discordBotSrc, 'luraph-sandbox.py');
  const archive = path.join(config.toolsRoot, 'Luraph', 'archive147');
  const fsNode = require('node:fs');
  if (!fsNode.existsSync('/usr/bin/python3.11') || !fsNode.existsSync(sandbox) ||
      !fsNode.existsSync(path.join(archive, 'engine', 'deob.py')) ||
      !fsNode.existsSync(path.join(archive, 'runtime', 'luau')) ||
      !fsNode.existsSync(path.join(archive, 'runtime', 'luau-ast'))) throw fail('UNAVAILABLE');

  const job = await fs.mkdtemp(path.join(options.tempRoot || os.tmpdir(), 'zigzag-lphcap-'));
  await fs.chmod(job, 0o700);
  try {
    await fs.cp(path.join(archive, 'engine'), path.join(job, 'engine'), { recursive: true });
    await fs.mkdir(path.join(job, 'engine', 'bin'), { recursive: true });
    for (const name of ['luau', 'luau-ast']) {
      const target = path.join(job, 'engine', 'bin', name);
      await fs.copyFile(path.join(archive, 'runtime', name), target);
      await fs.chmod(target, 0o755);
    }
    await fs.mkdir(path.join(job, 'tmp'));
    await fs.writeFile(path.join(job, 'input.lua'), source, { mode: 0o600, flag: 'wx' });

    const timeoutMs = Math.max(1000, Math.min(options.timeoutMs || config.processTimeoutMs, 180000));
    const result = await (options.runProcess || runProcess)('/usr/bin/python3.11', [sandbox, job, '14.7', '--debug'], {
      cwd: job,
      timeoutMs,
      maxOutputBytes: 4 * 1024 * 1024,
      cleanupProcessGroup: true,
      env: { PATH: '/usr/bin:/bin', HOME: job, TMPDIR: path.join(job, 'tmp'), LANG: 'C.UTF-8' },
    });
    const stderr = String(result?.stderr || '');
    if (!stderr.includes('LURAPH_SANDBOX_READY\n') || !stderr.includes('LURAPH_RESULT_KIND=devirt\n')) throw fail('ENGINE_FAILED');

    const snapshot = await readSnapshot(path.join(job, 'result.protos.json'));
    const model = buildCaptureModel(snapshot);

    // Wrapper values come from the wrapper source itself — parsed, never run.
    let wrapperValues = [];
    try {
      const Parser = require(require.resolve('tree-sitter', { paths: [config.discordBotSrc] }));
      const Luau = require(require.resolve('tree-sitter-luau', { paths: [config.discordBotSrc] }));
      wrapperValues = extractWrapperValues(source, { Parser, Luau });
    } catch (error) {
      if (error?.code && String(error.code).startsWith('WRAPPER_')) throw error;
      // No parser available: render protos without wrapper_values rather than
      // failing the whole capture; the caller still gets real constants.
      wrapperValues = [];
    }
    return renderConstantsDump({ model, wrapperValues });
  } finally {
    await fs.rm(job, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = {
  BANNER,
  buildCaptureModel,
  captureLuraphConstants,
  extractWrapperValues,
  luraphCaptureEnabled,
  renderConstantsDump,
  luaQuote,
};
