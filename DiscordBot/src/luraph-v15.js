'use strict';

// Defensive Luraph v15/v15.1 runner. The upstream program is copied into a
// per-job directory and started only through a fail-closed Landlock/seccomp
// launcher. No unconfined retry is permitted.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runProcess } = require('./process-runner');

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TIMEOUT_MS = 130_000;
const VERSION = /^\s*--\s*This file was protected using Luraph Obfuscator v(15(?:\.0|\.1(?:\.\d+)?)?)(?:\s|\[|$)/im;
const VENDOR_FILES = ['core', 'src', 'runtime', 'bin', 'tools', 'deob.js', 'luaclean.py', 'protocol.json'];

function failure(code, message = 'Luraph v15 sandboxed analysis failed.') {
  return Object.assign(new Error(message), { code });
}

function hasTraceStatements(text) {
  return String(text).split(/\r?\n/).some(line => {
    const trimmed = line.trim();
    return trimmed.length > 0
      && !trimmed.startsWith('--')
      && !/^\d+:\d+(?:,\d+:\d+)*$/.test(trimmed);
  });
}

async function runLuraphV15(inputBytes, options = {}) {
  if (process.platform !== 'linux') throw failure('LURAPH_V15_PLATFORM_UNSUPPORTED');
  const bytes = Buffer.isBuffer(inputBytes) ? inputBytes : Buffer.from(inputBytes || '');
  if (!bytes.length || bytes.length > Math.min(options.maxInputBytes || MAX_INPUT_BYTES, MAX_INPUT_BYTES)) {
    throw failure('INPUT_LIMIT');
  }
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw failure('INVALID_UTF8'); }
  if (bytes.includes(0)) throw failure('INVALID_SOURCE');
  const matched = VERSION.exec(source.slice(0, 8192));
  if (!matched) throw failure('LURAPH_V15_UNSUPPORTED_VERSION');

  const toolsRoot = path.resolve(process.env.TOOLS_ROOT || path.join(__dirname, '../..'));
  const vendor = path.join(toolsRoot, 'Luraph', 'v15');
  const launcher = path.join(__dirname, 'luraph-v15-sandbox.py');
  const python = '/usr/bin/python3.11';
  for (const target of [path.join(vendor, 'deob.js'), path.join(vendor, 'core'),
    path.join(vendor, 'src'), path.join(vendor, 'runtime'), path.join(vendor, 'bin', 'luau'),
    path.join(vendor, 'bin', 'luau-ast'), launcher, python]) {
    try { await fs.access(target); } catch { throw failure('LURAPH_V15_UNAVAILABLE'); }
  }
  const maxOutput = Math.min(options.maxOutputBytes || MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES);
  const job = await fs.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'luraph-v15-'));
  await fs.chmod(job, 0o700);
  try {
    for (const name of VENDOR_FILES) {
      await fs.cp(path.join(vendor, name), path.join(job, name), { recursive: true, preserveTimestamps: false });
    }
    await fs.chmod(path.join(job, 'bin', 'luau'), 0o700);
    await fs.chmod(path.join(job, 'bin', 'luau-ast'), 0o700);
    await fs.writeFile(path.join(job, 'input.lua'), bytes, { mode: 0o600, flag: 'wx' });
    await fs.mkdir(path.join(job, 'tmp'), { mode: 0o700 });

    const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || MAX_TIMEOUT_MS, MAX_TIMEOUT_MS));
    let run;
    try {
      run = await (options.runProcess || runProcess)(python, [launcher, job, process.execPath, options.traceOnly === true ? 'trace' : 'full'], {
        cwd: job,
        timeoutMs,
        maxOutputBytes: maxOutput,
        cleanupProcessGroup: true,
        env: { PATH: '/usr/bin:/bin', HOME: job, TMPDIR: path.join(job, 'tmp'), LANG: 'C.UTF-8' },
      });
    } catch (error) {
      if (error?.code === 'ETIMEDOUT' && options.traceOnly !== true && options.traceFallback !== false) {
        const trace = await runLuraphV15(bytes, {
          ...options,
          traceOnly: true,
          traceFallback: false,
          timeoutMs: Math.min(Number(options.traceTimeoutMs) || 15_000, 15_000),
        });
        return { ...trace, fallback: true, fallbackReason: 'devirtualization-timeout' };
      }
      if (error?.code === 'ETIMEDOUT') throw failure('LURAPH_V15_TIMEOUT');
      if (error?.code === 'OUTPUT_LIMIT') throw failure('OUTPUT_LIMIT');
      throw failure('LURAPH_V15_SANDBOX_FAILED');
    }
    if (!String(run.stderr || '').includes('LURAPH_V15_SANDBOX_READY\n')) {
      throw failure('LURAPH_V15_SANDBOX_FAILED');
    }
    const outputPath = path.join(job, 'result.luau');
    let output;
    try { output = await fs.readFile(outputPath); }
    catch { throw failure('LURAPH_V15_NO_OUTPUT'); }
    if (!output.length || output.length > maxOutput || output.includes(0)) throw failure('OUTPUT_LIMIT');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output); }
    catch { throw failure('LURAPH_V15_INVALID_OUTPUT'); }
    if (!text.trim()) {
      if (options.traceOnly !== true && options.traceFallback !== false) {
        const trace = await runLuraphV15(bytes, {
          ...options,
          traceOnly: true,
          traceFallback: false,
          timeoutMs: Math.min(Number(options.traceTimeoutMs) || 15_000, 15_000),
        });
        return { ...trace, fallback: true, fallbackReason: 'full-lift-no-output' };
      }
      throw failure('LURAPH_V15_NO_OUTPUT');
    }

    const recordedStatements = /--\s*(\d+)\s+statements recorded\b/i.exec(text);
    const traceOnly = options.traceOnly === true || Boolean(recordedStatements) || /-- run status:/i.test(text);
    const reportedNoStatements = recordedStatements && Number(recordedStatements[1]) < 1;
    if (traceOnly && (!hasTraceStatements(text) || reportedNoStatements)) {
      if (options.traceOnly !== true && options.traceFallback !== false) {
        const trace = await runLuraphV15(bytes, {
          ...options,
          traceOnly: true,
          traceFallback: false,
          timeoutMs: Math.min(Number(options.traceTimeoutMs) || 15_000, 15_000),
        });
        return { ...trace, fallback: true, fallbackReason: 'full-lift-no-statements' };
      }
      const status = /^-- run status: (.*)$/im.exec(text)?.[1];
      const vmScan = /^-- static VM scan(?: unavailable)?: (.*)$/im.exec(text)?.[1];
      const summary = [status, vmScan ? `static VM scan: ${vmScan}` : null].filter(Boolean).join('; ')
        .replace(/[^\w\s:.'()-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (summary) {
        const report = [
          `Luraph v${matched[1]} sandbox VM analysis report`,
          `Execution status: ${status ? status.replace(/[^\w\s:.'()-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) : 'no runtime status was captured'}`,
          vmScan ? `Static VM analysis: ${vmScan.replace(/[^\w\s:.'()-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)}` : 'Static VM structure was unavailable.',
          recordedStatements ? `Statements recorded: ${recordedStatements[1]}.` : 'Statements recorded: zero or unavailable.',
          'Conclusion: no usable source trace was produced. This report is analysis only; no source was recovered.',
        ].join('\n') + '\n';
        return {
          bytes: Buffer.from(report, 'utf8'),
          mode: 'vm_analysis_report',
          version: matched[1],
          sandboxed: true,
          completeness: 'analysis-only',
          analysisSummary: summary,
        };
      }
      throw failure('LURAPH_V15_NO_TRACE');
    }
    const partial = /\berror\s*\(\s*["']devirt:|\bdevirt:\s*(?:could not lift|unlifted)/i.test(text);
    return {
      bytes: Buffer.from(text, 'utf8'),
      mode: traceOnly ? 'behavior_trace' : partial ? 'partial_candidate' : 'candidate',
      version: matched[1],
      sandboxed: true,
      completeness: traceOnly ? 'behavior-trace-only' : partial ? 'partial' : 'not-established',
    };
  } finally {
    await fs.rm(job, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { runLuraphV15, VERSION, MAX_INPUT_BYTES, MAX_OUTPUT_BYTES };
