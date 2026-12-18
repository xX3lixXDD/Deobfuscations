'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runLuraph } = require('../src/luraph');

test('v14.7 prefers the sandboxed full archive lift and only falls back to the trace engine when unavailable', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-full-lift-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const input = path.join(dir, 'input.lua');
  const output = path.join(dir, 'output.luau');
  await fs.writeFile(input, '-- This file was protected using Luraph Obfuscator v14.7\nreturn true\n');
  let archiveOptions;
  let traceCalls = 0;
  const result = await runLuraph(input, output, {
    luraphVersion:'14.7',
    tryArchive147:async (_source, _work, options) => {
      archiveOptions = options;
      return {bytes:Buffer.from('return "reconstructed candidate"\n'), partial:true};
    },
    runLarpcorrupt147:async()=>{traceCalls++;throw new Error('trace fallback should not run');},
  });
  assert.equal(archiveOptions.archiveSandboxed, true);
  assert.ok(archiveOptions.archiveTimeoutMs <= 45000);
  assert.equal(traceCalls, 0);
  assert.equal(result.luraphSandboxed, true);
  assert.equal(result.luraphMode, 'partial_candidate');
  assert.equal(await fs.readFile(output, 'utf8'), 'return "reconstructed candidate"\n');
});
