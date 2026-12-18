'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const luaparse = require('luaparse');
const { runProcess } = require('./process-runner');
const { spawn } = require('node:child_process');
const { simplifyLua } = require('./lua-simplifier');
const { improveLuaReadability } = require('./lua-readable');
const { formatSource, validateSource, validateLuau } = require('./lua-formatter');
const { renameRegistersSemantically } = require('./semantic-renamer');
const { renameWithGemini } = require('./gemini-renamer');
const { dumpEnvironment } = require('./dumper');
const { annotateStringCandidates } = require('./f77-hints');
const { structureForwardGotos } = require('./f77-control-flow');
const { shareRepeatedLiteral } = require('./f77-shared-strings');
const { foldPureStringCalls } = require('./f77-pure-strings');
const { repairLabelScopeJumps } = require('./f77-return-jumps');
const { repairSiblingElseLabels } = require('./f77-sibling-label');
const { simplifySingleIterationLoops } = require('./f77-single-iteration');
const { simplifyRegisterReads } = require('./f77-register-reads');
const { refineF77Temporaries } = require('./f77-temporary-flow');
const { renameSourceFile, MAX_SOURCE_BYTES: MAX_RENAME_SOURCE_BYTES } = require('./rename-stage');
const { inlineRegisterArguments } = require('./f77-inline-arguments');
const { simplifyDeadReturns } = require('./f77-dead-returns');
const { needsF77Cleanup, tryF77Cleanup } = require('./f77-external-cleaner');
const { cleanLuaSource } = require('./arena-cleaner');

const REPO_ROOT = path.resolve(__dirname, '../..');
const TOOLS_ROOT = path.resolve(process.env.TOOLS_ROOT || REPO_ROOT);

function paths() {
  const builtUnluac = path.join(TOOLS_ROOT, 'MoonSec', 'deps', 'unluac', 'build', 'unluac.jar');
  return {
    repoRoot: REPO_ROOT,
    toolsRoot: TOOLS_ROOT,
    moonsecExecutable: process.env.MOONSEC_EXECUTABLE || path.join(TOOLS_ROOT, 'moonsec', 'MoonsecDeobfuscator'),
    moonsecProject: path.join(TOOLS_ROOT, 'MoonSec', 'MoonsecDeobfuscator.csproj'),
    f77Executable: process.env.F77_EXECUTABLE || path.join(TOOLS_ROOT, '77Fuscator', 'deobfuscator'),
    f77Project: path.join(TOOLS_ROOT, '77Fuscator', 'deobfuscator.csproj'),
    unluacJar: process.env.UNLUAC_JAR || (fs.existsSync(builtUnluac) ? builtUnluac : path.join(__dirname, '..', 'vendor', 'unluac-2025-10-20.jar')),
    luaDecompilerExecutable: process.env.LUA_DECOMPILER_EXECUTABLE || '/usr/local/bin/lua-decompiler',
    darkluaExecutable: process.env.DARKLUA_EXECUTABLE || '/usr/local/bin/darklua',
    rbxLolDir: process.env.RBX_LOL_DIR || path.join(TOOLS_ROOT, 'rbx.lol'),
    renamerScript: path.join(TOOLS_ROOT, 'Renamer', 'Renamer.py'),
    moonsecV2Adapter: path.join(TOOLS_ROOT, 'MoonSec', 'V2', 'discord_adapter.py'),
    clydeCli: process.env.CLYDE_CLI || path.join(TOOLS_ROOT, 'Clyde', 'cli.js'),
    luaObfuscatorDir: path.join(TOOLS_ROOT, 'LuaObfuscator-Deobfuscator'),
    weAreDevsDir: process.env.WEAREDEVS_DIR || path.join(TOOLS_ROOT, 'WeAreDevs-Deobfuscator'),
    ironveilCli: path.join(TOOLS_ROOT, 'IronVeil', 'deobfuscator', 'index.js'),
    herculesAdapter: path.join(TOOLS_ROOT, 'Hercules', 'deobfuscator', 'bot_adapter.py'),
    luastAdapter: process.env.LUAST_ADAPTER || path.join(TOOLS_ROOT, 'Luast', 'deobfuscator', 'bot_adapter.py'),
  };
}

function remainingTime(options, startedAt) {
  return Math.max(1, (options.timeoutMs || 90000) - (Date.now() - startedAt));
}

function warnOptionalTool(options, hook, message, error) {
  const detail = String(error?.message || error || 'unknown error').replace(/[\r\n]+/g, ' ').slice(0, 200);
  const warning = `[MoonSec] ${message} ${detail}`;
  if (typeof options[hook] === 'function') options[hook](warning);
  else console.warn(warning);
}

function reportToolProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress cannot fail the engine run */ }
}

const DUMP_PROGRESS_STAGES = Object.freeze({
  'Starting sandbox': 'dump-starting-sandbox',
  'Hooking environment': 'dump-hooking-environment',
  'Executing script': 'dump-executing-script',
  'Capturing dumped output': 'dump-capturing-output',
  'Cleaning dumped output': 'dump-cleaning-output',
  'Verifying reconstructed source': 'dump-verifying-output',
});

function reportDumpStage(options, stage) {
  try { options.onStage?.(stage); } catch { /* observers cannot affect a dump */ }
  const progressStage = DUMP_PROGRESS_STAGES[stage];
  if (progressStage) reportToolProgress(options, progressStage);
}

async function tryJteDecompiler(bytecodePath, options, locations, startedAt, maxOutputBytes) {
  const executable = options.luaDecompilerExecutable ?? locations.luaDecompilerExecutable ?? process.env.LUA_DECOMPILER_EXECUTABLE ?? '/usr/local/bin/lua-decompiler';
  if (!executable || !fs.existsSync(executable)) return null;
  const tmpDir = options.tmpDir || path.dirname(bytecodePath);
  let workDir;
  try {
    workDir = await fs.promises.mkdtemp(path.join(tmpDir, 'moonsec-jte-'));
    const outputPath = path.join(workDir, 'decompiled.lua');
    const invocation = {
      command: executable,
      args: [bytecodePath, outputPath, '--decompile', '--deobfuscate'],
      cwd: tmpDir,
    };
    const result = await (options.runProcess || runProcess)(invocation.command, invocation.args, processOptions(tmpDir, invocation, {
      ...options,
      timeoutMs: remainingTime(options, startedAt),
      maxOutputBytes,
    }));
    const stat = await fs.promises.stat(outputPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > maxOutputBytes) throw new Error('jte output is empty or exceeds the output limit.');
    const source = await fs.promises.readFile(outputPath, 'utf8');
    await validateSource(source, options);
    // A comment-only chunk is syntactically valid, but cannot stand in for a
    // decompiled program. Try unluac before rejecting the result outright.
    assertMoonsecSourceQuality(source);
    return { source, result };
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
    warnOptionalTool(options, 'onJteWarning', 'jte decompiler failed; falling back to unluac.', error);
    return null;
  } finally {
    if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function tryDarkLua(source, options, locations, tmpDir, startedAt, maxOutputBytes) {
  const executable = options.darkluaExecutable ?? locations.darkluaExecutable ?? process.env.DARKLUA_EXECUTABLE ?? '/usr/local/bin/darklua';
  if (!executable || !fs.existsSync(executable)) return source;
  const configPath = options.darkluaConfig || path.join(__dirname, '..', 'config', 'moonsec-darklua.json');
  if (!fs.existsSync(configPath)) return source;
  let workDir;
  try {
    workDir = await fs.promises.mkdtemp(path.join(tmpDir, 'moonsec-darklua-'));
    const inputPath = path.join(workDir, 'input.lua');
    const outputPath = path.join(workDir, 'output.lua');
    await fs.promises.writeFile(inputPath, source, { encoding: 'utf8', mode: 0o600 });
    const invocation = {
      command: executable,
      args: ['process', inputPath, outputPath, '--config', configPath],
      cwd: tmpDir,
    };
    await (options.runProcess || runProcess)(invocation.command, invocation.args, processOptions(tmpDir, invocation, {
      ...options,
      timeoutMs: remainingTime(options, startedAt),
      maxOutputBytes,
    }));
    const stat = await fs.promises.stat(outputPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > maxOutputBytes) throw new Error('darklua output is empty or exceeds the output limit.');
    const cleanedSource = await fs.promises.readFile(outputPath, 'utf8');
    await validateSource(cleanedSource, options);
    return cleanedSource;
  } catch (error) {
    warnOptionalTool(options, 'onDarkLuaWarning', 'darklua cleanup failed; keeping the previous Lua source.', error);
    return source;
  } finally {
    if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function buildInvocation(toolKey, inputPath, outputPath, locations = paths()) {
  switch (toolKey) {
    case 'rename':
      return {
        command: process.env.PYTHON_BIN || 'python3',
        args: [locations.renamerScript, '.rename', inputPath, '-o', outputPath],
        cwd: path.dirname(locations.renamerScript),
      };
    case 'f77':
      if (locations.f77Executable && fs.existsSync(locations.f77Executable)) {
        return { command: locations.f77Executable, args: [inputPath, '-o', outputPath, '--strict'], cwd: locations.toolsRoot };
      }
      if (!locations.f77Project || !fs.existsSync(locations.f77Project)) throw new Error('77Fuscator engine is not installed.');
      return { command: process.env.DOTNET_BIN || 'dotnet', args: ['run', '--project', locations.f77Project,
        '-c', 'Release', '--no-launch-profile', '--', inputPath, '-o', outputPath, '--strict'], cwd: locations.repoRoot };
    case 'ironveil':
      if (!locations.ironveilCli || !fs.existsSync(locations.ironveilCli)) {
        throw Object.assign(new Error('IronVeil deobfuscator is not installed.'), { code: 'IRONVEIL_UNAVAILABLE' });
      }
      return { command: process.execPath, args: [locations.ironveilCli, inputPath, outputPath], cwd: path.dirname(locations.ironveilCli) };
    case 'hercules':
      if (!locations.herculesAdapter || !fs.existsSync(locations.herculesAdapter)) {
        throw Object.assign(new Error('Hercules deobfuscator is not installed.'), { code: 'HERCULES_UNAVAILABLE' });
      }
      return { command: process.env.HERCULES_PYTHON || process.env.PYTHON_BIN || 'python3',
        args: [locations.herculesAdapter, inputPath, outputPath, '--candidate-or-constants', `${outputPath}.partial.txt`], cwd: path.dirname(locations.herculesAdapter) };
    case 'luast':
      if (!locations.luastAdapter || !fs.existsSync(locations.luastAdapter)) {
        throw Object.assign(new Error('Luast deobfuscator is not installed.'), { code: 'LUAST_UNAVAILABLE' });
      }
      return { command: process.env.LUAST_PYTHON || process.env.PYTHON_BIN || 'python3',
        args: [locations.luastAdapter, inputPath, outputPath], cwd: path.dirname(locations.luastAdapter) };
    case 'moonsec':
      if (fs.existsSync(locations.moonsecExecutable)) {
        return { command: locations.moonsecExecutable, args: ['-dev', '-i', inputPath, '-o', outputPath], cwd: locations.toolsRoot };
      }
      if (!fs.existsSync(locations.moonsecProject)) throw new Error('MoonSec CLI is missing. Build it with .NET 9 or use the Docker image.');
      return {
        command: process.env.DOTNET_BIN || 'dotnet',
        args: ['run', '--project', locations.moonsecProject, '-c', 'Release', '--no-launch-profile', '--', '-dev', '-i', inputPath, '-o', outputPath],
        cwd: locations.repoRoot,
      };
    case 'moonsecv2':
      return {
        command: process.env.PYTHON_BIN || 'python3',
        args: [locations.moonsecV2Adapter, inputPath, outputPath],
        cwd: path.dirname(locations.moonsecV2Adapter),
      };
    case 'clyde':
      // Preserve VM arithmetic helpers; source-operator replacement is opt-in
      // in the standalone CLI and can differ for protected metatables.
      return {
        command: process.execPath,
        args: [locations.clydeCli, inputPath, '-o', outputPath, '--vm-exact'],
        cwd: path.dirname(locations.clydeCli),
      };
    case 'rbxlol':
      return {
        command: process.env.PYTHON_BIN || 'python3',
        args: [path.join(locations.rbxLolDir, 'deobfuscate.py'), inputPath, '-o', outputPath, '--no-rename', '--report-review'],
        cwd: locations.rbxLolDir,
      };
    case 'luaobfuscator':
      return {
        command: process.execPath,
        args: [path.join(locations.luaObfuscatorDir, 'bot-adapter.js'), inputPath, outputPath],
        cwd: locations.luaObfuscatorDir,
      };
    case 'wearedevs':
      return {
        command: process.execPath,
        args: [path.join(locations.weAreDevsDir, 'bot-adapter.js'), inputPath, outputPath],
        cwd: locations.weAreDevsDir,
      };
    default:
      throw new Error('Unknown deobfuscation engine.');
  }
}

function childEnvironment(tmpDir, invocation) {
  const environment = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: tmpDir,
    TMPDIR: tmpDir,
    LANG: 'C.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1',
  };
  // In a source checkout dependencies live in DiscordBot/node_modules while
  // sibling engines are executed from their own directories. Docker's normal
  // /app/node_modules lookup remains untouched because this path is absent.
  const localBotNodeModules = path.join(REPO_ROOT, 'DiscordBot', 'node_modules');
  if (fs.existsSync(localBotNodeModules)) {
    environment.NODE_PATH = [localBotNodeModules, process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
  }
  if (process.env.DOTNET_ROOT) environment.DOTNET_ROOT = process.env.DOTNET_ROOT;
  return environment;
}

function processOptions(tmpDir, invocation, options) {
  const env = childEnvironment(tmpDir, invocation);
  if (options.progressProtocol === true && typeof options.onProgress === 'function') env.WEAREDEVS_PROGRESS = '1';
  return {
    cwd: invocation.cwd,
    env,
    timeoutMs: options.timeoutMs || 90000,
    maxOutputBytes: options.maxOutputBytes || 1024 * 1024,
    ...(options.progressProtocol === true && typeof options.onProgress === 'function'
      ? { progressProtocol: true, onProgress: options.onProgress }
      : {}),
  };
}

const GEMINI_RENAME_ENGINES = new Set();
// Gemini rename disabled: it added up to 30s per job with no quality gain.
// Set to true to restore the previous behavior.
const GEMINI_RENAME_ENABLED = false;

async function runRepositoryRenamerOnText(source, options = {}, tempRoot = os.tmpdir()) {
  let workDir;
  try {
    if (Buffer.byteLength(source, 'utf8') > Math.min(options.maxInputBytes || MAX_RENAME_SOURCE_BYTES, MAX_RENAME_SOURCE_BYTES)) {
      return { source, renameStage: null };
    }
    workDir = await fs.promises.mkdtemp(path.join(tempRoot, 'rename-cli-'));
    const inputPath = path.join(workDir, 'input.lua');
    await fs.promises.writeFile(inputPath, source, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    const renameStage = await renameSourceFile(inputPath, {
      toolsRoot: TOOLS_ROOT,
      maxInputBytes: options.maxInputBytes,
      maxOutputBytes: options.maxOutputBytes,
      timeoutMs: Math.min(options.renameTimeoutMs || 8000, options.timeoutMs || 90000),
      runProcess: options.runRenameProcess,
    });
    if (renameStage.status !== 'applied') return { source, renameStage: null };
    return { source: await fs.promises.readFile(inputPath, 'utf8'), renameStage };
  } catch {
    return { source, renameStage: null };
  } finally {
    if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function applyGeminiRename(inputPath, outputPath, options = {}, engineKey = 'rename') {
  let source = await fs.promises.readFile(inputPath, 'utf8');
  if (engineKey === 'rename') reportToolProgress(options, 'rename-reading');
  let provider = 'local';
  let used = false;
  if (GEMINI_RENAME_ENABLED) {
    const result = await renameWithGemini(source, {
      ...options,
      timeoutMs: options.timeoutMs || 30000,
      onWarning: options.onGeminiWarning,
    });
    source = String(result.source || '');
    provider = result.provider;
    used = result.used;
  }
  let renameStage = null;
  if (engineKey === 'rename') {
    const renamed = await runRepositoryRenamerOnText(source, options, options.tmpDir || path.dirname(outputPath));
    source = renamed.source;
    renameStage = renamed.renameStage;
  }
  const finalized = await finalizeLuauSource(source, options, engineKey);
  await fs.promises.writeFile(outputPath, finalized.source, { encoding: 'utf8', mode: 0o600 });
  return { ...finalized, provider, used, engineKey, ...(renameStage ? { renameStage } : {}) };
}

async function finalizeLuauSource(source, options = {}, engineKey = 'deobfuscator') {
  const maxOutputBytes = options.maxOutputBytes || 8 * 1024 * 1024;
  if (typeof source !== 'string' || !source.trim()) {
    throw Object.assign(new Error('The deobfuscator did not produce Lua/Luau source.'), { code: 'INVALID_SOURCE' });
  }
  if (engineKey === 'rename') reportToolProgress(options, 'rename-transforming');
  const renamed = renameRegistersSemantically(source, { includeDecompilerNames: engineKey === 'rbxlol', luauDecompilerNames: engineKey === 'rename' });
  if (engineKey === 'rename') reportToolProgress(options, 'rename-formatting');
  let formatted;
  try {
    formatted = await formatSource(renamed, options);
  } catch (error) {
    const detail = String(error?.stderr || error?.message || '');
    if (error?.code === 'ENGINE_EXIT' && /error parsing|failed to format from stdin/i.test(detail)) {
      throw Object.assign(new Error('Decompiler output is not valid Luau; no output file was written.'), {
        code: 'OUTPUT_SYNTAX_INVALID',
        cause: error,
      });
    }
    throw error;
  }
  const size = Buffer.byteLength(formatted.source, 'utf8');
  if (size > maxOutputBytes) throw Object.assign(new Error('The output exceeds the size limit.'), { code: 'OUTPUT_LIMIT' });
  return { source: formatted.source, validator: formatted.validator, syntax: formatted.syntax, size, engineKey };
}

function assertMoonsecSourceQuality(source) {
  // MoonSec's bytecode decompilers should produce Lua 5.1. Luau-only output is
  // still allowed because the final Luau parser is authoritative for syntax.
  let ast;
  try { ast = luaparse.parse(source, { luaVersion: '5.1' }); }
  catch { return; }
  if (ast.body.length === 0) {
    throw Object.assign(new Error('MoonSec decompiler output contains no Lua statements; no output file was written. Check that the bytecode and decompiler versions are compatible.'), {
      code: 'MOONSEC_QUALITY_REJECTED',
    });
  }
}

function assertRbxlolSourceQuality(source) {
  // rbx.lol output should contain executable source, not only the printer banner.
  // Luau syntax is checked by validateLuau; skip this Lua 5.1-only content test
  // when the source uses Luau syntax that luaparse cannot represent.
  let ast;
  try { ast = luaparse.parse(source, { luaVersion: '5.1' }); }
  catch { return; }
  if (ast.body.length === 0) {
    throw Object.assign(new Error('rbx.lol returned no executable Lua statements; the empty-looking output was rejected.'), {
      code: 'RBXLOL_QUALITY_REJECTED',
    });
  }
}

function assertLuaObfuscatorSourceQuality(source) {
  // A VM lift can return only its output header when reconstruction is incomplete.
  // Reject that misleading output when it parses as an empty Lua 5.1 program.
  let ast;
  try { ast = luaparse.parse(source, { luaVersion: '5.1' }); }
  catch { return; }
  if (ast.body.length === 0) {
    throw Object.assign(new Error('LuaObfuscator returned no Lua statements; the selected family may be unsupported.'), {
      code: 'LUAOBF_QUALITY_REJECTED',
    });
  }
}

async function applyLuaObfuscatorPostprocess(outputPath, options = {}) {
  try {
    const source = await fs.promises.readFile(outputPath, 'utf8');
    const finalized = await finalizeLuauSource(source, options, 'luaobfuscator');
    assertLuaObfuscatorSourceQuality(finalized.source);
    await fs.promises.writeFile(outputPath, finalized.source, { encoding: 'utf8', mode: 0o600 });
    return { ...finalized, provider: 'local', used: false };
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    throw error;
  }
}
async function applyRbxlolPostprocess(outputPath, options = {}) {
  try {
    const source = await fs.promises.readFile(outputPath, 'utf8');
    const simplified = simplifyLua(source).source;
    const readable = improveLuaReadability(simplified);
    const finalized = await finalizeLuauSource(readable, options, 'rbxlol');
    assertRbxlolSourceQuality(finalized.source);
    await fs.promises.writeFile(outputPath, finalized.source, { encoding: 'utf8', mode: 0o600 });
    return { ...finalized, provider: 'local', used: false, renameProvider: 'local', postProcessed: true };
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function applyFormat(inputPath, outputPath, options = {}) {
  const maxOutputBytes = options.maxOutputBytes || 8 * 1024 * 1024;
  const raw = await fs.promises.readFile(inputPath);
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); }
  catch { throw Object.assign(new Error('Formatter input is not valid UTF-8; refusing to alter bytes.'), { code: 'INVALID_SOURCE' }); }
  const formatted = await formatSource(source, options);
  if (Buffer.byteLength(formatted.source, 'utf8') > maxOutputBytes) throw Object.assign(new Error('The output exceeds the size limit.'), { code: 'OUTPUT_LIMIT' });
  await fs.promises.writeFile(outputPath, formatted.source, { encoding: 'utf8', mode: 0o600 });
  return { source: formatted.source, provider: 'local', used: false, validator: formatted.validator,
    syntax: formatted.syntax, size: Buffer.byteLength(formatted.source, 'utf8') };
}

async function applyReconstruction(inputPath, outputPath, options = {}) {
  const source = await fs.promises.readFile(inputPath, 'utf8');
  let reconstructed = source;
  let reconstructionMode = 'format-only-luau';
  try {
    luaparse.parse(source, { luaVersion: '5.1' });
    reconstructed = improveLuaReadability(source);
    reconstructionMode = 'local-lua51-reconstruction';
  } catch {}
  const finalized = await finalizeLuauSource(reconstructed, options, 'reconstruct');
  await fs.promises.writeFile(outputPath, finalized.source, { encoding: 'utf8', mode: 0o600 });
  return { ...finalized, provider: 'local', used: false, reconstructionMode };
}

// 77Fuscator emits Lua 5.1 bytecode, not source. Convert it in a separate
// decompiler process; never execute the input, bytecode, or recovered output.
async function run77(inputPath, outputPath, options, locations) {
  const tmpDir = options.tmpDir || path.dirname(inputPath);
  const bytecodePath = path.join(tmpDir, `f77-${path.basename(outputPath)}.luac`);
  const hintsPath = path.join(tmpDir, `f77-${path.basename(outputPath)}.hints.json`);
  let stage = 'lift', decodedSource = '', liftedStdout = '', sourceIssue;
  const run = options.runProcess || runProcess;
  const maxOutputBytes = options.maxOutputBytes || 8 * 1024 * 1024;
  const startedAt = Date.now();
  // Never treat an input/output path as a disposable sidecar.
  if ([bytecodePath, hintsPath].some(file => path.resolve(file) === path.resolve(inputPath) || path.resolve(file) === path.resolve(outputPath))) {
    throw Object.assign(new Error('Temporary path conflicts with input or output'), { code: 'F77_FAILED', stage });
  }
  try {
    // Do not reuse sidecars left by an earlier failed invocation.
    await fs.promises.rm(bytecodePath, { force: true });
    await fs.promises.rm(hintsPath, { force: true });
    const invocation = buildInvocation('f77', inputPath, bytecodePath, locations);
    invocation.args.push('--string-hints', hintsPath);
    const lifted = await run(invocation.command, invocation.args, processOptions(tmpDir, invocation, options));
    liftedStdout = String(lifted.stdout || '');
    stage = 'bytecode';
    const stat = await fs.promises.stat(bytecodePath);
    if (!stat.isFile() || stat.size < 12 || stat.size > maxOutputBytes) throw new Error('Invalid bytecode size');
    const bytes = await fs.promises.readFile(bytecodePath);
    if (!bytes.subarray(0, 5).equals(Buffer.from([0x1b, 0x4c, 0x75, 0x61, 0x51]))) throw new Error('Invalid Lua 5.1 bytecode header');
    stage = 'decompile';
    if (!locations.unluacJar || !fs.existsSync(locations.unluacJar)) throw new Error('unluac is not installed');
    const decompiler = { command: process.env.JAVA_BIN || 'java', args: ['-jar', locations.unluacJar, bytecodePath], cwd: tmpDir };
    const decoded = await run(decompiler.command, decompiler.args, processOptions(tmpDir, decompiler, {
      ...options, timeoutMs: remainingTime(options, startedAt), maxOutputBytes,
    }));
    stage = 'source';
    let source = String(decoded.stdout || '');
    decodedSource = source;
    if (!source.trim()) throw new Error('Empty Lua source');
    // Recover only proven unluac label-scope patterns before validation.
    // Unknown or only partially repaired input is rejected.
    try { luaparse.parse(source, { luaVersion: '5.2', scope: true }); }
    catch {
      source = repairLabelScopeJumps(source).source;
      source = repairSiblingElseLabels(source).source;
      // Record a specific parser finding only if it survives the safe repair.
      // Never expose the label name or arbitrary parser text from user input.
      try { luaparse.parse(source, { luaVersion: '5.2', scope: true }); }
      catch (parseError) {
        if (/^\[\d+:\d+\] no visible label '.+' for <goto>$/.test(String(parseError.message || ''))
          && Number.isSafeInteger(parseError.line) && parseError.line > 0 && parseError.line <= 1_000_000
          && Number.isSafeInteger(parseError.column) && parseError.column >= 0 && parseError.column <= 1_000_000) {
          sourceIssue = { failure: 'label-scope', line: parseError.line, column: parseError.column };
        }
      }
    }
    // A syntactically proven single-iteration loop can retain its local scope
    // as a do/end block. Unsupported control flow stays byte-for-byte intact.
    try { source = simplifySingleIterationLoops(source).source; } catch { /* fail closed */ }
    assertMoonsecSourceQuality(source);
    let hints = [];
    try {
      const hintStat = await fs.promises.stat(hintsPath);
      if (hintStat.isFile() && hintStat.size <= 128 * 1024) {
        const parsed = JSON.parse(await fs.promises.readFile(hintsPath, 'utf8'));
        if (Array.isArray(parsed)) hints = parsed.slice(0, 128)
          .filter(item => item && typeof item.Value === 'string' && /^[\x20-\x7e]{1,512}$/.test(item.Value))
          .map(item => item.Value);
      }
    } catch { /* hints are optional, including with older engine versions */ }
    // Hints remain explicitly unverified and are placed only beside matching
    // calls; do not append the redundant list at the end of the file.
    const annotated = annotateStringCandidates(source, hints);
    const credited = body => `-- By Arena Deobfuscations\n${body}`;
    const readable = body => {
      if (Buffer.byteLength(body, 'utf8') > 1024 * 1024) return body;
      try {
        const refined = refineF77Temporaries(body).source;
        const renamed = renameRegistersSemantically(refined, { f77: true });
        const reachable = simplifyDeadReturns(renamed).source;
        const combined = simplifyRegisterReads(reachable).source;
        return inlineRegisterArguments(combined).source;
      } catch { return body; }
    };
    // Only a fixed, known diagnostic is exposed; raw engine logs may contain
    // user-controlled data and should not be shown in Discord messages.
    const ambiguousHandler = /^\s*main(?:\/\d+)*: pc \d+: ambiguous push-family handler treated as PushCache \(fresh table\)\s*$/m.test(String(lifted.stdout || ''));
    // unluac sometimes needs Lua 5.2 goto/labels to express Lua 5.1 bytecode
    // control flow. Luau has no goto. Preserve only independently parsed Lua
    // with actual goto nodes, and explicitly mark it as not validated as Luau.
    let lua52;
    try { lua52 = luaparse.parse(source, { luaVersion: '5.2', scope: true }); } catch { /* use Luau path */ }
    // Some unluac builds emit unresolved upvalues as invented globals, which
    // parse successfully but silently lose closure bindings. Refuse those.
    if (lua52?.globals?.some(id => /^_UPVALUE\d+_$/.test(id.name))) {
      stage = 'upvalues';
      throw new Error('Decompiler left unresolved upvalue placeholders');
    }
    const containsGoto = node => node && typeof node === 'object' &&
      (node.type === 'GotoStatement' || node.type === 'LabelStatement' ||
       Object.values(node).some(value => Array.isArray(value) ? value.some(containsGoto) : containsGoto(value)));
    if (lua52?.body.length && containsGoto(lua52)) {
      // Only publish a structured replacement when every goto was handled and
      // the result passes both the formatter and a separate Luau syntax check.
      // A syntax check does not establish equivalence of the lifted program.
      try {
        const structured = structureForwardGotos(source);
        if (structured.complete && structured.changed) {
          const folded = foldPureStringCalls(structured.source);
          const annotatedStructured = annotateStringCandidates(folded.source, hints);
          const shared = shareRepeatedLiteral(annotatedStructured);
          const originalStructured = annotateStringCandidates(structured.source, hints);
          const alternatives = [...new Map([
            [shared, folded.count], [annotatedStructured, folded.count], [originalStructured, 0],
          ].reverse()).entries()].reverse();
          const variants = [];
          for (const [body, count] of alternatives) {
            variants.push([readable(body), count], [body, count]);
          }
          for (const [body, pureStrings] of [...new Map(variants.reverse()).entries()].reverse()) {
            try {
              const candidate = credited(body);
              const formatted = await formatSource(candidate, { ...options, timeoutMs: remainingTime(options, startedAt), maxOutputBytes });
              const validation = await validateLuau(formatted.source, { ...options, timeoutMs: remainingTime(options, startedAt), maxOutputBytes });
              const size = Buffer.byteLength(formatted.source, 'utf8');
              if (size > maxOutputBytes) throw Object.assign(new Error('output exceeds limit'), { code: 'OUTPUT_LIMIT' });
              await fs.promises.writeFile(outputPath, formatted.source, { encoding: 'utf8', mode: 0o600 });
              return { size, validator: validation.validator, syntax: formatted.syntax, structuredGotos: structured.changed, pureStrings,
                cleanupSuggested: needsF77Cleanup(source), provider: 'local', engineKey: 'f77', ambiguousHandler, stdout: lifted.stdout, stderr: '' };
            } catch (error) {
              if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
              // If hoisting exceeded a compiler limit, retry structured source as-is.
            }
          }
        }
      } catch (error) {
        if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
        // Unsupported structure or failed validation: preserve the original.
      }
      // Keep the Lua 5.2 fallback readable too. The evaluator restricts
      // goto-containing chunks to literal calls of local declarations, and
      // sharing never assumes anything about an unknown decoder's result.
      let fallbackFolded = { source, count: 0 };
      try { fallbackFolded = foldPureStringCalls(source, { luaVersion: '5.2' }); } catch { /* fail closed */ }
      const fallbackAnnotated = fallbackFolded.count ? annotateStringCandidates(fallbackFolded.source, hints) : annotated;
      const shared = shareRepeatedLiteral(fallbackAnnotated, { luaVersion: '5.2' });
      let preservedBody = annotated, pureStrings = 0;
      for (const [candidate, count] of [[readable(shared), fallbackFolded.count], [shared, fallbackFolded.count],
        [readable(fallbackAnnotated), fallbackFolded.count], [fallbackAnnotated, fallbackFolded.count],
        [readable(annotated), 0], [annotated, 0]]) {
        try {
          luaparse.parse(candidate, { luaVersion: '5.2', scope: true });
          preservedBody = candidate;
          pureStrings = count;
          break;
        } catch { /* retain the validated fallback */ }
      }
      const preserved = credited(preservedBody);
      const size = Buffer.byteLength(preserved, 'utf8');
      if (size > maxOutputBytes) throw Object.assign(new Error('output exceeds limit'), { code: 'OUTPUT_LIMIT' });
      await fs.promises.writeFile(outputPath, preserved, { encoding: 'utf8', mode: 0o600 });
      return { size, validator: 'luaparse-lua52', syntax: 'lua52', formattingWarning: true, formatted: false, pureStrings,
        cleanupSuggested: true, provider: 'local', engineKey: 'f77', ambiguousHandler, stdout: lifted.stdout, stderr: '' };
    }
    let folded = { source, count: 0 };
    try { folded = foldPureStringCalls(source); } catch { /* fail closed */ }
    const foldedBody = folded.count ? annotateStringCandidates(folded.source, hints) : annotated;
    const variants = [[readable(foldedBody), folded.count], [foldedBody, folded.count],
      [readable(annotated), 0], [annotated, 0]];
    let formatted, pureStrings = 0, lastError;
    for (const [body, count] of [...new Map(variants.reverse()).entries()].reverse()) {
      try {
        formatted = await formatSource(credited(body), { ...options, timeoutMs: remainingTime(options, startedAt), maxOutputBytes });
        pureStrings = count;
        break;
      } catch (error) {
        if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
        lastError = error;
      }
    }
    if (!formatted) throw lastError;
    const size = Buffer.byteLength(formatted.source, 'utf8');
    if (size > maxOutputBytes) throw Object.assign(new Error('output exceeds limit'), { code: 'OUTPUT_LIMIT' });
    await fs.promises.writeFile(outputPath, formatted.source, { encoding: 'utf8', mode: 0o600 });
    return { size, validator: formatted.validator, syntax: formatted.syntax, pureStrings,
      cleanupSuggested: needsF77Cleanup(source), provider: 'local', engineKey: 'f77', ambiguousHandler, stdout: lifted.stdout, stderr: '' };
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
    // A decoded source exists but reconstruction/validation failed: give the
    // separate cleaner a chance to repair it. It cannot recover failed lifting
    // or lost upvalues, and syntax validation is not a behavior guarantee.
    if (options.f77Cleanup !== false && stage === 'source' && decodedSource && Date.now() - startedAt < (options.timeoutMs || 90000)) {
      const cleaned = await tryF77Cleanup(decodedSource, { ...options, tmpDir, timeoutMs: remainingTime(options, startedAt) });
      if (cleaned) {
        try {
          assertMoonsecSourceQuality(cleaned.source);
          await fs.promises.writeFile(outputPath, cleaned.source, { encoding: 'utf8', mode: 0o600 });
          return { size: cleaned.size, validator: cleaned.validator, syntax: 'luau', cleanupApplied: true,
            sourceRecovery: true, provider: 'local', engineKey: 'f77',
            ambiguousHandler: /^\s*main(?:\/\d+)*: pc \d+: ambiguous push-family handler treated as PushCache \(fresh table\)\s*$/m.test(liftedStdout),
            stdout: liftedStdout, stderr: '' };
        } catch { await fs.promises.rm(outputPath, { force: true }).catch(() => {}); }
      }
    }
    // The lift stage includes starting the engine as well as executing it.
    // Keep launch failures distinct from unsupported input; never infer an
    // internal reconstruction cause from an unsuccessful process alone.
    const failure = stage === 'lift' && error?.syscall?.startsWith('spawn ') && error.code === 'ENOENT'
      ? 'engine-unavailable'
      : stage === 'lift' && error?.syscall?.startsWith('spawn ') && error.code === 'EACCES'
        ? 'engine-permission'
        : stage === 'lift' && error?.code === 'ENGINE_EXIT'
          && /^Strict mode: refusing bytecode with unliftable instructions\.\r?$/m.test(String(error.stderr || ''))
          ? 'unliftable'
          : stage === 'lift' && error?.code === 'ENGINE_EXIT'
            && /^error: No \(key, section order, constant mapping\) combination parsed the blob\.\r?$/m.test(String(error.stderr || ''))
            ? 'blob-unparsed'
            : stage === 'source' && sourceIssue?.failure === 'label-scope'
              ? 'label-scope'
              : undefined;
    const location = failure === 'label-scope' ? { line: sourceIssue.line, column: sourceIssue.column } : {};
    throw Object.assign(new Error('77Fuscator reconstruction failed'), { code: 'F77_FAILED', stage, failure, ...location, cause: error });
  } finally {
    await fs.promises.rm(bytecodePath, { force: true }).catch(() => {});
    await fs.promises.rm(hintsPath, { force: true }).catch(() => {});
  }
}

async function runMoonsec(inputPath, outputPath, options, locations) {
  const tmpDir = options.tmpDir || path.dirname(inputPath);
  // A private job directory avoids stale bytecode and collisions between runs.
  const workDir = await fs.promises.mkdtemp(path.join(tmpDir, 'moonsec-lift-'));
  const bytecodePath = path.join(workDir, 'output.luac');
  const run = options.runProcess || runProcess;
  const maxOutputBytes = options.maxOutputBytes || 8 * 1024 * 1024;
  const startedAt = Date.now();

  try {
    const invocation = buildInvocation('moonsec', inputPath, bytecodePath, locations);
    let firstStage;
    reportToolProgress(options, 'moonsec-lifting');
    try {
      firstStage = await run(invocation.command, invocation.args, processOptions(tmpDir, invocation, options));
    } catch (error) {
      if (error.code === 'ENGINE_EXIT') throw Object.assign(new Error('MoonSec V3 bytecode lifting failed.'), {code:'MOONSEC_LIFT_FAILED', cause:error});
      throw error;
    }
    let bytecodeStat;
    try { bytecodeStat = await fs.promises.stat(bytecodePath); } catch {
      throw Object.assign(new Error('MoonSec V3 did not produce bytecode.'), {code:'MOONSEC_LIFT_FAILED'});
    }
    if (!bytecodeStat.isFile() || bytecodeStat.size === 0) throw Object.assign(new Error('MoonSec V3 did not produce bytecode.'), {code:'MOONSEC_LIFT_FAILED'});
    if (bytecodeStat.size > maxOutputBytes) throw Object.assign(new Error('The output exceeds the size limit.'), { code: 'OUTPUT_LIMIT' });
    let secondStage;
    let decompiledSource = '';
    reportToolProgress(options, 'moonsec-decompiling');
    const jteResult = await tryJteDecompiler(bytecodePath, options, locations, startedAt, maxOutputBytes);
    if (jteResult) {
      secondStage = jteResult.result;
      decompiledSource = jteResult.source;
    } else {
      if (!fs.existsSync(locations.unluacJar)) throw new Error('The MoonSec decompiler is not installed.');
      const decompiler = {
        command: process.env.JAVA_BIN || 'java',
        args: ['-jar', locations.unluacJar, bytecodePath],
        cwd: tmpDir,
      };
      try {
        secondStage = await run(decompiler.command, decompiler.args, processOptions(tmpDir, decompiler, {
          ...options,
          timeoutMs: remainingTime(options, startedAt),
        }));
      } catch (error) {
        if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
        throw Object.assign(new Error('Could not decompile this MoonSec bytecode into readable Lua.'), { code: 'MOONSEC_DECOMPILE_FAILED', cause: error });
      }
      decompiledSource = String(secondStage.stdout || '');
    }
    if (!decompiledSource.trim()) {
      const detail = String(secondStage.stderr || '').trim().slice(0, 800);
      throw Object.assign(new Error(detail || 'Could not decompile the MoonSec bytecode into readable Lua.'), { code: 'MOONSEC_DECOMPILE_FAILED' });
    }
    reportToolProgress(options, 'moonsec-simplifying');
    const { source: simplifiedSource } = simplifyLua(decompiledSource);
    const darkLuaSource = await tryDarkLua(simplifiedSource, options, locations, tmpDir, startedAt, maxOutputBytes);
    const localSource = improveLuaReadability(darkLuaSource);
    const finalized = await finalizeLuauSource(localSource, {
      ...options,
      timeoutMs: remainingTime(options, startedAt),
      maxOutputBytes,
    }, 'moonsec');
    assertMoonsecSourceQuality(finalized.source);
    await fs.promises.writeFile(outputPath, finalized.source, { encoding: 'utf8', mode: 0o600 });
    return { ...firstStage, stdout: finalized.source, stderr: [firstStage.stderr, secondStage.stderr].filter(Boolean).join('\n'), size: finalized.size, validator: finalized.validator, syntax: finalized.syntax, renameProvider: 'local', renamed: false };
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Environment dumper. Runs the input inside an isolated Lua VM and writes the
 * behaviour-derived Luau that the logger generated. This is deliberately NOT
 * passed through the Luau/Gemini post-pass: the output is a record of observed
 * calls, so "improving" it would mean inventing code the script never ran.
 */
async function runDump(inputPath, outputPath, options = {}) {
  const source = await fs.promises.readFile(inputPath, 'utf8');
  if (source.includes('\u0000')) throw Object.assign(new Error('binary input'), { code: 'INVALID_SOURCE' });
  const started = Date.now();
  const timeoutMs = options.timeoutMs || 45000;
  // `.snv` default: the SnowVeil dumper. It reports wrapper anatomy, decodes the
  // payload slices the wrapper's own alphabet allows, and observes one bounded
  // sandbox run for buffers the static layer cannot reach. The behavioural trace
  // stays available as `.snv --behavior`.
  if (options.snowveilDump === true) {
    const outcome = await require('./snowveil-dumper').dumpSnowveil(source, {
      maxInputBytes: options.maxInputBytes,
      capture: options.snowveilCapture !== false,
      runSandbox: (code) => {
        const remaining = timeoutMs - (Date.now() - started) - 2000;
        if (remaining < 1000) throw Object.assign(new Error('No time left for the sandbox run.'), { code: 'ETIMEDOUT' });
        return require('./dumper').dumpEnvironment(code, {
          runtime: 'luau', timeoutMs: remaining, loopGuard: true,
          // The SnowVeil observation is one run in the same simulated client, so a
          // requested name applies to it; with no request the automatic choice applies,
          // which only impersonates when the decoder asks about its client.
          executor: options.executor === undefined ? 'auto' : options.executor,
          executorVersion: options.executorVersion,
          onStage: stage => reportDumpStage(options, stage),
        })
          .then(result => result.source);
      },
    });
    reportDumpStage(options, 'Cleaning dumped output');
    require('./sensitive-output').rejectSensitiveOutput(outcome.source);
    // A token that fell out of the wrapper's decoded payload is a credential
    // too: it is removed from the report and from the decoded stream below.
    outcome.source = require('./credential-scrub').scrubCredentials(outcome.source);
    reportDumpStage(options, 'Verifying reconstructed source');
    await fs.promises.writeFile(outputPath, outcome.source, { encoding: 'utf8', mode: 0o600 });
    // The decoder's own text is attached separately when it is large enough to be
    // useful: the report only carries a short excerpt.
    let snowveilDecodedPath;
    if (outcome.decodedStream && outcome.decodedStream.length >= 1024) {
      const decodedPath = `${outputPath}.decoded.txt`;
      const banner = [
        '-- SnowVeil decoded text observed in the sandbox (Arena Env).',
        `-- ${outcome.decodedStream.length} byte(s) carried out; this is a prefix of a larger stream, not recovered source.`,
        '-- Do not execute it.',
        '',
      ].join('\n');
      await fs.promises.writeFile(decodedPath, banner + require('./credential-scrub').scrubCredentials(outcome.decodedStream), { encoding: 'utf8', mode: 0o600 });
      snowveilDecodedPath = decodedPath;
    }
    return {
      stdout: outcome.source, stderr: '', size: Buffer.byteLength(outcome.source),
      stats: { lines: outcome.source.split('\n').length, diagnostics: { status: outcome.stats.decodedBytes || outcome.stats.captureChunks ? 'completed' : 'partial' }, snowveil: outcome.stats },
      provider: 'local', snowveilDump: outcome.stats, snowveilWarnings: outcome.warnings,
      ...(snowveilDecodedPath ? { snowveilDecodedPath, snowveilDecodedBytes: outcome.decodedStream.length } : {}),
    };
  }
  const existingTrace = options.snowveilClean === true && source.startsWith(require('./snowveil-trace-cleaner').HEADER);
  let result;
  try {
    result = existingTrace
    ? {source, log: [], stats: {lines: source.split('\n').length, diagnostics: {status:'unknown'}}, recoveredFrom:'luau-logger', layers:null}
    : await dumpEnvironment(source, {
    timeoutMs,
    dumperScript: options.dumperScript,
    runtime: options.runtime,
    exploreCallbacks: options.exploreCallbacks === true,
    exploreEvents: options.exploreEvents === true,
    trace: options.trace === true,
    profile: options.profile,
    scheduler: options.scheduler,
    compat: options.compat === true,
    loopGuard: options.loopGuard !== false,
    executor: options.executor,
    executorVersion: options.executorVersion,
    simulationIdentity: options.simulationIdentity,
    // The pipeline's own phases are reported from inside the dumper, so the card shows
    // the step that is running rather than the step the caller guessed.
    onStage: stage => reportDumpStage(options, stage),
  });
  } catch (error) {
    if (error.code !== 'ETIMEDOUT' || options.staticTamperFallback !== true || options.trace || options.snowveilClean || options.exploreEvents || options.exploreCallbacks) throw error;
    const candidate = await require('./tamper-vm-candidate').tryTamperVmCandidate(source);
    if (!candidate) throw error;
    result = {source:candidate, log:[], stats:{lines:1, diagnostics:{status:'timeout'}}, recoveredFrom:'static-vm-candidate', layers:null};
  }
  // Reject rather than redact so an exact configured credential is never
  // returned in either raw traces or cleaner input. This is a tripwire only;
  // transformed secrets and host access still require real isolation.
  require('./sensitive-output').rejectSensitiveOutput(result.source);
  let snowveilCleaner;
  if (options.snowveilClean === true) {
    try {
      reportDumpStage(options, 'Cleaning dumped output');
      const remaining = timeoutMs - (Date.now() - started);
      if (remaining <= 0) throw new Error('No time left for cleaning');
      result.source = await require('./snowveil-trace-cleaner').cleanSnowveilTrace(result.source, {
        timeoutMs: remaining, maxOutputBytes: options.maxOutputBytes,
      });
      snowveilCleaner = 'completed';
    } catch (cause) { throw Object.assign(new Error('Unable to produce a comment-free SnowVeil trace.'), {code:'SNV_CLEAN_FAILED', cause}); }
  }
  reportDumpStage(options, 'Verifying reconstructed source');
  require('./sensitive-output').rejectSensitiveOutput(result.source);
  // Deferred: a chunk whose only content is an anti-tamper guard produces no
  // runtime trace, yet the guard itself is observable. The emptiness rule is
  // applied after extraction so that such a file yields a report instead of an
  // error.
  const traceEmpty = !result.source.trim();
  // Anti-tamper is dead code until something calls it, so the guard is extracted
  // statically and then invoked in the same simulated environment. Without this
  // the trace of a protected sample stops before the guard ever fires and the
  // dump cannot answer "what does this guard check?".
  let antiTamper = null;
  if (options.antiTamper !== false) {
    try {
      const extract = require('./dumper-antitamper').extractAntiTamper(source);
      if (extract) {
        const remaining = timeoutMs - (Date.now() - started);
        antiTamper = { ...extract };
        delete antiTamper.probe;
        if (remaining > 2000) {
          try {
            // The guard is Luau-shaped: it builds its whitelist from `buffer`,
            // `vector` and `bit32`, so it is observed on the Luau runtime even
            // when the caller asked for a legacy trace. The probe is an
            // isolated observation, not the target's runtime.
            const probe = await dumpEnvironment(extract.probe, {
              timeoutMs: Math.min(remaining, 20000), runtime: 'luau', loopGuard: true,
            });
            // Keep only lines the probe itself printed: the guard's behaviour.
            const observed = String(probe.source || '')
              .split(/\r?\n/)
              .filter(line => line.includes('ANTITAMPER_'));
            antiTamper.observed = observed.slice(0, 8);
            antiTamper.completed = observed.some(line => line.includes('ANTITAMPER_RESULT'));
          } catch (cause) {
            antiTamper.completed = false;
            antiTamper.observedError = cause.code || 'PROBE_FAILED';
          }
        }
        result.antiTamper = antiTamper;
        // Append the finding so it survives into the delivered file. When the
        // trace was empty the report is the deliverable, prefixed with why.
        const rendered = require('./dumper-antitamper').renderAntiTamper([antiTamper]);
        const head = traceEmpty
          ? '-- The guarded chunk produced no runtime trace; the anti-tamper layer\n-- below is what the sandbox observed when the guard was called.\n'
          : `${result.source.replace(/\s*$/, '')}\n`;
        result.source = `${head}\n${rendered}`;
      }
    } catch { /* extraction is best effort; the raw trace is still valid */ }
  }
  // Names the payload looks up are decoded from its byte arrays. They survive
  // even when the VM aborts early, which is the usual case for a protected
  // sample, so they are worth reporting next to the trace.
  if (options.antiTamper !== false) {
    try {
      const lookups = require('./decoded-lookups').decodeGlobalLookups(source);
      if (lookups) {
        result.globalLookups = lookups;
        const renderedLookups = require('./decoded-lookups').renderLookups(lookups);
        result.source = `${result.source.replace(/\s*$/, '')}\n\n${renderedLookups}`;
      }
    } catch { /* decoding is best effort; the trace is still valid */ }
  }
  if (!result.source.trim()) {
    throw Object.assign(new Error('dumper produced no observable output'), { code: 'DUMPER_EMPTY', stats: result.stats });
  }
  if (Buffer.byteLength(result.source) > (options.maxOutputBytes || 8 * 1024 * 1024)) {
    throw Object.assign(new Error('dumper output too large'), { code: 'OUTPUT_LIMIT' });
  }
  // Every token shape is gone from what is delivered: a printed string, a
  // `loadstring` echo and a decoded byte array all end up in the same trace, and
  // the configured-secret check above has already had its chance to withhold the
  // whole result instead of masking one match in it.
  reportDumpStage(options, 'Cleaning dumped output');
  result.source = require('./credential-scrub').scrubCredentials(result.source);
  await fs.promises.writeFile(outputPath, result.source, { encoding: 'utf8', mode: 0o600 });
  return { stdout: require('./credential-scrub').scrubCredentials(result.log.join('\n')), stderr: '', size: Buffer.byteLength(result.source), stats: result.stats, recoveredFrom: result.recoveredFrom, layers: result.layers, provider: 'local', ...(result.antiTamper ? { antiTamper: { found: true, name: result.antiTamper.name, bytes: result.antiTamper.bytes, hiddenNames: result.antiTamper.hiddenNames, steps: result.antiTamper.steps.length, observed: result.antiTamper.observed?.length || 0, completed: result.antiTamper.completed === true } } : {}), ...(result.globalLookups ? { globalLookups: { key: result.globalLookups.key, count: result.globalLookups.names.length, names: result.globalLookups.names.slice(0, 16) } } : {}), ...(snowveilCleaner ? {snowveilCleaner, existingTrace} : {}) };
}

// Only fixed protocol codes from Clyde's CLI may reach a Discord result. Do not
// forward arbitrary stderr, decoded source, filenames or user-controlled text.
function parseClydeReview(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter(line => line.startsWith('CLYDE_REVIEW_V1:'));
  if (lines.length !== 1) return ['unavailable'];
  const values = lines[0].slice('CLYDE_REVIEW_V1:'.length).split(',');
  const allowed = new Set(['stack', 'undefined', 'uninitialized', 'field', 'stalled', 'unavailable', 'native', 'vmretained', 'callmeta']);
  if (values.length === 1 && values[0] === 'ok') return [];
  if (!values.length || values.some(value => !allowed.has(value))) return ['unavailable'];
  return [...new Set(values)];
}

// Fixed codes only; never render arbitrary engine diagnostics from untrusted input.
function parseEngineReview(stdout, engine) {
  const config = {
    wearedevs: ['WRD_REVIEW_V1:', new Set(['step-failed', 'warning', 'unavailable'])],
    rbxlol: ['RBXLOL_REVIEW_V1:', new Set(['warning', 'unavailable'])],
  }[engine];
  if (!config) return ['unavailable'];
  const [prefix, allowed] = config;
  const lines = String(stdout || '').split(/\r?\n/).filter(line => line.startsWith(prefix));
  if (lines.length !== 1) return ['unavailable'];
  const codes = lines[0].slice(prefix.length).split(',');
  if (codes.length === 1 && codes[0] === 'ok') return [];
  if (!codes.length || codes.some(code => !allowed.has(code))) return ['unavailable'];
  return [...new Set(codes)];
}

function inspectHerculesAst(source,syntax) {
  const luaVersion={lua51:'5.1',lua52:'5.2',lua53:'5.3'}[syntax];
  if(!luaVersion)return null;
  let ast;try {ast=luaparse.parse(source,{luaVersion,scope:true});} catch {return null;}
  const facts={astNodes:0,topLevelStatements:ast.body?.length??0,functionNodes:0,calls:0,returnStatements:0,
    indexExpressions:0,syntheticIdentifierNames:0,syntheticIdentifierOccurrences:0,instanceConstructors:0,connectCalls:0};
  const synthetic=new Set(),seen=new WeakSet(),stack=[ast];
  const property=node=>node?.type==='MemberExpression'?node.identifier?.name:
    node?.type==='IndexExpression'&&node.index?.type==='StringLiteral'?node.index.raw?.slice(1,-1):null;
  while(stack.length) {
    const node=stack.pop();if(!node||typeof node!=='object'||seen.has(node))continue;seen.add(node);
    if(Array.isArray(node)){for(const child of node)stack.push(child);continue;}
    if(typeof node.type==='string') {
      facts.astNodes++;
      if(node.type==='FunctionDeclaration')facts.functionNodes++;
      if(node.type==='CallExpression') {
        facts.calls++;
        if(property(node.base)==='Connect')facts.connectCalls++;
        if(property(node.base)==='new'&&node.base?.base?.type==='Identifier'&&node.base.base.name==='Instance')facts.instanceConstructors++;
      }
      if(node.type==='ReturnStatement')facts.returnStatements++;
      if(node.type==='IndexExpression')facts.indexExpressions++;
      if(node.type==='Identifier'&&/^(?:reg_|var_|v\d+$|[A-Z]\d+_\d+$)/.test(node.name)) {
        synthetic.add(node.name);facts.syntheticIdentifierOccurrences++;
      }
    }
    for(const [key,value] of Object.entries(node))if(!['loc','range','comments','tokens','globals','scope'].includes(key)&&value&&typeof value==='object')stack.push(value);
  }
  facts.syntheticIdentifierNames=synthetic.size;return facts;
}

async function validateHerculesSource(source, outputPath, options = {}) {
  const luaparse = require('luaparse');
  for (const version of ['5.1', '5.3']) {
    try {
      luaparse.parse(source, { luaVersion: version, scope: true });
      return { syntax: `lua${version.replace('.', '')}`, validator: `luaparse-lua${version}` };
    } catch { /* try the next supported standard Lua grammar */ }
  }

  const compiler = options.lua54CompilerExecutable || process.env.LUA54C_EXECUTABLE;
  if (compiler) {
    try {
      await (options.runValidationProcess || runProcess)(compiler, ['-p', outputPath], {
        cwd: path.dirname(outputPath), timeoutMs: options.timeoutMs || 90000, maxOutputBytes: 64 * 1024,
      });
      return { syntax: 'lua54', validator: 'luac5.4' };
    } catch (error) {
      if (error.code === 'ETIMEDOUT') throw error;
      // An output may use valid Luau extensions, or the Lua 5.4 checker may
      // be absent on a developer host. Try the Luau parser before refusing it.
    }
  }

  try {
    const validation = await validateLuau(source, { ...options, tmpDir: path.dirname(outputPath) });
    return { syntax: 'luau', validator: validation.validator };
  } catch (error) {
    if (error.code === 'ETIMEDOUT') throw error;
    if (['ENOENT', 'EACCES'].includes(error.code) && compiler) {
      throw Object.assign(new Error('Lua and Luau syntax checkers are unavailable.'), { code: 'HERCULES_UNAVAILABLE', cause: error });
    }
    throw Object.assign(new Error('Hercules output did not pass Lua, Luau, or Lua 5.4 syntax validation.'), {
      code: 'HERCULES_INVALID_OUTPUT', cause: error,
    });
  }
}

// Static first-layer unwrap: evaluate `loadstring(<expr>)` with our own bounded
// interpreter. Nothing is executed and no file or URL is touched.
async function runToolRaw(toolKey, inputPath, outputPath, options = {}) {
  const locations = options.paths || paths();
  let selectedToolKey = toolKey;
  if (selectedToolKey === 'luast') {
    if (path.resolve(inputPath) === path.resolve(outputPath)) {
      throw Object.assign(new Error('Luast input and output paths must differ.'), { code: 'LUAST_FAILED' });
    }
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
  }
  if (toolKey === 'hook') return require('./hook').runHook(inputPath, outputPath, options);
  if (toolKey === 'luau-bytecode') return require('./luau-bytecode').decompileLuauBytecode(inputPath, outputPath, options);
  if (toolKey === 'luac') return require('./luac').decompileBytecode(inputPath, outputPath, options);
  if (toolKey === '25ms') {
    // One canonical path: static Prometheus25 adapter. Keep exactly the raw
    // engine output; syntax status is reported separately and no Renamer,
    // anti-tamper stripping, runtime tracer, or fallback edits the file.
    const toolsRoot = process.env.TOOLS_ROOT || path.resolve(__dirname, '../..');
    const adapter = require(path.join(toolsRoot, '25ms', 'Prometheus25', 'adapter.js'));
    reportToolProgress(options, '25ms-inspecting');
    reportToolProgress(options, '25ms-prometheus');
    const result = await adapter.deobfuscateFile(inputPath, outputPath);
    reportToolProgress(options, '25ms-validating');
    const stat = await fs.promises.stat(outputPath);
    return {
      outputPath,
      size: stat.size,
      method: 'prometheus25-static',
      staticOnly: true,
      syntax: result.report.syntax,
      prometheus25: result.report,
    };
  }
  if (toolKey === 'obscura') return require('./obscura-vm').analyzeToFile(inputPath, outputPath, options);
  if (toolKey === 'psu') return require('./psu').runPsu(inputPath, outputPath, options, locations);
  if (toolKey === 'format') return applyFormat(inputPath, outputPath, options);
  if (toolKey === 'reconstruct') return applyReconstruction(inputPath, outputPath, options);
  if (toolKey === 'rename') return applyGeminiRename(inputPath, outputPath, options);
  if (toolKey === 'moonsec') return runMoonsec(inputPath, outputPath, options, locations);
  if (toolKey === 'f77') {
    const startedAt = Date.now();
    const result = await run77(inputPath, outputPath, options, locations);
    if (options.f77Cleanup === false || result.cleanupApplied || result.size > 1024 * 1024 || Date.now() - startedAt >= (options.timeoutMs || 90000)) return result;
    try {
      const source = await fs.promises.readFile(outputPath, 'utf8');
      if (!result.cleanupSuggested && !needsF77Cleanup(source, result)) return result;
      const cleaned = await tryF77Cleanup(source, { ...options, tmpDir: options.tmpDir || path.dirname(outputPath),
        timeoutMs: remainingTime(options, startedAt) });
      if (!cleaned) return { ...result, cleanupFailed: true };
      assertMoonsecSourceQuality(cleaned.source);
      // Replace atomically so a failed optional cleanup cannot corrupt the
      // already validated original result.
      const dir = await fs.promises.mkdtemp(path.join(path.dirname(outputPath), 'f77-clean-result-'));
      try {
        const candidate = path.join(dir, 'output.lua');
        await fs.promises.writeFile(candidate, cleaned.source, { encoding: 'utf8', mode: 0o600 });
        await fs.promises.rename(candidate, outputPath);
      } finally { await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); }
      return { ...result, size: cleaned.size, validator: cleaned.validator, syntax: 'luau',
        formattingWarning: false, cleanupApplied: true };
    } catch { return { ...result, cleanupFailed: true }; }
  }
  if (toolKey === 'dump') return runDump(inputPath, outputPath, options);
  if (toolKey === 'exfenv') return require(path.join(TOOLS_ROOT, 'ExFuscatorEnv', 'index.js')).runExfuscatorEnv(inputPath, outputPath, options);
  if (toolKey === 'goofyenv') return require('./goofy-env').runGoofyEnv(inputPath, outputPath, options, locations);
  if (toolKey === 'namelogger') return require('./name-logger').runNameLogger(inputPath, outputPath, options, locations);
  if (toolKey === 'goofy') return require('./goofy').runGoofy(inputPath, outputPath, options);
  if (toolKey === 'exfuscator') {
    const result = options.exfEnv === true
      ? await require('./exfuscator-env-evidence').runWithEnvEvidence(inputPath, outputPath, options)
      : await require('./exfuscator').runExfuscator(inputPath, outputPath, options);
    return require('./exfuscator-output-cleaner').cleanExfuscatorOutput(result, options);
  }
  if (toolKey === 'phs1xo') return require('./phs1xo').runPhs1xo(inputPath, outputPath, options);
  if (toolKey === 'azt') return require('./azt').runAzt(inputPath, outputPath, options);
  if (toolKey === 'flc') return require('./polsec').runPolsec(inputPath, outputPath, options);
  if (toolKey === 'ironbrew2') return require('./ironbrew2').runIronBrew2(inputPath, outputPath, options);
  if (toolKey === 'mnv' || toolKey === 'mnv2') return require('./moonveil-v1/luauvmp').runVmp(toolKey, inputPath, outputPath, options);
  if (toolKey === 'eat') return require('./eatfuscator').runEatfuscator(inputPath, outputPath, options);
  if (toolKey === 'luraph') return require('./luraph').runLuraph(inputPath, outputPath, options);
  if (toolKey === 'xhider') return require('./xhider').runXHider(inputPath, outputPath, options);
  if (toolKey === 'wynfuscate') return require('./wynfuscate').runWynFuscate(inputPath, outputPath, options);

  const baseInvocation = buildInvocation(selectedToolKey, inputPath, outputPath, locations);
  const invocation = baseInvocation;
  const processRunOptions = selectedToolKey === 'wearedevs'
    ? { ...options, progressProtocol: true }
    : options;
  const luaReportPath = `${outputPath}.partial.txt`;
  if (selectedToolKey === 'luaobfuscator') {
    if ([luaReportPath,outputPath].some(p=>path.resolve(p) === path.resolve(inputPath))) throw Object.assign(new Error('LuaObfuscator output path conflicts with input.'), {code:'LUAOBF_FAILED'});
    await fs.promises.rm(luaReportPath, {force:true});
    await fs.promises.rm(outputPath, {force:true});
  }
  let result;
  try {
    if (selectedToolKey === 'luaobfuscator') reportToolProgress(options, 'chaoticgood-reconstruction');
    result = await (options.runProcess || runProcess)(invocation.command, invocation.args, processOptions(options.tmpDir || path.dirname(inputPath), invocation, processRunOptions));
  } catch (error) {
    if (selectedToolKey === 'ironveil' && error.code === 'ENGINE_EXIT') {
      throw Object.assign(new Error('IronVeil did not recognize this input or could not decode this variant.'), { code: 'IRONVEIL_FAILED', cause: error });
    }
    if (selectedToolKey === 'ironveil' && ['ENOENT', 'EACCES'].includes(error.code)) {
      throw Object.assign(new Error('IronVeil deobfuscator could not be started.'), { code: 'IRONVEIL_UNAVAILABLE', cause: error });
    }
    if (selectedToolKey === 'luast') {
      // A killed or failed adapter must never leave a partial/stale artifact.
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    }
    if (selectedToolKey === 'luast' && error.code === 'ENGINE_EXIT') {
      const partial = /^LUAST_V1:ERROR=PARTIAL(?:;(?:REASON=([A-Z0-9_]+)|DETAIL=[^\r\n]*))?\s*$/m.exec(String(error.stderr || ''));
      if (partial) {
        const allowedReasons = new Set(['LEVEL2', 'KEY_SCHEDULE', 'AMBIGUOUS_STRINGS', 'CONTROL_FLOW', 'UNSUPPORTED_VARIANT']);
        const reason = allowedReasons.has(partial[1]) ? partial[1] : undefined;
        throw Object.assign(new Error('Luast reconstruction is incomplete.'), { code: 'LUAST_PARTIAL', reason, cause: error });
      }
      throw Object.assign(new Error('Luast did not recognize a supported input.'), { code: 'LUAST_FAILED', cause: error });
    }
    if (selectedToolKey === 'luast' && ['ENOENT', 'EACCES'].includes(error.code)) {
      throw Object.assign(new Error('Luast deobfuscator could not be started.'), { code: 'LUAST_UNAVAILABLE', cause: error });
    }
    if (selectedToolKey === 'hercules' && error.code === 'ENGINE_EXIT') {
      const marker = error.exitCode === 2 ? /^HERCULES_V1:ERROR=(ANALYSIS_REPORT|UNSUPPORTED_FORMAT|NO_PAYLOAD|MALFORMED_VM|MALFORMED_BYTECODE|TRUNCATED_PAYLOAD|INTERNAL_ERROR|INCOMPLETE)$/.exec(String(error.stderr || '').trim()) : null;
      const code = marker ? `HERCULES_${marker[1]}` : 'HERCULES_FAILED';
      throw Object.assign(new Error('Hercules analysis failed.'), { code, cause: error });
    }
    if (selectedToolKey === 'hercules' && ['ENOENT', 'EACCES'].includes(error.code)) {
      throw Object.assign(new Error('Hercules deobfuscator could not be started.'), { code: 'HERCULES_UNAVAILABLE', cause: error });
    }
    if (selectedToolKey === 'moonsecv2' && error.code === 'ENGINE_EXIT') {
      throw Object.assign(new Error('MoonSec V2 did not recognize this input.'), { code: 'MOONSEC_V2_FAILED', cause: error });
    }
    if (selectedToolKey === 'clyde' && error.code === 'ENGINE_EXIT') {
      const detail = String(error.stderr || error.stdout || '').trim().replace(/[\r\n]+/g, ' | ').slice(0, 400);
      throw Object.assign(new Error(detail || 'Clyde V2 did not recognize this input.'), { code: 'CLYDE_FAILED', cause: error });
    }
    if (selectedToolKey === 'luaobfuscator' && error.code === 'ENGINE_EXIT') {
      if (error.exitCode === 2 && /^LUAOBF_V1:ERROR=ANALYSIS_ONLY$/.test(String(error.stderr || '').trim())) {
        try {
          const stat=await fs.promises.lstat(luaReportPath);
          if (!stat.isFile() || !stat.size || stat.size>(options.maxOutputBytes || 8*1024*1024)) throw Error('invalid report');
          const text=new TextDecoder('utf-8',{fatal:true}).decode(await fs.promises.readFile(luaReportPath));
          const header='LUAOBF STATIC ANALYSIS ONLY — NOT DECOMPILED SOURCE\n';
          if (!text.startsWith(header)) throw Error('invalid report');
          const report=JSON.parse(text.slice(header.length));
          if (typeof report.warning!=='string' || !Array.isArray(report.prototypes) || !Array.isArray(report.candidates)) throw Error('invalid report');
          return {partialAnalysis:true,partialKind:'luaobfuscator-analysis',outputPath:luaReportPath,size:stat.size};
        } catch { await fs.promises.rm(luaReportPath,{force:true}).catch(()=>{}); }
      }
      throw Object.assign(new Error('LuaObfuscator did not recognize a supported format.'), { code: 'LUAOBF_FAILED', cause: error });
    }
    throw error;
  }
  let stat;
  try { stat = await fs.promises.stat(outputPath); } catch {
    const detail = String(result.stderr || result.stdout || '').trim().slice(0, 800);
    // Engine output is a diagnostic, not a user-facing message: attach it to a
    // coded error so userError() can localize it instead of leaking Arabic to
    // en/rs users or falling through to the generic internal error.
    throw Object.assign(new Error(detail || 'engine produced no output file'), { code: selectedToolKey === 'hercules' ? 'HERCULES_FAILED' : 'NO_OUTPUT' });
  }
  if (!stat.isFile() || stat.size === 0) throw Object.assign(new Error('engine produced an empty output file'), { code: selectedToolKey === 'hercules' ? 'HERCULES_FAILED' : 'NO_OUTPUT' });
  if (stat.size > (options.maxOutputBytes || 8 * 1024 * 1024)) throw Object.assign(new Error('The output exceeds the size limit.'), { code: 'OUTPUT_LIMIT' });
  if (selectedToolKey === 'ironveil') {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(outputPath));
    const validation = await validateSource(source, options);
    // IronVeil already beautifies its output. Validate it directly rather than
    // running the generic StyLua formatting pass a second time.
    return { ...result, size: stat.size, validator: validation.validator, syntax: validation.syntax, formattingWarning: false };
  }
  if (selectedToolKey === 'luast') {
    const mode = /^LUAST_V1:MODE=(source|static-data)\s*$/m.exec(String(result.stdout || ''))?.[1];
    if (!mode) {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw Object.assign(new Error('Luast adapter returned no recognized output-mode marker.'), { code: 'LUAST_FAILED' });
    }
    // Older adapters can still return static-data; never send it as source.
    if (mode === 'static-data') {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw Object.assign(new Error('Luast source recovery is incomplete.'), { code: 'LUAST_PARTIAL' });
    }
    try {
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(outputPath));
      if (/\[deobf\]\s+unstructured jump/i.test(source)) throw Object.assign(new Error('unstructured Luast output'), { code: 'SYNTAX_INVALID' });
      const formatted = await applyFormat(outputPath, outputPath, options);
      return { ...result, ...formatted, size: formatted.size, formattingWarning: false };
    } catch (error) {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      if (error.code === 'ETIMEDOUT' || error.code === 'OUTPUT_LIMIT') throw error;
      throw Object.assign(new Error('Luast output did not pass Lua/Luau syntax validation.'), { code: 'LUAST_INVALID_OUTPUT', cause: error });
    }
  }
  if (selectedToolKey === 'hercules') {
    const mode = /^HERCULES_V1:MODE=(source|decompiled)$/m.exec(String(result.stdout || ''))?.[1];
    if (!mode) {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw Object.assign(new Error('Hercules adapter returned no valid source-mode marker.'), { code: 'HERCULES_FAILED' });
    }
    let source;
    try {
      source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(outputPath));
    } catch {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw Object.assign(new Error('Hercules output was not valid UTF-8.'), { code: 'HERCULES_INVALID_OUTPUT' });
    }
    try {
      const validation = await validateHerculesSource(source, outputPath, options);
      // Luau is an explicit additional target. Preserve support for standard Lua
      // source when this option is not requested; parsing is not semantic proof.
      let luauValidation;
      if (options.herculesRequireLuau === true) {
        try { luauValidation = await validateLuau(source, options); }
        catch (error) {
          if (error.code === 'ETIMEDOUT' || ['ENOENT', 'EACCES'].includes(error.code)) throw error;
          throw Object.assign(new Error('Hercules source did not pass Luau syntax validation.'), { code: 'HERCULES_LUAU_SYNTAX', cause: error });
        }
      }
      return { ...result, outputPath, size: stat.size, validator: validation.validator, syntax: validation.syntax,
        luauValidation, formattingWarning: false,
        deobfuscation:{status:'source-recovered',mode,sourceKind:mode==='source'?'embedded-source':'decompiled-source',
          sourceSyntax:'valid',syntax:validation.syntax,validator:validation.validator,completeness:'not-proven',
          semanticEquivalence:'not-verified',content:inspectHerculesAst(source,validation.syntax),
          evidence:['Hercules adapter returned source/decompiled mode','source parser accepted the output','content inventory counted AST nodes, not comments']}};
    } catch (error) {
      // The primary static Hercules decompiler can recover useful code while
      // still emitting unresolved VM artifacts. Keep that file as an
      // inspection-only candidate when the adapter explicitly identifies its
      // Renamer output, so Discord can attach it instead of reporting no file.
      // Synthetic or third-party invalid outputs without this marker still
      // fail closed and are removed as before.
      const adapterCandidate = /HERCULES_V1:RENAMER=automatic;names=\d+/.test(String(result.stdout || ''));
      if (error.code === 'HERCULES_INVALID_OUTPUT' && adapterCandidate) {
        return { ...result, outputPath, size: stat.size, partialAnalysis: true,
          partialKind: 'candidate', analysisStatus: 'syntax-invalid-candidate',
          formattingWarning: true,
          deobfuscation:{status:'source-candidate',mode,sourceKind:'decompiled-candidate',sourceSyntax:'invalid',
            syntax:null,validator:'rejected',completeness:'not-assessed',semanticEquivalence:'not-verified',content:null,
            reason:'The output content was rejected by available Lua/Luau syntax parsers; this is based on source validation, not output comments.'}};
      }
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw error;
    }
  }
  if (selectedToolKey === 'clyde') {
    try {
      const formatted = await applyFormat(outputPath, outputPath, options);
      return { ...result, ...formatted, clydeReview: parseClydeReview(result.stdout) };
    } catch (error) {
      // Never send a formatter result rejected by --verify. StyLua sometimes
      // reports an AST difference even for redundant arithmetic parentheses.
      // Validate the untouched Clyde output separately and preserve it if safe
      // to parse; do not change arithmetic or silently label it formatted.
      if (error.code === 'ENGINE_EXIT' && /INTERNAL WARNING: Output AST may be different/i.test(String(error.stderr || ''))) {
        try {
          const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(outputPath));
          const validation = await validateSource(source, options);
          return { ...result, size: stat.size, validator: validation.validator, syntax: validation.syntax, formattingWarning: true, formatted: false, clydeReview: parseClydeReview(result.stdout) };
        } catch (validationError) {
          error = validationError;
        }
      }
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      if (error.code === 'ETIMEDOUT') throw error;
      const detail = error.code === 'ENGINE_EXIT'
        ? 'Clyde output could not be parsed or formatted by StyLua.'
        : `Clyde Luau validation failed: ${error.message}`;
      throw Object.assign(new Error(detail), { code: 'CLYDE_FAILED', cause: error });
    }
  }
  if (selectedToolKey === 'rbxlol') {
    const processed = await applyRbxlolPostprocess(outputPath, options);
    return { ...result, ...processed, engineReview: parseEngineReview(result.stdout, selectedToolKey) };
  }
  if (selectedToolKey === 'luaobfuscator') {
    reportToolProgress(options, 'chaoticgood-validation');
    const processed = await applyLuaObfuscatorPostprocess(outputPath, options);
    return { ...result, ...processed, assumedSerializer: /^LUAOBF_V1:MODE=ASSUMED_SERIALIZER$/m.test(String(result.stdout || '')) };
  }
  // Keep MoonSec isolated. Other source-producing engines may use the guarded
  // Gemini/local pass; rbx.lol is deliberately local-only above.
  if (GEMINI_RENAME_ENGINES.has(selectedToolKey)) {
    try {
      const renamed = await applyGeminiRename(outputPath, outputPath, options, selectedToolKey);
      return { ...result, ...renamed };
    } catch (error) {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      throw error;
    }
  }
  // The remaining independent source-producing engines (including MoonSec V2
  // and WeAreDevs) get formatting only; no renaming or reconstruction here.
  try {
    const formatted = await applyFormat(outputPath, outputPath, options);
    return { ...result, ...formatted, ...(selectedToolKey === 'wearedevs' ? { engineReview: parseEngineReview(result.stdout, selectedToolKey) } : {}) };
  } catch (error) {
    // These engines historically returned their source even when it is not
    // Luau (e.g. Lua goto labels). Preserve that output, never misrepresent it
    // as formatted or validated, and let the Discord caller warn the user.
    if (['ENGINE_EXIT', 'SYNTAX_INVALID', 'INVALID_SOURCE', 'INPUT_LIMIT'].includes(error.code)) {
      return { ...result, size: stat.size, formattingWarning: true, ...(selectedToolKey === 'wearedevs' ? { engineReview: parseEngineReview(result.stdout, selectedToolKey) } : {}) };
    }
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    throw error;
  }
}

// Hercules uses the scope-aware semantic Renamer from the standalone ZigZag
// `.rename` tool. Keep the decoder's raw file intact and hand downstream code a
// separately validated renamed copy; inferred vN/tN labels and local-call links
// are reading aids, never claims about original identifiers.
async function renameHerculesOutput(candidatePath, result, options, startedAt) {
  const renamedPath = `${candidatePath}.renamed.lua`;
  const reportPath = `${renamedPath}.report.json`;
  const skipped = status => ({
    ...result,
    renameStage: { status, renamedNames: 0, renamedOccurrences: 0, staticCallSites: 0 },
  });
  try {
    const remaining = (options.timeoutMs || 90000) - (Date.now() - startedAt);
    if (remaining <= 0 || !/\.lua$/i.test(candidatePath)) return skipped('skipped');
    if (path.resolve(candidatePath) === path.resolve(renamedPath)) return skipped('skipped');
    await fs.promises.rm(renamedPath, { force: true });
    await fs.promises.rm(reportPath, { force: true });
    const { renameFile } = require(path.join(TOOLS_ROOT, '25ms', 'Prometheus25', 'renamer.js'));
    const renamed = await renameFile(candidatePath, renamedPath, reportPath);
    const report = renamed.report;
    const renamedNames = Number(report?.renameMapCount || 0);
    const bindings = Array.isArray(report?.staticHookMap) ? report.staticHookMap : [];
    const renamedOccurrences = bindings.reduce((sum, entry) => sum + (Number(entry?.occurrenceCount) || 0), 0);
    const staticCallSites = Array.isArray(report?.staticCallHooks) ? report.staticCallHooks.length : 0;
    if (!report?.changed || renamedNames <= 0) {
      await fs.promises.rm(renamedPath, { force: true });
      return {
        ...result,
        renameStage: { status: 'unchanged', renamedNames: 0, renamedOccurrences: 0, staticCallSites: 0 },
      };
    }
    const stat = await fs.promises.lstat(renamedPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1
      || stat.size > (options.maxOutputBytes || 8 * 1024 * 1024)) throw new Error('invalid renamed file');
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(renamedPath));
    const validation = await validateHerculesSource(source, renamedPath, options);
    return {
      ...result,
      outputPath: renamedPath,
      size: stat.size,
      validator: validation.validator,
      syntax: validation.syntax,
      renameStage: { status: 'applied', renamedNames, renamedOccurrences, staticCallSites },
    };
  } catch {
    await fs.promises.rm(renamedPath, { force: true }).catch(() => {});
    return skipped('skipped');
  } finally {
    await fs.promises.rm(reportPath, { force: true }).catch(() => {});
  }
}

// Apply the repository-local Renamer after source-producing engines converge
// here. It only mutates Lua/Luau files after its own identifier/binding checks;
// reports, bytecode, inspection-only output, and the dedicated formatter/rename
// commands are left untouched.
async function renameEngineOutput(toolKey, inputPath, outputPath, result, options, startedAt) {
  if (toolKey === 'hercules') {
    if (options.renameOutput === false || result?.partialAnalysis === true || result?.inspectionOnly === true) return result;
    const candidatePath = path.resolve(result?.outputPath || outputPath);
    if (candidatePath === path.resolve(inputPath) || !/\.(?:lua|luau)$/i.test(candidatePath)) return result;
    return renameHerculesOutput(candidatePath, result, options, startedAt);
  }
  if (options.renameOutput === false || ['hook', 'goofyenv', 'format', 'rename', '25ms', 'clyde', 'moonsecv2'].includes(toolKey)
    || result?.partialAnalysis === true || result?.inspectionOnly === true) return result;
  const candidatePath = path.resolve(result?.outputPath || outputPath);
  if (candidatePath === path.resolve(inputPath) || !/\.(?:lua|luau)$/i.test(candidatePath)) return result;
  const remaining = (options.timeoutMs || 90000) - (Date.now() - startedAt);
  if (remaining <= 0) return result;
  const renamed = await renameSourceFile(candidatePath, {
    toolsRoot: TOOLS_ROOT,
    maxInputBytes: options.maxInputBytes,
    maxOutputBytes: options.maxOutputBytes,
    timeoutMs: Math.min(remaining, options.renameTimeoutMs || 8000),
    runProcess: options.runRenameProcess,
    onProgress: stage => reportToolProgress(options, stage),
  });
  if (renamed.status !== 'applied') return result;
  return {
    ...result,
    outputPath: candidatePath,
    size: renamed.size,
    renameStage: {
      status: 'applied',
      renamedNames: renamed.renamedNames,
      renamedOccurrences: renamed.renamedOccurrences,
    },
  };
}

async function observeHerculesNames(result, options, startedAt) {
  const configured=options.herculesNameLogger===true||/^(?:1|true|yes|on)$/i.test(String((options.env||process.env).HERCULES_NAME_LOGGER||''));
  if(!configured)return result;
  const safeMode=require('./safe-mode');
  if(safeMode.safeModeOn(options.env||process.env))return {...result,nameLoggerObservation:{status:'safe-mode-blocked'}};
  if(result?.partialAnalysis===true||result?.inspectionOnly===true)return {...result,nameLoggerObservation:{status:'skipped-candidate'}};
  const candidatePath=path.resolve(result.outputPath||'');
  if(!candidatePath||!/[.]lua$/i.test(candidatePath))return {...result,nameLoggerObservation:{status:'skipped-no-source'}};
  const reportPath=path.join(options.tmpDir||path.dirname(candidatePath),`${path.basename(candidatePath)}.runtime.names.json`);
  try {
    await fs.promises.rm(reportPath,{force:true});
    const remaining=(options.timeoutMs||90000)-(Date.now()-startedAt);
    if(remaining<=0)throw Object.assign(new Error('time budget exhausted'),{code:'ETIMEDOUT'});
    const observation=await runTool('namelogger',candidatePath,reportPath,{...options,
      timeoutMs:Math.min(remaining,options.nameLoggerTimeoutMs||45000),maxInputBytes:options.maxOutputBytes||1024*1024,
      maxOutputBytes:Math.min(options.maxOutputBytes||8*1024*1024,8*1024*1024)});
    const stat=await fs.promises.lstat(observation?.outputPath||reportPath).catch(()=>null);
    if(!stat?.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>8*1024*1024||observation?.logger!=='runtime-names')
      throw Object.assign(new Error('invalid name observation file'),{code:'NAME_LOGGER_FAILED'});
    const report=JSON.parse(await fs.promises.readFile(observation.outputPath||reportPath,'utf8'));
    if(report?.kind!=='arena-runtime-luau-names-observation'||report.partial!==true||!Array.isArray(report.names)||!Array.isArray(report.calls))
      throw Object.assign(new Error('invalid name observation schema'),{code:'NAME_LOGGER_FAILED'});
    const existing=Array.isArray(result.additionalFiles)?result.additionalFiles:[];
    return {...result,additionalFiles:[...existing,{path:observation.outputPath||reportPath,
      name:`${path.basename(candidatePath,path.extname(candidatePath))}.runtime.names.json`}],
      nameLoggerObservation:{status:'observed',names:report.names.length,calls:report.calls.length,
        disclaimer:'Partial runtime evidence from exercised paths; names are labels, not recovered original identifiers.'}};
  } catch(error) {
    await fs.promises.rm(reportPath,{force:true}).catch(()=>{});
    const code=typeof error?.code==='string'&&/^[A-Z_]+$/.test(error.code)?error.code:'NAME_LOGGER_FAILED';
    return {...result,nameLoggerObservation:{status:'unavailable',code}};
  }
}

async function cleanPostDeobfuscationOutput(toolKey, result, options, startedAt) {
  if (!result || result.partialAnalysis === true || result.inspectionOnly === true) return result;
  const candidatePath = path.resolve(result.outputPath || '');
  if (!candidatePath || !/\.lua$/i.test(candidatePath)) return result;
  const maxBytes = toolKey === 'hercules'
    ? Math.min(options.herculesMaxOutputBytes || 1024 * 1024, 1024 * 1024)
    : (options.maxOutputBytes || 8 * 1024 * 1024);
  const source = await fs.promises.readFile(candidatePath, 'utf8');
  if (Buffer.byteLength(source, 'utf8') > maxBytes) {
    throw Object.assign(new Error('Hercules source exceeds the single-file limit.'), { code: 'OUTPUT_LIMIT' });
  }
  const remaining = (options.timeoutMs || 90000) - (Date.now() - startedAt);
  if (remaining <= 0) return result;
  const cleaned = await cleanLuaSource(source, TOOLS_ROOT, Math.min(remaining, 15000), result.syntax === 'luau' ? 'luau' : 'lua51',
    { stripComments: toolKey === 'hercules' });
  if (!cleaned?.ok || typeof cleaned.code !== 'string' || !cleaned.code.trim() || cleaned.code === source) return result;
  if (Buffer.byteLength(cleaned.code, 'utf8') > maxBytes) {
    throw Object.assign(new Error('Cleaned Hercules source exceeds the single-file limit.'), { code: 'OUTPUT_LIMIT' });
  }
  const validation = await validateHerculesSource(cleaned.code, candidatePath, options);
  const temporary = `${candidatePath}.cleaned.tmp`;
  await fs.promises.writeFile(temporary, cleaned.code, { encoding: 'utf8', mode: 0o600 });
  await fs.promises.rename(temporary, candidatePath);
  return { ...result, size: Buffer.byteLength(cleaned.code, 'utf8'), validator: validation.validator, syntax: validation.syntax,
    cleaner: { status: 'applied', outputPath: candidatePath } };
}

// One bounded final static scan for source output of the eight independent engines.
async function runTool(toolKey, inputPath, outputPath, options = {}) {
  // Safe mode stops anything that would execute the submission before the file is
  // read, so the refusal costs nothing and touches no disk.
  require('./safe-mode').assertToolAllowed(toolKey, options.env || process.env);
  const startedAt = Date.now();
  let result = await runToolRaw(toolKey, inputPath, outputPath, options);
  // A hook build is a copy of the input with a logger in front: it must leave here
  // exactly as it was assembled, so no final scan or formatter touches it.
  if (toolKey === 'hook' || toolKey === 'goofyenv') return result;
  if (toolKey === 'luac' || toolKey === 'luau-bytecode' || toolKey === 'mnv' || toolKey === 'mnv2'
    || toolKey === 'eat' || toolKey === 'xhider' || toolKey === 'luraph' || toolKey === 'obscura') {
    return renameEngineOutput(toolKey, inputPath, outputPath, result, options, startedAt);
  }
  // Binary engine results must bypass text-only final scans.
  const candidatePath = result.outputPath || outputPath;
  try {
    const handle = await fs.promises.open(candidatePath, 'r');
    let signature;
    try { signature = Buffer.alloc(4); const read = await handle.read(signature, 0, 4, 0); signature = signature.subarray(0, read.bytesRead); }
    finally { await handle.close(); }
    if (require('./luac').isLuaBytecode(signature)) return result;
  } catch {}
  const scanner = require('./universal-final-scan');
  const scanned = await scanner.finalScan(toolKey, outputPath, result, options);
  result = await scanner.recoverStringsCandidate(toolKey, inputPath, outputPath, scanned, options);
  // Selected Luast source can still contain nested dispatcher loops. Offer a
  // separate unverified source-level candidate; never overwrite the result.
  if (toolKey === 'luast' && !result.partialAnalysis && !options.skipLuastDecompiler) {
    const readable = outputPath + '.luast-candidate.luau';
    if (![inputPath, outputPath].some(p => path.resolve(p) === path.resolve(readable))) {
      try {
        await fs.promises.rm(readable, { force: true });
        const { compactLuastCandidate } = require('./luast-compact-candidate');
        const budget = Math.min(15000, Math.max(1, (options.timeoutMs || 90000) - (Date.now() - startedAt)));
        const compact = await compactLuastCandidate(outputPath, readable, { ...options, timeoutMs: budget });
        if (compact) {
          result = { ...result, luastReadableCandidate: compact };
        } else {
          // Retain the existing separate candidate when the bounded Python
          // pass cannot produce a smaller validated result.
          const { decompile } = require('./decomplier');
          const left = Math.min(15000, Math.max(1, (options.timeoutMs || 90000) - (Date.now() - startedAt)));
          const processed = await decompile(outputPath, readable, { tmpDir: options.tmpDir,
            timeoutMs: left, maxOutputBytes: options.maxOutputBytes });
          if (processed.family.toLowerCase() !== 'luast' || processed.mode !== 'decompiled') throw new Error('no Luast lifting');
          result = { ...result, luastReadableCandidate: { outputPath: readable, size: processed.size } };
        }
      } catch { await fs.promises.rm(readable, { force: true }).catch(() => {}); }
    }
  }
  if (toolKey === 'goofy' && !result.partialAnalysis && !options.skipGoofyDecompiler) {
    // Feed a marked *copy* to the optional static plugin. Keep the raw Goofy
    // source byte-for-byte intact, including line numbers and debug guards.
    const readable = outputPath + '.goofy-candidate.lua';
    const marked = outputPath + '.goofy-decompiler-input';
    if (![inputPath, outputPath].some(p => [readable, marked].some(q => path.resolve(p) === path.resolve(q)))) {
      try {
        const elapsed = Date.now() - startedAt;
        const remaining = (options.timeoutMs || 90000) - elapsed;
        if (remaining <= 0) throw new Error('No time remains for optional Goofy analysis');
        const data = await fs.promises.readFile(outputPath);
        if (!data.length || data.length > 512 * 1024) throw new Error('Goofy source exceeds decompiler limit');
        await fs.promises.writeFile(marked, Buffer.concat([Buffer.from('-- Arena Goofy v11 reconstructed source; behavior not verified.\n'), data]), {mode: 0o600});
        const { decompile } = require('./decomplier');
        const processed = await decompile(marked, readable, {tmpDir: options.tmpDir, timeoutMs: Math.min(15000, remaining), maxOutputBytes: options.maxOutputBytes});
        if (processed.family.toLowerCase() !== 'goofy' || processed.mode !== 'candidate') throw new Error('No supported Goofy source transformation');
        result = {...result, goofyReadableCandidate: {outputPath: readable, size: processed.size}};
      } catch {
        await fs.promises.rm(readable, {force:true}).catch(() => {});
      } finally {
        await fs.promises.rm(marked, {force:true}).catch(() => {});
      }
    }
  }
  if (toolKey === 'goofy' && !options.skipGoofyCleaner) {
    // Keep the decoder's output untouched; the attached cleaner result is only
    // an additional, explicitly unverified reading candidate.
    const cleanerInput = result.goofyReadableCandidate?.outputPath || outputPath;
    const cleaned = outputPath + '.goofy-cleaned-candidate.lua';
    if (![inputPath, outputPath, cleanerInput].some(p => path.resolve(p) === path.resolve(cleaned))) {
      try {
        const elapsed = Date.now() - startedAt;
        const remaining = (options.timeoutMs || 90000) - elapsed;
        if (remaining <= 0) throw new Error('No time remains for Goofy source cleaning');
        const { cleanGoofySource } = require('./goofy-cleaner');
        const processed = await cleanGoofySource(cleanerInput, cleaned, {
          tmpDir: options.tmpDir,
          timeoutMs: Math.min(5000, remaining),
          maxOutputBytes: options.maxOutputBytes,
        });
        result = { ...result, goofyCleanedCandidate: processed };
      } catch {
        await fs.promises.rm(cleaned, { force: true }).catch(() => {});
        // Optional cleaning must never invalidate the successful raw result.
      }
    }
  }
  const postProcessable = !['format', 'rename', 'hook', 'dump', 'goofyenv', 'namelogger', 'luac',
    'luau-bytecode', 'eat', 'xhider', 'obscura'].includes(toolKey);
  if (postProcessable && options.skipPostDeobfuscationClean !== true) {
    result = await cleanPostDeobfuscationOutput(toolKey, result, options, startedAt);
  }
  const renameOptions = toolKey === 'wearedevs' ? { ...options, renameOutput: false } : options;
  result = await renameEngineOutput(toolKey, inputPath, outputPath, result, renameOptions, startedAt);
  if(toolKey==='hercules')result=await observeHerculesNames(result,options,startedAt);
  return result;
}

module.exports = {
  REPO_ROOT, TOOLS_ROOT, applyFormat, applyGeminiRename, applyReconstruction, buildInvocation, childEnvironment, parseClydeReview, parseEngineReview, paths, renameEngineOutput, runDump, runTool };
