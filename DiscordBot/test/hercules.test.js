'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runTool, renameEngineOutput } = require('../src/tools');
const {runProcess:realRunProcess}=require('../src/process-runner');

const root = path.join(__dirname, '..', '..', 'Hercules');
const adapter = path.join(root, 'deobfuscator', 'bot_adapter.py');
const primary = path.join(root, 'deobfuscator', 'primary');
const python = process.env.HERCULES_PYTHON || process.env.PYTHON_BIN || 'python3';

function makeSyntheticPayload(directory) {
  const input = path.join(directory, 'synthetic-vm.lua');
  const result = spawnSync(python, [
    '-B', '-s', '-E', path.join(primary, 'gen_hercules_sample.py'), input,
    '--seed', '7', '--watermark', 'v2.0.1',
  ], { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  return input;
}

test('primary uploaded package statically decodes its synthetic VM fixture through the bot pipeline', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hercules-primary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = makeSyntheticPayload(dir);
  const output = path.join(dir, 'decoded.lua');
  const result = await runTool('hercules', input, output, {
    paths: { herculesAdapter: adapter }, tmpDir: dir,
    timeoutMs: 30000, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024,
  });
  assert.equal(result.partialAnalysis, undefined);
  assert.ok(result.syntax, 'source output passes the existing syntax-only validator');
  const text = fs.readFileSync(output, 'utf8');
  assert.equal(result.cleaner?.status,'applied');
  assert.doesNotMatch(text,/--/, 'the shipped Hercules source is comment-free; status warnings stay in metadata');
  assert.equal(result.deobfuscation.semanticEquivalence,'not-verified');
  assert.match(text, /Hello from Hercules!/);
  assert.match(result.stdout, /HERCULES_V1:MODE=decompiled/);
  assert.equal(fs.existsSync(output + '.partial.txt'), false);
});

test('public Hercules 1.6.2 Medium sample yields a syntax-valid source through the production pipeline', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hercules-0348-regression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(__dirname, 'fixtures', 'hercules-0348a2b633398b80.lua');
  const output = path.join(dir, 'decoded.lua');
  const result = await runTool('hercules', input, output, {
    paths: { herculesAdapter: adapter }, tmpDir: dir,
    timeoutMs: 30000, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024,
  });
  const delivered = result.outputPath || output;
  const text = fs.readFileSync(delivered, 'utf8');
  assert.equal(result.syntax, 'lua51');
  assert.equal(result.validator, 'luaparse-lua5.1');
  assert.equal(result.deobfuscation.status,'source-recovered');
  assert.equal(result.deobfuscation.sourceSyntax,'valid');
  assert.equal(result.deobfuscation.completeness,'not-proven');
  assert.equal(result.deobfuscation.semanticEquivalence,'not-verified');
  assert.ok(result.deobfuscation.content.functionNodes>=3);
  assert.ok(result.deobfuscation.content.instanceConstructors>=7);
  assert.ok(result.deobfuscation.content.connectCalls>=3);
  assert.equal(result.cleaner?.status,'applied');
  assert.doesNotMatch(text,/--/, 'the shipped Hercules source is comment-free; status warnings stay in metadata');
  assert.equal(result.deobfuscation.semanticEquivalence,'not-verified');
  assert.match(text, /MouseButton1Click/, 'the expanded candidate includes recovered UI/event code');
  assert.ok(text.includes('loadstring(httpResponse)'), 'the recovered callback invokes its separately-bound loader value');
  assert.ok(text.includes('game:HttpGet("https://pastebin.com/raw/faiW9LWZ")'),
    'the HttpGet call remains present as an explicit operation; cleanup does not fuse or discard it');
  assert.ok(text.includes('httpResponse:Destroy()'), 'the recovered receiver destruction call is preserved');
  assert.doesNotMatch(text, /Recovered constants \(strings and numbers found in the bytecode\)/);
  assert.doesNotMatch(text, /\)\s*=/, 'a function-call expression must never be emitted as an assignment target');
  assert.ok(result.renameStage?.status === 'applied' || result.renameStage?.status === 'unchanged');
});

test('Hercules accepts valid Luau output when the primary decoder emits Luau syntax', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hercules-luau-output-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'input.lua');
  const output = path.join(dir, 'output.lua');
  fs.writeFileSync(input, '-- mocked Hercules wrapper\n');
  const source = '--!strict\nlocal value: number = 1\nreturn value\n';
  const result = await runTool('hercules', input, output, {
    paths: { herculesAdapter: adapter }, tmpDir: dir,
    timeoutMs: 30000, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024,
    runProcess: async (_command, args) => {
      fs.writeFileSync(args[2], source);
      return { stdout: 'HERCULES_V1:MODE=decompiled\n', stderr: '', code: 0 };
    },
  });
  assert.equal(result.syntax, 'luau');
  assert.equal(result.validator, 'stylua-parser');
  assert.equal(fs.readFileSync(result.outputPath || output, 'utf8'), source);

  const invalidOutput = path.join(dir, 'invalid.lua');
  await assert.rejects(runTool('hercules', input, invalidOutput, {
    paths: { herculesAdapter: adapter }, tmpDir: dir,
    timeoutMs: 30000, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024,
    runProcess: async (_command, args) => {
      fs.writeFileSync(args[2], 'local value: number =\nreturn value\n');
      return { stdout: 'HERCULES_V1:MODE=decompiled\n', stderr: '', code: 0 };
    },
  }), { code: 'HERCULES_INVALID_OUTPUT' });
  assert.equal(fs.existsSync(invalidOutput), false, 'invalid source is removed and never passed downstream');
});

test('primary adapter rejects a non-Hercules synthetic source without writing an output', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hercules-primary-reject-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'plain.lua');
  const output = path.join(dir, 'out.lua');
  fs.writeFileSync(input, 'return true\n');
  const result = spawnSync(python, [adapter, input, output, '--candidate-or-constants', output + '.partial.txt'], {
    encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024,
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /HERCULES_V1:ERROR=UNSUPPORTED_FORMAT/);
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.existsSync(output + '.partial.txt'), false);
});

test('shared Hercules pipeline renames temporary locals and their bound call sites conservatively', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hercules-renamer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'input.lua');
  const output = path.join(dir, 'synthetic-hercules.lua');
  const source = [
    'local v0=game:GetService("Players")',
    'local t1={}',
    'local function v2(p0)',
    '  t1[p0.UserId]=p0',
    '  return v0:GetPlayers()',
    'end',
    'return v2(game.Players.LocalPlayer)',
  ].join('\n') + '\n';
  fs.writeFileSync(input, '-- synthetic decoder input\n');
  fs.writeFileSync(output, source);
  const renamed = await renameEngineOutput('hercules', input, output, {
    outputPath: output, size: Buffer.byteLength(source),
  }, { tmpDir: dir, timeoutMs: 10000, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024 }, Date.now());
  const rawResult = fs.readFileSync(output, 'utf8');
  assert.equal(rawResult, source, 'the decoder output remains unchanged');
  assert.equal(renamed.renameStage.status, 'applied');
  assert.notEqual(renamed.outputPath, output, 'renamed source is a separate candidate');
  const result = fs.readFileSync(renamed.outputPath, 'utf8');
  assert.match(result, /local Players=game:GetService\("Players"\)/);
  assert.match(result, /local Data=\{\}/);
  assert.match(result, /local function FunctionValue\(Argument\)/);
  assert.match(result, /return FunctionValue\(game\.Players\.LocalPlayer\)/);
  assert.doesNotMatch(result, /\b(?:v0|t1|v2|p0)\b/);
  assert.ok(Number.isInteger(renamed.renameStage.renamedNames));
  assert.ok(Number.isInteger(renamed.renameStage.renamedOccurrences));
  assert.ok(renamed.renameStage.renamedOccurrences >= renamed.renameStage.renamedNames);
});

test('primary source distribution and repository integration retain the Apache license', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const license = fs.readFileSync(path.join(primary, 'LICENSE'), 'utf8');
  const entry = fs.readFileSync(adapter, 'utf8');
  assert.match(readme, /deobfuscator\/primary/);
  assert.match(readme, /scope-aware Renamer/);
  assert.match(license, /Apache License/);
  assert.match(license, /Version 2\.0/);
  assert.match(entry, /PRIMARY = HERE \/ "primary"/);
  assert.doesNotMatch(entry, /from deobfhercules\.(?:candidate_source|constants_output)/);
});
