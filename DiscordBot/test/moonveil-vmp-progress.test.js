'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runVmp } = require('../src/moonveil-v1/luauvmp');
const externalAnalysisPath = require.resolve('../src/moonveil-v2/external-analysis');

async function withExternalMock(mock, run) {
  const previous = require.cache[externalAnalysisPath];
  require.cache[externalAnalysisPath] = {
    id: externalAnalysisPath,
    filename: externalAnalysisPath,
    loaded: true,
    exports: mock,
  };
  try { return await run(); }
  finally {
    if (previous) require.cache[externalAnalysisPath] = previous;
    else delete require.cache[externalAnalysisPath];
  }
}

function externalMock(calls) {
  return {
    enabled: env => env.MOONVEIL_EXTERNAL_ANALYSIS === '1',
    advise: async () => {
      calls.push('advise');
      return { candidate: { text: 'print("candidate")', status: 'unproven' }, status: 'candidate' };
    },
    hasNoExecutableCode: () => false,
    deliver: async (_advised, outputPath) => {
      calls.push('deliver');
      const text = '-- external analyzer report\n';
      fs.writeFileSync(outputPath, text);
      return { path: outputPath, bytes: Buffer.byteLength(text), candidate: true };
    },
  };
}

test('MoonVeil reports inspection, version routing, and runtime availability before a disabled-runtime refusal', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonveil-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input.lua');
  const output = path.join(root, 'output.lua');
  fs.writeFileSync(input, '-- ordinary text; no MoonVeil family marker\nreturn true\n');
  const stages = [];

  await assert.rejects(runVmp('mnv', input, output, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '0', MOONVEIL_CS_ENABLED: '0', PATH: '/usr/bin:/bin' },
    onProgress: stage => stages.push(stage),
  }), error => error.code === 'MNV_RUNTIME_DISABLED');

  assert.deepEqual(stages, [
    'moonveil-inspecting',
    'moonveil-version-detection',
    'moonveil-runtime-check',
  ]);
  assert.equal(fs.existsSync(output), false);
});

test('MoonVeil streams the enabled runtime and output-writing phases from the built-in reader', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonveil-progress-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input.lua');
  const output = path.join(root, 'output.lua');
  const cli = path.join(root, 'MoonVeil');
  const luau = path.join(root, 'luau');
  fs.writeFileSync(input, 'local x = 1\n');
  fs.writeFileSync(cli, '# mock CLI\n');
  fs.writeFileSync(luau, '# mock Luau\n');
  const stages = [];

  const result = await runVmp('mnv', input, output, {
    env: {
      MOONVEIL_EXTERNAL_ANALYSIS: '0',
      MOONVEIL_CS_ENABLED: '1',
      MOONVEIL_EXECUTABLE: cli,
      LUAU_BIN: luau,
    },
    runProcess: async (_command, args) => {
      fs.writeFileSync(args.at(-1), 'print("runtime result")\n');
      return { code: 0, stdout: '', stderr: '' };
    },
    onProgress: stage => stages.push(stage),
  });

  assert.equal(result.engine, 'moonveil-runtime');
  assert.equal(fs.readFileSync(output, 'utf8'), 'print("runtime result")\n');
  assert.deepEqual(stages, [
    'moonveil-inspecting',
    'moonveil-version-detection',
    'moonveil-runtime-check',
    'moonveil-runtime',
    'moonveil-writing-output',
  ]);
});

test('MoonVeil streams real primary static-analysis, candidate-check, and delivery stages', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonveil-progress-primary-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input.lua');
  const output = path.join(root, 'output.lua');
  fs.writeFileSync(input, '-- ordinary text; no MoonVeil family marker\nreturn true\n');
  const stages = [];
  const calls = [];

  await withExternalMock(externalMock(calls), async () => {
    const result = await runVmp('mnv', input, output, {
      env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_CS_ENABLED: '0' },
      onProgress: stage => stages.push(stage),
    });
    assert.equal(result.inspectionOnly, true);
    assert.equal(result.externalAnalysis.source, 'primary');
    assert.equal(result.externalAnalysis.verification.status, 'skipped');
    assert.equal(fs.readFileSync(output, 'utf8'), '-- external analyzer report\n');
  });

  assert.deepEqual(calls, ['advise', 'deliver']);
  assert.deepEqual(stages, [
    'moonveil-inspecting',
    'moonveil-static-analysis',
    'moonveil-candidate-verification',
    'moonveil-delivery',
  ]);
});

test('MoonVeil streams real fallback-analysis, candidate-check, and delivery stages after runtime refusal', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonveil-progress-fallback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input.lua');
  const output = path.join(root, 'output.lua');
  fs.writeFileSync(input, '-- ordinary text; no MoonVeil family marker\nreturn true\n');
  const stages = [];
  const calls = [];

  await withExternalMock(externalMock(calls), async () => {
    const result = await runVmp('mnv', input, output, {
      env: {
        MOONVEIL_EXTERNAL_ANALYSIS: '1',
        MOONVEIL_PRIMARY_TOOLS: '0',
        MOONVEIL_CS_ENABLED: '0',
      },
      onProgress: stage => stages.push(stage),
    });
    assert.equal(result.inspectionOnly, true);
    assert.equal(result.externalAnalysis.source, 'fallback');
    assert.equal(result.externalAnalysis.cause, 'MNV_RUNTIME_DISABLED');
    assert.equal(fs.readFileSync(output, 'utf8'), '-- external analyzer report\n');
  });

  assert.deepEqual(calls, ['advise', 'deliver']);
  assert.deepEqual(stages, [
    'moonveil-inspecting',
    'moonveil-version-detection',
    'moonveil-runtime-check',
    'moonveil-fallback-analysis',
    'moonveil-candidate-verification',
    'moonveil-delivery',
  ]);
});
