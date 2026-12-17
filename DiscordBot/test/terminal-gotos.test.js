'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const luaparse = require('luaparse');
const { removeTerminalBranchGotos } = require('../src/terminal-gotos');

test('removes only a matched branch-tail goto and label and keeps valid Lua', () => {
  const source = 'if enabled then goto JoinPoint else report(false) end\n::JoinPoint::';
  const result = removeTerminalBranchGotos(source);
  assert.equal(result.changed, 1);
  assert.doesNotMatch(result.source, /\bgoto\b|::/);
  assert.doesNotThrow(() => luaparse.parse(result.source, { luaVersion: '5.3' }));
});

test('keeps jumps to a label followed by executable code unchanged', () => {
  const source = 'if enabled then goto JoinPoint else report(false) end\n::JoinPoint::\ncontinueWork()';
  const result = removeTerminalBranchGotos(source);
  assert.equal(result.changed, 0);
  assert.equal(result.source, source);
});

test('keeps unresolved and cross-scope jumps unchanged', () => {
  const source = 'local function f() goto Outside end\n::Outside::';
  const result = removeTerminalBranchGotos(source);
  assert.equal(result.changed, 0);
  assert.equal(result.source, source);
});

test('does not alter syntax it cannot safely parse', () => {
  const source = 'if (then goto JoinPoint';
  const result = removeTerminalBranchGotos(source);
  assert.equal(result.changed, 0);
  assert.equal(result.source, source);
});
