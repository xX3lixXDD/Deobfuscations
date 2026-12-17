'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildInvocation, runTool } = require('../src/tools');
const { formatLua, improveLuaReadability } = require('../src/lua-readable');
const { formatLuau, validateLuau } = require('../src/lua-formatter');
const { getGeminiConfig, renameWithGemini, validateRenameOnly } = require('../src/gemini-renamer');
const { renameWithBetterDecompiler } = require('../src/betterdecompiler-client');
const { simplifyLua } = require('../src/lua-simplifier');
const { renameRegistersSemantically } = require('../src/semantic-renamer');

const input = '/tmp/deobfs user/input; touch no.lua';
const output = '/tmp/deobfs user/output.lua';

test('builds an invocation for each engine without shell mode', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-tools-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  fs.writeFileSync(moonsecExecutable, 'test binary placeholder');
  const ironveilCli = path.join(tempRoot, 'IronVeil', 'deobfuscator', 'index.js');
  fs.mkdirSync(path.dirname(ironveilCli), { recursive: true });
  fs.writeFileSync(ironveilCli, '// test placeholder');
  const herculesAdapter = path.join(tempRoot, 'Hercules', 'deobfuscator', 'bot_adapter.py');
  fs.mkdirSync(path.dirname(herculesAdapter), { recursive: true });
  fs.writeFileSync(herculesAdapter, '# test placeholder');
  const locations = {
    repoRoot: '/repo', toolsRoot: '/tools', moonsecExecutable,
    moonsecProject: '/repo/MoonSec/MoonsecDeobfuscator.csproj', unluacJar: '/tools/unluac.jar',
    rbxLolDir: '/repo/rbx.lol',
    renamerScript: '/repo/Renamer/Renamer.py',
    moonsecV2Adapter: '/repo/MoonSec/V2/discord_adapter.py',
    clydeCli: '/repo/Clyde/cli.js', luaObfuscatorDir: '/tools/LuaObfuscator-Deobfuscator', weAreDevsDir: '/tools/WeAreDevs-Deobfuscator',
    ironveilCli, herculesAdapter,
  };
  const cases = [
    ['hercules', process.env.HERCULES_PYTHON || process.env.PYTHON_BIN || 'python3', [herculesAdapter, input, output, '--candidate-or-constants', output + '.partial.txt']],
    ['ironveil', process.execPath, [ironveilCli, input, output]],
    ['rename', 'python3', ['/repo/Renamer/Renamer.py', '.rename', input, '-o', output]],
    ['moonsec', moonsecExecutable, ['-dev', '-i', input, '-o', output]],
    ['moonsecv2', 'python3', ['/repo/MoonSec/V2/discord_adapter.py', input, output]],
    ['clyde', process.execPath, ['/repo/Clyde/cli.js', input, '-o', output, '--vm-exact']],
    ['rbxlol', 'python3', ['/repo/rbx.lol/deobfuscate.py', input, '-o', output, '--no-rename', '--report-review']],
    ['luaobfuscator', process.execPath, ['/tools/LuaObfuscator-Deobfuscator/bot-adapter.js', input, output]],
    ['wearedevs', process.execPath, ['/tools/WeAreDevs-Deobfuscator/bot-adapter.js', input, output]],
  ];
  for (const [key, command, expectedArgs] of cases) {
    const invocation = buildInvocation(key, input, output, locations);
    assert.equal(invocation.command, command);
    assert.deepEqual(invocation.args, expectedArgs);
    assert.equal(invocation.shell, undefined);
    assert.ok(invocation.args.includes(input));
    assert.ok(invocation.args.includes(output));
  }
});

test('validates and formats LuaObfuscator output locally without executing the recovered Lua', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-luaobf-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  const luaObfuscatorDir = path.join(tempRoot, 'LuaObfuscator-Deobfuscator');
  fs.mkdirSync(luaObfuscatorDir);
  fs.writeFileSync(inputPath, '-- protected input');

  const progressStages = [];
  const result = await runTool('luaobfuscator', inputPath, outputPath, {
    paths: { luaObfuscatorDir },
    tmpDir: tempRoot,
    maxOutputBytes: 1024,
    onProgress: stage => progressStages.push(stage),
    runProcess: async (command, args) => {
      assert.equal(command, process.execPath);
      assert.deepEqual(args, [path.join(luaObfuscatorDir, 'bot-adapter.js'), inputPath, outputPath]);
      fs.writeFileSync(outputPath, 'local answer=42\nreturn answer\n');
      return { stdout: '', stderr: '', code: 0 };
    },
  });
  const output = fs.readFileSync(outputPath, 'utf8');
  assert.match(output, /local answer = 42/);
  assert.match(output, /return answer/);
  assert.equal(result.provider, 'local');
  assert.equal(result.used, false);
  assert.equal(result.validator, 'luaparse-lua51');
  assert.deepEqual(progressStages, ['chaoticgood-reconstruction', 'chaoticgood-validation']);
});

test('rejects an empty-looking LuaObfuscator reconstruction and removes the output file', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-luaobf-empty-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, '-- protected input');

  await assert.rejects(runTool('luaobfuscator', inputPath, outputPath, {
    paths: { luaObfuscatorDir: tempRoot },
    tmpDir: tempRoot,
    runProcess: async () => {
      fs.writeFileSync(outputPath, '-- Arena Deobfuscation\n');
      return { stdout: '', stderr: '', code: 0 };
    },
  }), (error) => error.code === 'LUAOBF_QUALITY_REJECTED');
  assert.equal(fs.existsSync(outputPath), false);
});

test('runs MoonSec V2 through its separate adapter without routing to V3', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-ms2-run-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  const adapter = path.join(tempRoot, 'MoonSec', 'V2', 'discord_adapter.py');
  fs.writeFileSync(inputPath, '-- test input');
  const calls = [];
  const result = await runTool('moonsecv2', inputPath, outputPath, {
    paths: { moonsecV2Adapter: adapter },
    tmpDir: tempRoot,
    maxOutputBytes: 1024,
    runProcess: async (command, args, options) => {
      calls.push({ command, args, options });
      fs.writeFileSync(outputPath, 'return true\n');
      return { stdout: '', stderr: '', code: 0 };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.env.PYTHON_BIN || 'python3');
  assert.deepEqual(calls[0].args, [adapter, inputPath, outputPath]);
  assert.equal(calls[0].options.cwd, path.dirname(adapter));
  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'return true\n');
  assert.equal(result.size, Buffer.byteLength('return true\n'));
});

test('maps a MoonSec V2 decoder exit to the bounded unsupported-format error', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-ms2-error-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, '-- test input');
  await assert.rejects(runTool('moonsecv2', inputPath, outputPath, {
    paths: { moonsecV2Adapter: path.join(tempRoot, 'discord_adapter.py') },
    runProcess: async () => { throw Object.assign(new Error('private parser detail'), { code: 'ENGINE_EXIT', stderr: 'private parser detail' }); },
  }), (error) => error.code === 'MOONSEC_V2_FAILED' && !error.message.includes('private parser detail'));
});

test('Python V2 adapter stays on the static parser, skips the editor, and enforces input size', () => {
  const adapterTest = path.join(__dirname, 'moonsec_v2_adapter_test.py');
  const result = spawnSync(process.env.PYTHON_BIN || 'python3', [adapterTest], {
    encoding: 'utf8',
    timeout: 30000,
    env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('keeps .rename local when the Gemini post-pass is disabled', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-gemini-rename-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, 'local v1 = true\nreturn v1\n');
  let remoteCalled = false;
  const result = await runTool('rename', inputPath, outputPath, {
    geminiApiKey: 'test-key',
    geminiModel: 'gemini-test',
    fetch: async () => { remoteCalled = true; throw new Error('Gemini is intentionally disabled.'); },
  });
  assert.equal(remoteCalled, false);
  assert.equal(result.provider, 'local');
  assert.equal(result.used, false);
  assert.doesNotThrow(() => require('luaparse').parse(fs.readFileSync(outputPath, 'utf8'), { luaVersion: '5.1' }));
});

test('defaults new Gemini configuration to the currently recommended stable model', () => {
  const previous = process.env.GEMINI_MODEL;
  delete process.env.GEMINI_MODEL;
  try {
    assert.equal(getGeminiConfig({}).model, 'gemini-3.8-flash');
  } finally {
    if (previous === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = previous;
  }
});

test('retries a restricted Gemini 2.5 Flash 404 once with Gemini 3.8 Flash', async () => {
  const requests = [];
  const result = await renameWithGemini('local v1 = true\nreturn v1\n', {
    geminiApiKey: 'test-key',
    geminiModel: 'gemini-2.5-flash',
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      if (requests.length === 1) return {
        ok: false, status: 404,
        json: async () => ({ error: { message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash.' } }),
      };
      return { ok: true, status: 200, json: async () => ({
        candidates: [{ content: { parts: [{ text: 'local enabled = true\nreturn enabled\n' }] } }],
      }) };
    },
  });

  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /gemini-2\.5-flash:generateContent/);
  assert.match(requests[1].url, /gemini-3\.8-flash:generateContent/);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.source, 'local enabled = true\nreturn enabled');
});

test('Gemini AST guard accepts consistent local renames and rejects logic or Roblox API changes', () => {
  const original = 'local v1 = game:GetService("Players")\nreturn v1\n';
  assert.equal(validateRenameOnly(original, 'local players = game:GetService("Players")\nreturn players\n'), true);
  assert.throws(() => validateRenameOnly(original, 'local players = game:GetService("Players")\n'), /local identifier references|program structure/);
  assert.throws(() => validateRenameOnly(original, 'local players = game:GetChildren("Players")\nreturn players\n'), /program structure/);
  assert.throws(() => validateRenameOnly(original, 'local players = game:GetService("Players")\nreturn v1\n'), /local identifier references|program structure/);
});

test('local semantic rename recovers plain v-register names from Roblox usage', () => {
  const source = [
    'local v8 = game:GetService("Players")',
    'local v9 = v8.LocalPlayer',
    'local v10 = v9.Character or v9.CharacterAdded:Wait()',
    'local v11 = v10:WaitForChild("Humanoid")',
    'return v8, v9, v10, v11',
  ].join('\n');
  const renamed = renameRegistersSemantically(source);
  assert.match(renamed, /local Players = game:GetService\("Players"\)/);
  assert.match(renamed, /local LocalPlayer = Players\.LocalPlayer/);
  assert.match(renamed, /local Character = LocalPlayer\.Character/);
  assert.match(renamed, /local Humanoid = Character:WaitForChild\("Humanoid"\)/);
  assert.doesNotMatch(renamed, /\bv(?:8|9|10|11)\b/);
});

test('keeps Luau-only BetterDecompiler input local when its Lua 5.1 rename guard cannot apply', async () => {
  const source = '--!strict\nlocal L0_1: number = 1\nreturn L0_1\n';
  let called = false;
  const result = await renameWithBetterDecompiler(source, {
    betterDecompilerUrl: 'https://betterdecompiler.example',
    fetch: async () => { called = true; throw new Error('Luau-only input must not be sent.'); },
  });
  assert.equal(called, false);
  assert.equal(result.source, source);
  assert.equal(result.used, false);
  assert.equal(result.reason, 'luau-local-only');
});

test('rejects Gemini output that removes statements and falls back to local renaming', async () => {
  const warnings = [];
  const result = await renameWithGemini('local v1 = true\nreturn v1\n', {
    geminiApiKey: 'test-key',
    fetch: async () => ({ ok: true, status: 200, json: async () => ({
      candidates: [{ content: { parts: [{ text: 'local enabled = true\n' }] } }],
    }) }),
    onWarning: (warning) => warnings.push(warning),
  });
  assert.equal(result.provider, 'local');
  assert.equal(result.used, false);
  assert.match(warnings[0], /local identifier references|program structure/);
});

test('runs Luau engine output through safe local renaming, StyLua, and Luau validation', async (t) => {
  for (const toolKey of ['rbxlol']) {
    await t.test(toolKey, async (subtest) => {
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `deobfs-${toolKey}-luau-`));
      subtest.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
      const inputPath = path.join(tempRoot, 'input.luau');
      const outputPath = path.join(tempRoot, 'output.luau');
      fs.writeFileSync(inputPath, '--!strict\n-- keep comment\nlocal L0_1: number=1\nreturn L0_1\n');
      let remoteCalled = false;
      const result = await runTool(toolKey, inputPath, outputPath, {
        runProcess: async () => {
          fs.writeFileSync(outputPath, '--!strict\n-- keep comment\nlocal L0_1: number=1\nreturn L0_1\n');
          return { stdout: '', stderr: '', code: 0 };
        },
        geminiApiKey: 'test-key',
        fetch: async () => { remoteCalled = true; throw new Error('Luau-only source must stay local.'); },
      });
      const output = fs.readFileSync(outputPath, 'utf8');
      assert.equal(remoteCalled, false);
      assert.match(output, /^--!strict/m);
      assert.match(output, /-- keep comment/);
      assert.match(output, /local Variable1: number = 1/);
      assert.match(output, /return Variable1/);
      assert.equal(result.validator, process.env.LUAU_COMPILE_EXECUTABLE ? 'luau-compile' : 'stylua-parser');
      assert.equal((await validateLuau(output)).valid, true);
    });
  }
});

test('converts MoonSec Lua bytecode into readable Lua source', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-moonsec-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  const unluacJar = path.join(tempRoot, 'unluac.jar');
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(moonsecExecutable, 'test binary placeholder');
  fs.writeFileSync(unluacJar, 'test jar placeholder');
  fs.writeFileSync(inputPath, '-- test input');
  const locations = {
    repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable,
    moonsecProject: path.join(tempRoot, 'MoonsecDeobfuscator.csproj'), unluacJar,
  };
  const calls = [];
  const progressStages = [];
  const runProcess = async (command, args) => {
    calls.push({ command, args });
    if (args[0] === '-dev') {
      const bytecodePath = args[args.indexOf('-o') + 1];
      fs.writeFileSync(bytecodePath, 'mock-lua-bytecode');
      return { stdout: '', stderr: '', code: 0 };
    }
    assert.deepEqual(args.slice(0, 2), ['-jar', unluacJar]);
    return { stdout: 'local readable = true\nreturn readable\n', stderr: '', code: 0 };
  };

  const result = await runTool('moonsec', inputPath, outputPath, {
    paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024, betterDecompilerUrl: '',
    geminiApiKey: '', fetch: async () => { throw new Error('Gemini must not run without an API key.'); },
    luaDecompilerExecutable: '', darkluaExecutable: '',
    onProgress: stage => progressStages.push(stage),
  });

  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'local readable = true\nreturn readable\n');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, moonsecExecutable);
  assert.equal(calls[1].command, 'java');
  assert.deepEqual(progressStages, ['moonsec-lifting', 'moonsec-decompiling', 'moonsec-simplifying']);
  assert.equal(result.size, Buffer.byteLength('local readable = true\nreturn readable\n'));
  assert.equal(result.renameProvider, 'local');
  assert.equal(result.renamed, false);
});

test('keeps MoonSec semantic cleanup deterministic and offline when remote providers are configured', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-moonsec-gemini-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  const unluacJar = path.join(tempRoot, 'unluac.jar');
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  const decompiled = 'local L0_1 = game:GetService("Players")\nreturn L0_1\n';
  for (const file of [moonsecExecutable, unluacJar]) fs.writeFileSync(file, 'test placeholder');
  fs.writeFileSync(inputPath, '-- test input');
  const locations = { repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable, moonsecProject: '', unluacJar };
  const runProcess = async (_command, args) => {
    if (args[0] === '-dev') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'mock-lua-bytecode');
      return { stdout: '', stderr: '', code: 0 };
    }
    return { stdout: decompiled, stderr: '', code: 0 };
  };
  let remoteCalls = 0;
  const result = await runTool('moonsec', inputPath, outputPath, {
    paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024,
    betterDecompilerUrl: 'https://betterdecompiler.example', betterDecompilerToken: 'test-token',
    geminiApiKey: 'test-key', luaDecompilerExecutable: '', darkLuaExecutable: '',
    fetch: async () => { remoteCalls++; throw new Error('MoonSec source must stay offline.'); },
  });
  const firstOutput = fs.readFileSync(outputPath, 'utf8');
  const repeatedResult = await runTool('moonsec', inputPath, outputPath, {
    paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024,
    betterDecompilerUrl: 'https://betterdecompiler.example', betterDecompilerToken: 'test-token',
    geminiApiKey: 'test-key', luaDecompilerExecutable: '', darkLuaExecutable: '',
    fetch: async () => { remoteCalls++; throw new Error('MoonSec source must stay offline.'); },
  });

  assert.equal(remoteCalls, 0);
  assert.equal(repeatedResult.stdout, firstOutput);
  assert.match(firstOutput, /local Players = game:GetService\("Players"\)/);
  assert.match(firstOutput, /return Players/);
  assert.equal(result.stdout, firstOutput);
  assert.equal(result.renameProvider, 'local');
  assert.equal(result.renamed, false);
});

test('post-processes rbx.lol locally, infers Clamp and DeepCopy, and never calls Gemini', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-rbxlol-local-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.rbx');
  const outputPath = path.join(tempRoot, 'output.lua');
  const generated = `local tbl = {}
local variable2
local callback3 = function(argument)
  local Result = {}
  for key, value in pairs(argument) do
    if type(value) == "table" then Result[key] = variable2(value) else Result[key] = value end
  end
  return Result
end
variable2 = callback3
local callback2 = function(argument, argument2, argument3)
  return math.max(argument2, math.min(argument3, argument))
end
return { Settings = tbl, DeepCopy = variable2 }
`;
  fs.writeFileSync(inputPath, '-- protected input');
  let remoteCalls = 0;
  const result = await runTool('rbxlol', inputPath, outputPath, {
    paths: { rbxLolDir: tempRoot },
    tmpDir: tempRoot,
    maxOutputBytes: 8192,
    geminiApiKey: 'configured-but-unused',
    fetch: async () => { remoteCalls++; throw new Error('rbx.lol must stay offline'); },
    runProcess: async (_command, args) => {
      assert.ok(args.includes('--no-rename'));
      fs.writeFileSync(args[args.indexOf('-o') + 1], generated);
      return { stdout: 'decompiled locally', stderr: '', code: 0 };
    },
  });

  const source = fs.readFileSync(outputPath, 'utf8');
  assert.equal(remoteCalls, 0);
  assert.equal(result.provider, 'local');
  assert.equal(result.renameProvider, 'local');
  assert.equal(result.postProcessed, true);
  assert.match(source, /local Settings = \{/);
  assert.match(source, /local DeepCopyImplementation = function/);
  assert.match(source, /local Clamp = function/);
  assert.match(source, /DeepCopy\(/);
  assert.match(source, /math\.max\([^\n]*math\.min\(/);
  assert.doesNotMatch(source, /\b(?:callback\d*|variable\d*|tbl\d*)\b/);
  assert.doesNotThrow(() => require('luaparse').parse(source, { luaVersion: '5.1' }));
});

test('rejects rbx.lol output with no executable statements and removes the raw file', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-rbxlol-empty-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.rbx');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, '-- protected input');

  await assert.rejects(runTool('rbxlol', inputPath, outputPath, {
    paths: { rbxLolDir: tempRoot },
    tmpDir: tempRoot,
    runProcess: async (_command, args) => {
      fs.writeFileSync(args[args.indexOf('-o') + 1], '-- decompiler banner only\n');
      return { stdout: '', stderr: '', code: 0 };
    },
  }), (error) => {
    assert.equal(error.code, 'RBXLOL_QUALITY_REJECTED');
    assert.match(error.message, /no executable Lua statements/);
    return true;
  });
  assert.equal(fs.existsSync(outputPath), false);
});

test('rejects invalid non-empty MoonSec decompiler output without writing an attachment', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-moonsec-invalid-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  const unluacJar = path.join(tempRoot, 'unluac.jar');
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(moonsecExecutable, 'test binary placeholder');
  fs.writeFileSync(unluacJar, 'test jar placeholder');
  fs.writeFileSync(inputPath, '-- test input');
  const locations = { repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable, moonsecProject: '', unluacJar };
  const runProcess = async (_command, args) => {
    if (args[0] === '-dev') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'mock-bytecode');
      return { stdout: '', stderr: '', code: 0 };
    }
    return { stdout: 'local = (\n', stderr: '', code: 0 };
  };

  await assert.rejects(runTool('moonsec', inputPath, outputPath, {
    paths: locations,
    runProcess,
    tmpDir: tempRoot,
    maxOutputBytes: 1024,
    betterDecompilerUrl: '',
    luaDecompilerExecutable: '',
    darkLuaExecutable: '',
  }));
  assert.equal(fs.existsSync(outputPath), false);
});

test('rejects MoonSec output with no Lua statements and explains why no file was written', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-moonsec-empty-program-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  const unluacJar = path.join(tempRoot, 'unluac.jar');
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(moonsecExecutable, 'test binary placeholder');
  fs.writeFileSync(unluacJar, 'test jar placeholder');
  fs.writeFileSync(inputPath, '-- test input');
  const locations = { repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable, moonsecProject: '', unluacJar };
  const runProcess = async (_command, args) => {
    if (args[0] === '-dev') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'mock-bytecode');
      return { stdout: '', stderr: '', code: 0 };
    }
    return { stdout: '-- decompiler emitted only a comment\n', stderr: '', code: 0 };
  };

  await assert.rejects(runTool('moonsec', inputPath, outputPath, {
    paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024,
    luaDecompilerExecutable: '', darkluaExecutable: '',
  }), (error) => {
    assert.equal(error.code, 'MOONSEC_QUALITY_REJECTED');
    assert.match(error.message, /no Lua statements/);
    assert.match(error.message, /bytecode and decompiler versions/);
    return true;
  });
  assert.equal(fs.existsSync(outputPath), false);
});

test('prefers jte bytecode decompilation and applies the MoonSec darklua cleanup config', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-jte-darklua-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
  const unluacJar = path.join(tempRoot, 'unluac.jar');
  const luaDecompilerExecutable = path.join(tempRoot, 'lua-decompiler');
  const darkluaExecutable = path.join(tempRoot, 'darklua');
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  for (const file of [moonsecExecutable, unluacJar, luaDecompilerExecutable, darkluaExecutable]) fs.writeFileSync(file, 'mock tool');
  fs.writeFileSync(inputPath, '-- test input');
  const locations = { repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable, moonsecProject: '', unluacJar };
  const calls = [];
  const runProcess = async (command, args) => {
    calls.push({ command, args });
    if (args[0] === '-dev') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'mock-lua-bytecode');
      return { stdout: '', stderr: '', code: 0 };
    }
    if (command === luaDecompilerExecutable) {
      assert.deepEqual(args.slice(2), ['--decompile', '--deobfuscate']);
      fs.writeFileSync(args[1], 'local answer = 1 + 2\nreturn answer\n');
      return { stdout: 'Done.\n', stderr: '', code: 0 };
    }
    if (command === darkluaExecutable) {
      assert.deepEqual(args.slice(0, 1), ['process']);
      assert.equal(args[3], '--config');
      const config = JSON.parse(fs.readFileSync(args[4], 'utf8'));
      assert.ok(config.rules.includes('remove_unused_variable'));
      assert.ok(!config.rules.includes('rename_variables'));
      fs.writeFileSync(args[2], 'local answer = 3\nreturn answer\n');
      return { stdout: 'successfully processed 1 file', stderr: '', code: 0 };
    }
    throw new Error(`unexpected process: ${command}`);
  };

  const result = await runTool('moonsec', inputPath, outputPath, {
    paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024, betterDecompilerUrl: '',
    luaDecompilerExecutable, darkluaExecutable,
  });
  assert.deepEqual(calls.map(({ command }) => command), [moonsecExecutable, luaDecompilerExecutable, darkluaExecutable]);
  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'local answer = 3\nreturn answer\n');
  assert.equal(result.stdout, 'local answer = 3\nreturn answer\n');
});

test('falls back to unluac when jte fails or emits invalid Lua', async (t) => {
  for (const failureMode of ['process failure', 'invalid source', 'comment-only output']) {
    await t.test(failureMode, async (subtest) => {
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-jte-fallback-'));
      subtest.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
      const moonsecExecutable = path.join(tempRoot, 'MoonsecDeobfuscator');
      const unluacJar = path.join(tempRoot, 'unluac.jar');
      const luaDecompilerExecutable = path.join(tempRoot, 'lua-decompiler');
      const inputPath = path.join(tempRoot, 'input.lua');
      const outputPath = path.join(tempRoot, 'output.lua');
      for (const file of [moonsecExecutable, unluacJar, luaDecompilerExecutable]) fs.writeFileSync(file, 'mock tool');
      fs.writeFileSync(inputPath, '-- test input');
      const locations = { repoRoot: tempRoot, toolsRoot: tempRoot, moonsecExecutable, moonsecProject: '', unluacJar };
      const calls = [];
      const warnings = [];
      const runProcess = async (command, args) => {
        calls.push(command);
        if (args[0] === '-dev') {
          fs.writeFileSync(args[args.indexOf('-o') + 1], 'mock-lua-bytecode');
          return { stdout: '', stderr: '', code: 0 };
        }
        if (command === luaDecompilerExecutable) {
          if (failureMode === 'process failure') throw new Error('jte exited unsuccessfully');
          fs.writeFileSync(args[1], failureMode === 'comment-only output' ? '-- no program recovered\n' : 'local = (');
          return { stdout: '', stderr: '', code: 0 };
        }
        assert.deepEqual(args.slice(0, 2), ['-jar', unluacJar]);
        return { stdout: 'local fallback = true\nreturn fallback\n', stderr: '', code: 0 };
      };

      await runTool('moonsec', inputPath, outputPath, {
        paths: locations, runProcess, tmpDir: tempRoot, maxOutputBytes: 1024, betterDecompilerUrl: '',
        luaDecompilerExecutable, darkluaExecutable: '', onJteWarning: (warning) => warnings.push(warning),
      });
      assert.deepEqual(calls, [moonsecExecutable, luaDecompilerExecutable, 'java']);
      assert.equal(fs.readFileSync(outputPath, 'utf8'), 'local fallback = true\nreturn fallback\n');
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /falling back to unluac/);
    });
  }
});

test('simplifies constants, repeated local assignments, and unreachable statements', () => {
  const inputSource = 'local value\nvalue = 2\nvalue = 2\nlocal total = 1 + 2\nif 1 + 1 == 2 then\n  value = total\nend\ndo\n  return value\nend\nvalue = 99\n';
  const result = simplifyLua(inputSource);
  assert.ok(result.changes >= 3);
  assert.match(result.source, /if true then/);
  assert.match(result.source, /local total = 3/);
  assert.doesNotMatch(result.source, /value = 99/);
});

test('renames inferred MoonSec key-system registers and minimizes call chains safely', () => {
  const source = `local L0_1, L1_1, L2_1, L3_1, L4_1
L0_1 = loadstring
L1_1 = game
L2_1 = L1_1
L1_1 = L1_1.HttpGet
L3_1 = "https://example.test/ui.lua"
L1_1, L2_1, L3_1, L4_1 = L1_1(L2_1, L3_1)
L0_1 = L0_1(L1_1, L2_1, L3_1, L4_1)
L0_1 = L0_1()
L1_1 = L0_1.New
L2_1 = {}
L2_1.Name = "sample"
L1_1(L2_1)
print(L0_1.Finished())
print(L0_1.Closed)
`;
  const result = improveLuaReadability(source);
  assert.match(result, /\blib\b/);
  assert.match(result, /:HttpGet\(/);
  assert.match(result, /\(loadstring\([\s\S]*\)\)\(\)/);
  assert.doesNotMatch(result, /\bL0_1\b/);
  assert.doesNotMatch(result, /undefined/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('cleans constant branches without losing local scope and formats final Lua', () => {
  const source = `if true then\n  local answer = 42\n  print(answer)\nelse\n  error("unreachable")\nend\nif false then\n  error("dead")\nend\n`;
  const result = formatLua(improveLuaReadability(source));
  assert.match(result, /do\s+local answer = 42\s+print\(answer\)\s+end/);
  assert.doesNotMatch(result, /unreachable|dead/);
  assert.ok(result.endsWith('\n'));
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('simplifies a large MoonSec-style script without quadratic local snapshots', () => {
  const count = 8000;
  const names = [];
  const statements = [];
  for (let index = 0; index < count; index++) {
    const name = `L${index}_1`;
    names.push(name);
    statements.push(`${name} = "value${index}"\nprint(${name})\n`);
  }
  const source = `local ${names.join(', ')}\n${statements.join('')}`;
  const result = formatLua(improveLuaReadability(simplifyLua(source).source));
  assert.ok(Buffer.byteLength(source) > 300 * 1024);
  assert.ok(Buffer.byteLength(result) < Buffer.byteLength(source) * 0.7);
  assert.doesNotMatch(result, /\bL\d+_1\b/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('semantically renames MoonSec locals using value provenance and preserves closures', () => {
  const source = `local L0_1, L1_1
L0_1 = game:GetService("Players")
L1_1 = L0_1.LocalPlayer
print(L1_1.Name)
print(L1_1.UserId)
print(L0_1)
local function shadow(L0_1)
  return L0_1
end
local function readUpvalue()
  return L0_1.LocalPlayer
end
return L0_1, shadow, readUpvalue`;
  const result = improveLuaReadability(source);
  assert.match(result, /local Players, LocalPlayer/);
  assert.match(result, /LocalPlayer = Players\.LocalPlayer/);
  assert.match(result, /function shadow\(L0_1\)/);
  assert.match(result, /return Players\.LocalPlayer/);
  assert.doesNotMatch(result, /\bL1_1\b/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('renames _v-style MoonSec library locals without changing strings or control flow', () => {
  const source = `local _v0 = loadstring(game:HttpGet("https://raw.githubusercontent.com/MaGiXxScripter0/keysystemv2api/master/ui/xrer_mstudio45.lua"))()
_v0.New({ApplicationName = "marjHub", Name = "marjHub", Info = "Get Key For marjHub", DiscordInvite = "", AuthType = "clientid"})
repeat
  task.wait()
  if _v0.Finished() then
    break
  end
until _v0.Closed
if _v0.Finished() then
  if _v0.Closed == false then
    print("Key verified, can load script")
    loadstring(game:HttpGet("https://raw.githubusercontent.com/Bac0nHck/Scripts/main/Dandy's%20World"))()
  else
    print("Player closed the GUI.")
  end
else
  print("Player closed the GUI.")
end`;
  const result = improveLuaReadability(source);
  assert.match(result, /local lib = loadstring\(game:HttpGet/);
  assert.doesNotMatch(result, /\b_v0\b/);
  assert.match(result, /AuthType = "clientid"/);
  assert.match(result, /Dandy's%20World/);
  assert.match(result, /repeat[\s\S]*until lib\.Closed/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('renames MoonSec register locals and generated parameters without changing their bindings', () => {
  const source = `local _t0_4 = {
  Save = function(_p0, _p1)
    for _k0, _v0_3 in next, {} do
      print(_k0, _v0_3)
    end
    local _v0_2 = { idx = _p0, value = _p1.Value }
    return _v0_2
  end,
}
return _t0_4.Save("key", { Value = "x" })`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Data =/);
  assert.match(result, /function\(Argument, Option\)/);
  assert.match(result, /idx = Argument, value = Option\.Value/);
  assert.match(result, /return Data2\.Save/);
  assert.doesNotMatch(result, /\b_(?:p|t|v|k|i)\d/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('preserves globals, parameters, table fields, strings, and comments while renaming locals', () => {
  const source = `local L0_1, L1_1 = pcall(function() return true end)
local L2_1 = {LocalPlayer = "L2_1"}
local function identity(L3_1)
  return L3_1, L2_1.LocalPlayer
end
UserName = "L0_1" -- L1_1 remains a comment
return L0_1, L1_1, identity`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Success, Result = pcall/);
  assert.match(result, /local Data = \{LocalPlayer = "L2_1"\}/);
  assert.match(result, /function identity\(L3_1\)/);
  assert.match(result, /UserName = "L0_1" -- L1_1 remains a comment/);
  assert.match(result, /return Success, Result, identity/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));

  const assignedResults = renameRegistersSemantically(`local L0_1, L1_1
L0_1, L1_1 = pcall(work)
return L0_1, L1_1`);
  assert.match(assignedResults, /local Success, Result/);
  assert.match(assignedResults, /Success, Result = pcall\(work\)/);
  assert.doesNotThrow(() => require('luaparse').parse(assignedResults, { luaVersion: '5.1' }));
});

test('avoids collisions and uses neutral names when semantic evidence is insufficient', () => {
  const collision = renameRegistersSemantically(`local Players = true
local L0_1 = game:GetService("Players")
return Players, L0_1`);
  assert.match(collision, /local Players2 = game:GetService\("Players"\)/);
  assert.match(collision, /return Players, Players2/);

  const uncertain = renameRegistersSemantically(`local L0_1 = "text"
return L0_1`);
  assert.match(uncertain, /local Variable1 = "text"/);
  assert.match(uncertain, /return Variable1/);
  assert.doesNotThrow(() => require('luaparse').parse(collision, { luaVersion: '5.1' }));
  assert.doesNotThrow(() => require('luaparse').parse(uncertain, { luaVersion: '5.1' }));
});

test('infers rbx.lol generated names from public fields, math behavior, and recursive table copying', () => {
  const source = `local tbl = {}
local variable2
local callback3 = function(argument)
  local Result = {}
  for key, value in pairs(argument) do
    if type(value) == "table" then Result[key] = variable2(value) else Result[key] = value end
  end
  return Result
end
variable2 = callback3
local callback2 = function(argument, argument2, argument3)
  return math.max(argument2, math.min(argument3, argument))
end
return { Settings = tbl, DeepCopy = variable2 }
`;
  const result = renameRegistersSemantically(source, { includeDecompilerNames: true });
  assert.match(result, /local Settings = \{\}/);
  assert.match(result, /local DeepCopy\n/);
  assert.match(result, /local DeepCopyImplementation = function/);
  assert.match(result, /DeepCopy = DeepCopyImplementation/);
  assert.match(result, /local Clamp = function/);
  assert.match(result, /math\.max\([^\n]*math\.min\(/);
  assert.doesNotMatch(result, /\b(?:callback\d*|variable\d*|tbl\d*)\b/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('keeps function naming conservative outside the rbx.lol opt-in path', () => {
  const result = renameRegistersSemantically(`local L0_1 = function(value, minimum, maximum)
  return math.max(minimum, math.min(maximum, value))
end
return L0_1`);
  assert.match(result, /local Callback = function/);
  assert.doesNotMatch(result, /local Clamp = function/);
});

test('does not infer recursive DeepCopy through a shadowed local with the same name', () => {
  const source = `local variable2
local callback3 = function(argument)
  local Result = {}
  do
    local variable2 = function(value) return value end
    for key, value in pairs(argument) do
      if type(value) == "table" then Result[key] = variable2(value) else Result[key] = value end
    end
  end
  return Result
end
variable2 = callback3
return { DeepCopy = variable2 }
`;
  const result = renameRegistersSemantically(source, { includeDecompilerNames: true });
  assert.doesNotMatch(result, /DeepCopyImplementation/);
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('renames Luau typed locals without touching types, shadowed parameters, properties, comments, or strings', async () => {
  const source = `--!strict
type Item = {Name: string}
local L0_1: Item = {Name = "L0_1"}
local function use(arg: string): string
  local _v1: string = L0_1.Name
  local function shadow(L0_1: string): string
    return L0_1
  end
  return _v1 .. arg .. shadow("ok")
end
return use("L0_1") -- L0_1 remains a comment
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /type Item = \{Name: string\}/);
  assert.match(result, /local Variable1: Item = \{Name = "L0_1"\}/);
  assert.match(result, /local Name2: string = Variable1\.Name/);
  assert.match(result, /function shadow\(L0_1: string\)/);
  assert.match(result, /return L0_1/);
  assert.match(result, /use\("L0_1"\) -- L0_1 remains a comment/);
  assert.doesNotMatch(result, /\b_v1\b/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('renames generated rbx.lol identifiers in typed Luau using the Luau-aware parser', async () => {
  const source = `--!strict
local callback2: (number, number, number) -> number = function(argument: number, argument2: number, argument3: number): number
  return math.max(argument2, math.min(argument3, argument))
end
return callback2(5, 1, 10)
`;
  const result = renameRegistersSemantically(source, { includeDecompilerNames: true });
  assert.match(result, /local Clamp: \(number, number, number\) -> number = function/);
  assert.match(result, /function\(Argument: number, Argument2: number, Argument3: number\)/);
  assert.match(result, /math\.max\([^\n]*math\.min\(/);
  assert.doesNotMatch(result, /\b(?:callback2|argument\d*)\b/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('renames references inside Luau casts and compound assignments without changing control flow', async () => {
  const source = `--!strict
local L0_1: number = 0
local L1_1: number = (L0_1 :: number)
L0_1 += 1
while L0_1 < 2 do
  L1_1 += 1
  continue
end
return L1_1
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Variable1: number = 0/);
  assert.match(result, /local Variable2: number = \(Variable1 :: number\)/);
  assert.match(result, /Variable1 \+= 1/);
  assert.match(result, /while Variable1 < 2 do[\s\S]*Variable2 \+= 1[\s\S]*continue/);
  assert.match(result, /return Variable2/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('preserves method names in Luau colon calls while renaming local bindings', async () => {
  const source = `--!strict
local L0_1: any = {}
local L1_1: () -> () = function() end
L0_1:L1_1()
return L1_1
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Variable1: any = \{\}/);
  assert.match(result, /local Variable2: \(\) -> \(\) = function\(\) end/);
  assert.match(result, /Variable1:L1_1\(\)/);
  assert.match(result, /return Variable2/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('keeps anonymous Luau function parameters scoped and renames captured outer locals', async () => {
  const source = `--!strict
local L0_1: number = 1
local L1_1 = function(L0_1: number): number
  return L0_1
end
local L2_1 = function(): number
  return L0_1
end
return L1_1(2) + L2_1()
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Variable1: number = 1/);
  assert.match(result, /local Variable2 = function\(L0_1: number\): number[\s\S]*return L0_1/);
  assert.match(result, /local Variable3 = function\(\): number[\s\S]*return Variable1/);
  assert.match(result, /return Variable2\(2\) \+ Variable3\(\)/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('renames generated Luau parameters while preserving type annotations and local scope', async () => {
  const source = `--!strict
local _t0_1: any = {}
local function use(_p0: number): number
  return _p0 + 1
end
return use(1), _t0_1
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /local Variable1: any = \{\}/);
  assert.match(result, /function use\(Argument: number\): number/);
  assert.match(result, /return Argument \+ 1/);
  assert.match(result, /use\(1\), Variable1/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('renames typed-Luau numeric and generic loop locals inside only their loop scopes', async () => {
  const source = `--!strict
type Count = number
for L0_1 = 1, 3 do
  print(L0_1)
end
for L1_1, L2_1 in pairs({}) do
  print(L1_1, L2_1)
end
return Count
`;
  const result = renameRegistersSemantically(source);
  assert.match(result, /for Variable1 = 1, 3 do[\s\S]*print\(Variable1\)/);
  assert.match(result, /for Variable2, Variable3 in pairs\(\{\}\) do[\s\S]*print\(Variable2, Variable3\)/);
  assert.match(result, /return Count/);
  assert.equal((await validateLuau(result)).valid, true);
});

test('renames a local FunctionDeclaration target together with its binding and references', () => {
  const source = 'local L0_1\nfunction L0_1()\n  return true\nend\nreturn L0_1\n';
  const result = renameRegistersSemantically(source);
  assert.equal(result, 'local Callback\nfunction Callback()\n  return true\nend\nreturn Callback\n');
  assert.doesNotThrow(() => require('luaparse').parse(result, { luaVersion: '5.1' }));
});

test('cleans local registers and reconstructs methods without changing global or upvalue scope', () => {
  const simple = `local L0_1, L1_1\nL0_1 = print\nL1_1 = "Hello"\nL0_1(L1_1)`;
  assert.equal(formatLua(improveLuaReadability(simple)), 'print("Hello")\n');

  const method = `local L0_1, L1_1, L2_1\nL0_1 = game\nL1_1 = L0_1.HttpGet\nL2_1 = L1_1(L0_1, "URL")\nprint(L2_1)`;
  const rebuiltMethod = formatLua(improveLuaReadability(method));
  assert.match(rebuiltMethod, /game:HttpGet\("URL"\)/);
  assert.doesNotThrow(() => require('luaparse').parse(rebuiltMethod, { luaVersion: '5.1' }));

  const loadedFunction = `local L0_1\nL0_1 = loadstring("return 1")\nL0_1()`;
  const rebuiltFunction = formatLua(improveLuaReadability(loadedFunction));
  assert.match(rebuiltFunction, /\(loadstring\("return 1"\)\)\(\)/);
  assert.doesNotMatch(rebuiltFunction, /L0_1/);

  const globals = `L0_1 = print\nL1_1 = "Hello"\nL0_1(L1_1)\nUserName = "kaino120"\nRAP = 10000000000`;
  const preservedGlobals = formatLua(improveLuaReadability(globals));
  assert.match(preservedGlobals, /^L0_1 = print/m);
  assert.match(preservedGlobals, /^UserName = "kaino120"/m);
  assert.match(preservedGlobals, /^RAP = 10000000000/m);
  assert.doesNotMatch(preservedGlobals, /\blocal\b/);

  const upvalue = `local L0_1\nL0_1 = 7\nlocal function read()\n  return L0_1\nend\nreturn read`;
  const preservedUpvalue = improveLuaReadability(upvalue);
  assert.match(preservedUpvalue, /local Variable1/);
  assert.match(preservedUpvalue, /Variable1 = 7/);
  assert.match(preservedUpvalue, /return Variable1/);
});

test('preserves Lua comments in expressions and constant branches', () => {
  const expression = simplifyLua('local n = 1 + -- keep arithmetic note\n 2\n');
  assert.match(expression.source, /-- keep arithmetic note/);
  assert.match(expression.source, /1 \+/);
  const branch = improveLuaReadability('if false then -- keep branch note\n  print("dead")\nend\n');
  assert.match(branch, /-- keep branch note/);
  assert.match(branch, /if false then/);
});

test('formats Luau source while preserving names, comments, and string contents', async () => {
  const source = '--!strict\nlocal PlayerName:string="keep = value"\nlocal amount:number=1+2\nreturn PlayerName,amount\n';
  const formatted = await formatLuau(source);
  assert.match(formatted, /^--!strict/m);
  assert.match(formatted, /local PlayerName: string = "keep = value"/);
  assert.match(formatted, /local amount: number = 1 \+ 2/);
  assert.match(formatted, /return PlayerName, amount/);
  assert.equal((await validateLuau(formatted)).valid, true);
});

test('.format changes whitespace only and .rename still formats Luau without Gemini', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-format-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.luau');
  const outputPath = path.join(tempRoot, 'output.luau');
  const source = '--!strict\nlocal original: number=1\nreturn original\n';
  fs.writeFileSync(inputPath, source);

  const formatted = await runTool('format', inputPath, outputPath);
  assert.equal(formatted.provider, 'local');
  assert.equal(formatted.used, false);
  assert.match(fs.readFileSync(outputPath, 'utf8'), /local original: number = 1/);
  assert.match(fs.readFileSync(outputPath, 'utf8'), /return original/);

  const renamed = await runTool('rename', inputPath, outputPath, { geminiApiKey: '' });
  assert.equal(renamed.provider, 'local');
  assert.match(fs.readFileSync(outputPath, 'utf8'), /local original: number = 1/);
  assert.match(fs.readFileSync(outputPath, 'utf8'), /return original/);
});

test('.reconstruct is isolated from .format and returns a validated, formatted Lua result', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-reconstruct-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, 'local L0_1=game:GetService("Players")\nreturn L0_1');
  const result = await runTool('reconstruct', inputPath, outputPath);
  assert.equal(result.reconstructionMode, 'local-lua51-reconstruction');
  assert.match(fs.readFileSync(outputPath, 'utf8'), /local Players = game:GetService\("Players"\)/);
  assert.equal((await validateLuau(fs.readFileSync(outputPath, 'utf8'))).valid, true);
});

test('falls back locally for Gemini HTTP errors without logging API keys', async () => {
  const source = 'local value = 1\nreturn value\n';
  for (const status of [400, 401, 403, 404, 429, 500]) {
    const warnings = [];
    const result = await renameWithGemini(source, {
      geminiApiKey: 'test-secret-key',
      geminiModel: 'gemini-test',
      fetch: async () => ({ ok: false, status, json: async () => ({ error: { message: `request failed test-secret-key ${status}` } }) }),
      onWarning: (warning) => warnings.push(warning),
    });
    assert.equal(result.provider, 'local', `HTTP ${status}`);
    assert.equal(result.used, false, `HTTP ${status}`);
    assert.equal(warnings.length, 1, `HTTP ${status}`);
    assert.doesNotMatch(warnings[0], /test-secret-key/);
    assert.match(warnings[0], new RegExp(`HTTP ${status}`));
  }
});

test('rejects non-Google Gemini endpoints and handles malformed or empty responses locally', async () => {
  const source = 'local value = 1\nreturn value\n';
  let called = false;
  const invalidEndpoint = await renameWithGemini(source, {
    geminiApiKey: 'test-key',
    geminiEndpoint: 'https://attacker.example/v1beta/models',
    fetch: async () => { called = true; throw new Error('must not call'); },
  });
  assert.equal(invalidEndpoint.provider, 'local');
  assert.equal(called, false);

  for (const json of [async () => { throw new Error('invalid JSON'); }, async () => ({ candidates: [] })]) {
    const result = await renameWithGemini(source, {
      geminiApiKey: 'test-key',
      fetch: async () => ({ ok: true, status: 200, json }),
    });
    assert.equal(result.provider, 'local');
  }

  let secretSourceWasSent = false;
  const protectedSource = 'local access_token = "dummy-long-token-value-12345"\nreturn access_token';
  const protectedResult = await renameWithGemini(protectedSource, {
    geminiApiKey: 'test-key',
    fetch: async () => { secretSourceWasSent = true; throw new Error('must not send'); },
  });
  assert.equal(protectedResult.reason, 'secret-like-source');
  assert.equal(secretSourceWasSent, false);
});

test('uses local rename when the Gemini key is missing, model is invalid, or request times out', async () => {
  const source = 'local value = 1\nreturn value\n';
  let calls = 0;
  const missingKey = await renameWithGemini(source, {
    geminiApiKey: '',
    fetch: async () => { calls++; throw new Error('must not call'); },
  });
  assert.equal(missingKey.reason, 'missing-api-key');
  assert.equal(calls, 0);

  const invalidModel = await renameWithGemini(source, {
    geminiApiKey: 'test-key',
    geminiModel: 'bad/model',
    fetch: async () => { calls++; throw new Error('must not call'); },
  });
  assert.equal(invalidModel.provider, 'local');
  assert.equal(calls, 0);

  const warnings = [];
  const timedOut = await renameWithGemini(source, {
    geminiApiKey: 'test-key',
    fetch: async (_url, request) => {
      assert.ok(request.signal instanceof AbortSignal);
      throw Object.assign(new Error('request timed out'), { code: 'ETIMEDOUT' });
    },
    onWarning: (warning) => warnings.push(warning),
  });
  assert.equal(timedOut.provider, 'local');
  assert.equal(timedOut.reason, 'ETIMEDOUT');
  assert.equal(warnings.length, 1);
});

test('Luau validation uses the compiler without executing the input', async () => {
  const source = 'return 42';
  let checked = false;
  const result = await validateLuau(source, {
    luauCompileExecutable: 'luau-compile',
    runValidationProcess: async (command, args) => {
      assert.equal(command, 'luau-compile');
      assert.equal(args[0], '--null');
      assert.equal(fs.readFileSync(args[1], 'utf8'), source);
      checked = true;
      return { stdout: '', stderr: '' };
    },
  });
  assert.equal(checked, true);
  assert.equal(result.validator, 'luau-compile');
});

test('official Luau compiler accepts and rejects syntax when configured', { skip: !process.env.LUAU_COMPILE_EXECUTABLE }, async () => {
  const compiler = process.env.LUAU_COMPILE_EXECUTABLE;
  const valid = await validateLuau('--!strict\nlocal value: number = 1\nreturn value', { luauCompileExecutable: compiler });
  assert.equal(valid.validator, 'luau-compile');
  await assert.rejects(
    validateLuau('local value: number =', { luauCompileExecutable: compiler }),
    (error) => error.code === 'SYNTAX_INVALID' && /SyntaxError/.test(error.message),
  );
});

test('rejects unknown engines', () => {
  assert.throws(() => buildInvocation('unknown', input, output), /Unknown deobfuscation engine/);
});

test('Clyde bot output is syntax checked and invalid output is removed', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-clyde-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.lua');
  fs.writeFileSync(inputPath, '-- protected input');
  const options = {
    paths: { clydeCli: path.join(tempRoot, 'cli.js') },
    tmpDir: tempRoot,
    runProcess: async () => {
      fs.writeFileSync(outputPath, 'local value = 1\nreturn value\n');
      return { stdout: '', stderr: '' };
    },
  };
  const result = await runTool('clyde', inputPath, outputPath, options);
  assert.equal(result.validator, 'luaparse-lua51');
  options.runProcess = async () => {
    fs.writeFileSync(outputPath, 'local = (\n');
    return { stdout: '', stderr: '' };
  };
  await assert.rejects(runTool('clyde', inputPath, outputPath, options), (error) => error.code === 'CLYDE_FAILED' && /could not be parsed or formatted|validation failed/.test(error.message));
  assert.equal(fs.existsSync(outputPath), false);
});

test('LuaObfuscator analysis fallback accepts only a fresh bounded regular UTF-8 report and exact exit marker', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lob-report-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const input=path.join(dir,'input.lua'),output=path.join(dir,'output.lua'),report=output+'.partial.txt';
  fs.writeFileSync(input,'input');
  const header='LUAOBF STATIC ANALYSIS ONLY — NOT DECOMPILED SOURCE\n';
  const valid=header+JSON.stringify({warning:'unverified',prototypes:[],candidates:[]});
  const options={paths:{luaObfuscatorDir:dir},tmpDir:dir,maxOutputBytes:1024};
  const attempt=(setup,stderr='LUAOBF_V1:ERROR=ANALYSIS_ONLY',exitCode=2,code='ENGINE_EXIT')=>runTool('luaobfuscator',input,output,{...options,runProcess:async()=>{
    assert.equal(fs.existsSync(report),false);setup();throw Object.assign(new Error('mock failure'),{code,exitCode,stderr});
  }});
  fs.writeFileSync(report,valid);
  const ok=await attempt(()=>fs.writeFileSync(report,valid));
  assert.equal(ok.partialKind,'luaobfuscator-analysis');assert.equal(ok.outputPath,report);
  const invalid=[()=>{},()=>fs.writeFileSync(report,header+'{'),()=>fs.writeFileSync(report,header+'{}'),
    ()=>fs.writeFileSync(report,Buffer.concat([Buffer.from(header),Buffer.from([0xff])])),
    ()=>fs.writeFileSync(report,valid+' '.repeat(1024)),()=>fs.symlinkSync(input,report)];
  for(const setup of invalid) await assert.rejects(attempt(setup),{code:'LUAOBF_FAILED'});
  await assert.rejects(attempt(()=>fs.writeFileSync(report,valid),'LUAOBF_V1:ERROR=ANALYSIS_ONLY\nextra'),{code:'LUAOBF_FAILED'});
  await assert.rejects(attempt(()=>fs.writeFileSync(report,valid),'LUAOBF_V1:ERROR=ANALYSIS_ONLY',3),{code:'LUAOBF_FAILED'});
  await assert.rejects(attempt(()=>fs.writeFileSync(report,valid),'LUAOBF_V1:ERROR=ANALYSIS_ONLY',2,'ENGINE_TIMEOUT'),{code:'ENGINE_TIMEOUT'});
  await assert.rejects(runTool('luaobfuscator',input,input,options),{code:'LUAOBF_FAILED'});
  await assert.rejects(runTool('luaobfuscator',report,output,options),{code:'LUAOBF_FAILED'});
  assert.equal(fs.readFileSync(input,'utf8'),'input');
});


test('MoonSec V3 lift failures report their stage without writing output', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'moonsec-lift-failure-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const executable=path.join(dir,'moonsec'), input=path.join(dir,'input.lua'), output=path.join(dir,'output.lua');
  fs.writeFileSync(executable,'placeholder');fs.writeFileSync(input,'-- input');
  const paths={repoRoot:dir,toolsRoot:dir,moonsecExecutable:executable,moonsecProject:'',unluacJar:''};
  const cause=Object.assign(new Error('private details'),{code:'ENGINE_EXIT',stderr:'secret'});
  await assert.rejects(runTool('moonsec',input,output,{paths,tmpDir:dir,runProcess:async()=>{throw cause;}}),e=>e.code==='MOONSEC_LIFT_FAILED'&&e.cause===cause&&!e.message.includes('secret'));
  assert.equal(fs.existsSync(output),false);
});

test('MoonSec V3 does not reuse stale bytecode when the engine writes nothing', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'moonsec-stale-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const executable=path.join(dir,'moonsec'), input=path.join(dir,'input.lua'), output=path.join(dir,'output.lua');
  const stale=path.join(dir,'moonsec-output.lua.luac');
  fs.writeFileSync(executable,'placeholder');fs.writeFileSync(input,'-- input');fs.writeFileSync(stale,'old bytecode');
  const paths={repoRoot:dir,toolsRoot:dir,moonsecExecutable:executable,moonsecProject:'',unluacJar:''};
  let calls=0;
  await assert.rejects(runTool('moonsec',input,output,{paths,tmpDir:dir,runProcess:async()=>{calls++;return {stdout:'',stderr:'',code:0};}}),{code:'MOONSEC_LIFT_FAILED'});
  assert.equal(calls,1);assert.equal(fs.existsSync(output),false);assert.equal(fs.readFileSync(stale,'utf8'),'old bytecode');
  assert.equal(fs.readdirSync(dir).some(x=>x.startsWith('moonsec-lift-')),false);
});
