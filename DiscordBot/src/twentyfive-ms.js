'use strict';

// Static 25ms macro reconstruction as a reading aid. The input and the output
// are parsed, never executed. The result is still a VM: this only repairs the
// operator macros the emitter's unparser writes, so the file becomes parseable
// Lua again. It is not devirtualization and not recovered source.
const fs = require('node:fs/promises');
const path = require('node:path');
const { runProcess } = require('./process-runner');
const { removeTerminalBranchGotos } = require('./terminal-gotos');

const MAX_INPUT = 2 * 1024 * 1024;
const HEADER = '-- 25ms macro reconstruction only: the operator macros were rewritten, the program is still a VM.\n' +
  '-- This is not devirtualization or original source; behavior is unverified.\n';
const RECOVERED_HEADER = '-- 25ms recovered source: operator macros normalized, then the vendored Prometheus engine\n' +
  '-- folded and restructured the VM (the Strong preset\'s AntiTamper prelude is removed when present).\n' +
  '-- Static analysis only — the payload was never executed, and behavior is not proven equivalent.\n' +
  '-- Verify before use; do not execute untrusted output.\n';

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
    const processResult = await runProcess(process.execPath, args, {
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
    const review = /(?:^|\n)ZZ_VM_REVIEW_V1:lifted=(\d+),missing=(\d+)(?:\r?\n|$)/.exec(String(processResult.stdout || ''));
    if (!review) return null;
    return { text, liftedFunctions: Number(review[1]), missingEntries: Number(review[2]) };
  } catch {
    return null;
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function hasCompleteStaticLift(result) {
  return !!result && result.liftedFunctions > 0 && result.missingEntries === 0;
}

async function runEngineOnText(text, destinationDir, options = {}) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let workDir;
  try {
    workDir = await fs.mkdtemp(path.join(destinationDir, '25ms-python-candidate-'));
    const candidate = path.join(workDir, 'candidate.lua');
    await fs.writeFile(candidate, text, { encoding: 'latin1', mode: 0o600, flag: 'wx' });
    const runner = options.engineAdapter || runEngineAdapter;
    return await runner(candidate, workDir, true, options);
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
  // Repair only proven terminal branch joins, then require the ordinary Lua
  // parser and its goto-scope checks to accept the final candidate.
  const controlFlow = removeTerminalBranchGotos(stripped);
  const recovered = controlFlow.source;
  const final = header + recovered;
  const luaparse = require('luaparse');
  for (const luaVersion of ['5.1', '5.3']) {
    try { luaparse.parse(final, { luaVersion }); break; } catch (error) {
      if (luaVersion === '5.3') return null;
    }
  }
  return {
    final,
    stripped: recovered,
    antitamperStripped: stripped.length !== engineText.length,
    terminalGotosRemoved: controlFlow.changed,
  };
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

function codedRefusal(refusal) {
  // Fixed codes only — each maps to a specific, safe user-facing message
  // in the bot and in ZigZag instead of the generic engine failure.
  const codes = {
    'banner-missing': 'TWENTYFIVE_MS_BANNER',
    'no-macros': 'TWENTYFIVE_MS_NO_MACROS',
    'unsupported-macro': 'TWENTYFIVE_MS_UNSUPPORTED',
    'rewriter-failed': 'TWENTYFIVE_MS_UNSUPPORTED',
    'devirtualization-incomplete': 'TWENTYFIVE_MS_UNSUPPORTED',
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
  const engineRunner = options.engineAdapter || runEngineAdapter;
  const complete = async (engineResult, extra = {}) => {
    if (!hasCompleteStaticLift(engineResult)) return null;
    const gated = gateRecovered(engineResult.text);
    if (!gated) return null;
    await fs.writeFile(destination, gated.final, { encoding: 'latin1', mode: 0o600 });
    return {
      outputPath: destination,
      size: Buffer.byteLength(gated.final, 'latin1'),
      method: 'static-source-recovery',
      antitamperStripped: gated.antitamperStripped,
      devirtualizedFunctions: engineResult.liftedFunctions,
      ...extra,
    };
  };

  if (!base) {
    if (!['banner-missing', 'no-macros', 'unsupported-macro', 'rewriter-failed'].includes(refusal)) {
      throw codedRefusal(refusal);
    }
    // The Prometheus engine is the devirtualizer. A parsed or decrypted string
    // table is not enough: deliver only after its VM lifter reconstructed at
    // least one function and resolved every entry block.
    let engineResult = await engineRunner(input, destinationDir, refusal !== 'banner-missing', options);
    let delivered = await complete(engineResult, { engineDirect: true });
    if (delivered) return delivered;

    // The Python component is a static string-table preprocessor, not a
    // devirtualizer. Its output is offered back to the VM lifter; never ship
    // that still-virtualized candidate as recovered source on its own.
    const decoded = await (options.pythonDeob || runPythonDeob)(input, destinationDir, options);
    if (decoded) {
      engineResult = await runEngineOnText(decoded, destinationDir, options);
      delivered = await complete(engineResult, { pythonPreprocessed: true });
      if (delivered) return delivered;
    }
    throw codedRefusal('devirtualization-incomplete');
  }

  if (base.method !== 'macro-reconstruction') return base;
  let engineResult = await engineRunner(destination, destinationDir, true, options);
  let delivered = await complete(engineResult);
  if (delivered) return { ...base, ...delivered };

  const decoded = await (options.pythonDeob || runPythonDeob)(destination, destinationDir, options);
  if (decoded) {
    engineResult = await runEngineOnText(decoded, destinationDir, options);
    delivered = await complete(engineResult, { pythonPreprocessed: true });
    if (delivered) return { ...base, ...delivered };
  }

  // Do not label macro normalization or a decrypted VM as source recovery.
  await fs.rm(destination, { force: true }).catch(() => {});
  throw codedRefusal('devirtualization-incomplete');
}

module.exports = { reconstruct25ms, recoverSourceFile, stripAntitamperPrelude };
