'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { diagnoseRuntimeError } = require('../../Env/error-diagnosis');
const { dumpEnvironment } = require('../src/dumper');

test('a Lua 5.4 nil local call is read as an artifact of the chunk, not a missing API', () => {
  const diagnosis = diagnoseRuntimeError({
    message: "[string \"Obfuscated_Script\"]:2: attempt to call a nil value (local '_f')",
    runtime: 'lua54',
  });
  assert.equal(diagnosis.backend, 'lua54');
  assert.equal(diagnosis.kind, 'nil-call');
  assert.deepEqual(diagnosis.subject, { kind: 'local', name: '_f' });
  assert.equal(diagnosis.cause, 'unassigned-local');
  assert.equal(diagnosis.inferred, false);
  assert.match(diagnosis.original, /attempt to call a nil value \(local '_f'\)/);
});

test('a nil global is separated from a nil local and from a member that is not modelled', () => {
  const global = diagnoseRuntimeError({ message: '[string "x"]:1: attempt to call a nil value (global \'foo\')' });
  assert.equal(global.backend, 'lua54');
  assert.equal(global.cause, 'missing-global');

  const notModelled = diagnoseRuntimeError({ message: '[string "x"]:1: attempt to call a nil value (global \'TweenInfo\')' });
  assert.equal(notModelled.cause, 'not-modelled');
  assert.equal(notModelled.inferred, true);

  const member = diagnoseRuntimeError({ message: '[string "x"]:4: attempt to call a nil value (field \'DecompressBuffer\')' });
  assert.equal(member.cause, 'not-modelled-member');

  const plainField = diagnoseRuntimeError({ message: '[string "x"]:4: attempt to call a nil value (field \'nope\')' });
  assert.equal(plainField.cause, 'missing-member');
});

test('a Luau error is kept nameless instead of guessing which value was nil', () => {
  const diagnosis = diagnoseRuntimeError({ message: 'target:38: attempt to call a nil value', runtime: 'luau' });
  assert.equal(diagnosis.backend, 'luau');
  assert.equal(diagnosis.kind, 'nil-call');
  assert.equal(diagnosis.subject.kind, 'unknown');
  assert.equal(diagnosis.subject.name, null);
  assert.equal(diagnosis.cause, 'unattributed');
  assert.match(diagnosis.explanation, /does not name the value/);
});

test('arithmetic on a table points at the environment when the operand came from it', () => {
  const diagnosis = diagnoseRuntimeError({ message: 'target:9: attempt to perform arithmetic (add) on table and number', runtime: 'luau' });
  assert.equal(diagnosis.kind, 'arithmetic');
  assert.equal(diagnosis.cause, 'type-mismatch-with-table');
  assert.equal(diagnosis.inferred, true);
  assert.match(diagnosis.explanation, /PlaceId, JobId, Gravity/);
});

test('indexing nil and a missing constructor are reported as different causes', () => {
  const index = diagnoseRuntimeError({ message: "target:6: attempt to index nil with 'field'", runtime: 'luau' });
  assert.equal(index.kind, 'index-nil');
  assert.equal(index.cause, 'nil-value');

  const ctor = diagnoseRuntimeError({ message: "target:3: attempt to index nil with 'new'", runtime: 'luau' });
  assert.equal(ctor.cause, 'not-modelled-constructor');
});

test('syntax errors, budget stops and timeouts are not reported as script failures', () => {
  const syntax = diagnoseRuntimeError({ message: "target:1: Expected identifier when parsing expression, got '='", runtime: 'luau', code: 'SYNTAX_INVALID' });
  assert.equal(syntax.kind, 'syntax');
  assert.equal(syntax.cause, 'does-not-compile');

  const budget = diagnoseRuntimeError({ message: 'Arena Env: simulated loop budget exhausted after 500000 iterations; the target was stopped', runtime: 'luau' });
  assert.equal(budget.kind, 'budget');

  const timeout = diagnoseRuntimeError({ message: '', runtime: 'luau', code: 'ETIMEDOUT' });
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.cause, 'wall-clock');
});

test('a script that raises its own error keeps its own message', () => {
  const diagnosis = diagnoseRuntimeError({ message: 'target:2: custom failure', runtime: 'luau' });
  assert.equal(diagnosis.kind, 'reported-error');
  assert.equal(diagnosis.cause, 'raised-by-script');
  assert.equal(diagnosis.original, 'target:2: custom failure');
});

test('the reported error is diagnosed on the backend that produced it', async () => {
  const source = 'local _f\n_f()';

  const legacy = await dumpEnvironment(source, { legacy: true, runtime: 'legacy' });
  assert.equal(legacy.stats.diagnosis.backend, 'lua54');
  assert.deepEqual(legacy.stats.diagnosis.subject, { kind: 'local', name: '_f' });
  assert.equal(legacy.stats.diagnosis.cause, 'unassigned-local');

  const luau = await dumpEnvironment(source, { runtime: 'luau' });
  assert.equal(luau.stats.diagnostics.diagnosis.backend, 'luau');
  assert.equal(luau.stats.diagnostics.diagnosis.kind, 'nil-call');
  assert.equal(luau.stats.diagnostics.diagnosis.subject.name, null);
  assert.match(luau.stats.diagnostics.error, /attempt to call a nil value/);
});

test('runtime locations expose reported line and best-effort source context without guessing remaps', () => {
  const source = 'local ready = true\nlocal value = nil\nprint(value())';
  const luau = diagnoseRuntimeError({
    message: 'target:3:7: attempt to call a nil value', runtime: 'luau', source,
  });
  assert.deepEqual(luau.location, { line: 3, column: 7, columnBasis: 'runtime-reported', lineBasis: 'runtime-reported', sourceMapping: 'best-effort' });
  assert.equal(luau.sourceLine, 'print(value())');

  const legacy = diagnoseRuntimeError({
    message: '[string "Obfuscated_Script"]:2: attempt to call a nil value (local \'_f\')',
    runtime: 'lua54', source,
  });
  assert.equal(legacy.location.line, 2);
  assert.equal(legacy.sourceLine, 'local value = nil');
});

test('arithmetic on a table is diagnosed from a real run', async () => {
  const result = await dumpEnvironment('local t = {} local x = t + 1', { runtime: 'luau' });
  const diagnosis = result.stats.diagnostics.diagnosis;
  assert.equal(diagnosis.kind, 'arithmetic');
  assert.equal(diagnosis.cause, 'type-mismatch-with-table');
});

test('a clean run reports no diagnosis', async () => {
  const result = await dumpEnvironment('print("ok")', { runtime: 'luau' });
  assert.equal(result.stats.diagnostics.diagnosis, undefined);
});
