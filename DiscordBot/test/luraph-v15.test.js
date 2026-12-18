'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runLuraphV15, VERSION } = require('../src/luraph-v15');
const tidy = require('../../Luraph/v15/src/tidy');

const header = '-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]\n';

test('Luraph trace formatting can preserve run status and statement count for quality checks', () => {
  const raw = '-- run status: script error: missing runtime global\n-- 0 statements recorded in 0.1s\nreturn nil\n';
  const normal = tidy.tidy(raw);
  assert.doesNotMatch(normal, /run status|statements recorded/);
  const diagnostic = tidy.tidy(raw, { preserveTraceStats: true });
  assert.match(diagnostic, /run status: script error: missing runtime global/);
  assert.match(diagnostic, /0 statements recorded/);
});

test('v15 and v15.1 banners are scoped to supported versions', () => {
  assert.equal(VERSION.exec(header)?.[1], '15.1');
  assert.equal(VERSION.exec('-- This file was protected using Luraph Obfuscator v15\n')?.[1], '15');
  assert.equal(VERSION.exec('-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n')?.[1], '15.0');
  assert.equal(VERSION.test('-- This file was protected using Luraph Obfuscator v15.2\n'), false);
});

test('v15.0 samples are accepted and empty full lifts fall back to a bounded behavior trace', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v150-empty-test-'));
  const source = '-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\nreturn true\n';
  const calls = [];
  try {
    const result = await runLuraphV15(Buffer.from(source), {
      tmpDir: temp,
      runProcess: async (_command, args) => {
        calls.push(args[3]);
        await fs.writeFile(path.join(args[1], 'result.luau'), args[3] === 'full' ? '\n' : '-- 1 statements recorded\nprint("observed")\n');
        return { stderr: 'LURAPH_V15_SANDBOX_READY\n', stdout: '' };
      },
    });
    assert.deepEqual(calls, ['full', 'trace']);
    assert.equal(result.version, '15.0');
    assert.equal(result.mode, 'behavior_trace');
    assert.equal(result.fallback, true);
    assert.equal(result.fallbackReason, 'full-lift-no-output');
    assert.match(result.bytes.toString(), /observed/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('non-empty source traces remain accepted even when the recorder omits its statement count', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v15-unmarked-trace-test-'));
  try {
    const result = await runLuraphV15(Buffer.from(header + 'return true\n'), {
      tmpDir: temp,
      traceOnly: true,
      runProcess: async (_command, args) => {
        await fs.writeFile(path.join(args[1], 'result.luau'), ' 1:1,16:23\nlocal value = 2\n');
        return { stderr: 'LURAPH_V15_SANDBOX_READY\n', stdout: '' };
      },
    });
    assert.equal(result.mode, 'behavior_trace');
    assert.match(result.bytes.toString(), /local value = 2/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('trace fallback returns a VM analysis report when no source statements were recorded', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v15-empty-trace-test-'));
  try {
    const result = await runLuraphV15(Buffer.from(header + 'return true\n'), {
      tmpDir: temp,
      runProcess: async (_command, args) => {
        const output = args[3] === 'full' ? '\n' : '-- run status: script error: Script:3: attempt to call missing method pW of table\n-- static VM scan: 4 dispatcher loop(s), 2 closure-entry point(s), 2 closure-maker pattern(s)\n-- 0 statements recorded in 0.1s\n-- warning: unknown globals were guessed\n';
        await fs.writeFile(path.join(args[1], 'result.luau'), output);
        return { stderr: 'LURAPH_V15_SANDBOX_READY\n', stdout: '' };
      },
    });
    assert.equal(result.mode, 'vm_analysis_report');
    assert.equal(result.fallback, true);
    assert.equal(result.fallbackReason, 'full-lift-no-output');
    assert.match(result.bytes.toString(), /missing method pW of table/);
    assert.match(result.bytes.toString(), /4 dispatcher loop\(s\)/);
    assert.match(result.bytes.toString(), /no source was recovered/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('Luraph v15 runner requires Linux assets and launches only through the sandbox wrapper', async () => {
  if (process.platform !== 'linux') return;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v15-test-'));
  try {
    const result = await runLuraphV15(Buffer.from(header + 'return 1\n'), {
      tmpDir: temp,
      runProcess: async (command, args, options) => {
        assert.equal(command, '/usr/bin/python3.11');
        assert.equal(path.basename(args[0]), 'luraph-v15-sandbox.py');
        assert.equal(args[2], process.execPath);
        assert.equal(args[3], 'full');
        assert.equal(options.cleanupProcessGroup, true);
        assert.equal(options.env.PATH, '/usr/bin:/bin');
        assert.ok(!Object.hasOwn(options.env, 'SAFE_MODE'));
        await fs.writeFile(path.join(args[1], 'result.luau'), '-- recovered candidate\nreturn true\n');
        return { stderr: 'LURAPH_V15_SANDBOX_READY\n', stdout: '' };
      },
    });
    assert.equal(result.version, '15.1');
    assert.equal(result.mode, 'candidate');
    assert.equal(result.sandboxed, true);
    assert.equal(result.completeness, 'not-established');
    assert.match(result.bytes.toString('utf8'), /return true/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('a full-lift timeout retries only in the isolated trace mode and labels its fallback', async () => {
  if (process.platform !== 'linux') return;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v15-fallback-test-'));
  const modes = [];
  try {
    const result = await runLuraphV15(Buffer.from(header + 'return 1\n'), {
      tmpDir: temp,
      runProcess: async (_command, args, options) => {
        modes.push(args[3]);
        assert.equal(options.cleanupProcessGroup, true);
        if (args[3] === 'full') throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
        await fs.writeFile(path.join(args[1], 'result.luau'), '-- 1 statements recorded\nprint("observed")\n');
        return { stderr: 'LURAPH_V15_SANDBOX_READY\n', stdout: '' };
      },
    });
    assert.deepEqual(modes, ['full', 'trace']);
    assert.equal(result.mode, 'behavior_trace');
    assert.equal(result.fallback, true);
    assert.equal(result.fallbackReason, 'devirtualization-timeout');
    assert.equal(result.sandboxed, true);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('unsupported versions and malformed inputs fail before creating or running a job', async () => {
  let runs = 0;
  const runProcess = async () => { runs++; throw new Error('must not run'); };
  await assert.rejects(runLuraphV15(Buffer.from('-- This file was protected using Luraph Obfuscator v14.7\nreturn 1'), { runProcess }),
    error => error.code === 'LURAPH_V15_UNSUPPORTED_VERSION');
  await assert.rejects(runLuraphV15(Buffer.from([0x6e, 0x6f, 0x74, 0x20, 0xff]), { runProcess }),
    error => error.code === 'INVALID_UTF8');
  assert.equal(runs, 0);
});

test('v15 sandbox is fail-closed and has no unconfined command mode', async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'src', 'luraph-v15-sandbox.py'), 'utf8');
  assert.match(source, /isolation\.no_privileges\(\)/);
  assert.match(source, /isolation\.limit_filesystem\(work/);
  assert.match(source, /isolation\.limit_syscalls\(\)/);
  assert.match(source, /LURAPH_V15_SANDBOX_UNAVAILABLE/);
  assert.doesNotMatch(source, /--unconfined/);
});
