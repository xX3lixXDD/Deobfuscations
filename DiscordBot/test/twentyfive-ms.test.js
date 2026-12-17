'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { reconstruct25ms, recoverSourceFile } = require('../src/twentyfive-ms');
const { normalize } = require('../../25ms/normalize-macros');

const banner = '--[[\n\ndiscord.gg/25ms\n\n--]]\n';
const helper = 'local _25msEQ=function(a,b)\n    print(a,b)\n    return a==b\nend\n';

function workdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), '25ms-test-'));
}

test('reconstructs a banner-prefixed 25ms program', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + helper + 'local t={1,2}\nif _25msEQ(t[1],2)then t[1]=0 end\nreturn t[1]\n');
    const result = await reconstruct25ms(input, output);
    assert.ok(result, 'expected a reconstructed result');
    const text = fs.readFileSync(output, 'utf8');
    assert.match(text, /not devirtualization or original source/);
    assert.doesNotMatch(text, /_25msEQ\(/);
    assert.match(text, /\(\(t\[1\]\)==\(2\)\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Python string-table output is not delivered without a complete VM lift', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'unsupported.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + 'local thunk=function() return true end\nreturn _25msAND(false, thunk)\n');
    let called = false;
    await assert.rejects(recoverSourceFile(input, output, {
      env: { SAFE_MODE: '1' },
      pythonDeob: async () => { called = true; return 'return 42\n'; },
    }), (error) => error.code === 'TWENTYFIVE_MS_UNSUPPORTED');
    assert.equal(called, true, 'the decoder gets a chance after the macro rewriter refuses');
    assert.equal(fs.existsSync(output), false, 'decrypted VM data is not source recovery');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('normalizer accepts 25ms banner metadata before the Discord invite', () => {
  const source = '--[[ obfuscated @ discord.gg/25ms ]]\n' + helper + 'return _25msEQ(1,2)\n';
  const result = normalize(source);
  assert.ok(result.count > 0);
  assert.doesNotMatch(result.output, /_25msEQ\(/);
});

test('refuses input without the 25ms banner', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, 'print("ordinary lua")\n');
    assert.equal(await reconstruct25ms(input, output), null);
    assert.equal(fs.existsSync(output), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('refuses a program with no macro calls rather than echoing it', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + 'print("no macros here")\n');
    assert.equal(await reconstruct25ms(input, output), null);
    assert.equal(fs.existsSync(output), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('refuses an oversized input before running the tool', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + 'x'.repeat(2 * 1024 * 1024 + 1));
    assert.equal(await reconstruct25ms(input, output), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('never writes over its own input', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    fs.writeFileSync(input, banner + helper + 'return _25msEQ(1,2)\n');
    assert.equal(await reconstruct25ms(input, input), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every dispatchable engine appears in the .deobf menu', () => {
  // A command mapped for button dispatch but absent from the picker is
  // unreachable from .deobf: it only works if the user knows the raw command.
  // SnowVeil and MoonVeil were both in that state.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = path.join(__dirname, '..', 'src');
  const index = fs.readFileSync(path.join(src, 'index.js'), 'utf8');
  const components = fs.readFileSync(path.join(src, 'components.js'), 'utf8');
  // Only the dispatch map: the dumper map has commands of its own and is not a
  // list of engines.
  const dispatch = index.slice(index.indexOf('TOOL_COMMAND_FOR_KEY = new Map(['), index.indexOf(']);', index.indexOf('TOOL_COMMAND_FOR_KEY = new Map([')));
  const mapped = [...dispatch.matchAll(/\['([a-z0-9]+)', '(\.[a-z0-9]+)'\]/g)].map(match => match[1]);
  const buttons = new Set([...components.matchAll(/\['([a-z0-9]+)', '/g)].map(match => match[1]));
  const missing = mapped.filter(key => !buttons.has(key));
  assert.deepEqual(missing, [], 'engines missing from .deobf: ' + missing.join(', '));
  assert.ok(buttons.has('25ms'), '25ms must be selectable');
  assert.ok(buttons.has('snowveil'), 'SnowVeil must be selectable');
  assert.ok(buttons.has('mnv'), 'MoonVeil must be selectable');
});

// The runtime tracer (25ms/httplog2.lua) needs a Luau CLI; the repository
// ships one under Luraph's archive so the opt-in path is exercised for real.
const luauBin = path.resolve(__dirname, '../../Luraph/archive147/runtime/luau');

test('runtime opt-in traces the upload instead of repairing macros', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + helper + 'local t={1,2}\nif _25msEQ(t[1],2)then t[1]=0 end\nreturn t[1]\n');
    const result = await reconstruct25ms(input, output, {
      env: { ZIGZAG_25MS_RUNTIME: '1', SAFE_MODE: '0', ZIGZAG_25MS_LUAU_BIN: luauBin, PATH: process.env.PATH || '' },
      timeoutMs: 30000,
    });
    assert.equal(result && result.method, 'runtime-devirtualization');
    const text = fs.readFileSync(output, 'utf8');
    assert.match(text, /traced dump, not proven-equivalent source/);
    // The tracer observed the running program: no macro calls survive.
    assert.doesNotMatch(text, /_25msEQ\(/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runtime stays behind SAFE_MODE even with the opt-in set', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + helper + 'return _25msEQ(1,2)\n');
    const result = await reconstruct25ms(input, output, {
      env: { ZIGZAG_25MS_RUNTIME: '1', SAFE_MODE: '1', ZIGZAG_25MS_LUAU_BIN: luauBin, PATH: process.env.PATH || '' },
    });
    assert.equal(result && result.method, 'macro-reconstruction');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a missing interpreter falls back to macro repair', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, banner + helper + 'return _25msEQ(1,2)\n');
    const result = await reconstruct25ms(input, output, {
      env: { ZIGZAG_25MS_RUNTIME: '1', SAFE_MODE: '0', ZIGZAG_25MS_LUAU_BIN: path.join(dir, 'no-such-luau'), PATH: process.env.PATH || '' },
    });
    assert.equal(result && result.method, 'macro-reconstruction');
    assert.match(fs.readFileSync(output, 'utf8'), /not devirtualization or original source/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The shipped pair in 25ms/samples was produced with the vendored obfuscator
// and recovered by the static chain (macro normalization + the vendored
// Prometheus engine); it pins the real-sample behavior.
const sampleDir = path.resolve(__dirname, '../../25ms/samples');
const sampleOutput = [
  'fib step\t1\t1',
  'fib step\t2\t1',
  'fib step\t3\t2',
  'fib step\t4\t3',
  'fib step\t5\t5',
  'fib step\t6\t8',
  'fib step\t7\t13',
  'fib step\t8\t21',
  'fib step\t9\t34',
  'fib step\t10\t55',
  'fib(10) =\t55',
  'tags:\tZIGZAG-DEOBFUSCATION | [25ms-engine] | PROMETHEUS-FORK',
  'dashes:\t1,1,1',
  'total =\t15',
  '',
].join('\n');

test('the shipped 25ms sample reconstructs through the static path', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await reconstruct25ms(path.join(sampleDir, 'weak.25ms.lua'), output, { env: { SAFE_MODE: '1' } });
    assert.equal(result && result.method, 'macro-reconstruction');
    const text = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(text, /_25ms[A-Z]+\(/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped 25ms sample traces to a dump with identical behavior', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await reconstruct25ms(path.join(sampleDir, 'weak.25ms.lua'), output, {
      env: { ZIGZAG_25MS_RUNTIME: '1', SAFE_MODE: '0', ZIGZAG_25MS_LUAU_BIN: luauBin, PATH: process.env.PATH || '' },
      timeoutMs: 30000,
    });
    assert.equal(result && result.method, 'runtime-devirtualization');
    const run = spawnSync(luauBin, [output], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, sampleOutput);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped strong 25ms sample reconstructs through the static path', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await reconstruct25ms(path.join(sampleDir, 'strong.25ms.lua'), output, { env: { SAFE_MODE: '1' } });
    assert.equal(result && result.method, 'macro-reconstruction');
    const text = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(text, /_25ms[A-Z]+\(/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped strong 25ms sample traces to a dump with identical behavior', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await reconstruct25ms(path.join(sampleDir, 'strong.25ms.lua'), output, {
      env: { ZIGZAG_25MS_RUNTIME: '1', SAFE_MODE: '0', ZIGZAG_25MS_LUAU_BIN: luauBin, PATH: process.env.PATH || '' },
      timeoutMs: 30000,
    });
    assert.equal(result && result.method, 'runtime-devirtualization');
    const run = spawnSync(luauBin, [output], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, sampleOutput);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The shipped .deobfuscated.lua files are the full static chain: macro
// normalization, then the vendored Prometheus engine, with the Strong pair's
// AntiTamper prelude removed. They are recovered source, and they must run to
// exactly the output of demo.lua.
test('the shipped deobfuscated pair reproduces the source behavior', () => {
  for (const name of ['weak', 'strong']) {
    const file = path.join(sampleDir, `${name}.deobfuscated.lua`);
    const run = spawnSync(luauBin, [file], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.equal(run.stdout, sampleOutput, name);
  }
});

test('the shipped deobfuscated files stay within the 1:0.8 .. 1:1 band', () => {
  const source = fs.statSync(path.join(sampleDir, 'demo.lua')).size;
  for (const name of ['weak', 'strong']) {
    const size = fs.statSync(path.join(sampleDir, `${name}.deobfuscated.lua`)).size;
    const ratio = size / source;
    assert.ok(ratio >= 0.8 && ratio <= 1.1,
      `${name} ratio ${ratio.toFixed(2)} outside 0.8..1.1 (source ${source}B, deob ${size}B)`);
  }
});

test('the shipped deobfuscated files keep the source structure', () => {
  for (const name of ['weak', 'strong']) {
    const text = fs.readFileSync(path.join(sampleDir, `${name}.deobfuscated.lua`), 'utf8');
    // recovered functions, both loops, the accumulator and every print
    assert.match(text, /local function/, `${name}: recovered functions`);
    assert.match(text, /repeat\s*\n\s*total = total \+ 3\s*\nuntil total >= 15/, `${name}: repeat/until`);
    assert.match(text, /ipairs/, `${name}: both source loops`);
    assert.match(text, /print\("fib step"/, `${name}: fib prints kept`);
    // no macro calls, no AntiTamper prelude, no environment probes
    assert.doesNotMatch(text, /_25ms[A-Z]+\(/, `${name}: no macro calls`);
    assert.doesNotMatch(text, /I meow a lot/, `${name}: AntiTamper stripped`);
    assert.doesNotMatch(text, /getgenv/, `${name}: no environment probes`);
  }
});

// recoverSourceFile is what the .25ms command and the .deobf button run:
// normalize, then the vendored engine, then the Strong AntiTamper strip.
// It must stay inside SAFE_MODE — the engine step is static analysis only.
test('recoverSourceFile turns the shipped weak sample into running source', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await recoverSourceFile(path.join(sampleDir, 'weak.25ms.lua'), output, { env: { SAFE_MODE: '1' } });
    assert.equal(result && result.method, 'static-source-recovery');
    const run = spawnSync(luauBin, [output], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, sampleOutput);
    const text = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(text, /_25ms[A-Z]+\(/);
    assert.doesNotMatch(text, /I meow a lot/);
    assert.match(text, /recovered source/, 'the file carries its own caveat header');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recoverSourceFile strips the Strong AntiTamper prelude', async () => {
  const dir = workdir();
  try {
    const output = path.join(dir, 'out.lua');
    const result = await recoverSourceFile(path.join(sampleDir, 'strong.25ms.lua'), output, { env: { SAFE_MODE: '1' } });
    assert.equal(result && result.method, 'static-source-recovery');
    assert.equal(result.antitamperStripped, true, 'Strong preset prelude must be removed');
    const run = spawnSync(luauBin, [output], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, sampleOutput);
    const text = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(text, /getgenv|I meow a lot|math\.random/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recoverSourceFile names the refusal instead of a generic failure', async () => {
  const dir = workdir();
  try {
    // banner, but no macro calls: the rewriter has nothing to rewrite
    const noMacros = path.join(dir, 'no-macros.lua');
    fs.writeFileSync(noMacros, banner + 'print("no macros here")\n');
    await assert.rejects(
      recoverSourceFile(noMacros, path.join(dir, 'out1.lua'), { env: { SAFE_MODE: '1' } }),
      (error) => error.code === 'TWENTYFIVE_MS_UNSUPPORTED');
    // no banner at all: not a 25ms file
    const noBanner = path.join(dir, 'no-banner.lua');
    fs.writeFileSync(noBanner, 'local _25msEQ = function(a,b) return a == b end\nreturn _25msEQ(1, 2)\n');
    await assert.rejects(
      recoverSourceFile(noBanner, path.join(dir, 'out2.lua'), { env: { SAFE_MODE: '1' } }),
      (error) => error.code === 'TWENTYFIVE_MS_UNSUPPORTED');
    assert.equal(fs.existsSync(path.join(dir, 'out1.lua')), false);
    assert.equal(fs.existsSync(path.join(dir, 'out2.lua')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reconstruct25ms still refuses with null but reports the fixed reason', async () => {
  const dir = workdir();
  try {
    const input = path.join(dir, 'in.lua');
    const output = path.join(dir, 'out.lua');
    fs.writeFileSync(input, 'print("ordinary lua")\n');
    const reasons = [];
    assert.equal(await reconstruct25ms(input, output, { onRefusal: (reason) => reasons.push(reason) }), null);
    assert.deepEqual(reasons, ['banner-missing']);
    assert.equal(fs.existsSync(output), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
