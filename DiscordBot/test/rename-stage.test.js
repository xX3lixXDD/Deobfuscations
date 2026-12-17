'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { applyGeminiRename, renameEngineOutput } = require('../src/tools');

test('shared engine output stage renames obfuscated local functions and all resolved call sites', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rename-stage-'));
  try {
    const input = path.join(dir, 'input.lua');
    const output = path.join(dir, 'recovered.lua');
    await fs.writeFile(input, 'return 0\n', { mode: 0o600 });
    await fs.writeFile(output,
      'local function v123() return true end\nlocal result = v123()\nreturn result\n',
      { mode: 0o600 });

    const result = await renameEngineOutput('wearedevs', input, output,
      { outputPath: output, size: (await fs.stat(output)).size },
      { timeoutMs: 15000 }, Date.now());
    const text = await fs.readFile(output, 'utf8');
    assert.equal(result.renameStage.status, 'applied');
    assert.equal(result.renameStage.renamedNames, 1);
    assert.equal(result.renameStage.renamedOccurrences, 2);
    assert.match(text, /local function Helper\(\)/);
    assert.match(text, /local result = Helper\(\)/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the dedicated rename command also runs the local Renamer before formatting', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rename-command-'));
  try {
    const input = path.join(dir, 'input.lua');
    const output = path.join(dir, 'renamed.lua');
    await fs.writeFile(input, 'local function v123() return true end\nreturn v123()\n');
    const result = await applyGeminiRename(input, output, { tmpDir: dir, timeoutMs: 15000 }, 'rename');
    const text = await fs.readFile(output, 'utf8');
    assert.equal(result.renameStage?.status, 'applied');
    assert.match(text, /local function Helper\(\)/);
    assert.match(text, /return Helper\(\)/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unparseable engine output is preserved byte-for-byte when Renamer refuses it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rename-stage-invalid-'));
  try {
    const input = path.join(dir, 'input.lua');
    const output = path.join(dir, 'recovered.lua');
    const source = 'local function v123(\n';
    await fs.writeFile(input, 'return 0\n');
    await fs.writeFile(output, source);
    const result = await renameEngineOutput('wearedevs', input, output,
      { outputPath: output, size: Buffer.byteLength(source) }, { timeoutMs: 10000 }, Date.now());
    assert.equal(result.renameStage, undefined);
    assert.equal(await fs.readFile(output, 'utf8'), source);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('shared output stage leaves formatter/rename commands and reports untouched', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rename-stage-skip-'));
  try {
    const input = path.join(dir, 'input.lua');
    const lua = path.join(dir, 'source.lua');
    const report = path.join(dir, 'report.txt');
    const source = 'local function v123() return true end\nreturn v123()\n';
    await fs.writeFile(input, 'return 0\n');
    await fs.writeFile(lua, source);
    await fs.writeFile(report, source);
    const originalResult = { outputPath: lua, size: Buffer.byteLength(source) };
    assert.equal(await renameEngineOutput('format', input, lua, originalResult, {}, Date.now()), originalResult);
    assert.equal(await renameEngineOutput('rename', input, lua, originalResult, {}, Date.now()), originalResult);
    assert.equal(await renameEngineOutput('wearedevs', input, report, { outputPath: report }, {}, Date.now()).then(r => r.outputPath), report);
    assert.equal(await fs.readFile(lua, 'utf8'), source);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
