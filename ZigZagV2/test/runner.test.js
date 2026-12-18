'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runEngine } = require('../src/runner');
const { ENGINES } = require('../src/catalog');
const { cleanSourceFile } = require('../src/post-deobfuscation-cleaner');
const config = require('../src/config');

test('Arena Env Logger dumper routes through the isolated Arena runtime and requires SAFE_MODE=0', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '0';
  const seen = [];
  try {
    const result = await runEngine('arena-env-logger', {
      name: 'sample.lua', buffer: Buffer.from('return true'),
    }, {
      runTool: async (toolKey, inputPath, outputPath) => {
        seen.push(toolKey);
        await fs.writeFile(outputPath, '-- observed runtime output\nreturn true\n', { mode: 0o600 });
        return { outputPath, size: 38 };
      },
    });
    assert.deepEqual(seen, ['dump']);
    assert.equal(result.engine.id, 'arena-env-logger');
    assert.equal(result.outputName, 'sample.zigzag-arena-env-logger.luau');
    assert.match(result.buffer.toString(), /observed runtime output/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('Arena Env Logger runtime errors are flagged as incomplete traces, not successful dumps', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '0';
  try {
    const result = await runEngine('arena-env-logger', {
      name: 'sample.lua', buffer: Buffer.from('return true'),
    }, {
      runTool: async (_toolKey, _inputPath, outputPath) => {
        const output = '-- Arena Env: Luau VM; Roblox values are simulated. Trace is partial.\n-- Runtime error: target:3: attempt to index nil with \'IFKI\'\n';
        await fs.writeFile(outputPath, output, { mode: 0o600 });
        return { outputPath, size: Buffer.byteLength(output) };
      },
    });
    assert.equal(result.runtimeError, true);
    assert.match(result.extraNote, /incomplete trace/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('Arena Env Logger dumper refuses to execute when SAFE_MODE is on', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  let called = false;
  try {
    await assert.rejects(runEngine('arena-env-logger', {
      name: 'sample.lua', buffer: Buffer.from('return true'),
    }, { runTool: async () => { called = true; } }), error => error.code === 'SAFE_MODE');
    assert.equal(called, false);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('Rename uses the new scope-aware Prometheus25 Renamer on a separate copy', { timeout: 30000 }, async () => {
  const source = `local L0_1 = game:GetService("Players")
local t1 = nil
if math.random() then t1 = {} else t1 = game end
local function L2_1(A0_2)
  if A0_2 then return L0_1 end
  return L2_1(false)
end
return L2_1(true), t1
`;
  const result = await runEngine('rename', {
    name: 'small-sample.lua',
    buffer: Buffer.from(source),
  });
  assert.equal(result.engine.id, 'rename');
  assert.equal(result.outputName, 'small-sample.zigzag-rename.lua');
  assert.match(result.buffer.toString('utf8'), /local Players = game:GetService\("Players"\)/);
  assert.match(result.buffer.toString('utf8'), /local Temporary1 = nil/);
  assert.match(result.buffer.toString('utf8'), /return FunctionValue\(false\)/);
  assert.doesNotMatch(result.buffer.toString('utf8'), /\b(?:L0_1|t1|L2_1|A0_2)\b/);
  assert.match(result.extraNote, /Static call map: 1 bound local-call symbol/);
  assert.match(result.extraNote, /L2_1 → FunctionValue \(2\)/);
  assert.equal(result.metadata.renameReport.changed, true);
  assert.equal(result.metadata.renameReport.staticCallHooks[0].localCallSites, 2);
  assert.equal(result.metadata.renameReport.temporaryPlaceholders[0].to, 'Temporary1');
});

test('Hercules V2 is the primary static route, renames automatically, and respects safe mode', { timeout: 30000 }, async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  try {
    const fixture = path.join(config.repoRoot, 'Hercules/deobfuscator/primary/test_samples/sample_calculator_maximum.lua');
    const result = await runEngine('hercules', {
      name: 'sample_calculator_maximum.lua', buffer: await fs.readFile(fixture),
    }, { timeoutMs: 30000 });
    assert.equal(result.engine.id, 'hercules');
    assert.equal(result.outputName, 'sample_calculator_maximum.zigzag-hercules.lua');
    assert.ok(result.buffer.length > 0);
    assert.equal(result.metadata.syntax, 'lua51');
    assert.equal(result.metadata.herculesCleaner.status, 'applied');
    assert.equal(result.metadata.herculesCleaner.size, result.buffer.length);
    assert.doesNotMatch(result.buffer.toString('utf8'), /Hercules VM path, v2 primary|Automatic Renamer: synthetic identifiers normalized/);
    assert.match(result.buffer.toString('utf8'), /local fn_main_P1/);
    assert.equal(result.metadata.nameLogger.status, 'safe-mode-blocked');
    assert.deepEqual(result.additionalFiles, []);
    assert.match(result.extraNote, /SAFE_MODE is on/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('shared cleanup retries Luau AST parsing for typed source while retaining its source', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'zigzag-luau-clean-'));
  const outputPath = path.join(directory, 'typed.luau');
  const source = 'local value: number = 1\nreturn value\n';
  try {
    await fs.writeFile(outputPath, source, { encoding: 'utf8', mode: 0o600 });
    const result = await cleanSourceFile(outputPath, { dialect: 'lua51' });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.dialect, 'luau');
    assert.equal(await fs.readFile(outputPath, 'utf8'), source);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('one bounded AST cleanup stage processes source outputs from Hercules, MoonSec, IronBrew, Prometheus, and MoonVeil', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  const source = `-- Decompiled by deobfhercules (Hercules VM path, v2 primary)\n-- Preserve this source comment\nlocal reg_15=Instance["new"]("Folder")\nlocal reg_16=game["Players"]\nreturn reg_15,reg_16\n`;
  try {
    for (const engineId of ['hercules', 'moonsec', 'ironbrew2', 'prometheus', 'moonveil']) {
      const result = await runEngine(engineId, {
        name: `${engineId}.lua`, buffer: Buffer.from('-- synthetic engine input'),
      }, {
        runTool: async (_toolKey, _inputPath, outputPath, receivedOptions) => {
          assert.equal(receivedOptions.skipPostDeobfuscationClean, true);
          await fs.writeFile(outputPath, source, { encoding: 'utf8', mode: 0o600 });
          return { outputPath, size: Buffer.byteLength(source), syntax: 'lua51' };
        },
      });
      const cleaned = result.buffer.toString('utf8');
      assert.equal(result.metadata.sourceCleaner.status, 'applied', engineId);
      assert.equal(result.metadata.sourceCleaner.formatting, 'applied', engineId);
      assert.match(cleaned, /Instance\.new\("Folder"\)/, engineId);
      assert.match(cleaned, /local folder = Instance\.new/, engineId);
      assert.match(cleaned, /game:GetService\("Players"\)/, engineId);
      assert.doesNotMatch(cleaned, /reg_15|reg_16/, engineId);
      if (engineId === 'hercules') {
        assert.doesNotMatch(cleaned,/Preserve this source comment|Decompiled by deobfhercules/);
        assert.ok(result.metadata.sourceCleaner.transformationKinds['remove-comment']>=2);
      } else {
        assert.match(cleaned,/Preserve this source comment/,engineId);
        assert.match(cleaned,/Decompiled by deobfhercules/,engineId);
      }
      assert.deepEqual(result.additionalFiles, [], engineId);
      if (engineId === 'hercules') assert.equal(result.metadata.herculesCleaner.status, 'applied');
    }
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('Hercules warning comments do not override source-recovered or cleanup status',async()=>{
  const previous=process.env.SAFE_MODE;process.env.SAFE_MODE='1';
  try {
    const source='-- PARTIAL, UNVERIFIED CODE CANDIDATE\n-- Decompiled by deobfhercules\nlocal function onClick() return 1 end\nreturn onClick()\n';
    const result=await runEngine('hercules',{name:'stale-warning.lua',buffer:Buffer.from('-- wrapper')},{
      runTool:async(_tool,inputPath,outputPath)=>{await fs.writeFile(outputPath,source,{encoding:'utf8',mode:0o600});
        return {outputPath,size:Buffer.byteLength(source),syntax:'lua51',validator:'luaparse-lua5.1'};},
    });
    assert.equal(result.metadata.partialAnalysis,false);assert.equal(result.inspectionOnly,false);
    assert.equal(result.metadata.deobfuscation.status,'source-recovered');
    assert.equal(result.metadata.deobfuscation.sourceSyntax,'valid');
    assert.equal(result.metadata.deobfuscation.completeness,'not-proven');
    assert.equal(result.metadata.codeCleanup.status,'applied');
    assert.equal(result.metadata.codeCleanup.semanticEquivalence,'not-verified');
    assert.doesNotMatch(result.buffer.toString('utf8'),/-- PARTIAL|-- Decompiled/);
    assert.ok(result.metadata.codeCleanup.transformationKinds['remove-comment']>=2);
    assert.match(result.extraNote,/syntax-valid source/);assert.match(result.extraNote,/behavioral equivalence remains unverified/);
  } finally {if(previous===undefined)delete process.env.SAFE_MODE;else process.env.SAFE_MODE=previous;}
});

test('Hercules syntax-rejected output is delivered as a clearly labeled inspection-only text candidate', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  try {
    let sharedToolOptions;
    const { runTool: sharedToolsRunTool } = require(path.join(config.discordBotSrc, 'tools'));
    const result = await runEngine('hercules', {
      name: 'broken.lua', buffer: Buffer.from('-- Hercules source for test'),
    }, {
      runTool: async (toolKey, inputPath, outputPath, receivedOptions) => {
        sharedToolOptions = receivedOptions;
        return sharedToolsRunTool(toolKey, inputPath, outputPath, {
          ...receivedOptions,
          runProcess: async (_command, args) => {
            const candidate = `-- Decompiled candidate\nlocal result =\n`;
            await fs.writeFile(args[2], candidate, { encoding: 'utf8', mode: 0o600 });
            return {
              stdout: 'HERCULES_V1:MODE=decompiled\nHERCULES_V1:RENAMER=automatic;names=0\n',
              stderr: '',
            };
          },
        });
      },
    });
    assert.equal(sharedToolOptions.skipPostDeobfuscationClean, true);
    assert.equal(result.outputName, 'broken.zigzag-hercules.txt');
    assert.equal(result.inspectionOnly, true);
    assert.equal(result.metadata.analysisStatus, 'syntax-invalid-candidate');
    assert.equal(result.metadata.herculesCleaner.reason, 'SYNTAX_INVALID_CANDIDATE');
    assert.match(result.extraNote, /not validated Lua/);
    assert.match(result.extraNote, /do not run it as-is/);
    assert.match(result.buffer.toString('utf8'), /local result =/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('Hercules Name Logger observes the reconstructed source and attaches a separate partial evidence report', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '0';
  const seen = [];
  const loggerInputs=[];
  const observation = {
    schemaVersion: 1,
    kind: 'arena-runtime-luau-names-observation',
    partial: true,
    names: [{ name: 'onClick', origin: 'input', line: 12, executions: 1 }],
    calls: [{ kind: 'call', name: 'Players:GetPlayers', count: 1, example: '' }],
  };
  try {
    const result = await runEngine('hercules', {
      name: 'one.lua', buffer: Buffer.from('-- valid Hercules wrapper'),
    }, {
      runTool: async (toolKey, inputPath, outputPath) => {
        seen.push(toolKey);
        if(toolKey==='namelogger')loggerInputs.push(await fs.readFile(inputPath,'utf8'));
        const contents = toolKey === 'namelogger' ? JSON.stringify(observation) : '-- Static test output\nreturn true\n';
        await fs.writeFile(outputPath, contents, { encoding: 'utf8', mode: 0o600 });
        return toolKey === 'namelogger'
          ? { outputPath, logger: 'runtime-names', partialAnalysis: true, size: Buffer.byteLength(contents) }
          : { outputPath, size: Buffer.byteLength(contents), syntax: 'lua51' };
      },
    });
    assert.deepEqual(seen, ['hercules', 'namelogger']);
    assert.equal(loggerInputs.length,1);
    assert.match(loggerInputs[0],/Static test output|return true/);
    assert.doesNotMatch(loggerInputs[0],/valid Hercules wrapper/);
    assert.equal(result.metadata.nameLogger.status, 'observed-attached');
    assert.equal(result.metadata.nameLogger.names, 1);
    assert.equal(result.metadata.nameLogger.calls, 1);
    assert.equal(result.additionalFiles.length,1);
    assert.equal(result.additionalFiles[0].name,'one.runtime.names.json');
    const attachedReport=JSON.parse(result.additionalFiles[0].buffer.toString('utf8'));
    assert.equal(attachedReport.names[0].name,'onClick');
    assert.equal(attachedReport.calls[0].name,'Players:GetPlayers');
    assert.match(result.extraNote,/partial runtime evidence, not original-name recovery/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('IronBrew 2 selection routes to the existing reader and reports its real cleanup path', { timeout: 90000 }, async () => {
  const fixture = path.join(config.repoRoot, 'IronBrew2/tests/fixtures/descriptor/trusted.obfuscated.lua');
  const stages = [];
  const result = await runEngine('ironbrew2', { name: 'trusted.obfuscated.lua', buffer: await fs.readFile(fixture) }, {
    onProgress: stage => stages.push(stage),
  });
  assert.equal(result.engine.id, 'ironbrew2');
  assert.match(result.outputName, /zigzag-ironbrew2\.lua$/);
  assert.ok(result.buffer.length > 0);
  assert.deepEqual(stages, [
    'engine-preflight', 'engine-start', 'ironbrew2-original', 'ironbrew2-cleanup',
    'source-ast-cleanup', 'verifying-source', 'preparing-download',
  ]);
});

test('other ZigZag engine selections dispatch to their registered backend keys', { timeout: 30000 }, async () => {
  const previousSafeMode = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '0';
  const seen = [];
  const chaoticGood = [
    '-- LuaObfuscator.com',
    'local v0=string.char', 'local v1=string.byte', 'local v2=string.sub',
    'local v3=bit32 or bit', 'local v4=v3.bxor', 'local v5=table.concat', 'local v6=table.insert',
    'function v7(a,b) return string.char(bit32.bxor(a,b)%256) end', "print('ok')",
  ].join('\n');
  try {
    for (const engine of ENGINES.filter(engine => engine.id !== '25ms')) {
      const result = await runEngine(engine.id, {
        name: `${engine.id}.lua`,
        buffer: Buffer.from(engine.id === 'chaoticgood' ? chaoticGood : 'return true\n'),
      }, {
        tempRoot: os.tmpdir(),
        nameLogger: false,
        runTool: async (toolKey, inputPath, outputPath) => {
          seen.push(toolKey);
          await fs.writeFile(outputPath, 'return true\n', { encoding: 'utf8', mode: 0o600 });
          return { outputPath, size: Buffer.byteLength('return true\n') };
        },
      });
      assert.equal(result.engine.id, engine.id);
      assert.ok(result.buffer.length > 0);
    }
    assert.deepEqual(seen, ENGINES.filter(engine => engine.id !== '25ms').map(engine => engine.toolKey));
  } finally {
    if (previousSafeMode === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previousSafeMode;
  }
});

test('25ms selection uses the Prometheus25 adapter and keeps its raw result unrenamed', { timeout: 30000 }, async () => {
  const banner = '--[[ obfuscated @ discord.gg/25ms ]]\n';
  const source = banner + 'local L0_1 = 4\nreturn L0_1\n';
  const stages = [];
  const result = await runEngine('25ms', { name: 'sample.lua', buffer: Buffer.from(source) }, {
    onProgress: stage => stages.push(stage),
  });
  assert.equal(result.engine.id, '25ms');
  assert.ok(result.buffer.length > 0);
  assert.equal(result.metadata.staticOnly, true);
  assert.equal(result.metadata.sourceCleaner, null, '25ms output is deliberately returned raw');
  assert.equal(result.metadata.prometheus25.recoveryClaim, 'not-established');
  assert.equal(result.metadata.prometheus25.outputSha256, require('node:crypto').createHash('sha256').update(result.buffer).digest('hex'));
  assert.match(result.extraNote, /Raw Prometheus25 engine output/);
  assert.deepEqual(stages, [
    'engine-preflight', 'engine-start', '25ms-inspecting', '25ms-prometheus', '25ms-validating',
    'verifying-source', 'preparing-download',
  ]);
});

test('ChaoticGood gate reports its real family check and rejects a different LuaObfuscator family', { timeout: 30000 }, async () => {
  const fixture = path.join(config.repoRoot, 'DiscordBot/test/fixtures/lob-synthetic-wrapper.lua.txt');
  const stages = [];
  await assert.rejects(runEngine('chaoticgood', {
    name: 'other-luaobfuscator.lua',
    buffer: await fs.readFile(fixture),
  }, { onProgress: stage => stages.push(stage) }), error => error.code === 'CHAOTIC_GOOD_ONLY');
  assert.deepEqual(stages, ['engine-preflight', 'chaoticgood-detection']);
});

test('Luraph v14.7 behavior traces are explicitly marked as non-source sandbox output', async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '0';
  try {
    const result = await runEngine('luraph', {
      name: 'sample.lua',
      buffer: Buffer.from('-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\nreturn true\n'),
    }, {
      luraphVersion: '14.7',
      runTool: async (_tool, _inputPath, outputPath) => {
        await fs.writeFile(outputPath, '-- Behavior trace from test\nprint("observed")\n');
        return {outputPath, size:45, inspectionOnly:true, luraphMode:'behavior_trace', luraphVersion:'14.7', luraphSandboxed:true};
      },
    });
    assert.match(result.extraNote, /sandboxed behavior trace, not recovered source/);
    assert.equal(result.inspectionOnly, true);
    assert.match(result.buffer.toString('utf8'), /print\("observed"\)/);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('`.dump` is never routed to the legacy Arena Env execution tool', async () => {
  const stages = [];
  await assert.rejects(runEngine('dump', {
    name: 'plain.lua', buffer: Buffer.from('print(1)'),
  }, { onProgress: stage => stages.push(stage) }), error => error.code === 'UNKNOWN_ENGINE');
  assert.deepEqual(stages, []);
});

test('Luraph selection performs a static literal inventory in safe mode', { timeout: 30000 }, async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  try {
    const stages = [];
    const result = await runEngine('luraph-constants', {
      name: 'sample.lua',
      buffer: Buffer.from('-- This file was protected using Luraph Obfuscator v14.8\nlocal s = "ok"; return 0x2a, false, nil\n'),
    }, { onProgress: stage => stages.push(stage) });
    const report = JSON.parse(result.buffer.toString('utf8'));
    assert.equal(result.engine.id, 'luraph-constants');
    assert.equal(result.metadata.sourceCleaner, null, 'JSON constants inventories are not run through source AST cleanup');
    assert.equal(result.outputName, 'sample.zigzag-luraph-constants.json');
    assert.equal(report.version, '14.8');
    assert.equal(report.executed, false);
    assert.match(report.scope, /wrapper source only/);
    assert.deepEqual(report.capture, { attempted: false, ok: null, code: 'CAPTURE_DISABLED' });
    assert.ok(report.constants.some(item => item.kind === 'string' && item.raw === '"ok"'));
    assert.ok(report.constants.some(item => item.kind === 'number' && item.raw === '0x2a'));
    assert.deepEqual(stages, ['engine-preflight', 'dump-static-analysis', 'verifying-source', 'preparing-download']);
  } finally {
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('wYnFuscate constant dumper stays static in safe mode and never evaluates submitted code', { timeout: 30000 }, async () => {
  const previous = process.env.SAFE_MODE;
  process.env.SAFE_MODE = '1';
  const marker = path.join(os.tmpdir(), `zigzag-wyn-static-${process.pid}-${Date.now()}.marker`);
  try {
    const stages = [];
    await assert.rejects(runEngine('wynfuscate-constants', {
      name: 'sample.lua', buffer: Buffer.from(`os.execute("touch ${marker}")`),
    }, {
      tempRoot: os.tmpdir(),
      timeoutMs: 10000,
      maxInputBytes: 4096,
      maxOutputBytes: 4096,
      onProgress: stage => stages.push(stage),
    }), error => error.code === 'WYN_UNSUPPORTED_LAYOUT');
    assert.deepEqual(stages, ['engine-preflight', 'dump-static-analysis', 'wynfuscate-parsing']);
    await assert.rejects(fs.access(marker), error => error.code === 'ENOENT');
  } finally {
    await fs.rm(marker, { force: true });
    if (previous === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previous;
  }
});

test('MoonVeil static candidates and reports are available in safe mode without enabling its runtime', async () => {
  const previousSafeMode = process.env.SAFE_MODE;
  const previousMoonVeil = process.env.MOONVEIL_CS_ENABLED;
  const previousExternalAnalysis = process.env.MOONVEIL_EXTERNAL_ANALYSIS;
  const externalPath = require.resolve(path.join(config.discordBotSrc, 'moonveil-v2', 'external-analysis'));
  const previousExternalModule = require.cache[externalPath];
  let adviceCalls = 0;
  let deliveryCalls = 0;
  let includeCandidate = true;
  require.cache[externalPath] = {
    id: externalPath,
    filename: externalPath,
    loaded: true,
    exports: {
      enabled: env => env.MOONVEIL_EXTERNAL_ANALYSIS === '1',
      advise: async (_inputPath, options) => {
        adviceCalls += 1;
        assert.equal(options.env.SAFE_MODE, '0');
        assert.equal(options.env.MOONVEIL_CS_ENABLED, '0');
        return {
          version: '2.0.26', tools: [], skipped: [],
          candidate: includeCandidate ? { tool: 'axom', text: 'return true\n', complete: false } : null,
          complete: false,
        };
      },
      hasNoExecutableCode: () => false,
      deliver: async (advised, outputPath) => {
        deliveryCalls += 1;
        const output = advised.candidate
          ? '-- static inspection candidate\nreturn true\n'
          : '-- static analysis report\n-- no source candidate\n';
        await fs.writeFile(outputPath, output, { encoding: 'utf8', mode: 0o600 });
        return { path: outputPath, bytes: Buffer.byteLength(output), candidate: Boolean(advised.candidate) };
      },
    },
  };
  process.env.SAFE_MODE = '1';
  process.env.MOONVEIL_CS_ENABLED = '0';
  process.env.MOONVEIL_EXTERNAL_ANALYSIS = '1';
  try {
    const { t } = require(path.join(config.discordBotSrc, 'i18n'));
    const result = await runEngine('moonveil', {
      name: 'moonveil.lua', buffer: Buffer.from('return true'),
    });
    assert.equal(result.engine.id, 'moonveil');
    // Arena parity: a delivered static candidate is a `.lua` file.
    assert.equal(result.outputName, 'moonveil.zigzag-moonveil.lua');
    assert.equal(result.inspectionOnly, true);
    assert.equal(result.metadata.inspectionOnly, true);
    assert.equal(result.metadata.staticOnly, true);
    // The Arena bot's own wording for a primary static candidate.
    assert.equal(result.extraNote, t('note_mnv_external_primary', 'en', {
      version: '2.0.26', what: t('note_mnv_external_candidate', 'en'),
    }));
    assert.equal(adviceCalls, 1);
    assert.equal(deliveryCalls, 1);
    assert.equal(process.env.SAFE_MODE, '1', 'the process-wide safe mode remains on');

    includeCandidate = false;
    const report = await runEngine('moonveil', {
      name: 'moonveil-report.lua', buffer: Buffer.from('return true'),
    });
    assert.equal(report.outputName, 'moonveil-report.zigzag-moonveil.txt');
    assert.equal(report.inspectionOnly, true);
    assert.equal(report.extraNote, t('note_mnv_external_no_candidate', 'en', { version: '2.0.26' }));
    assert.match(report.buffer.toString('utf8'), /no source candidate/);
    assert.equal(adviceCalls, 2);
    assert.equal(deliveryCalls, 2);
  } finally {
    if (previousExternalModule) require.cache[externalPath] = previousExternalModule;
    else delete require.cache[externalPath];
    if (previousSafeMode === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previousSafeMode;
    if (previousMoonVeil === undefined) delete process.env.MOONVEIL_CS_ENABLED;
    else process.env.MOONVEIL_CS_ENABLED = previousMoonVeil;
    if (previousExternalAnalysis === undefined) delete process.env.MOONVEIL_EXTERNAL_ANALYSIS;
    else process.env.MOONVEIL_EXTERNAL_ANALYSIS = previousExternalAnalysis;
  }
});

test('MoonVeil interpreter runtime still requires SAFE_MODE=0 and its explicit opt-in', async () => {
  const previousSafeMode = process.env.SAFE_MODE;
  const previousMoonVeil = process.env.MOONVEIL_CS_ENABLED;
  process.env.SAFE_MODE = '1';
  process.env.MOONVEIL_CS_ENABLED = '1';
  let dispatched = false;
  try {
    await assert.rejects(runEngine('moonveil', {
      name: 'moonveil.lua', buffer: Buffer.from('return true'),
    }, { runTool: async () => { dispatched = true; throw new Error('must not run'); } }), error => error.code === 'SAFE_MODE');
    assert.equal(dispatched, false);
  } finally {
    if (previousSafeMode === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previousSafeMode;
    if (previousMoonVeil === undefined) delete process.env.MOONVEIL_CS_ENABLED;
    else process.env.MOONVEIL_CS_ENABLED = previousMoonVeil;
  }
});

test('MoonVeil runtime and 2.x results carry the Arena bot reply text', async () => {
  const { t } = require(path.join(config.discordBotSrc, 'i18n'));
  const { v2Note } = require(path.join(config.discordBotSrc, 'moonveil-engine'));

  // Runtime dump (1.4.x CLI): Arena's status line, verbatim.
  const runtime = await runEngine('moonveil', {
    name: 'moonveil.lua', buffer: Buffer.from('return true'),
  }, { runTool: async (toolKey, inputPath, outputPath) => {
    assert.equal(toolKey, 'mnv');
    await fs.writeFile(outputPath, '-- dumped\nreturn true\n', { mode: 0o600 });
    return { outputPath, runtimeEngine: true, routed: false };
  } });
  assert.equal(runtime.outputName, 'moonveil.zigzag-moonveil.luau');
  assert.equal(runtime.extraNote, t('status_mnv_runtime', 'en'));

  // A routed run prefixes Arena's routing line for the other generation.
  const routed = await runEngine('moonveil', {
    name: 'moonveil.lua', buffer: Buffer.from('return true'),
  }, { runTool: async (_toolKey, _inputPath, outputPath) => {
    await fs.writeFile(outputPath, '-- dumped\nreturn true\n', { mode: 0o600 });
    return { outputPath, runtimeEngine: true, routed: true };
  } });
  assert.equal(routed.extraNote, `${t('note_mnv_routed_v1', 'en')} ${t('status_mnv_runtime', 'en')}`);

  // The 2.x pass: `v2Note` decides the wording, exactly as in Arena.
  const info = { version: '2.0.26', lifted: true, cleaned: ['register-names'], lift: { unseen: 0, complete: 5 }, routed: false };
  const v2 = await runEngine('moonveil', {
    name: 'moonveil.lua', buffer: Buffer.from('return true'),
  }, { runTool: async (_toolKey, _inputPath, outputPath) => {
    await fs.writeFile(outputPath, '-- lifted\nreturn true\n', { mode: 0o600 });
    return { outputPath, runtimeEngine: true, moonveilV2: info };
  } });
  const note = v2Note(info);
  assert.equal(v2.extraNote, t(note.key, 'en', note.params));
  assert.equal(v2.outputName, 'moonveil.zigzag-moonveil.luau');
});

test('MoonVeil 2.x machine artifact travels as text like in Arena', async () => {
  const result = await runEngine('moonveil', {
    name: 'moonveil.lua', buffer: Buffer.from('return true'),
  }, { runTool: async (_toolKey, _inputPath, outputPath) => {
    await fs.writeFile(outputPath, 'machine notes\n', { mode: 0o600 });
    return { outputPath, partialAnalysis: true, partialKind: 'moonveil-machine' };
  } });
  assert.equal(result.outputName, 'moonveil.zigzag-moonveil.txt');
  assert.equal(result.metadata.partialAnalysis, true);
  assert.match(result.extraNote, /partial analysis/);
});

test('MoonVeil fast static lane applies only while the runtime is opted in', async () => {
  const previousSafeMode = process.env.SAFE_MODE;
  const previousMoonVeil = process.env.MOONVEIL_CS_ENABLED;
  const seen = [];
  const stub = async (_toolKey, _inputPath, outputPath, options) => {
    seen.push(options);
    await fs.writeFile(outputPath, 'return true\n', { mode: 0o600 });
    return { outputPath };
  };
  try {
    process.env.SAFE_MODE = '0';
    process.env.MOONVEIL_CS_ENABLED = '1';
    await runEngine('moonveil', {
      name: 'moonveil.lua', buffer: Buffer.from('return true'),
    }, { runTool: stub });

    process.env.SAFE_MODE = '1';
    process.env.MOONVEIL_CS_ENABLED = '0';
    await runEngine('moonveil', {
      name: 'moonveil.lua', buffer: Buffer.from('return true'),
    }, { runTool: stub });
  } finally {
    if (previousSafeMode === undefined) delete process.env.SAFE_MODE;
    else process.env.SAFE_MODE = previousSafeMode;
    if (previousMoonVeil === undefined) delete process.env.MOONVEIL_CS_ENABLED;
    else process.env.MOONVEIL_CS_ENABLED = previousMoonVeil;
  }
  assert.equal(seen.length, 2);
  // Runtime opted in: the static tools get the short first chance and no
  // call-scoped environment override.
  assert.equal(seen[0].externalTimeoutMs, 15000);
  assert.equal(seen[0].env, undefined);
  // Runtime off: the static path keeps its full default budget and the pinned
  // read-only environment.
  assert.equal(seen[1].externalTimeoutMs, undefined);
  assert.equal(seen[1].env.SAFE_MODE, '0');
  assert.equal(seen[1].env.MOONVEIL_CS_ENABLED, '0');
});
