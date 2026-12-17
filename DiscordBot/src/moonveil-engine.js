'use strict';
// MoonVeil runtime engine (TOOLS_ROOT/MoonVeil, MIT).
//
// This engine is different in kind from every other one in this bot: it dumps
// the VM program by *executing the input* under a standalone `luau` interpreter
// with a hook on the VM entry. That is how it reaches the bytecode, and it is
// also why it is opt-in: the static engine in luauvmp.js never runs the input,
// and an operator should decide for themselves whether a machine runs submitted
// scripts. With MOONVEIL_CS_ENABLED unset this module refuses before touching
// the file.
//
// Requirements, checked rather than assumed: a built binary (`MOONVEIL_EXECUTABLE`)
// or the .NET 10 SDK plus a built MoonVeil.dll, and `luau` on PATH (or LUAU_BIN).

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { runProcess } = require('./process-runner');
const moonveil2 = require('./moonveil-v2/v2');
const cleaner = require('./moonveil-v2/clean');

const TOOLS_ROOT = path.resolve(process.env.TOOLS_ROOT || path.join(__dirname, '../..'));
const ENGINE_DIR = path.join(TOOLS_ROOT, 'MoonVeil');

const fail = (code, message) => Object.assign(new Error(message || code), { code });

function reportProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress cannot affect the engine */ }
}

/** One bounded line of whatever the CLI said, with run paths removed. */
function sanitizeCli(text) {
  return String(text)
    .replace(/\/(?:tmp|app|home)\/\S*/g, '<path>')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * What the CLI printed. A `FAILED: …` / `Unhandled …` line is the answer when
 * there is one; otherwise the last line still beats "no reason was printed",
 * because a CoreCLR or luau complaint is worth seeing even unlabelled.
 */
function cliFailure(error) {
  // stderr is where the CLI talks, but a `luau` or host complaint may land on
  // stdout, so fall back when stderr is only whitespace.
  const pick = text => String(text ?? '').split(/\r\n|\r|\n/).map(part => part.trim()).filter(Boolean);
  const lines = pick(error?.stderr);
  const said = lines.length ? lines : pick(error?.stdout);
  if (!said.length) return null;
  const named = said.find(part => /^(?:FAILED|Unhandled|Error)\b/i.test(part));
  return sanitizeCli(named || said[said.length - 1]) || null;
}

/** How the process ended, when it had nothing to say. */
function exitSummary(error) {
  const parts = [];
  if (Number.isInteger(error?.exitCode)) parts.push(`exit code ${error.exitCode}`);
  if (error?.signal) parts.push(`signal ${error.signal}`);
  return parts.join(', ');
}

function enabled(env = process.env) {
  return String(env.MOONVEIL_CS_ENABLED || '').trim() === '1';
}

/** The built CLI, as a command prefix: a published binary, or `dotnet <dll>`. */
function commandPrefix(env = process.env) {
  const published = String(env.MOONVEIL_EXECUTABLE || '').trim();
  if (published && fs.existsSync(published)) return [published];
  const explicit = String(env.MOONVEIL_DLL || '').trim();
  const candidates = [explicit].filter(Boolean);
  // The ships-with-source build output, wherever the project was placed.
  for (const base of [path.join(ENGINE_DIR, 'bin'), path.join(ENGINE_DIR, 'MoonVeil', 'bin')]) {
    for (const configuration of ['Release', 'Debug']) {
      const root = path.join(base, configuration);
      if (!fs.existsSync(root)) continue;
      for (const framework of fs.readdirSync(root).sort().reverse()) {
        candidates.push(path.join(root, framework, 'MoonVeil.dll'));
      }
    }
  }
  for (const dll of candidates) {
    if (dll && fs.existsSync(dll)) return [env.DOTNET_BIN || 'dotnet', dll];
  }
  return null;
}

/** The interpreter the engine shells out to; it must be a real executable. */
function luauBinary(env = process.env) {
  const explicit = String(env.LUAU_BIN || '').trim();
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const dir of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, 'luau');
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const dir of ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin']) {
    const candidate = path.join(dir, 'luau');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Whether this host could run the engine at all, without running it. */
function availability(env = process.env, options = {}) {
  if (!enabled(env)) return { available: false, reason: 'disabled' };
  // 2.x is read by the interpreter alone: the 1.x CLI is not in that path, so a
  // host that never built it can still read a 2.x chunk, and `not-built` there
  // would name a piece the run does not use.
  if (options.mode !== 'v2' && !commandPrefix(env)) return { available: false, reason: 'not-built' };
  if (!luauBinary(env)) return { available: false, reason: 'no-luau' };
  return { available: true, reason: null };
}

// Each run gets its own scratch directory (MOONVEIL_WORKDIR), but two runs at
// once would still compete for the same CPU and interpreter, and the CLI is a
// short-lived process: queueing keeps one submission from starving another.
let runQueue = Promise.resolve();
function exclusive(task) {
  const next = runQueue.then(task, task);
  runQueue = next.then(() => {}, () => {});
  return next;
}

function runMoonVeilRuntime(inputPath, outputPath, options = {}) {
  return exclusive(() => runMoonVeilRuntimeLocked(inputPath, outputPath, options));
}

/**
 * Run two chunks under `luau` and report whether they behaved the same.
 *
 * Every 2.x chunk here is a server-side script, so running it in this sandbox
 * is the only way to compare behaviour, and it is the same trade the 1.4.x
 * dumper already makes: the engine is opt-in for exactly this reason. Output,
 * diagnostics and exit status all have to match; paths and line numbers are
 * stripped first, because the layout is what moves them.
 */
/** The decoy head a MoonVeil build prints when it carries no program, or null. */
const DECOY_MARK = /brought to you by discord\.gg\/25ms/i;

function decoyBannerOf(run) {
  const out = String(run?.out ?? '');
  if (!DECOY_MARK.test(out)) return null;
  const head = out.split('\n').map(line => line.trim())
    .find(line => /this is|with full settings|no antitamper/i.test(line));
  return (head || 'the 25ms watermark').slice(0, 120);
}

async function runChunk(options, body, luau) {
  if (!luau) return null;
  const timeoutMs = Math.min(Number(options.timeoutMs) || 60000, 60000);
  const dir = await fs.promises.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'moonveil-2x-run-'));
  const file = path.join(dir, 'chunk.lua');
  // Only diagnostics may contain our temporary filename and source line.
  // Stdout is program data: even whitespace and path-like text must match.
  const normalizeDiagnostic = text => String(text ?? '')
    .split(file).join('<chunk>')
    .replace(/<chunk>:\d+/g, '<chunk>');
  try {
    await fs.promises.writeFile(file, body, { encoding: 'utf8', mode: 0o600 });
    const result = await (options.runProcess || runProcess)(luau, [file], {
      cwd: dir,
      timeoutMs,
      maxOutputBytes: 1024 * 1024,
      env: {
        PATH: [path.dirname(luau), '/usr/bin', '/bin'].join(path.delimiter),
        HOME: dir,
        TMPDIR: dir,
        LANG: 'C.UTF-8',
      },
      cleanupProcessGroup: true,
    });
    return { code: 0, out: String(result?.stdout ?? ''), err: normalizeDiagnostic(result?.stderr) };
  } catch (error) {
    // A failure to start, timeout, signal, or output limit is not a run of the
    // target, and two such failures must never count as matching behavior.
    if (error?.code !== 'ENGINE_EXIT' || !Number.isInteger(error.exitCode) || error.signal) return null;
    return { code: error.exitCode, out: String(error.stdout ?? ''), err: normalizeDiagnostic(error.stderr) };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Whether two runs of `luau` ended the same way: exit status, output, diagnostics. */
function sameRun(a, b) {
  if (!a || !b) return false;
  return a.code === b.code && a.out === b.out && a.err === b.err;
}

/** Run both chunks; kept for callers that have two bodies and no baseline. */
async function sameBehaviour(options, original, candidate, luau) {
  const before = await runChunk(options, original, luau);
  const after = await runChunk(options, candidate, luau);
  return sameRun(before, after);
}

/**
 * The 2.x path, and what it claims.
 *
 * It asks the chunk's own decoders for the operands behind every
 * `a.i[k] or a:j(...)` site and writes the same program with those operands
 * spelled out. The program body is not executed: only the decoder closures run,
 * and only with the literal arguments the chunk itself gives them. When a site
 * cannot be read the run refuses — a half-rewritten dispatch is a broken file,
 * not a deobfuscation.
 */
/**
 * The program written back out as Lua, or null.
 *
 * Lifting is the only delivery here that is not a machine: instructions in,
 * source out. It refuses rather than approximates — an opcode with no emitter
 * rule comes back as null, and the caller keeps what it had. What it produces is
 * proved by the caller, by running it.
 */
function tryLift(source, options = {}) {
  // Two different failures live in here and the reply has to tell them apart:
  // not being able to *read* the machine at all (`program.dump`) is a gap in the
  // reader for that build, while a program that was read and cannot be written
  // back is a missing opcode rule. The stage travels with the refusal.
  let stage = 'dump';
  let program = null;
  // How many opcode names this build has, kept outside the try because the
  // refusal is assembled in the catch: a build's naming table is what turns
  // "25 have no rule" into "ten are named, twenty-five have no rule".
  let named = 0;
  try {
    program = options.program ?? require('./moonveil-v2/program').dump(source, {
      LUAU_BIN: options.luau,
      timeoutMs: options.timeoutMs,
      tmpDir: options.tmpDir,
    });
    stage = 'emit';
    // The version the chunk names chooses the opcode table: 2.x numbers are
    // drawn per build, so a table measured on one of them says nothing about the
    // next, and applying it would emit a program that runs differently. A build
    // with no complete table refuses here rather than lifting part of itself.
    // The version is the upload's when the caller knows it and that version is
    // one a table was measured for: the passes hand the same program under
    // several spellings, and the constant pass has read the version off the file
    // that named it. A caller with only a family (`2.x`, the banner the
    // flattening rewrites) falls back to what the machine's own shape says.
    const profiles = require('./moonveil-v2/profiles');
    let detected = options.version ?? null;
    if (!detected || !profiles.profileOf(detected)) {
      const fromSource = source ? profiles.forSource(source) : null;
      if (fromSource) detected = fromSource.version;
    }
    named = Object.keys(profiles.profileOf(detected)?.names || {}).length;
    return require('./moonveil-v2/emit').liftWithReport(program, { version: detected });
  } catch (error) {
    // A refusal is information: which opcode stopped it is the difference
    // between "this engine cannot read your file" and "not yet" — and when the
    // stop was not an opcode, the reason has to travel too, or the reply says
    // "opcode an unmapped one" and names nothing at all.
    // What was read travels with the refusal: "opcode 83 has no rule" is the
    // work item, and "of 25 opcodes this build uses, 22 have none" is its size.
    // Measured from the machine's own instruction tables, not from the run, so a
    // build whose dispatcher the probe only partly reaches still reports the
    // whole program it holds.
    let read = null;
    if (program) {
      try {
        const report = require('./moonveil-v2/opcodes').inventory(source, { program });
        read = {
          held: report.held,
          executed: report.executed,
          tables: report.bodies.length,
          opcodes: report.opcodes.length,
          unnamed: report.unknown.length,
          // How many opcodes this build has a name for, which is what makes the
          // reply's numbers readable: "ten of twenty-five are named" says the
          // gap is naming, not damage.
          named,
        };
      } catch { read = null; }
    }
    return {
      source: null,
      coverage: null,
      refused: {
        code: error?.code || 'LIFT_FAILED',
        opcode: error?.opcode ?? null,
        message: sanitizeCli(error?.message || ''),
        stage,
        read,
      },
    };
  }
}

async function runConstantsPass(data, outputPath, version, options = {}) {
  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw fail('INVALID_UTF8');
  }
  const maxOutput = Math.min(Number(options.maxOutputBytes) || 8 * 1024 * 1024, 8 * 1024 * 1024);
  // `runMoonVeilRuntime` already holds the run queue, so nothing here queues
  // again: an inner wait would be waiting on the slot this call occupies.
  let result;
  try {
    result = await moonveil2.deobfuscate2(source, {
      luau: options.luau,
      timeoutMs: options.timeoutMs,
      runProcess: options.runProcess,
      tmpDir: options.tmpDir,
    });
  } catch (error) {
    if (error?.code === 'MNV_RUNTIME_UNAVAILABLE') throw error;
    // Anything this pass cannot account for is the engine gap it always was,
    // said with the same code the reply already knows how to phrase.
    throw Object.assign(fail('MNV_V2_NOT_READ', error?.message || `MoonVeil ${version}`), {
      detail: version,
      pass: typeof error?.detail === 'string' ? error.detail : null,
    });
  }
  // Reading only some of the operands is not a failure: the ones that were not
  // read stay as the chunk wrote them and the file still runs. What would be a
  // failure is a delivery where nothing at all was proved, and that is decided
  // once every candidate has had its turn.
  // Three rewrites stack here — operands, boxes, layout — and each one is only
  // worth anything if it is still the same program. The upload is run once, and
  // every candidate has to end exactly like it, down to the exit status.
  const baseline = await runChunk(options, source, options.luau);
  if (!baseline) {
    throw Object.assign(fail('MNV_RUNTIME_UNAVAILABLE', 'The {luau} interpreter could not run the submitted 2.x chunk in time.'), {
      detail: version,
    });
  }
  // A MoonVeil build can be a decoy: the chunk runs and prints the obfuscator's
  // own watermark instead of doing anything at all. No reader will ever get a
  // program out of it, so the refusal repeats what the run said rather than
  // sending the person after a gap that is not there. The watermark is the one
  // thing every decoy variant shares (`skid vm`, `fox vm`, `CFF with full
  // settings` are heads; `25ms` is the tail), and it is read from the upload's
  // own run, not from text that might merely mention it.
  const decoy = decoyBannerOf(baseline);
  if (decoy) {
    throw Object.assign(fail('MNV_DECOY_OUTPUT', 'The upload prints the MoonVeil decoy banner.'), {
      detail: version,
      banner: decoy,
    });
  }
  let code = result.code;
  let formatted = false;
  let collapsed = false;
  let linear = false;
  let dropped = false;
  if (code !== source && !sameRun(baseline, await runChunk(options, code, options.luau))) {
    // The decoded operands did not reproduce the upload. That can be a bug here
    // or a script that does not behave the same twice; either way the rewrite is
    // not shipped unproved. The chunk goes back to its own text and the steps
    // that follow are proved on their own.
    code = source;
    result.inlined = 0;
    dropped = true;
  }
  const boxed = moonveil2.collapseBoxes(code);
  if (boxed !== code && sameRun(baseline, await runChunk(options, boxed, options.luau))) {
    code = boxed;
    collapsed = true;
  }
  // With the reads folded, the two statements that install a box — the index it
  // recorded and the pointer to itself — carry nothing but the payload, so they
  // become one. The names are locals with no scope analysis behind them, which
  // is exactly why this is proved like everything else.
  const simplified = moonveil2.simplifyBoxes(code);
  if (simplified !== code && sameRun(baseline, await runChunk(options, simplified, options.luau))) {
    code = simplified;
  }
  // The operand rewrite writes each value back as `(value)` because the text it
  // lands in has no space to give. Re-emitting the chunk with real spacing
  // makes that parenthesis noise, except where it is a call rather than a group.
  const ungrouped = moonveil2.stripGroupedNumbers(code);
  if (ungrouped !== code && sameRun(baseline, await runChunk(options, ungrouped, options.luau))) {
    code = ungrouped;
  }
  // The dispatch is a binary search over the state variable, fifteen levels
  // deep. Its leaves partition the state space, so the same program reads as a
  // flat chain — but only when every condition is a comparison against a
  // literal, which is what the pass above just made true.
  const flattened = moonveil2.flattenDispatch(code);
  if (flattened !== code && sameRun(baseline, await runChunk(options, flattened, options.luau))) {
    code = flattened;
    linear = true;
  }
  // `x = cond and 417 or 918` is a branch, and it reads as one only if the
  // reader knows the middle value is a number. Spelled out it is an `if`.
  const branched = moonveil2.expandBranches(code);
  if (branched !== code && sameRun(baseline, await runChunk(options, branched, options.luau))) {
    code = branched;
  }
  // Most readable first, and the un-collapsed body is still worth laying out if
  // the collapsed one cannot be.
  for (const base of collapsed ? [code, result.code] : [code]) {
    for (const candidate of [moonveil2.structureLayout(base), moonveil2.layout(base)]) {
      if (!candidate || candidate === base) continue;
      if (!moonveil2.layoutKeepsProgram(base, candidate)) continue;
      if (!sameRun(baseline, await runChunk(options, candidate, options.luau))) continue;
      code = candidate;
      formatted = true;
      break;
    }
    if (formatted) break;
  }
  // Laid out, the chunk's dispatch is one statement per line, which is what the
  // lifter reads. If the program can be written back out as Lua at all, that is
  // a different kind of answer from a tidier machine, and it carries the same
  // proof as every other rewrite: the lifted chunk runs exactly like the upload.
  {
    // The lift is offered the same program in each spelling this pass produced,
    // because the layout is a convenience and not a requirement: a chunk that
    // reflows into something the dump prelude cannot parse (or that luau reads
    // as a different chunk) would otherwise be refused even though its own text
    // lifts. Refusal is kept from the first candidate that refused, so the
    // reply still names what stopped it.
    let lifted = null;
    let refused = null;
    for (const candidate of new Set([code, result.code, source])) {
      const attempt = tryLift(candidate, { ...options, version });
      if (!attempt?.source) { refused = refused ?? attempt.refused; continue; }
      if (!sameRun(baseline, await runChunk(options, attempt.source, options.luau))) {
        refused = refused ?? { code: 'LIFT_UNPROVED', opcode: null, message: 'the lifted chunk did not run like the upload' };
        continue;
      }
      lifted = attempt;
      break;
    }
    const proved = Boolean(lifted?.source);
    // The promise is made by the command, not by the file: `.mnv2` delivers
    // source or says why not, and so does `.mnv` when the file turned out to be
    // 2.x. A caller that runs the pass without asking for source (the tests, and
    // the internal reader) still gets what it read.
    const promisesSource = options.requested === 'v2' || options.routed === 'v2';
    if (!proved && promisesSource) {
      // Before refusing, hand back the one thing this pass can prove today: the
      // machine, cleaned and run against the upload. It is not source and it is
      // not named like source — the delivery says `machine` in the filename and
      // in the note — but "send it again after the next update" was the whole
      // answer before, and the person holding one file could do nothing with it.
      // Only when the machine was actually read: a chunk the dump failed on has
      // no machine to prove, and a chunk that needed no cleaning is not one
      // either (its `code` is the upload).
      if (code && code !== source && refused?.stage !== 'dump') {
        const machineBytes = Buffer.from(`${code.trimEnd()}\n`, 'utf8');
        if (machineBytes.length <= maxOutput) {
          reportProgress(options, 'moonveil-writing-output');
          const handle = await fs.promises.open(outputPath, 'wx', 0o600);
          try {
            await handle.writeFile(machineBytes);
          } catch (error) {
            await fs.promises.rm(outputPath, { force: true }).catch(() => {});
            throw error;
          } finally {
            await handle.close();
          }
          return {
            outputPath,
            size: machineBytes.length,
            provider: 'local',
            engine: 'moonveil-2x',
            partialAnalysis: true,
            partialKind: 'moonveil-machine',
            // The machine is the machine: it is offered as its own artifact and
            // carries the refusal that explains why the source could not be
            // written, so the two never have to be guessed apart.
            machine: true,
            refused: {
              code: refused?.code ?? 'LIFT_FAILED',
              opcode: refused?.opcode ?? null,
              read: refused?.read ?? null,
            },
          };
        }
      }
      // Nothing could be read out of the machine at all: that is the reader
      // failing on this build, and it is said as such rather than as a missing
      // opcode rule.
      if (refused?.stage === 'dump' || refused?.code === 'LIFT_FAILED') {
        throw Object.assign(fail('MNV_V2_NOT_READ', 'This build\'s machine could not be read.'), {
          detail: version,
          pass: refused?.message || null,
          reason: refused?.code ?? 'LIFT_FAILED',
        });
      }
      // The machine was read and the program could not be written back: that is
      // a missing opcode rule, and `.mnv2` refuses rather than hand back the
      // machine under a different name.
      throw Object.assign(fail('MNV_V2_NOT_LIFTED', 'The program could not be lifted to Lua source.'), {
        detail: version,
        opcode: refused?.opcode ?? null,
        reason: refused?.code ?? 'LIFT_FAILED',
        pass: refused?.message ?? null,
        read: refused?.read ?? null,
      });
    }
    if (proved) {
      // The lift writes the machine's own names: `r1`, `r4`, and the `, 1` its
      // loop instruction carries. Tidying is offered like every other rewrite —
      // the tidied program has to run exactly like the upload, or the lift's own
      // text is what ships.
      const tidy = require('./moonveil-v2/readable').readable(lifted.source);
      let delivered = lifted.source;
      let cleaned = [];
      if (tidy.code && tidy.code !== lifted.source
        && sameRun(baseline, await runChunk(options, tidy.code, options.luau))) {
        delivered = tidy.code;
        cleaned = tidy.steps;
      }
      const sourceBytes = Buffer.from(`${delivered.trimEnd()}\n`, 'utf8');
      if (sourceBytes.length > maxOutput) throw fail('OUTPUT_LIMIT');
      reportProgress(options, 'moonveil-writing-output');
      const handle = await fs.promises.open(outputPath, 'wx', 0o600);
      try {
        await handle.writeFile(sourceBytes);
      } catch (error) {
        await fs.promises.rm(outputPath, { force: true }).catch(() => {});
        throw error;
      } finally {
        await handle.close();
      }
      return {
        outputPath,
        size: sourceBytes.length,
        provider: 'local',
        engine: 'moonveil-2x',
        runtimeEngine: true,
        reviewWarning: true,
        moonveilV2: {
          version: result.version, sites: result.sites, inlined: result.inlined, decoders: result.decoders,
          layoutOnly: false, boxes: false, linear: false, dropped: false, formatted: true, cleaned: [],
          // The delivery is source, not a machine: no dispatch, no register
          // file, no handler states. What it covers travels with it: a branch
          // the run never reached cannot be lifted, and saying so is the
          // difference between source and a transcription of one path.
          lifted: true,
          lift: lifted.coverage,
          // Which tidying steps the delivered source carries. Empty means the
          // program shipped with the names the machine gave it, because the
          // tidier could not prove a rewrite on it.
          cleaned,
          // True when the command was `.mnv` and the file turned out to be 2.x.
          routed: options.routed === 'v2',
        },
      };
    }
  }
  // Names and control flow last: the library detours become the functions they
  // name, and each state test names the block it serves. The boxed variant goes
  // first because it is the one that reads best; it is kept only if it runs.
  const cleaningEnv = (options.env || process.env);
  const cleaningOn = !/^(0|false|no|off)$/i.test(String(cleaningEnv.MOONVEIL_CLEAN ?? '1'));
  let cleaned = [];
  if (cleaningOn) {
    // Most readable first: boxes unfolded and the dispatch structured, then
    // each of those on its own, then names only. The first one that runs like
    // the upload is the one that ships.
    for (const settings of [
      { unbox: true, deflat: true },
      { unbox: true },
      { unbox: false, deflat: true },
      { unbox: false },
    ]) {
      const candidate = cleaner.clean2(code, settings);
      if (candidate.code === code || !candidate.steps.length) continue;
      if (!sameRun(baseline, await runChunk(options, candidate.code, options.luau))) continue;
      code = candidate.code;
      cleaned = candidate.steps;
      break;
    }
  }
  const improved = formatted || collapsed || linear || result.inlined > 0 || cleaned.length > 0;
  if (!improved) {
    // Nothing was decoded, so laying the chunk out was the whole offer, and it
    // could not be proved that the laid-out chunk is still the same program.
    throw Object.assign(fail('MNV_V2_NOT_READ', 'None of what this pass could offer held up when it was run.'), {
      detail: version,
      pass: 'no rewrite could be proved',
    });
  }
  const bytes = Buffer.from(`${code.trimEnd()}\n`, 'utf8');
  if (bytes.length > maxOutput) throw fail('OUTPUT_LIMIT');
  reportProgress(options, 'moonveil-writing-output');
  const handle = await fs.promises.open(outputPath, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
  return {
    outputPath,
    size: bytes.length,
    provider: 'local',
    engine: 'moonveil-2x',
    // The decoders that produced these operands were executed; the label has
    // to keep saying a machine ran something.
    runtimeEngine: true,
    reviewWarning: true,
    moonveilV2: {
      version: result.version,
      sites: result.sites,
      inlined: result.inlined,
      decoders: result.decoders,
      // Nothing to decode is a fact about the build, not a failure: 2.0.12 and
      // 2.0.26 spell their numbers out already, and the reply must say that the
      // delivery there is the program laid out, not operands recovered.
      layoutOnly: result.layoutOnly,
      // The boxed reads (`c[2][c[1]]` is `c[3]`) are folded when the fold is
      // proved; this says whether the delivered file has them or not.
      boxes: collapsed,
      linear,
      // True when the decoded operands could not be proved and were dropped;
      // the reply counts them as not decoded.
      dropped,
      formatted,
      // Which cleanup steps the delivered file carries. Empty means the cleaner
      // could not prove a single one of them and the file is as it was.
      cleaned,
      // True when the file arrived on `.mnv`: the 2.x reader ran because the
      // file says it is 2.x, not because the command was the right one.
      routed: options.routed === 'v2',
    },
  };
}

async function runMoonVeilRuntimeLocked(inputPath, outputPath, options = {}) {
  if (!enabled(options.env || process.env)) {
    throw fail('MNV_RUNTIME_DISABLED', 'The MoonVeil runtime engine is not enabled on this host.');
  }
  const prefix = commandPrefix(options.env || process.env);
  const luau = luauBinary(options.env || process.env);
  if (!luau) {
    throw fail('MNV_RUNTIME_UNAVAILABLE', 'The MoonVeil runtime engine needs a `luau` interpreter on PATH.');
  }
  if (path.resolve(inputPath) === path.resolve(outputPath) || fs.existsSync(outputPath)) {
    throw fail('MNV_RUNTIME_FAILED', 'Input and output paths must differ and the output must not exist.');
  }
  const maxInput = Math.min(Number(options.maxInputBytes) || 4 * 1024 * 1024, 4 * 1024 * 1024);
  const maxOutput = Math.min(Number(options.maxOutputBytes) || 8 * 1024 * 1024, 8 * 1024 * 1024);
  const data = await fs.promises.readFile(inputPath);
  if (!data.length || data.length > maxInput || data.includes(0)) throw fail('INPUT_LIMIT');
  // MoonVeil 2.x is a different machine: the chunk is one `return ({ }):H()`
  // whose operands are decoded lazily, so the 1.4.x CLI has no VM table to hook
  // and no loader entry to land on. It is read by its own pass instead, which
  // needs the interpreter but not the CLI.
  // The banner is the preferred evidence, but a chunk that has been cleaned
  // arrives without it; there the shape decides, so a 2.x file is not told it is
  // not 2.x because a comment went missing.
  const version = moonveil2.versionOf(data.toString('latin1'));
  const v2 = version ? [null, version] : null;
  // The command a file arrives on is a hint, not a promise. A 2.x chunk sent to
  // `.mnv` is read by the 2.x reader and a 1.x build sent to `.mnv2` by the
  // dumper, because the file already says which machine it is and refusing it
  // only sends the reader back to try the other command. The two routes stay
  // separate files; what is shared is the decision of which one runs.
  const family = v2 ? 'v2' : 'v1';
  const requested = options.mode === 'v2' || options.mode === 'v1' ? options.mode : null;
  options = { ...options, mode: family, requested, routed: requested && requested !== family ? family : null };
  if (v2) {
    return runConstantsPass(data, outputPath, v2[1], { ...options, luau, maxOutput, prefix });
  }
  if (!prefix) {
    throw fail('MNV_RUNTIME_UNAVAILABLE', 'The MoonVeil CLI is not built on this host.');
  }

  const dir = await fs.promises.mkdtemp(path.join(options.tmpDir || os.tmpdir(), 'moonveil-runtime-'));
  let created = false;
  try {
    await fs.promises.chmod(dir, 0o700);
    // The CLI's dump scratch space is redirected into this run's directory, so
    // one submission can never read the next one's dump or the install tree.
    const work = path.join(dir, 'work');
    await fs.promises.mkdir(work, { mode: 0o700 });
    const src = path.join(dir, 'input.lua');
    await fs.promises.writeFile(src, data, { mode: 0o600 });
    const target = path.join(dir, 'result.lua');
    // The CLI dumps up to six nested layers with a 60 s budget each, so a heavy
    // artifact can legitimately take minutes; the caller's budget still wins.
    const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || 300000, 300000));
    const argv = [...prefix, src, '-o', target];
    // RLIMIT_AS is a poor fit for CoreCLR, which reserves address space eagerly,
    // and a 32 MiB RLIMIT_FSIZE kills the dump writer's process with SIGXFSZ
    // without a word on stderr — the empty failure this used to report. The
    // container's own cgroup limits are the real memory boundary.
    const sandbox = ['--as=8589934592', '--fsize=268435456', `--cpu=${Math.ceil(timeoutMs / 1000) + 1}`, '--nofile=1024', '--'];
    const prlimit = ['/usr/bin/prlimit', '/bin/prlimit'].find(candidate => fs.existsSync(candidate));
    const command = prlimit || argv[0];
    const args = prlimit ? [...sandbox, ...argv] : argv.slice(1);
    const env = {
      PATH: [path.dirname(luau), '/usr/bin', '/bin'].join(path.delimiter),
      HOME: dir,
      TMPDIR: dir,
      DOTNET_CLI_HOME: dir,
      DOTNET_NOLOGO: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      LANG: 'C.UTF-8',
      MOONVEIL_WORKDIR: work,
    };
    try {
      await (options.runProcess || runProcess)(command, args, {
        cwd: work, cleanupProcessGroup: true, timeoutMs, maxOutputBytes: 256 * 1024, env,
      });
    } catch (error) {
      // The CLI prints `FAILED: <reason>` on stderr. That line is the difference
      // between "this build is broken" and "this input is not a MoonVeil VM",
      // so it travels with the failure instead of disappearing into a log.
      if (error.code === 'ETIMEDOUT') throw error;
      const said = cliFailure(error);
      const status = exitSummary(error);
      // "no reason was printed" is only acceptable when the process really
      // printed nothing *and* we can say how it died.
      const detail = [status, said].filter(Boolean).join(': ') || 'the CLI exited without a status or a message';
      throw Object.assign(fail('MNV_RUNTIME_FAILED', said || `The deobfuscator failed (${detail}).`),
        { detail, cliExit: error.exitCode, cliSignal: error.signal });
    }
    const stat = await fs.promises.lstat(target).catch(() => null);
    if (!stat?.isFile() || !stat.size) {
      throw Object.assign(fail('MNV_RUNTIME_FAILED', 'The engine exited 0 but wrote no source.'),
        { detail: 'exit code 0 with no output file' });
    }
    if (stat.size > maxOutput) throw fail('OUTPUT_LIMIT');
    const source = await fs.promises.readFile(target);
    if (source.length > maxOutput) throw fail('OUTPUT_LIMIT');
    if (source.equals(data)) throw fail('MNV_RUNTIME_FAILED', 'The engine returned its input unchanged.');
    reportProgress(options, 'moonveil-writing-output');
    const handle = await fs.promises.open(outputPath, 'wx', 0o600);
    created = true;
    try { await handle.writeFile(source); } finally { await handle.close(); }
    return {
      outputPath, size: source.length, provider: 'local', engine: 'moonveil-runtime',
      // The input was executed to get here; the result must not be presented as
      // a static reconstruction.
      runtimeEngine: true, reviewWarning: true,
      // True when the file arrived on `.mnv2` and the dumper ran because the file
      // is a 1.x build.
      routed: options.routed === 'v1',
    };
  } catch (error) {
    if (created) await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    if (['INPUT_LIMIT', 'OUTPUT_LIMIT', 'ETIMEDOUT', 'MNV_RUNTIME_UNAVAILABLE', 'MNV_RUNTIME_DISABLED', 'MNV_RUNTIME_FAILED'].includes(error.code)) throw error;
    if (['ENOENT', 'EACCES'].includes(error.code)) throw fail('MNV_RUNTIME_UNAVAILABLE');
    throw fail('MNV_RUNTIME_FAILED', 'The MoonVeil runtime engine failed.');
  } finally {
    // The run directory holds the copy of the input, the recovered source and
    // the dump scratch space; all of it goes.
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Which reply a 2.x delivery gets.
 *
 * The three cases are what actually happened, not what the build is: a chunk
 * with no operands can still come back folded but un-laid-out when reflowing it
 * would change the program, and the reply has to say that rather than claim a
 * layout that did not happen.
 */
function v2Note(info) {
  // A lifted delivery is not a tidier machine: it has no dispatch, no register
  // file and no handler states, so it is described as source and nothing else.
  if (info.lifted) {
    const unseen = info.lift?.unseen ?? 0;
    // The lifted file is written from the machine's registers, and the tidier is
    // the only thing that gives the file names a reader would use. Saying which
    // steps it proved is the difference between "source" and "registers with
    // nicer indentation".
    const tidied = Array.isArray(info.cleaned) ? info.cleaned : [];
    const naming = !tidied.length
      ? ' It still carries the names the machine gave its registers: the tidier could not prove a rewrite on this program.'
      : [
          tidied.includes('register-names') ? ' The registers are named for what they hold (`i`, `index`, `value`), not for the slot number.' : '',
          tidied.includes('loop-declarations') || tidied.includes('unused-locals')
            ? ' The slots nothing reads are not declared.'
            : '',
          tidied.includes('unit-for-step') ? ' The `, 1` the machine carries on a numeric loop is not written out.' : '',
          tidied.includes('inline-temporaries') ? ' A register that only ever held a library function or a literal is written where it was read.' : '',
        ].filter(Boolean).join('');
    return {
      key: unseen > 0 ? 'status_mnv_v2_source_partial' : 'status_mnv_v2_source',
      params: { version: info.version, unseen, complete: info.lift?.complete ?? 0, naming },
    };
  }
  // The cleaner is the last thing to touch the file and the only thing that
  // gives its names back, so the reply has to say whether it ran at all.
  const steps = Array.isArray(info.cleaned) ? info.cleaned : [];
  const naming = !steps.length
    ? ' The cleanup pass could not prove a single rewrite on this build, so the file is exactly what the earlier steps produced.'
    : [
        steps.includes('globals') || steps.includes('reads')
          ? ' Its library detours are written out as the functions they name (`bit32.bxor` instead of the `getfenv()` hop).'
          : '',
        steps.includes('states') ? ' Each state test is labelled by the block it serves instead of by an interval.' : '',
        steps.includes('names') ? ' Locals are named after the value they were proved to hold.' : '',
        steps.includes('boxes') ? ' The boxes the chunk wraps its ring in are gone, so the values are the values.' : '',
        steps.includes('deflat') ? ' The handler states whose graph could be read are folded back into the loops and branches they spell, and the ones that could not stay as state tests.' : '',
      ].filter(Boolean).join('');
  if (info.layoutOnly && !info.formatted) {
    return { key: 'status_mnv_v2_folded', params: { version: info.version, naming } };
  }
  if (info.layoutOnly) {
    return { key: 'status_mnv_v2_layout', params: { version: info.version, naming } };
  }
  return {
    key: 'status_mnv_v2_constants',
    params: { version: info.version, inlined: info.inlined, sites: info.sites, naming },
  };
}

module.exports = { runMoonVeilRuntime, runConstantsPass, sameBehaviour, runChunk, v2Note, tryLift, availability, commandPrefix, luauBinary, enabled, cliFailure, exitSummary, decoyBannerOf, ENGINE_DIR };
