'use strict';

// Static 25ms macro reconstruction as a reading aid. The input and the output
// are parsed, never executed. The result is still a VM: this only repairs the
// operator macros the emitter's unparser writes, so the file becomes parseable
// Lua again. It is not devirtualization and not recovered source.
const fs = require('node:fs/promises');
const path = require('node:path');
const { runProcess } = require('./process-runner');

const MAX_INPUT = 2 * 1024 * 1024;
const HEADER = '-- 25ms macro reconstruction only: the operator macros were rewritten, the program is still a VM.\n' +
  '-- This is not devirtualization or original source; behavior is unverified.\n';
const RECOVERED_HEADER = '-- 25ms recovered source: operator macros normalized, then the vendored Prometheus engine\n' +
  '-- folded and restructured the VM (the Strong preset\'s AntiTamper prelude is removed when present).\n' +
  '-- Static analysis only — the payload was never executed, and behavior is not proven equivalent.\n' +
  '-- Verify before use; do not execute untrusted output.\n';

const STRING_TABLE_HEADER = '-- 25ms recovered source: static string-table decode (table lookups\n'
  + '-- inlined, split strings joined, cipher strings decrypted) by the bundled\n'
  + '-- Python decoder. Static analysis only — the payload was never executed,\n'
  + '-- and behavior is not proven equivalent. Verify before use.\n';
const NORMALIZED_HEADER = '-- 25ms normalized source: operator macros rewritten by the static\n'
  + '-- rewriter; the vendored engine declined this variant, so this is its\n'
  + '-- rewriter output rather than an engine decompilation.\n'
  + '-- Static analysis only — the payload was never executed, and behavior is\n'
  + '-- not proven equivalent. Verify before use.\n';

function reportProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress must not affect reconstruction */ }
}

// Every refusal reports a fixed reason token through options.onRefusal —
// never file content, never engine text — so callers can tell the user why
// an input was rejected instead of a generic failure. The return value stays
// null: a refusal is a refusal.
async function reconstruct25ms(input, destination, options = {}) {
  const refuse = (reason) => {
    try { if (typeof options.onRefusal === 'function') options.onRefusal(reason); } catch { /* diagnostics never change the refusal */ }
    return null;
  };
  input = path.resolve(input);
  destination = path.resolve(destination);
  if (input === destination) return refuse('same-path');
  const toolsRoot = process.env.TOOLS_ROOT || path.resolve(__dirname, '../..');
  const tool = path.join(toolsRoot, '25ms', 'normalize-macros.js');
  const deadline = Date.now() + Math.min(options.timeoutMs || 20000, 20000);
  const remaining = () => Math.max(1, deadline - Date.now());
  let workDir;
  try {
    reportProgress(options, '25ms-inspecting');
    const original = await fs.lstat(input);
    if (!original.isFile() || original.size <= 0) return refuse('input-unreadable');
    if (original.size > MAX_INPUT) return refuse('input-limit');
    const source = await fs.readFile(input, 'utf8');
    // The tool itself checks the banner, but rejecting early keeps the refusal
    // cost at zero for inputs of other families.
    if (!/^\s*--\[\[[^\]]{0,256}discord\.gg\/25ms[^\]]{0,256}(?:--)?\]\]/i.test(source)) return refuse('banner-missing');
    // Runtime opt-in: only with SAFE_MODE off and ZIGZAG_25MS_RUNTIME=1 does the
    // vendored tracer execute the upload (under a Luau CLI with no io or network
    // libraries) to recover the program. A dump that did not pass its compile
    // check never leaves devirtualize, and any failure falls through to the
    // static macro reconstruction below — the honest fallback, never a claim.
    const env = options.env || process.env;
    if (String(env.ZIGZAG_25MS_RUNTIME || '').trim() === '1' && String(env.SAFE_MODE || '').trim() === '0') {
      try {
        reportProgress(options, '25ms-devirtualizing');
        const { devirtualize } = require(path.join(toolsRoot, '25ms', 'devirtualize.js'));
        const runtimeResult = await devirtualize(input, destination, {
          env,
          timeoutMs: options.timeoutMs,
          luauBin: env.ZIGZAG_25MS_LUAU_BIN || env.LUAU_BIN || '',
          onProgress: options.onProgress,
        });
        if (runtimeResult) return runtimeResult;
      } catch { /* a failed trace never blocks the static reconstruction */ }
    }
    workDir = await fs.mkdtemp(path.join(path.dirname(destination), '25ms-'));
    const candidate = path.join(workDir, 'candidate.lua');
    reportProgress(options, '25ms-normalizing');
    try {
      await runProcess(process.execPath, [tool, input, candidate], {
        cwd: workDir,
        timeoutMs: remaining(),
        maxOutputBytes: 16384,
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOME: workDir,
          TMPDIR: workDir,
          LANG: 'C.UTF-8',
          NODE_PATH: path.join(toolsRoot, 'DiscordBot', 'node_modules'),
        },
      });
    } catch (error) {
      // The rewriter prints one fixed line per refusal class; classify only
      // against those known lines and never echo its text to the user.
      const detail = String(error?.stderr || error?.message || '');
      if (error?.code === 'ETIMEDOUT' || Date.now() >= deadline) return refuse('timeout');
      if (/No supported macro calls/.test(detail)) return refuse('no-macros');
      if (/Unsupported macro form|Unsafe macro reference|Duplicate macro|binding/i.test(detail)) return refuse('unsupported-macro');
      if (/banner/i.test(detail)) return refuse('banner-missing');
      return refuse('rewriter-failed');
    }
    if (Date.now() >= deadline) return refuse('timeout');
    const produced = await fs.lstat(candidate);
    if (!produced.isFile() || !produced.size || produced.size > MAX_INPUT) return refuse('invalid-output');
    const text = await fs.readFile(candidate, 'utf8');
    reportProgress(options, '25ms-validating');
    if (!text.trim() || text.includes('\0')) return refuse('invalid-output');
    // Every consumed macro call must be gone; a surviving call means the tool
    // accepted a form it did not actually rewrite.
    if (/_25ms(?:LE|GR|LEEQ|GREQ|UNEQ|EQ|NOT|LEN|OR|AND|WHILE|REPEAT|IF|ELSEIF|INDEX)\s*\(/.test(text)) return refuse('unsupported-macro');
    await fs.writeFile(destination, HEADER + text, { encoding: 'utf8', mode: 0o600 });
    return { outputPath: destination, size: Buffer.byteLength(HEADER + text), method: 'macro-reconstruction' };
  } catch {
    await fs.rm(destination, { force: true }).catch(() => {});
    return refuse('internal');
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Prometheus Strong prepends an AntiTamper preamble: an error function, a
// randomized junk block, and a final `if not <flag> then <err>() end` guard.
// The recovered program starts right after that guard. Strip only when all
// three signals are present — the guard, its error-only callee, and the
// preamble's environment/random fingerprints — so a program that merely
// contains a guard-shaped statement never loses its own leading code.
function stripAntitamperPrelude(code) {
  const guard = /if not (\w+) then\r?\n\s*(\w+)\(\)\r?\nend\r?\n/.exec(code);
  if (!guard) return code;
  const callee = guard[2];
  const prefix = code.slice(0, guard.index);
  if (!new RegExp(`local function ${callee}\\(\\)\\r?\\n\\s*error\\(`).test(prefix)) return code;
  if (!/getfenv|math\.random/.test(prefix)) return code;
  return code.slice(guard.index + guard[0].length);
}

// Run the vendored engine (WeAreDevs-Deobfuscator/bot-adapter.js) as a child
// process on inputPath and return its output text, or null on any failure.
// noDetect skips the engine's Prometheus detector — only legitimate when the
// file's own banner already proved the family.
async function runEngineAdapter(inputPath, destinationDir, noDetect, options = {}) {
  const toolsRoot = process.env.TOOLS_ROOT || path.resolve(__dirname, '../..');
  const adapter = path.join(toolsRoot, 'WeAreDevs-Deobfuscator', 'bot-adapter.js');
  // The child runs with cwd inside destinationDir, so the input must be
  // absolute or the adapter would resolve it against its own workdir.
  const absoluteInput = path.resolve(inputPath);
  let workDir;
  try {
    workDir = await fs.mkdtemp(path.join(destinationDir, '25mseng-'));
    const engineOut = path.join(workDir, 'recovered.lua');
    // The adapter refuses to overwrite (flag 'wx'), so it gets a fresh path.
    const args = [adapter, absoluteInput, engineOut];
    if (noDetect) args.push('--no-detect');
    await runProcess(process.execPath, args, {
      cwd: workDir,
      timeoutMs: Math.min(Number(options.timeoutMs) || 20000, 30000),
      maxOutputBytes: 16384,
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: workDir,
        TMPDIR: workDir,
        LANG: 'C.UTF-8',
      },
    });
    const text = await fs.readFile(engineOut, 'latin1');
    if (!text.trim() || text.includes('\0') || Buffer.byteLength(text, 'latin1') > MAX_INPUT * 4) return null;
    return text;
  } catch {
    return null;
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Gate engine output: drop the Strong AntiTamper prelude, prepend the honest
// caveat header, and require an independent parse before anything replaces
// the file on disk. Returns null when the output does not survive the gate.
function gateRecovered(engineText, header = RECOVERED_HEADER) {
  const stripped = stripAntitamperPrelude(engineText);
  if (!stripped.trim() || stripped.includes('\0')) return null;
  const final = header + stripped;
  const luaparse = require('luaparse');
  for (const luaVersion of ['5.1', '5.3']) {
    try { luaparse.parse(final, { luaVersion }); break; } catch (error) {
      if (luaVersion === '5.3') return null;
    }
  }
  return { final, stripped, antitamperStripped: stripped.length !== engineText.length };
}

// The bundled Python string-table decoder (25ms/deob-src): inlines table
// lookups, joins split strings and decrypts cipher strings — statically.
// Returns the .deob.lua text or null (missing python3, other variant, or a
// structure this decoder does not know); the caller falls back to the engine.
async function runPythonDeob(inputPath, destinationDir, options = {}) {
  const script = path.resolve(__dirname, '../../25ms/deob-src/deob.py');
  let workDir;
  try {
    workDir = await fs.mkdtemp(path.join(destinationDir, '25mspy-'));
    // Run on a neutral copy: the decoder echoes the input path on stdout,
    // and the sandbox output scan refuses any text carrying repo paths.
    const localInput = path.join(workDir, 'input.lua');
    await fs.copyFile(path.resolve(inputPath), localInput);
    await runProcess('python3', ['-I', script, 'input.lua', '-o', '.'], {
      cwd: workDir,
      timeoutMs: Math.min(Number(options.timeoutMs) || 20000, 30000),
      maxOutputBytes: 65536,
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: workDir,
        TMPDIR: workDir,
        LANG: 'C.UTF-8',
      },
    });
    const text = await fs.readFile(path.join(workDir, 'input.deob.lua'), 'latin1');
    if (!text.trim() || text.includes('\0') || Buffer.byteLength(text, 'latin1') > MAX_INPUT * 4) return null;
    return text;
  } catch {
    return null;
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// The bundled decoder exposes this phrase both in ordinary protected samples
// and in Strong's VM dispatch table. Only the Strong fingerprint stores the
// error function and tripwire as separate constants before an indirect call;
// matching the phrase alone incorrectly diverted ordinary samples to the
// weaker engine path. Keep that specific variant on the engine path so its
// AntiTamper prelude can be stripped and checked.
function hasStrongAntiTamper(source) {
  return /\b\w+\s*=\s*["']error["']\s*;?\s*\n\s*\w+\s*=\s*["']I meow a lot!["']\s*;?[\s\S]{0,160}\b\w+\s*=\s*\w+\s*\(\s*\w+\s*\)/.test(source);
}

function codedRefusal(refusal) {
  // Fixed codes only — each maps to a specific, safe user-facing message
  // in the bot and in ZigZag instead of the generic engine failure.
  const codes = {
    'banner-missing': 'TWENTYFIVE_MS_BANNER',
    'no-macros': 'TWENTYFIVE_MS_NO_MACROS',
    'unsupported-macro': 'TWENTYFIVE_MS_UNSUPPORTED',
    'rewriter-failed': 'TWENTYFIVE_MS_UNSUPPORTED',
    'timeout': 'ETIMEDOUT',
  };
  const error = new Error('25ms reconstruction unavailable.');
  error.code = codes[refusal] || 'ENGINE_FAILED';
  if (refusal) error.reason = refusal;
  return error;
}

// The full static chain the .25ms command and the .deobf button run:
// normalize the emitter's macros (reconstruct25ms), then hand the normalized
// VM to the vendored Prometheus engine, then drop the Strong AntiTamper
// prelude. When the rewriter has nothing to work with — the banner is
// missing, or this Prometheus generation has no macro pass — the engine gets
// the file directly instead: its detector is the family check, and a banner
// that already proved the family lets the detector be skipped. Everything is
// static — no payload execution in any SAFE_MODE — and any engine failure
// falls back to the normalized VM rather than a claim.
async function recoverSourceFile(input, destination, options = {}) {
  let refusal = null;
  const base = await reconstruct25ms(input, destination, {
    ...options,
    onRefusal: (reason) => { refusal = reason; },
  });
  const destinationDir = path.dirname(destination);
  const decodePython = options.pythonDeob || runPythonDeob;
  if (!base) {
    if (['banner-missing', 'no-macros', 'unsupported-macro', 'rewriter-failed'].includes(refusal)) {
      // The Python string-table decoder first: it decrypts strings the VM
      // engine cannot, and its structure check is its own family filter.
      const decoded = await decodePython(input, destinationDir, options);
      const pyGated = decoded && !hasStrongAntiTamper(decoded) && gateRecovered(decoded, STRING_TABLE_HEADER);
      if (pyGated) {
        await fs.writeFile(destination, pyGated.final, { encoding: 'latin1', mode: 0o600 });
        return {
          outputPath: destination,
          size: Buffer.byteLength(pyGated.final, 'latin1'),
          method: 'string-table-recovery',
          decoder: 'python25ms',
        };
      }
      // One direct engine attempt with detection ON: the engine's detector
      // is the family check. Skipping it would let any parseable banner'd
      // file through, so a decline here is final — the refusal below stands.
      const text = await runEngineAdapter(input, destinationDir, false, options);
      const gated = text && gateRecovered(text);
      if (gated) {
        await fs.writeFile(destination, gated.final, { encoding: 'latin1', mode: 0o600 });
        return {
          outputPath: destination,
          size: Buffer.byteLength(gated.final, 'latin1'),
          method: 'static-source-recovery',
          antitamperStripped: gated.antitamperStripped,
          engineDirect: true,
        };
      }
    }
    throw codedRefusal(refusal);
  }
  if (base.method !== 'macro-reconstruction') return base;
  // Normalized input: give the Python decoder the macro-free program too —
  // it decrypts what the engine would leave as cipher calls.
  const decoded = await decodePython(destination, destinationDir, options);
  const pyGated = decoded && !hasStrongAntiTamper(decoded) && gateRecovered(decoded, STRING_TABLE_HEADER);
  if (pyGated) {
    await fs.writeFile(destination, pyGated.final, { encoding: 'latin1', mode: 0o600 });
    return {
      ...base,
      method: 'string-table-recovery',
      size: Buffer.byteLength(pyGated.final, 'latin1'),
      decoder: 'python25ms',
    };
  }
  const text = await runEngineAdapter(destination, destinationDir, false, options);
  const gated = text && gateRecovered(text);
  if (!gated) {
    // The engine declined its own input: hand back the rewriter's output,
    // but label it for what it is — a macro normalization, not a full
    // recovery — so nothing on disk claims more than the chain achieved.
    const normalized = await fs.readFile(destination, 'latin1');
    if (!normalized.startsWith(NORMALIZED_HEADER)) {
      const labeled = NORMALIZED_HEADER + normalized;
      await fs.writeFile(destination, labeled, { encoding: 'latin1', mode: 0o600 });
      return { ...base, size: Buffer.byteLength(labeled, 'latin1'), engineDeclined: true };
    }
    return { ...base, engineDeclined: true };
  }
  await fs.writeFile(destination, gated.final, { encoding: 'latin1', mode: 0o600 });
  return {
    ...base,
    method: 'static-source-recovery',
    size: Buffer.byteLength(gated.final, 'latin1'),
    antitamperStripped: gated.antitamperStripped,
  };
}

module.exports = { reconstruct25ms, recoverSourceFile, stripAntitamperPrelude };
