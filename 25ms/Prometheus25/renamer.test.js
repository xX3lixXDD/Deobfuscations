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
    await assert.rejects(renameFile(input, output), { code: 'EEXIST' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
