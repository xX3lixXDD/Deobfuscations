'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/detect');

test('static detector reports a cautious unclassified VM/loader match for multiple structural cues', () => {
  const numbers = Array.from({length: 36}, (_, index) => index + 1).join(',');
  const source = `local data={${numbers}}\nlocal bit32 = bit32\nwhile true do\n  local decoded = string.char(65)\n  return loadstring(decoded)()\nend`;
  const report = analyze(source);
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, 'Unclassified VM / loader structure');
  assert.equal(report.candidates[0].confidence, 'low');
});

test('ordinary Lua does not acquire a generic obfuscation label from one suspicious feature', () => {
  const report = analyze('local value = string.char(65)\nprint(value)\nreturn value');
  assert.equal(report.status, 'unknown');
  assert.deepEqual(report.candidates, []);
});
