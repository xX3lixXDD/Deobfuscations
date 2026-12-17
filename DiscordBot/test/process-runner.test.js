'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runProcess } = require('../src/process-runner');

test('captures successful output from a child process', async () => {
  const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'], { timeoutMs: 2000, maxOutputBytes: 1024 });
  assert.equal(result.stdout, 'ok');
  assert.equal(result.code, 0);
});

test('writes optional stdin to a child without enabling shell mode', async () => {
  const result = await runProcess(process.execPath, ['-e', 'process.stdin.setEncoding("utf8"); process.stdin.on("data", value => process.stdout.write(value.toUpperCase()))'], {
    timeoutMs: 2000,
    maxOutputBytes: 1024,
    input: 'local x = "safe"',
  });
  assert.equal(result.stdout, 'LOCAL X = "SAFE"');
});

test('streams allow-listed progress protocol lines and removes them from captured output', async () => {
  const code = [
    `process.stdout.write(${JSON.stringify('before\nZZ_PROGRESS_V1:prometheus-')})`,
    `setTimeout(() => process.stdout.write(${JSON.stringify('parsing\nZZ_PROGRESS_V1:wynfuscate-key-search\nZZ_PROGRESS_V1:not-allowed\nafter')}), 5)`,
  ].join(';');
  const stages = [];
  const result = await runProcess(process.execPath, ['-e', code], {
    timeoutMs: 2000,
    maxOutputBytes: 2048,
    progressProtocol: true,
    onProgress: stage => stages.push(stage),
  });
  assert.deepEqual(stages, ['prometheus-parsing', 'wynfuscate-key-search']);
  assert.equal(result.stdout, 'before\nZZ_PROGRESS_V1:not-allowed\nafter');
});

test('reports a non-zero exit code', async () => {
  await assert.rejects(
    runProcess(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(7)'], { timeoutMs: 2000, maxOutputBytes: 1024 }),
    (error) => error.code === 'ENGINE_EXIT' && error.exitCode === 7 && error.stderr.includes('bad'),
  );
});

test('kills a process that exceeds the time limit', async () => {
  await assert.rejects(
    runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 100, maxOutputBytes: 1024 }),
    (error) => error.code === 'ETIMEDOUT',
  );
});

test('kills a process that exceeds the captured output limit', async () => {
  await assert.rejects(
    runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(100000))'], { timeoutMs: 2000, maxOutputBytes: 100 }),
    (error) => error.code === 'OUTPUT_LIMIT',
  );
});

test('opt-in process group cleanup terminates descendants after parent exit', async () => {
  const { runProcess } = require('../src/process-runner');
  const code = "const cp=require('node:child_process'); const c=cp.spawn(process.execPath,['-e','setTimeout(()=>{}, 30000)'],{stdio:'inherit'}); c.unref();";
  const start = Date.now();
  await runProcess(process.execPath, ['-e', code], { cleanupProcessGroup: true, timeoutMs: 5000 });
  assert.ok(Date.now() - start < 5000);
});

test('failure stdout is retained only when explicitly requested', async () => {
  const code = 'process.stdout.write("visible"); process.stderr.write("diagnostic"); setInterval(() => {}, 10000)';
  for (const captureFailureStdout of [false, true]) {
    await assert.rejects(runProcess(process.execPath, ['-e', code], {timeoutMs:500, captureFailureStdout}), error => {
      assert.equal(error.code, 'ETIMEDOUT');
      assert.equal(error.stderr, 'diagnostic');
      assert.equal(error.stdout, captureFailureStdout ? 'visible' : undefined);
      return true;
    });
  }
});
