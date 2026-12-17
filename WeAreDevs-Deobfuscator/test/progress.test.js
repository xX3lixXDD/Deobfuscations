'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deobfuscate } = require('../src');

test('deobfuscation reports parsing, real pipeline steps, and source emission', () => {
  const outerStages = [];
  const pipelineStages = [];
  const result = deobfuscate('local sample = 1\nreturn sample\n', {
    detect: false,
    onStage: stage => outerStages.push(stage),
    onProgress: (event, details) => pipelineStages.push({ event, step: details.step }),
  });

  assert.match(result.code, /return 1/);
  assert.deepEqual(outerStages, ['parsing', 'compile-decompile']);
  assert.ok(pipelineStages.some(event => event.event === 'start' && event.step === '01-wrap'));
  assert.ok(pipelineStages.some(event => event.event === 'start' && event.step === '02-fold'));
  assert.ok(pipelineStages.some(event => event.event === 'start' && event.step === '03-str'));
  assert.ok(pipelineStages.some(event => event.event === 'end' && event.step === '11-scope'));
});
