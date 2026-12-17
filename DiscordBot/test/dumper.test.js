'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dumpEnvironment, parseStats } = require('../src/dumper');
const { runDump } = require('../src/tools');

const TARGET = `
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local lp = Players.LocalPlayer
local cam = workspace.CurrentCamera
local col = Color3.fromRGB(255, 100, 50)
print("Player joined:", lp.Name)
print(string.format("%02d:%02d", 5, 7))
`;

test('dumps the Roblox calls a script makes without any Roblox runtime', async () => {
  const result = await dumpEnvironment(TARGET, { timeoutMs: 30000 });
  assert.match(result.source, /game:GetService\("Players"\)/);
  assert.match(result.source, /game:GetService\("RunService"\)/);
  assert.ok(result.stats.lines > 0, 'the logger should report recorded lines');
});

const hasLuauWeb = (() => {
  try { require.resolve('luau-web'); return true; }
  catch { return false; }
})();

test('the isolated Luau backend streams its actual sandbox, execution, and capture phases', { skip: !hasLuauWeb }, async () => {
  const stages = [];
  const result = await dumpEnvironment('print("hello")', {
    runtime: 'luau', timeoutMs: 30000, onStage: stage => stages.push(stage),
  });
  assert.match(result.source, /print\("hello"\)/);
  assert.deepEqual(stages, [
    'Starting sandbox', 'Hooking environment', 'Executing script', 'Capturing dumped output',
  ]);
});

test('a script that only runs inside Roblox is reported, not silently faked', async () => {
  await assert.rejects(
    dumpEnvironment('if not game then error("not roblox") end', { timeoutMs: 30000 }).then((r) => {
      if (!r.source.trim()) throw Object.assign(new Error('empty'), { code: 'DUMPER_EMPTY' });
      return r;
    }),
    (error) => error.code === 'DUMPER_EMPTY' || /not roblox/.test(String(error.message)),
  );
});

test('a syntax error in the target is surfaced as SYNTAX_INVALID', async () => {
  await assert.rejects(
    dumpEnvironment('local x = = 1', { timeoutMs: 30000 }),
    (error) => ['SYNTAX_INVALID', 'DUMPER_EMPTY'].includes(error.code),
  );
});

test('a payload cannot break out of the embedded Lua literal', async () => {
  const tricky = 'local s = [==[ evil ]==] print("still here")';
  const result = await dumpEnvironment(tricky, { timeoutMs: 30000 }).catch((error) => error);
  // Either it dumps, or it reports an empty/unparseable script — it must never
  // throw an internal harness error such as an unexpected `)`.
  assert.ok(result.code === undefined || ['DUMPER_EMPTY', 'SYNTAX_INVALID'].includes(result.code));
});

test('runDump writes the dumped source to the output path', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-dump-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.luau');
  fs.writeFileSync(inputPath, TARGET);

  const stages = [];
  const result = await runDump(inputPath, outputPath, { timeoutMs: 30000, onProgress: stage => stages.push(stage) });
  const written = fs.readFileSync(outputPath, 'utf8');
  assert.match(written, /GetService/);
  assert.equal(result.provider, 'local');
  assert.ok(result.size > 0);
  assert.deepEqual(stages, [
    'dump-starting-sandbox', 'dump-hooking-environment', 'dump-executing-script',
    'dump-capturing-output', 'dump-verifying-output', 'dump-cleaning-output',
  ]);
});

test('runDump reports DUMPER_EMPTY instead of attaching an empty file', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deobfs-dump-empty-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = path.join(tempRoot, 'input.lua');
  const outputPath = path.join(tempRoot, 'output.luau');
  fs.writeFileSync(inputPath, '\n\n-- nothing at the top level\n');

  await assert.rejects(runDump(inputPath, outputPath, { timeoutMs: 30000 }), (error) => error.code === 'DUMPER_EMPTY');
  assert.equal(fs.existsSync(outputPath), false);
});

test('parseStats reads the logger summary line', () => {
  assert.deepEqual(parseStats(['noise', 'done: lines=151 remotes=2 strings=7']), { lines: 151, remotes: 2, strings: 7 });
  assert.deepEqual(parseStats([]), { lines: 0, remotes: 0, strings: 0 });
});

test('compat shim exposes the Roblox surface a stock Lua VM lacks', async () => {
  const { LuaFactory } = require('wasmoon');
  const fsMod = require('node:fs');
  const pathMod = require('node:path');
  const engine = await new LuaFactory().createEngine();
  engine.global.set('print', () => {});
  await engine.doString('arg = nil');
  await engine.doString(fsMod.readFileSync(pathMod.join(__dirname, '..', '..', 'Env', 'compat.lua'), 'utf8'));

  assert.equal(await engine.doString('return _VERSION'), 'Luau');
  assert.equal(await engine.doString('return type(loadstring)'), 'function');
  assert.equal(await engine.doString('return loadstring("return 6*7")()'), 42);
  assert.equal(await engine.doString('return type(typeof)'), 'function');
  assert.equal(await engine.doString('return typeof(1)'), 'number');
  assert.equal(await engine.doString('return type(bit32)'), 'table');
  assert.equal(await engine.doString('return bit32.band(0xF0, 0x3C)'), 0x30);
  assert.equal(await engine.doString('return type(task)'), 'table');
  assert.equal(await engine.doString('return type(unpack)'), 'function');
});

test('a Clyde Maximum-style integrity probe survives the compat shim', async () => {
  // Mirrors the guard at the end of real Maximum builds:
  //   _l1l0cu(getfenv()["loadstring"] or getfenv()["load"])  -- must resolve
  const probe = `
    local fn = getfenv()["loadstring"] or getfenv()["load"]
    if type(fn) ~= "function" then error("no loader in env") end
    local f = fn("return 947")
    if not f or f() ~= 947 then error("integrity check failed") end
    local b = getfenv()["bit32"]
    if type(b) ~= "table" then error("no bit32") end
    print("Player joined:", "Player")
  `;
  const result = await dumpEnvironment(probe, { timeoutMs: 30000 });
  assert.match(result.source, /Player joined/);
});

test('resolves the dumper under the container layout, not just a source checkout', () => {
  const { resolveFirstExisting } = require('../src/dumper');
  const fsMod = require('node:fs');
  const osMod = require('node:os');
  const pathMod = require('node:path');

  // The Docker image puts the tool at /app/tools/Env while the code lives in
  // /app/src, so the source-checkout path ../../Env does not exist there.
  const fakeTools = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'deobfs-layout-'));
  try {
    const envDir = pathMod.join(fakeTools, 'Env');
    fsMod.mkdirSync(envDir, { recursive: true });
    fsMod.writeFileSync(pathMod.join(envDir, 'Kolenv.lua'), '-- placeholder');
    // A non-existent candidate first must not win.
    const chosen = resolveFirstExisting([
      pathMod.join(fakeTools, 'does-not-exist', 'Kolenv.lua'),
      pathMod.join(envDir, 'Kolenv.lua'),
    ]);
    assert.equal(chosen, pathMod.join(envDir, 'Kolenv.lua'));
  } finally {
    fsMod.rmSync(fakeTools, { recursive: true, force: true });
  }
});

test('mistyped deployment paths are reported instead of silently empty', async (t) => {
  const fsMod = require('node:fs');
  const osMod = require('node:os');
  const pathMod = require('node:path');
  const tempRoot = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'deobfs-dump-missing-'));
  t.after(() => fsMod.rmSync(tempRoot, { recursive: true, force: true }));
  const inputPath = pathMod.join(tempRoot, 'input.lua');
  fsMod.writeFileSync(inputPath, 'print("hi")');
  await assert.rejects(
    dumpEnvironment('print("hi")', { dumperScript: pathMod.join(tempRoot, 'absent.lua'), timeoutMs: 20000 }),
    (error) => error.code === 'DUMPER_UNAVAILABLE' && /absent\.lua/.test(error.message),
  );
});

test('recovers the source a script builds at runtime instead of giving up', async () => {
  // Mirrors what Clyde Maximum does at top level: decode a chunk into a string
  // and hand it to load(). The logger sees no Roblox calls, but the decoded
  // source is still the most useful thing we can return.
  // The payload must be silent at top level (like Maximum's inner VM), or the
  // logger would legitimately capture its effects instead.
  const decoded = `local t = {}\n${'t.x = 1\n'.repeat(80)}return t\n`;
  const esc = JSON.stringify(decoded);
  const script = `
    local parts = ${esc}
    local chunk = load(parts, "@inner")
    if chunk then chunk() end
  `;
  const result = await dumpEnvironment(script, { timeoutMs: 30000 });
  assert.equal(result.recoveredFrom, 'runtime-load');
  assert.match(result.source, /t\.x = 1/);
  assert.ok(result.source.length > 512);
});

test('driver scripts with real Roblox effects still use the logger, not the capture', async () => {
  const result = await dumpEnvironment(TARGET, { timeoutMs: 30000 });
  assert.equal(result.recoveredFrom, 'logger');
  assert.match(result.source, /GetService/);
});

test('tiny integrity probes are not mistaken for recovered payloads', async () => {
  const result = await dumpEnvironment(
    'local f = load("return 947") if f then f() end\nprint("touched")',
    { timeoutMs: 30000 },
  );
  // "return 947" is under the size floor, so the logger output wins.
  assert.equal(result.recoveredFrom, 'logger');
  assert.match(result.source, /touched/);
});
