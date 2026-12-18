'use strict';

// Sandboxed adapter for the separately vendored larpcorrupt v14.7 engine.
// The upstream harness executes Luau, so every run is fail-closed through the
// same Landlock/seccomp launcher as the other isolated analyzers.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runProcess } = require('./process-runner');

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TIMEOUT_MS = 130_000;
const VERSION = /^\s*--\s*This file was protected using Luraph Obfuscator v14\.7(?:\s|\[|$)/im;

function failure(code) { return Object.assign(new Error(code), {code}); }

async function runLarpcorrupt147(inputBytes, options = {}) {
  if (process.platform !== 'linux') throw failure('LURAPH_ALT_PLATFORM_UNSUPPORTED');
  const bytes = Buffer.isBuffer(inputBytes) ? inputBytes : Buffer.from(inputBytes || '');
  if (!bytes.length || bytes.length > Math.min(options.maxInputBytes || MAX_INPUT_BYTES, MAX_INPUT_BYTES)) throw failure('INPUT_LIMIT');
  let source;
  try { source = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes); }
  catch { throw failure('INVALID_UTF8'); }
  if (bytes.includes(0) || !VERSION.test(source.slice(0, 8192))) throw failure('LURAPH_ALT_UNSUPPORTED_VERSION');

  const toolsRoot = path.resolve(process.env.TOOLS_ROOT || path.join(__dirname, '../..'));
  const vendor = path.join(toolsRoot, 'Luraph/contrib/larpcorrupt/Deobfuscator/deobf');
  const launcher = path.join(__dirname, 'luraph-sandbox.py');
  const python = '/usr/bin/python3.11';
  for (const target of [path.join(vendor, 'cli.py'), path.join(vendor, 'obfuscators/luraph_v14_7'),
    path.join(toolsRoot, 'Luraph/v15/bin/luau'), path.join(toolsRoot, 'Luraph/v15/bin/luau-ast'), launcher, python]) {
    try { await fs.access(target); } catch { throw failure('LURAPH_ALT_UNAVAILABLE'); }
  }

  const job = await fs.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'luraph-alt-'));
  await fs.chmod(job, 0o700);
  try {
    const engine = path.join(job, 'engine');
    await fs.cp(vendor, engine, {recursive:true, filter: async sourcePath => !sourcePath.includes('__pycache__')});
    await fs.mkdir(path.join(engine, 'bin'), {recursive:true});
    for (const name of ['luau', 'luau-ast']) {
      const sourcePath = path.join(toolsRoot, 'Luraph/v15/bin', name);
      await fs.copyFile(sourcePath, path.join(engine, 'bin', name));
      await fs.chmod(path.join(engine, 'bin', name), 0o700);
    }
    await fs.writeFile(path.join(job, 'input.lua'), bytes, {mode:0o600, flag:'wx'});
    await fs.mkdir(path.join(job, 'tmp'), {mode:0o700});
    const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || MAX_TIMEOUT_MS, MAX_TIMEOUT_MS));
    const run = await (options.runProcess || runProcess)(python, [launcher, job, '14.7-larpcorrupt'], {
      cwd:job, timeoutMs, maxOutputBytes:MAX_OUTPUT_BYTES, cleanupProcessGroup:true,
      env:{PATH:'/usr/bin:/bin', HOME:job, TMPDIR:path.join(job, 'tmp'), LANG:'C.UTF-8'},
    });
    if (!String(run.stderr || '').includes('LURAPH_ALT_SANDBOX_READY\n')) throw failure('LURAPH_ALT_SANDBOX_FAILED');
    const outputPath = path.join(job, 'result.luau');
    const output = await fs.readFile(outputPath);
    if (!output.length || output.length > Math.min(options.maxOutputBytes || MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES) || output.includes(0)) throw failure('OUTPUT_LIMIT');
    let text;
    try { text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(output); }
    catch { throw failure('LURAPH_ALT_INVALID_OUTPUT'); }
    if (!text.trim()) throw failure('LURAPH_ALT_NO_OUTPUT');
    const checked = await (options.runProcess || runProcess)('/usr/bin/prlimit', [
      '--as=4294967296', '--fsize=8388608', '--nofile=64', '--cpu=6', '--', process.execPath,
      '--max-old-space-size=256', path.join(__dirname, 'luraph-layout-check.js')
    ], {cwd:job, timeoutMs:5000, maxOutputBytes:4096, cleanupProcessGroup:true, input:text,
      env:{PATH:'/usr/bin:/bin', HOME:job, TMPDIR:path.join(job, 'tmp'), LANG:'C.UTF-8'}});
    if (checked.stdout !== 'OK\n') throw failure('LURAPH_ALT_INVALID_OUTPUT');
    const statementCount = /^--\s*(\d+)\s+statements? recorded\b/im.exec(text);
    if (statementCount && Number(statementCount[1]) === 0) throw failure('LURAPH_ALT_NO_OUTPUT');
    const traceOnly = Boolean(statementCount && Number(statementCount[1]) > 0);
    const partial = traceOnly || /\bdevirt:\s*(?:unresolved|could not|unsupported)|\b(?:partial|unresolved)\b/i.test(text);
    const warning = traceOnly
      ? '-- Behavior trace from larpcorrupt v14.7; NOT recovered source. Unseen branches are missing.\n'
      : partial
        ? '-- Experimental larpcorrupt v14.7 result; partial/unverified. Not guaranteed to match the original source.\n'
        : '-- Experimental larpcorrupt v14.7 result; completeness and behavior are unverified.\n';
    return {bytes:Buffer.from(warning + text, 'utf8'), mode:traceOnly ? 'behavior_trace' : partial ? 'partial_candidate' : 'candidate',
      version:'14.7', sandboxed:true, completeness:traceOnly ? 'trace-only' : partial ? 'partial' : 'not-established'};
  } catch (error) {
    if (error?.code === 'ETIMEDOUT') throw failure('LURAPH_ALT_TIMEOUT');
    if (error?.code === 'OUTPUT_LIMIT') throw failure('OUTPUT_LIMIT');
    if (error?.code === 'ENGINE_EXIT') throw failure('LURAPH_ALT_NO_OUTPUT');
    throw error;
  } finally { await fs.rm(job, {recursive:true, force:true}).catch(()=>{}); }
}

module.exports = {runLarpcorrupt147, MAX_INPUT_BYTES, MAX_OUTPUT_BYTES};
