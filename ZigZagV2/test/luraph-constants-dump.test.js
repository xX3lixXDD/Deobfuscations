'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');

const { buildCaptureModel, renderConstantsDump, extractWrapperValues, luraphCaptureEnabled, captureLuraphConstants } = require('../src/luraph-constants-dump');

test('capture backend runs archive147 inside the filesystem/syscall sandbox, never unconfined', async t => {
  const tempRoot = await require('node:fs/promises').mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'lph-cap-test-'));
  t.after(() => require('node:fs/promises').rm(tempRoot, {recursive:true, force:true}));
  const calls = [];
  const source = '-- This file was protected using Luraph Obfuscator v14.7\nreturn 1';
  const runProcess = async (executable, args, options) => {
    calls.push({executable, args, options});
    if (executable === '/usr/bin/python3.11') {
      assert.equal(args[2], '14.7');
      assert.ok(args.includes('--debug'));
      assert.ok(!args.includes('--unconfined'));
      assert.match(await require('node:fs/promises').readFile(args[0], 'utf8'), /limit_filesystem\(work\)/);
      assert.match(await require('node:fs/promises').readFile(args[0], 'utf8'), /limit_syscalls\(\)/);
      await require('node:fs/promises').writeFile(require('node:path').join(options.cwd, 'result.protos.json'), JSON.stringify(fixtureCapture()));
      return {stderr:'LURAPH_SANDBOX_READY\nLURAPH_RESULT_KIND=devirt\n'};
    }
    assert.equal(executable, '/usr/bin/prlimit');
    return {stdout:'OK\n'};
  };
  const output = await captureLuraphConstants(source, {tempRoot, runProcess});
  assert.match(output, /protos =/);
  assert.equal(calls.length, 1);
});

test('capture backend fails closed for v14.8 until its format has verified capture coverage', async () => {
  await assert.rejects(captureLuraphConstants(
    '-- This file was protected using Luraph Obfuscator v14.8',
  ), error => error.code === 'UNSUPPORTED_VERSION');
});

function fixtureCapture() {
  // Two payload protos plus the VM root; only the registry member and the
  // newest proto (payload entry) survive the payload filter.
  return {
    protos: {
      '1': { __seq: 1, self: { t: 10 }, v: { t: 11 }, p: { t: 12 }, H: { t: 13 }, d: { t: 14 } },
      '2': { __seq: 2, self: { t: 20 }, v: { t: 21 }, p: { t: 22 }, d: { t: 24 } },
      '9': { __seq: 3, self: { t: 30 }, v: { t: 31 } },
    },
    tables: {
      // VM root: self head points at itself (cycle -> root), v holds the registry.
      '10': { arr: [1, null, 0], kv: [] },
      '11': { arr: [], kv: [[1, { t: 20 }]] },
      '12': { arr: [], kv: [] },
      '13': { arr: [], kv: [] },
      '14': { arr: [], kv: [] },
      // proto 2: self head -> proto 9 (parent), constants in p, instructions in d.
      '20': { arr: [9, null, 0], kv: [] },
      '21': { arr: [], kv: [[1, 42]] },
      '22': { arr: [], kv: [[3, { s: '6869' }], [4, { s: '6869' }], [7, false]] },
      '24': { arr: [3, 3, 4, 99], kv: [] },
      // proto 9 (payload entry): root, no constants.
      '30': { arr: [null], kv: [] },
      '31': { arr: [], kv: [] },
    },
    pid_of_table: {},
  };
}

test('renders the requested protos/wrapper_values shape with capture semantics', () => {
  const model = buildCaptureModel(fixtureCapture());
  // Registry member '2' (seq 2) and payload entry '9' (seq 3) only.
  assert.deepEqual(model.protos.map(p => p.key), ['2', '9']);
  assert.deepEqual(model.protos.map(p => p.id), [0, 1]);

  const wrapperValues = [{
    strings: [{ kind: 'string', value: 'MENU', count: 3 }],
    numbers: [],
    booleans: [{ kind: 'boolean', value: false, count: 2 }],
    tableAliases: [1],
  }];
  const lua = renderConstantsDump({ model, wrapperValues });

  const expected = [
    '-- Luraph constants capture (v14.7/v14.8).',
    '-- Capture-based dump: the protected loader ran in the isolated capture harness; indices are capture-local and this file is not recovered source.',
    '',
    'return {',
    '    protos = {',
    '        [0] = {',
    '            parent = 1,',
    '            strings = {',
    '                [0] = "hi", -- x2',
    '            },',
    '            numbers = {',
    '                [0] = 42,',
    '            },',
    '            booleans = {',
    '                [0] = false,',
    '            },',
    '            imports = {',
    '                [0] = { import = { 3 } }, -- x2',
    '                [1] = { import = { 4 } },',
    '            },',
    '        },',
    '        [1] = {',
    '            closures = {',
    '                [0] = { closure = 0 },',
    '            },',
    '        },',
    '    },',
    '    wrapper_values = {',
    '        [0] = {',
    '            strings = {',
    '                [0] = "MENU", -- x3',
    '            },',
    '            booleans = {',
    '                [0] = false, -- x2',
    '            },',
    '            table_aliases = {',
    '                [0] = { table_alias = 1 },',
    '            },',
    '        },',
    '    },',
    '}',
    '',
  ].join('\n');
  assert.equal(lua, expected);
  // The repository's neutral banner replaces the reference tool's branding.
  assert.ok(!lua.includes('syncrypt'));
  assert.ok(!lua.includes('mrd.dev'));
});

test('capture snapshot without protos fails closed', () => {
  assert.throws(() => buildCaptureModel({}), { code: 'BAD_CAPTURE' });
  assert.throws(() => buildCaptureModel({ protos: {}, tables: {} }), { code: 'BAD_CAPTURE' });
});

test('extractWrapperValues groups literals per table with nested aliases', () => {
  const config = require('../src/config');
  const Parser = require(require.resolve('tree-sitter', { paths: [config.discordBotSrc] }));
  const Luau = require(require.resolve('tree-sitter-luau', { paths: [config.discordBotSrc] }));
  const source = 'local a = { "x", 1, nested = { true } }\nreturn a';
  const entries = extractWrapperValues(source, { Parser, Luau });
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0].strings.map(s => [s.value, s.count]), [['x', 1]]);
  assert.deepEqual(entries[0].numbers.map(n => [n.value, n.count]), [[1, 1]]);
  assert.deepEqual(entries[0].tableAliases, [1]);
  assert.deepEqual(entries[1].booleans.map(b => [b.value, b.count]), [[true, 1]]);
  // Duplicates inside one table collapse with -- xN counts.
  const dupes = extractWrapperValues('return { "a", "a", "a" }', { Parser, Luau });
  assert.deepEqual(dupes[0].strings.map(s => [s.value, s.count]), [['a', 3]]);
});

test('capture gate opens only when SAFE_MODE is explicitly disabled', () => {
  const savedDump = process.env.ZIGZAG_LURAPH_DUMP;
  const savedSafe = process.env.SAFE_MODE;
  try {
    delete process.env.ZIGZAG_LURAPH_DUMP;
    process.env.SAFE_MODE = '0';
    assert.equal(luraphCaptureEnabled(), true, 'the capture is available in the isolated runtime opt-in');
    process.env.SAFE_MODE = '1';
    assert.equal(luraphCaptureEnabled(), false, 'SAFE_MODE keeps the executing capture off');
    process.env.SAFE_MODE = '0';
    assert.equal(luraphCaptureEnabled(), true);
  } finally {
    if (savedDump === undefined) delete process.env.ZIGZAG_LURAPH_DUMP; else process.env.ZIGZAG_LURAPH_DUMP = savedDump;
    if (savedSafe === undefined) delete process.env.SAFE_MODE; else process.env.SAFE_MODE = savedSafe;
  }
});

test('runEngine delivers a .lua capture file when SAFE_MODE is off, with the stubbed capture', async () => {
  const { runEngine } = require('../src/runner');
  const dumpModule = require('../src/luraph-constants-dump');
  const originalCapture = dumpModule.captureLuraphConstants;
  const savedDump = process.env.ZIGZAG_LURAPH_DUMP;
  const savedSafe = process.env.SAFE_MODE;
  let called = 0;
  dumpModule.captureLuraphConstants = async () => {
    called += 1;
    return '-- Luraph constants capture (v14.7/v14.8).\nreturn { protos = {} }\n';
  };
  process.env.SAFE_MODE = '0';
  try {
    const result = await runEngine('luraph-constants', {
      buffer: Buffer.from('-- This file was protected using Luraph Obfuscator v14.7\nprint("hi")', 'utf8'),
      name: 'sample.lua',
    }, { timeoutMs: 5000 });
    assert.equal(called, 1);
    assert.equal(path.extname(result.outputName), '.lua');
    assert.ok(result.outputName.includes('luraph-constants'));
    assert.equal(result.buffer.toString('utf8'), '-- This File Generated By ZigZag V2\n\nreturn { protos = {} }\n');
    assert.equal(result.metadata.staticOnly, true);
  } finally {
    dumpModule.captureLuraphConstants = originalCapture;
    if (savedDump === undefined) delete process.env.ZIGZAG_LURAPH_DUMP; else process.env.ZIGZAG_LURAPH_DUMP = savedDump;
    if (savedSafe === undefined) delete process.env.SAFE_MODE; else process.env.SAFE_MODE = savedSafe;
  }
});

test('runEngine falls back to the static inventory and records the failed capture', async () => {
  const { runEngine } = require('../src/runner');
  const dumpModule = require('../src/luraph-constants-dump');
  const originalCapture = dumpModule.captureLuraphConstants;
  const savedDump = process.env.ZIGZAG_LURAPH_DUMP;
  const savedSafe = process.env.SAFE_MODE;
  dumpModule.captureLuraphConstants = async () => {
    throw Object.assign(new Error('boom'), { code: 'ENGINE_FAILED' });
  };
  process.env.SAFE_MODE = '0';
  try {
    const result = await runEngine('luraph-constants', {
      buffer: Buffer.from('-- This file was protected using Luraph Obfuscator v14.7\nprint("hi")', 'utf8'),
      name: 'sample.lua',
    }, { timeoutMs: 5000 });
    assert.equal(path.extname(result.outputName), '.json');
    const report = JSON.parse(result.buffer.toString('utf8'));
    assert.equal(report.schema, 'zigzag/luraph-wrapper-literals/1');
    assert.deepEqual(report.capture, { attempted: true, ok: false, code: 'ENGINE_FAILED' });
  } finally {
    dumpModule.captureLuraphConstants = originalCapture;
    if (savedDump === undefined) delete process.env.ZIGZAG_LURAPH_DUMP; else process.env.ZIGZAG_LURAPH_DUMP = savedDump;
    if (savedSafe === undefined) delete process.env.SAFE_MODE; else process.env.SAFE_MODE = savedSafe;
  }
});

test('runEngine keeps the static inventory when SAFE_MODE remains on', async () => {
  const { runEngine } = require('../src/runner');
  const dumpModule = require('../src/luraph-constants-dump');
  const originalCapture = dumpModule.captureLuraphConstants;
  const savedDump = process.env.ZIGZAG_LURAPH_DUMP;
  const savedSafe = process.env.SAFE_MODE;
  let called = 0;
  dumpModule.captureLuraphConstants = async () => { called += 1; return 'nope'; };
  process.env.SAFE_MODE = '1';
  try {
    const result = await runEngine('luraph-constants', {
      buffer: Buffer.from('-- This file was protected using Luraph Obfuscator v14.7\nprint("hi")', 'utf8'),
      name: 'sample.lua',
    }, { timeoutMs: 5000 });
    assert.equal(called, 0, 'SAFE_MODE keeps the executing capture off');
    assert.equal(path.extname(result.outputName), '.json');
    const report = JSON.parse(result.buffer.toString('utf8'));
    assert.equal(report.executed, false);
    assert.deepEqual(report.capture, { attempted: false, ok: null, code: 'CAPTURE_DISABLED' });
  } finally {
    dumpModule.captureLuraphConstants = originalCapture;
    if (savedDump === undefined) delete process.env.ZIGZAG_LURAPH_DUMP; else process.env.ZIGZAG_LURAPH_DUMP = savedDump;
    if (savedSafe === undefined) delete process.env.SAFE_MODE; else process.env.SAFE_MODE = savedSafe;
  }
});
