#!/usr/bin/env node
'use strict';

// Experimental reconstruction of the operator calls emitted by the uploaded
// archive's unparser. This does not devirtualize the program. No Lua is run.
const fs = require('node:fs');
const path = require('node:path');
function loadLuaParse() {
  const searchRoots = [
    process.env.ZIGZAG_DISCORD_BOT_SRC,
    process.env.ZIGZAG_DISCORD_BOT_NODE_MODULES,
    path.resolve(__dirname, '../DiscordBot'),
    path.resolve(__dirname, '..'),
  ].filter(Boolean);
  for (const root of searchRoots) {
    try { return require(require.resolve('luaparse', { paths: [root] })); } catch { /* try next deployment layout */ }
  }
  throw new Error('luaparse dependency is unavailable');
}
const luaparse = loadLuaParse();

const binary = { _25msLE: '<', _25msGR: '>', _25msLEEQ: '<=', _25msGREQ: '>=', _25msUNEQ: '~=', _25msEQ: '==' };
// ELSEIF and INDEX are identity macros too: the emitter writes
// `elseif _25msELSEIF(c) then` and `_25msINDEX(t)[k]`, so rewriting the call
// to its single argument yields the original indexing/condition. Both names
// appear in the tracer's own macro table, so real files carry them.
const identity = new Set(['_25msWHILE', '_25msREPEAT', '_25msIF', '_25msELSEIF', '_25msINDEX']);
const unary = { _25msNOT: 'not', _25msLEN: '#' };
const lazy = { _25msOR: 'or', _25msAND: 'and' };
const names = new Set([...Object.keys(binary), ...identity, ...Object.keys(unary), ...Object.keys(lazy)]);

// The emitter's --pretty mode writes `break;` and other statements a strict
// Lua 5.1 grammar rejects; Lua 5.3 accepts them. Try 5.1 first (the strict
// dialect the rewriter targets), fall back to 5.3, and never accept input
// that neither parses.
function parseLua(source, options) {
  let lastError = null;
  for (const luaVersion of ['5.1', '5.3']) {
    try { return luaparse.parse(source, { ...options, luaVersion }); } catch (error) { lastError = error; }
  }
  throw lastError;
}

function normalize(source) {
  if (Buffer.byteLength(source, 'utf8') > 2 * 1024 * 1024) throw new Error('Input exceeds 2 MiB');
  if (!/^\s*--\[\[[^\]]{0,256}discord\.gg\/25ms[^\]]{0,256}(?:--)?\]\]/i.test(source)) throw new Error('Missing expected 25ms CLI banner');
  const tree = parseLua(source, { ranges: true });
  const calls = [];
  // The emitter's own CLI writes a helper definition ahead of the program, so a
  // single `local _25msXX = function(a, b) ... end` is part of the format, not a
  // shadowing declaration. Anything else that mentions a macro name outside a
  // direct call stays refused.
  const helperDefinitions = new Map();
  function isFormatHelperDeclaration(node) {
    if (node.type !== 'LocalStatement' || node.variables.length !== 1) return false;
    const variable = node.variables[0];
    if (variable.type !== 'Identifier' || !names.has(variable.name)) return false;
    if (node.init.length !== 1) return false;
    const init = node.init[0];
    if (init.type !== 'FunctionDeclaration' || init.identifier) return false;
    return true;
  }
  function visit(node, parent, key) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'LocalStatement' && isFormatHelperDeclaration(node)) {
      const name = node.variables[0].name;
      if (helperDefinitions.has(name)) throw new Error(`Duplicate macro helper definition: ${name}`);
      helperDefinitions.set(name, node);
      return;
    }
    if (node.type === 'Identifier' && names.has(node.name)) {
      if (!parent || parent.type !== 'CallExpression' || key !== 'base') {
        throw new Error(`Unsafe macro reference or binding: ${node.name}`);
      }
    }
    if (node.type === 'CallExpression' && node.base.type === 'Identifier' && names.has(node.base.name)) calls.push(node);
    for (const [k, value] of Object.entries(node)) {
      if (k === 'range') continue;
      if (Array.isArray(value)) value.forEach(v => visit(v, node, k));
      else if (value && typeof value === 'object') visit(value, node, k);
    }
  }
  visit(tree, null, null);
  if (!calls.length) throw new Error('No supported macro calls found');
  const callMap = new Map(calls.map(node => [node.range[0], node]));
  function render(start, end) {
    let out = '', pos = start;
    const nested = calls.filter(n => n.range[0] >= start && n.range[1] <= end).sort((a,b) => a.range[0] - b.range[0] || b.range[1] - a.range[1]);
    for (const node of nested) {
      if (node.range[0] < pos) continue;
      out += source.slice(pos, node.range[0]) + replace(node);
      pos = node.range[1];
    }
    return out + source.slice(pos, end);
  }
  function arg(node) { return render(node.range[0], node.range[1]); }
  function replace(node) {
    const name = node.base.name, args = node.arguments;
    if (identity.has(name) && args.length === 1) return `((${arg(args[0])}))`;
    if (Object.hasOwn(unary, name) && args.length === 1) return `(${unary[name]}(${arg(args[0])}))`;
    // No spaces around the operator: the Prometheus reparser rejects `) < (`
    // style spacing, and the compact form keeps feeding its pipeline possible.
    if (Object.hasOwn(binary, name) && args.length === 2) return `((${arg(args[0])})${binary[name]}(${arg(args[1])}))`;
    if (Object.hasOwn(lazy, name) && args.length === 2) {
      const fn = args[1];
      if (fn.type === 'FunctionDeclaration' && !fn.identifier && fn.parameters.length === 0) {
        if (fn.body.length === 1 && fn.body[0].type === 'ReturnStatement' && fn.body[0].arguments.length === 1) {
          return `((${arg(args[0])})${lazy[name]}(${arg(fn.body[0].arguments[0])}))`;
        }
        // Any other anonymous zero-argument thunk keeps its laziness by being
        // called inline: ((a)op((function() ... end)())). Real emitters after
        // a minify pass write thunks this shape; refusing them rejected files
        // the format actually produced. A named function or an identifier is
        // still refused — its evaluation cannot be inlined safely.
        return `((${arg(args[0])})${lazy[name]}((${arg(fn)})()))`;
      }
    }
    throw new Error(`Unsupported macro form: ${name}`);
  }
  const output = render(0, source.length);
  parseLua(output, {});
  return { output, count: callMap.size };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node normalize-macros.js input.lua output.lua');
    if (process.argv[2] === process.argv[3]) throw new Error('Input and output paths must differ');
    const result = normalize(fs.readFileSync(process.argv[2], 'utf8'));
    fs.writeFileSync(process.argv[3], result.output, { flag: 'wx' });
    console.error(`Reconstructed ${result.count} macro calls; output is still a VM, not decompiled source.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { normalize };
