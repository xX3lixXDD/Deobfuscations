'use strict';
// Formatting is not devirtualization. The capture backends execute Lua only
// without an OS sandbox; errors fall back to the safe formatter.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {runProcess} = require('./process-runner');
const LURAPH_V147_MAX_TIMEOUT_MS = 130_000;
const fail = code => Object.assign(new Error(code), {code});

// StyLua's --verify checks its output AST. Also retain literal URL spellings
// and all LPH payloads: do not silently discard links or encoded data.
function preserved(source, candidate) {
  const urls = text => (text.match(/https?:\/\/[^\s"'<>\])}]+/gi) || []).sort();
  function payloads(text) {
    const values = [], opener = /\[(={0,8})\[(?:\r\n|\r|\n)?LPH/y;
    let at = 0;
    while ((at = text.indexOf('[', at)) !== -1) {
      opener.lastIndex = at;
      const match = opener.exec(text);
      if (!match) { at++; continue; }
      const start = opener.lastIndex - 3;
      const end = text.indexOf(']' + match[1] + ']', opener.lastIndex);
      if (end < 0) return null;
      const value = text.slice(start, end);
      if (/[\r\n]/.test(value)) return null;
      values.push(value);
      at = end + match[1].length + 2;
    }
    return values.sort();
  }
  const before = payloads(source), after = payloads(candidate);
  return before !== null && after !== null
    && JSON.stringify(urls(source)) === JSON.stringify(urls(candidate))
    && JSON.stringify(before) === JSON.stringify(after);
}

// Insert only whitespace after statement separators outside literals/comments.
// Bail on Luau interpolation and malformed literals rather than guessing.
function breakStatements(source) {
  let out = '', last = 0, at = 0, changes = 0;
  const longAt = pos => {
    if (source[pos] !== '[') return null;
    let i = pos + 1;
    while (source[i] === '=') i++;
    return source[i] === '[' ? {content:i + 1, close:']' + '='.repeat(i - pos - 1) + ']'} : null;
  };
  while (at < source.length) {
    const c = source[at];
    if (c === '`' || c === '\\') return null;
    if (c === '"' || c === "'") {
      const quote = c; at++;
      let closed = false;
      while (at < source.length) {
        if (source[at] === '\\') { at += 2; continue; }
        if (source[at] === quote) { at++; closed = true; break; }
        if (source[at] === '\n' || source[at] === '\r') return null;
        at++;
      }
      if (!closed) return null;
      continue;
    }
    if (source.startsWith('--', at)) {
      const marker = longAt(at + 2);
      if (marker) {
        const end = source.indexOf(marker.close, marker.content);
        if (end < 0) return null;
        at = end + marker.close.length;
      } else {
        const end = source.indexOf('\n', at + 2);
        at = end < 0 ? source.length : end + 1;
      }
      continue;
    }
    if (c === '[') {
      const marker = longAt(at);
      if (marker) {
        const end = source.indexOf(marker.close, marker.content);
        if (end < 0) return null;
        at = end + marker.close.length; continue;
      }
    }
    if (c === ';' && source[at + 1] !== '\n' && source[at + 1] !== '\r') {
      out += source.slice(last, at + 1) + '\n'; last = at + 1; changes++;
    }
    at++;
  }
  return changes ? out + source.slice(last) : null;
}

function formatterPath(options) {
  if (options.paths?.styluaExecutable) return options.paths.styluaExecutable;
  const pkg = process.platform === 'linux' && process.arch === 'x64' ? '@johnnymorganz/stylua-bin-linux-x64'
    : process.platform === 'linux' && process.arch === 'arm64' ? '@johnnymorganz/stylua-bin-linux-arm64' : null;
  if (!pkg) return null;
  try { return path.join(path.dirname(require.resolve(`${pkg}/package.json`)), 'stylua'); }
  catch { return null; }
}

async function runLuraph(inputPath, outputPath, options = {}) {
  if (path.resolve(inputPath) === path.resolve(outputPath) || fs.existsSync(outputPath)) throw fail('LURAPH_FAILED');
  const maxInput = Math.min(options.maxInputBytes || 4*1024*1024, 4*1024*1024);
  const maxOutput = Math.min(options.maxOutputBytes || 8*1024*1024, 8*1024*1024);
  const stat = await fs.promises.stat(inputPath);
  if (!stat.size || stat.size > maxInput) throw fail('INPUT_LIMIT');
  const data = await fs.promises.readFile(inputPath);
  if (!data.length || data.length > maxInput) throw fail('INPUT_LIMIT');
  let source;
  try { source = new TextDecoder('utf-8', {fatal:true}).decode(data); }
  catch { throw fail('INVALID_UTF8'); }
  if (data.includes(0)) throw fail('INVALID_SOURCE');
  if (options.luraphVersion === '15.0') {
    const runV15 = options.runLuraphV15 || require('./luraph-v15').runLuraphV15;
    const result = await runV15(data, options);
    const file = await fs.promises.open(outputPath, 'wx', 0o600);
    try { await file.writeFile(result.bytes); } finally { await file.close(); }
    return {outputPath, size:result.bytes.length, provider:'local', inspectionOnly:true, reviewWarning:true,
      luraphMode:result.mode, luraphVersion:'15.0', luraphSandboxed:result.sandboxed === true,
      completeness:result.completeness, luraphFallback:result.fallback === true};
  }
  if (options.luraphStatic !== true && options.luraphVersion === '14.8') {
    const archiveWork = await fs.promises.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'luraph-v148-'));
    try {
      const tryArchive148 = options.tryArchive148 || require('./luraph-archive').tryArchive148;
      const result = await tryArchive148(source, archiveWork, {
        ...options,
        archiveSandboxed:true,
        archiveTimeoutMs:Math.min(Number(options.archiveTimeoutMs) || 90000, 100000),
      });
      if (!result?.bytes?.length || result.bytes.length > maxOutput) throw fail('LURAPH_FAILED');
      const file = await fs.promises.open(outputPath, 'wx', 0o600);
      try { await file.writeFile(result.bytes); } finally { await file.close(); }
      return {outputPath, size:result.bytes.length, provider:'local', inspectionOnly:true, reviewWarning:true,
        luraphMode:result.trace ? 'behavior_trace' : 'partial_candidate', luraphVersion:'14.8', luraphSandboxed:true,
        completeness:'not-established', ...(result.runtimeIssue ? {luraphRuntimeIssue:result.runtimeIssue} : {})};
    } finally { await fs.promises.rm(archiveWork, {recursive:true, force:true}).catch(()=>{}); }
  }
  if (options.luraphStatic !== true && options.luraphVersion === '14.7') {
    const started = Date.now();
    const archiveWork = await fs.promises.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'luraph-v147-'));
    let result = null;
    try {
      const tryArchive147 = options.tryArchive147 || require('./luraph-archive').tryArchive147;
      result = await tryArchive147(source, archiveWork, {
        ...options,
        archiveSandboxed: true,
        archiveTimeoutMs: Math.min(Number(options.archiveTimeoutMs) || 45000, LURAPH_V147_MAX_TIMEOUT_MS),
      });
    } catch { /* a failed or blocked full lift falls back to the isolated trace backend */ }
    finally { await fs.promises.rm(archiveWork, {recursive:true, force:true}).catch(()=>{}); }
    if (result?.bytes?.length && result.bytes.length <= maxOutput) {
      const mode = result.vmAnalysis ? 'vm_analysis' : result.trace ? 'behavior_trace'
        : result.partial ? 'partial_candidate' : 'candidate';
      const file = await fs.promises.open(outputPath, 'wx', 0o600);
      try { await file.writeFile(result.bytes); } finally { await file.close(); }
      return {outputPath, size:result.bytes.length, provider:'local', inspectionOnly:true, reviewWarning:true,
        luraphMode:mode, luraphVersion:'14.7', luraphSandboxed:true,
        completeness:result.partial ? 'partial' : 'not-established'};
    }
    const runAlternate = options.runLarpcorrupt147 || require('./luraph-larpcorrupt').runLarpcorrupt147;
    const remainingMs = Number.isFinite(Number(options.timeoutMs))
      ? Math.max(1000, Number(options.timeoutMs) - (Date.now() - started)) : LURAPH_V147_MAX_TIMEOUT_MS;
    result = await runAlternate(data, {...options, timeoutMs:Math.min(Number(options.timeoutMs) || LURAPH_V147_MAX_TIMEOUT_MS, remainingMs)});
    if (!result?.bytes || result.bytes.length > maxOutput) throw fail('OUTPUT_LIMIT');
    const file = await fs.promises.open(outputPath, 'wx', 0o600);
    try { await file.writeFile(result.bytes); } finally { await file.close(); }
    return {outputPath, size:result.bytes.length, provider:'local', inspectionOnly:true, reviewWarning:true,
      luraphMode:result.mode, luraphVersion:'14.7', luraphSandboxed:result.sandboxed === true,
      completeness:result.completeness};
  }
  const work = await fs.promises.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'luraph-'));
  let created = false;
  try {
    let output = data, mode = 'unchanged', staticReport;
    const formatter = formatterPath(options);
    // --static reads the wrapper: no archive engine, no formatter, no execution.
    // It answers on every platform, including ones with no capture backend.
    if (options.luraphStatic === true) {
      const {analyseLuraph, renderStaticReport} = require('./luraph-static');
      staticReport = analyseLuraph(source, {sampleName: options.sourceFilename});
      output = Buffer.from(renderStaticReport(staticReport), 'utf8');
      mode = 'static_inspection';
    }
    const versionMatch = /^\s*--\s*This file was protected using Luraph Obfuscator v(14\.(?:3|7))(?:\s|\[)/i.exec(source.slice(0, 8192));
    const eligible = !!versionMatch && process.platform === 'linux' && fs.existsSync('/usr/bin/prlimit');
    // The capture backend may execute untrusted Luau without OS isolation.
    // Any failure retains the existing formatter fallback.
    if (eligible && mode === 'unchanged' && data.length >= 1024 && (versionMatch[1] === '14.3' || source.includes('LPH'))) {
      try {
        const backend = versionMatch[1] === '14.7' ? 'tryArchive147' : 'tryArchive143';
        const runBackend = options[backend] || require('./luraph-archive')[backend];
        const started = Date.now();
        const totalBudget = Math.max(1000, Math.min(Number(options.timeoutMs) || 150000, 150000));
        let timedOut = false;
        const primaryOptions = versionMatch[1] === '14.7'
          ? {...options, archiveTimeoutMs: Math.min(Number(options.archiveTimeoutMs) || 90000, Math.max(1000, totalBudget - 22000)),
              onArchiveTimeout: () => { timedOut = true; }} : options;
        let candidate = await runBackend(data, work, primaryOptions);
        // On an actual timeout only, a shorter per-walk budget may yield a
        // limited VM analysis. It is never labelled as application recovery.
        const remaining = totalBudget - (Date.now() - started);
        if (!candidate && timedOut && versionMatch[1] === '14.7' && remaining >= 10000) {
          candidate = await runBackend(data, work, {...options, archiveBoundedLift:true,
            archiveTimeoutMs: Math.min(20000, remaining - 1000), onArchiveTimeout:undefined});
        }
        // The static v14.3 research tool handles only a narrow shape. For small
        // inputs, a separate run may return a clearly labelled trace.
        if (!candidate && versionMatch[1] === '14.3' && data.length <= 256*1024)
          candidate = await (options.tryArchive143Trace || require('./luraph-archive').tryArchive143Trace)(data, work, options);
        if (candidate && candidate.bytes.length <= maxOutput) {
          output = candidate.bytes;
          mode = candidate.vmAnalysis ? 'vm_analysis' : candidate.trace ? 'behavior_trace' : candidate.partial ? 'partial_candidate' : 'candidate';
        }
      } catch { /* No working backend: preserve existing fallback. */ }
    }
    // StyLua can be expensive on huge VM wrappers. The whitespace-only path
    // below remains available up to the normal four-megabyte input limit.
    if (eligible && mode === 'unchanged' && data.length <= 512*1024 && formatter && fs.existsSync(formatter)) {
      const timeoutMs = Math.max(1000, Math.min(options.timeoutMs || 12000, 15000));
      try {
        const result = await (options.runProcess || runProcess)('/usr/bin/prlimit', [
          '--as=536870912', '--fsize=8388608', '--nofile=64', `--cpu=${Math.ceil(timeoutMs/1000)+1}`,
          '--', formatter, '--verify', '--syntax', 'Luau', '--indent-type', 'Spaces', '--indent-width', '2',
          '--line-endings', 'Unix', '--call-parentheses', 'Input', '-'
        ], {cwd:work, timeoutMs, maxOutputBytes:maxOutput, cleanupProcessGroup:true, input:source,
          env:{PATH:'/usr/bin:/bin', HOME:work, TMPDIR:work, LANG:'C.UTF-8'}});
        const text = String(result.stdout || '');
        const candidate = Buffer.from(text, 'utf8');
        if (!text.trim() || candidate.length > maxOutput || !preserved(source, text)) throw new Error('Unsafe formatter output');
        if (!candidate.equals(data)) { output = candidate; mode = 'formatted_wrapper'; }
      } catch { /* The original input is delivered unchanged, never failed output. */ }
    }
    if (eligible && mode === 'unchanged') {
      const candidate = breakStatements(source);
      if (candidate && Buffer.byteLength(candidate) <= maxOutput) {
        try {
          const timeoutMs = Math.max(1000, Math.min(options.timeoutMs || 5000, 5000));
          const check = await (options.runProcess || runProcess)('/usr/bin/prlimit', [
            '--as=4294967296', '--fsize=8388608', '--nofile=64', `--cpu=${Math.ceil(timeoutMs/1000)+1}`,
            '--', process.execPath, '--max-old-space-size=256', path.join(__dirname, 'luraph-layout-check.js')
          ], {cwd:work, timeoutMs, maxOutputBytes:4096, cleanupProcessGroup:true, input:candidate,
            env:{PATH:'/usr/bin:/bin', HOME:work, TMPDIR:work, LANG:'C.UTF-8'}});
          if (check.stdout === 'OK\n') { output = Buffer.from(candidate, 'utf8'); mode = 'formatted_wrapper'; }
        } catch { /* Syntax checker failed; deliver unchanged input. */ }
      }
    }
    if (output.length > maxOutput) throw fail('OUTPUT_LIMIT');
    const file = await fs.promises.open(outputPath, 'wx', 0o600); created = true;
    try { await file.writeFile(output); } finally { await file.close(); }
    return {outputPath, size:output.length, provider:'local', inspectionOnly:true, reviewWarning:true, luraphMode:mode,
      luraphVersion:staticReport ? staticReport.version : versionMatch ? versionMatch[1] : null,
      ...(staticReport ? {luraphStaticReport:staticReport} : {})};
  } catch (error) {
    if (created) await fs.promises.rm(outputPath, {force:true}).catch(()=>{});
    throw error;
  } finally { await fs.promises.rm(work, {recursive:true, force:true}).catch(()=>{}); }
}
module.exports = {runLuraph, preserved, breakStatements};
