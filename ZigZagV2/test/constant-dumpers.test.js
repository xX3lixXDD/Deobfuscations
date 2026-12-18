'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inventoryLuraphWrapperConstants } = require('../src/constant-dumpers');

for (const version of ['14.7', '14.8']) {
  test(`Luraph v${version} wrapper inventory is static and preserves source literal tokens`, () => {
    const large = 'x'.repeat(5000);
    const source = `-- This file was protected using Luraph Obfuscator v${version} [https://lura.ph/]\n`
      + `local message = "safe"\nlocal opaque = [=[${large}]=]\nreturn 0x2a, true, false, nil\n`;
    const report = JSON.parse(inventoryLuraphWrapperConstants(source).toString('utf8'));

    assert.equal(report.schema, 'zigzag/luraph-wrapper-literals/1');
    assert.equal(report.version, version);
    assert.equal(report.executed, false);
    assert.equal(report.mode, 'wrapper-literal-inventory');
    assert.equal(report.vmConstantPoolDecoded, false);
    assert.match(report.captureMode, version === '14.7' ? /limited v14\.7/ : /not verified for v14\.8/);
    assert.match(report.scope, /wrapper source only/);
    assert.ok(report.constants.some(item => item.kind === 'string' && item.raw === '"safe"'));
    assert.ok(report.constants.some(item => item.kind === 'number' && item.raw === '0x2a'));
    assert.ok(report.constants.some(item => item.kind === 'boolean' && item.raw === 'true'));
    assert.ok(report.constants.some(item => item.kind === 'boolean' && item.raw === 'false'));
    assert.ok(report.constants.some(item => item.kind === 'nil' && item.raw === 'nil'));
    assert.equal(report.oversizedStrings.length, 1);
    assert.equal(report.oversizedStrings[0].bytes, Buffer.byteLength(`[=[${large}]=]`));
    assert.match(report.oversizedStrings[0].sha256, /^[a-f0-9]{64}$/);
    assert.equal(report.oversizedStrings[0].omitted, true);
  });
}

test('Luraph literal inventory rejects unverified versions and malformed Luau without fallback execution', () => {
  assert.throws(() => inventoryLuraphWrapperConstants(
    '-- This file was protected using Luraph Obfuscator v15.0\nreturn 1',
  ), error => error.code === 'LURAPH_VERSION_UNSUPPORTED');
  assert.throws(() => inventoryLuraphWrapperConstants(
    '-- This file was protected using Luraph Obfuscator v14.7\nlocal = = =',
  ), error => error.code === 'LURAPH_STATIC_PARSE_FAILED');
  assert.throws(() => inventoryLuraphWrapperConstants(
    '-- This file was protected using Luraph Obfuscator v14.7\nreturn 1',
    { maxInputBytes: 10 },
  ), error => error.code === 'INPUT_LIMIT');
});
