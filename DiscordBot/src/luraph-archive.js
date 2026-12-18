'use strict';
// User-supplied version-specific engines. The capture engine executes uploaded
// Luau without an OS sandbox. The 14.3 static engine never
// runs Lua; its optional capture fallback is a trace, NOT recovered source.
const fs = require('node:fs');
const path = require('node:path');
const {runProcess} = require('./process-runner');
const root = path.resolve(process.env.TOOLS_ROOT || path.join(__dirname, '../..'));
const sandbox = path.join(__dirname, 'luraph-sandbox.py');

// Only fixed labels and bounded numeric counters may cross from the engine's
// diagnostics into a delivered file; never echo stderr or user-controlled text.
function captureStatus(stderr) {
  const statuses = [...String(stderr || '').matchAll(/^\[\*\] run status:[ \t]*([^\r\n]*)/gim)];
  return !statuses.length ? 'unknown' : statuses.length === 1 && /^finished[ \t]*$/i.test(statuses[0][1]) ? 'finished' : 'incomplete';
}

function traceReportSource(text) {
  const quote = line => '"' + Array.from(line, char => {
    if (char === '\\') return '\\\\';
    if (char === '"') return '\\"';
    const code = char.codePointAt(0);
    if (code < 32 || code === 127) return '\\' + String(code).padStart(3, '0');
    return char;
  }).join('') + '"';
  const lines = String(text).split(/\r\n|\n|\r/);
  return 'return { mode = "behavior_trace", report = {\n'
    + lines.map(line => '  ' + quote(line) + ',').join('\n')
    + '\n} }\n';
}

function boundedSummary(stderr, checkpoint = false) {
  const log = String(stderr || '');
  const capture = captureStatus(log);
  const pattern = checkpoint
    ? /^\[\*\] checkpoint stats: (\d{1,7}) functions, (\d{1,7}) unlifted blocks, (\d{1,7}) unstructured jumps[ \t]*$/gm
    : /^\[\*\][ \t]+(\d{1,7}) functions, (\d{1,7}) unlifted blocks, (\d{1,7}) unstructured jumps, \d{1,7} new constant requests(?:[ \t]|$)/gm;
  const matches = [...log.matchAll(pattern)];
  const match = matches.at(-1);
  const stats = match ? `; functions: ${Number(match[1])}; unlifted blocks: ${Number(match[2])}; unstructured jumps: ${Number(match[3])}` : '';
  return `-- Capture: ${capture}${stats}. Counts describe this partial analysis, not recovery coverage.\n`;
}

async function tryArchive(source, work, version, options = {}) {
  if (!['14.3','14.3-trace','14.7','14.8'].includes(version)) return null;
  const traceMode = version === '14.3-trace';
  const boundedLift = version === '14.7' && options.archiveBoundedLift === true;
  const staticMode = version === '14.3';
  const version148 = version === '14.8';
  const archive = path.join(root, 'Luraph', staticMode ? 'archive143' : version148 ? 'archive148' : 'archive147');
  const entry = staticMode ? 'bot_adapter.py' : 'deob.py';
  if (process.platform !== 'linux' || !fs.existsSync('/usr/bin/python3.11') ||
      !fs.existsSync(sandbox) || !fs.existsSync(path.join(archive, 'engine', entry)) ||
      (!staticMode && (version148
        ? (!fs.existsSync(path.join(archive, 'runtime-luau')) || !fs.existsSync(path.join(archive, 'runtime-luau-ast')))
        : (!fs.existsSync(path.join(archive, 'runtime', 'luau')) || !fs.existsSync(path.join(archive, 'runtime', 'luau-ast')))))) return null;
  const job = path.join(work, traceMode ? 'archive-trace-job' : boundedLift ? 'archive-bounded-job' : 'archive-job');
  await fs.promises.mkdir(job, {mode:0o700});
  await fs.promises.cp(path.join(archive, 'engine'), path.join(job, 'engine'), {recursive:true});
  if (!staticMode) {
    await fs.promises.mkdir(path.join(job, 'engine', 'bin'), {recursive:true});
    for (const name of ['luau', 'luau-ast']) {
      const target = path.join(job, 'engine', 'bin', name);
      const runtimeSource = version148 ? path.join(archive, `runtime-${name}`) : path.join(archive, 'runtime', name);
      await fs.promises.copyFile(runtimeSource, target);
      await fs.promises.chmod(target, 0o755);
    }
  }
  await fs.promises.mkdir(path.join(job, 'tmp'));
  await fs.promises.writeFile(path.join(job, 'input.lua'), source, {mode:0o600, flag:'wx'});
  const timeoutMs = Math.max(1000, Math.min(options.archiveTimeoutMs || 90000, options.timeoutMs || 100000, 100000));
  const sandboxed = options.archiveSandboxed === true;
  let result;
  let checkpoint = false;
  try {
    result = await (options.archiveRunProcess || runProcess)('/usr/bin/python3.11', [sandbox, job, version,
      ...(sandboxed ? [] : ['--unconfined']), ...(boundedLift ? ['--bounded-lift'] : [])], {
      cwd:job, timeoutMs, maxOutputBytes:2*1024*1024, cleanupProcessGroup:true,
      captureFailureStdout:boundedLift,
      env:{PATH:'/usr/bin:/bin', HOME:job, TMPDIR:path.join(job,'tmp'), LANG:'C.UTF-8'}
    });
  } catch (error) {
    if (error?.code === 'ETIMEDOUT') { try { options.onArchiveTimeout?.(); } catch {} }
    // Only a bounded worker's atomic checkpoint is eligible after timeout.
    // Keep the same output screening as successful workers and reject all other
    // failures; input code is never trusted to supply a finished result.
    if (!boundedLift || error?.code !== 'ETIMEDOUT' || typeof error.stderr !== 'string' || typeof error.stdout !== 'string' ||
        !error.stderr.includes(sandboxed ? 'LURAPH_SANDBOX_READY\n' : 'LURAPH_ENGINE_READY\n') || !error.stderr.includes('LURAPH_CHECKPOINT_READY\n') ||
        require('./sandbox').scanSandboxResult({stdout:error.stdout, stderr:error.stderr}).verdict === 'refused') return null;
    result = {stderr:error.stderr};
    checkpoint = true;
  }
  const readyMarker = sandboxed ? 'LURAPH_SANDBOX_READY\n' : 'LURAPH_ENGINE_READY\n';
  if (!result.stderr?.includes(readyMarker)) return null;
  if (checkpoint) {
    // No result-kind marker can exist until the worker finishes.
  } else if (traceMode) {
    if (!result.stderr.includes('LURAPH_RESULT_KIND=trace\n') ||
        !result.stderr.includes('[*] run status: finished')) return null;
  } else if (version148
    ? !/^LURAPH_RESULT_KIND=(?:devirt|trace)$/m.test(result.stderr)
    : !result.stderr.includes('LURAPH_RESULT_KIND=devirt\n')) return null;
  // Never follow a symlink created by a worker; cap and validate before return.
  let file;
  try {
    file = await fs.promises.open(path.join(job, checkpoint ? 'bounded-checkpoint.luau' : 'result.luau'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 4*1024*1024) return null;
    const bytes = await file.readFile();
    if (bytes.length !== stat.size || bytes.includes(0)) return null;
    let text;
    try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); } catch { return null; }
    if (!text.trim()) return null;
    const behaviorTrace = /^-- [1-9]\d* statements? recorded\b/m.test(text);
    if (traceMode && !behaviorTrace) return null;
    const outputText = behaviorTrace && version148 ? traceReportSource(text) : text;
    if (Buffer.byteLength(outputText) > 4*1024*1024) return null;
    // Always syntax-check the returned candidate independently, never execute it.
    const check = await (options.archiveRunProcess || runProcess)('/usr/bin/prlimit', [
      '--as=4294967296', '--fsize=8388608', '--nofile=64', '--cpu=6',
      '--', process.execPath, '--max-old-space-size=256', path.join(__dirname, 'luraph-layout-check.js')
    ], {cwd:work, timeoutMs:5000, maxOutputBytes:4096, cleanupProcessGroup:true, input:outputText,
      env:{PATH:'/usr/bin:/bin', HOME:work, TMPDIR:work, LANG:'C.UTF-8'}});
    if (check.stdout !== 'OK\n') return null;
    // A failed capture can omit prototypes even when the captured ones lift
    // without errors. Never promote such an incomplete run to a full candidate.
    const captureIncomplete = !staticMode && captureStatus(result.stderr) !== 'finished';
    const partial = boundedLift || staticMode || version148 || captureIncomplete || result.stderr.includes('LURAPH_CONSTANTS_INCOMPLETE\n') || /\berror\s*\(\s*["']devirt:|\b[1-9]\d* unlifted blocks?\b/i.test(text + '\n' + result.stderr);
    const warning = behaviorTrace
      ? '-- Behavior trace from a simulated run; NOT recovered source. Unseen branches are missing.\n'
      : boundedLift ? '-- Bounded experimental VM analysis, NOT recovered application source. Incomplete and unverified; do not execute.\n'
      : partial ? '-- Partial, unverified recovery; capture, constants, or devirtualization may be incomplete.\n'
      : '-- Experimental recovery; completeness and behavior are not verified.\n';
    const body = boundedLift ? text.replace(/^-- deobfuscated by kfc\r?\n/i, '') : text;
    const runtimeIssue = version148 && /run status: script error: [^\r\n]*No key provided or invalid/i.test(result.stderr)
      ? 'missing_or_invalid_key' : null;
    return {bytes:Buffer.from(warning + (checkpoint ? '-- Worker timed out; the last complete checkpoint is shown.\n' : '') + (boundedLift ? boundedSummary(result.stderr, checkpoint) : '') + (behaviorTrace && version148 ? outputText : body), 'utf8'), partial, trace:behaviorTrace || traceMode, vmAnalysis:boundedLift, runtimeIssue};
  } catch { return null; }
  finally { if (file) await file.close(); }
}
const tryArchive147 = (source, work, options) => tryArchive(source, work, '14.7', options);
const tryArchive148 = (source, work, options) => tryArchive(source, work, '14.8', options);
const tryArchive143 = (source, work, options) => tryArchive(source, work, '14.3', options);
const tryArchive143Trace = (source, work, options) => tryArchive(source, work, '14.3-trace', options);
module.exports = {tryArchive143, tryArchive143Trace, tryArchive147, tryArchive148, boundedSummary};
