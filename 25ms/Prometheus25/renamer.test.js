'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { renameRegistersSemantically } = require('../../DiscordBot/src/semantic-renamer');
const { renameFile } = require('./renamer');

const fixture = `local L0_1 = game:GetService("Players")
local L1_1 = { L0_1 = "literal key" }
local function L2_1(A0_2)
  local L3_2 = A0_2 + 1
  return L3_2
end
local text = "L0_1" -- L0_1 is only a comment here
return L0_1, L2_1(4), L1_1.L0_1, text
`;

test('semantic pass names only confidently bound generated locals and parameters', () => {
  const result = renameRegistersSemantically(fixture, { f77: true });
  assert.notEqual(result, fixture);
  assert.match(result, /local Players = game:GetService\("Players"\)/);
  assert.match(result, /local function FunctionValue\(Argument\)/);
  assert.match(result, /L0_1 = "literal key"/);
  assert.match(result, /Data\.L0_1/);
  assert.match(result, /"L0_1" -- L0_1 is only a comment here/);
  assert.doesNotMatch(result, /return L0_1, L2_1\(4\)/);
});

test('25ms compact registers get inferred names or collision-free temporaries, including local calls', () => {
  const source = `local u1 = false
local t1 = {}
local function v2() return u1 end
local function v4(p1)
  if p1 == 1 then t1[1] = v2() end
  return t1
end
return v4(1)
`;
  const renamed = renameRegistersSemantically(source, { f77: true, prometheus25: true });
  assert.match(renamed, /local Flag = false/);
  assert.match(renamed, /local Data = \{\}/);
  assert.match(renamed, /local function FunctionValue\(\)/);
  assert.match(renamed, /local function FunctionValue2\(Argument\)/);
  assert.match(renamed, /Data\[1\] = FunctionValue\(\)/);
  assert.match(renamed, /return FunctionValue2\(1\)/);
  assert.doesNotMatch(renamed, /\b(?:u1|t1|v2|v4|p1)\b/);

  const ambiguous = `local t1 = nil
if math.random() then t1 = {} else t1 = game end
local function v2(p1)
  if p1 then return t1 end
  return v2(true)
end
return v2(false)
`;
  const safeFallback = renameRegistersSemantically(ambiguous, { f77: true, prometheus25: true });
  assert.match(safeFallback, /local Temporary1 = nil/);
  assert.match(safeFallback, /Temporary1 = game/);
  assert.match(safeFallback, /local function FunctionValue\(Argument\)/);
  assert.match(safeFallback, /return FunctionValue\(true\)/);
  assert.match(safeFallback, /math\.random\(\)/, 'globals and API calls remain intact');
  assert.doesNotMatch(safeFallback, /\b(?:t1|v2|p1)\b/);
});

test('invalid/unparseable source is not rewritten by the repository renamer', () => {
  const invalid = 'local L0_1 = (\nreturn L0_1';
  assert.equal(renameRegistersSemantically(invalid, { f77: true }), invalid);
});

test('CLI library writes a distinct copy and report without touching the input', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prometheus25-renamer-'));
  try {
    const input = path.join(dir, 'raw.lua');
    const output = path.join(dir, 'renamed-copy.lua');
    const reportPath = path.join(dir, 'report.json');
    const original = Buffer.from(fixture);
    await fs.writeFile(input, original);
    const result = await renameFile(input, output, reportPath);
    assert.deepEqual(await fs.readFile(input), original);
    const renamed = await fs.readFile(output, 'utf8');
    assert.match(renamed, /local Players =/);
    assert.notEqual(renamed, fixture);
    const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
    assert.equal(report.changed, true);
    assert.equal(report.mode, 'separate-copy; source and Prometheus raw outputs are never overwritten');
    assert.equal(report.inputSha256, crypto.createHash('sha256').update(original).digest('hex'));
    assert.equal(result.report.outputSha256, crypto.createHash('sha256').update(Buffer.from(renamed)).digest('hex'));
    assert.equal(report.execution, 'none; input was parsed statically only');
    const localCallHook = report.staticCallHooks.find(entry => entry.from === 'L2_1');
    assert.equal(localCallHook.to, 'FunctionValue');
    assert.equal(localCallHook.localCallSites, 1);

    const ambiguousInput = path.join(dir, 'ambiguous.lua');
    const ambiguousOutput = path.join(dir, 'ambiguous-renamed.lua');
    const ambiguousReport = path.join(dir, 'ambiguous-report.json');
    await fs.writeFile(ambiguousInput, `local t1 = nil\nif math.random() then t1 = {} else t1 = game end\nlocal function v2(p1) if p1 then return t1 end return v2(true) end\nreturn v2(false)\n`);
    await renameFile(ambiguousInput, ambiguousOutput, ambiguousReport);
    const fallbackReport = JSON.parse(await fs.readFile(ambiguousReport, 'utf8'));
    assert.ok(fallbackReport.temporaryPlaceholders.some(entry => entry.from === 't1' && entry.to === 'Temporary1'));
    assert.ok(fallbackReport.staticCallHooks.some(entry => entry.from === 'v2' && entry.to === 'FunctionValue'));
    await assert.rejects(renameFile(input, output), { code: 'EEXIST' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
