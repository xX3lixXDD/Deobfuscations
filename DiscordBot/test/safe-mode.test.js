'use strict';

// Safe mode is the "keep it usable, run nothing" switch: the commands that execute a
// submitted file are off, the ones that only read it are untouched, and a new engine
// that executes input cannot be added without landing in this list.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  EXECUTING_TOOLS, safeModeOn, isExecutingTool, assertToolAllowed, describeSafeMode,
} = require('../src/safe-mode');
const { runTool } = require('../src/tools');

test('safe mode is off unless it is switched on explicitly', () => {
  assert.equal(safeModeOn({}), false);
  assert.equal(safeModeOn({ SAFE_MODE: 'no' }), false);
  for (const value of ['1', 'true', 'YES', 'on']) assert.equal(safeModeOn({ SAFE_MODE: value }), true);
});

test('every engine that runs the submission is listed, and nothing else is', () => {
  for (const key of ['dump', 'snv', 'psu', 'flc', 'exfenv', 'luraph', 'mnv', 'mnv2', 'namelogger']) {
    assert.equal(isExecutingTool(key), true, `${key} executes input and must be listed`);
  }
  // These read, rebuild or package: they must stay available in safe mode.
  for (const key of ['hook', 'detect', 'deobf', 'format', 'rename', 'moonsec', 'flc-static', 'clean']) {
    assert.equal(isExecutingTool(key), false, `${key} must stay available`);
  }
});

test('only an executing engine is refused, and the refusal happens before any disk access', async () => {
  assert.doesNotThrow(() => assertToolAllowed('hook', { SAFE_MODE: '1' }));
  assert.doesNotThrow(() => assertToolAllowed('moonsec', { SAFE_MODE: '1' }), 'MoonSec uses its static bytecode/decompilation path');
  assert.throws(() => assertToolAllowed('dump', { SAFE_MODE: '1' }), error => error.code === 'SAFE_MODE');
  assert.throws(() => assertToolAllowed('namelogger', { SAFE_MODE: '1' }), error => error.code === 'SAFE_MODE');
  assert.doesNotThrow(() => assertToolAllowed('dump', {}));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-mode-'));
  const input = path.join(dir, 'input.lua');
  const output = path.join(dir, 'out.lua');
  fs.writeFileSync(input, 'print("hi")\n');
  const saved = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  try {
    await assert.rejects(() => runTool('dump', input, output, {}), error => error.code === 'SAFE_MODE');
    await assert.rejects(() => runTool('namelogger', input, output, {}), error => error.code === 'SAFE_MODE');
    assert.equal(fs.existsSync(output), false, 'no output was written');
    // A static command still runs with the same switch on.
    const result = await runTool('hook', input, output, {});
    assert.equal(result.hookBuild, true);
  } finally {
    if (saved === undefined) delete process.env.SAFE_MODE; else process.env.SAFE_MODE = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the description names the engines so an operator sees what is off', () => {
  const on = describeSafeMode({ SAFE_MODE: '1' });
  assert.match(on, /^on — executing engines disabled/);
  assert.ok(on.includes('.dump') && on.includes('.flc'));
  const off = describeSafeMode({});
  assert.match(off, /^off — executing engines enabled/);
  assert.equal(EXECUTING_TOOLS.length, 10);
  assert.ok(on.includes('.gof14') && on.includes('.names'));
});
