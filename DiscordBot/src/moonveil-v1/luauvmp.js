'use strict';
// `.mnv` is the vendored MoonVeil 1.4.5 deobfuscator and `.mnv2` the 2.x reader.
//
// Who reads a file, in order:
//
//   1. The two third-party projects vendored under MoonVeil/external/. They are
//      the first reader: axom exports a candidate for the v1./2. families, and
//      Nonition's 2.1.0 analyzer returns the constants, VM layout, prototypes
//      and opcode handlers behind the loader. Both are static; neither runs the
//      upload, so no interpreter and no `luau` are needed to answer.
//   2. This bot's own reader (the upstream MoonVeil CLI for 1.x, the 2.x pass for
//      2.x). It is what proves a delivery: it dumps the machine and runs it
//      against the upload. It is asked when the vendored tools produce no
//      candidate, and its result is the one that carries a behavioural proof.
//
// The order is a deliberate change (2026-11-16, at the repository owner's
// direction): the vendored files replace the old engine as the first answer, so a
// MoonVeil upload is not answered with "here is the machine, unread" when axom
// can hand back a readable candidate. `MOONVEIL_PRIMARY_TOOLS=0` puts the old
// reader first again, and `MOONVEIL_EXTERNAL_ANALYSIS=0` takes the vendored tools
// out entirely.
//
// Nothing here renames a third-party result into our own. Whatever the vendored
// tools produce travels behind a banner naming the tool, its commit and its own
// status, and `.inspectionOnly` keeps it out of the source-branding path.

const fs = require('node:fs');
const { runMoonVeilRuntime, availability, sameBehaviour, luauBinary, enabled: runtimeEnabled } = require('../moonveil-engine');
const { versionOf } = require('../moonveil-v2/v2');
const fail = code => Object.assign(new Error(code), { code });

function reportProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress cannot affect the engine */ }
}

/**
 * Enough of the upload to name its family without reading all of it: 2.x is
 * recognised by its head (`return({`) together with how it closes, and a chunk
 * can be far larger than either window.
 */
async function familySample(inputPath) {
  let handle;
  try {
    handle = await fs.promises.open(inputPath, 'r');
    const { size } = await handle.stat();
    const span = 8192;
    const head = Buffer.alloc(Math.min(span, size));
    await handle.read(head, 0, head.length, 0);
    const tailLength = Math.min(span, size);
    const tail = Buffer.alloc(tailLength);
    if (tailLength) await handle.read(tail, 0, tail.length, Math.max(0, size - tailLength));
    return `${head.toString('latin1')}\n${tail.toString('latin1')}`;
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The vendored tools read first unless an operator says otherwise. */
function primaryTools(env = process.env) {
  const flag = String(env.MOONVEIL_PRIMARY_TOOLS ?? '').trim().toLowerCase();
  if (!flag) return true;
  return !['0', 'false', 'no', 'off'].includes(flag);
}

// The four answers the old reader can give that another tool may speak to: "no
// interpreter here", "the runtime is switched off", and the two ways the reader
// itself comes back empty. A malformed input, a size limit or a delivery failure
// are not among them — another tool cannot turn those into a reading.
const ANSWERABLE = new Set(['MNV_RUNTIME_UNAVAILABLE', 'MNV_RUNTIME_DISABLED', 'MNV_V2_NOT_READ', 'MNV_V2_NOT_LIFTED']);

function externalBudget(options) {
  // The caller's own budget is the ceiling: a reader that outlives the command
  // it was answering for is a hang, not an answer.
  return Math.min(
    Number(options.externalTimeoutMs) || 90000,
    Number(options.timeoutMs) || 90000,
  );
}

/**
 * Does the candidate behave like the upload?
 *
 * A candidate is a third party's reading and nobody has proved it. Running both
 * under `luau` is the same test this bot uses for its own deliveries, and it is
 * the one fact that separates "this is a lead" from "this prints what the upload
 * prints". It is skipped — not guessed — when the runtime is off or there is no
 * interpreter, because executing a submission is an operator decision.
 */
async function verifyCandidate(candidateText, inputPath, options, env) {
  reportProgress(options, 'moonveil-candidate-verification');
  if (!runtimeEnabled(env)) return { status: 'skipped', reason: 'runtime-disabled' };
  const luau = luauBinary(env);
  if (!luau) return { status: 'skipped', reason: 'no-luau' };
  let upload;
  try {
    upload = await fs.promises.readFile(inputPath, 'utf8');
  } catch {
    return { status: 'skipped', reason: 'unreadable' };
  }
  try {
    const same = await sameBehaviour(
      { tmpDir: options.tmpDir, timeoutMs: Math.min(Number(options.timeoutMs) || 30000, 45000) },
      upload, candidateText, luau,
    );
    return { status: same ? 'same' : 'differs' };
  } catch (error) {
    return { status: 'failed', reason: error?.code || 'run-failed' };
  }
}

/** Ask the vendored tools once, and only once, per submission. */
function adviser(inputPath, options, env) {
  const external = require('../moonveil-v2/external-analysis');
  let asked = null;
  let failure = null;
  return {
    external,
    /** Why the vendored tools produced nothing, when they were asked and failed. */
    failure: () => failure,
    async ask() {
      if (asked) return asked;
      asked = external
        .advise(inputPath, {
          env,
          tmpDir: options.tmpDir,
          timeoutMs: externalBudget(options),
          tools: options.externalTools,
        })
        .catch(error => {
          failure = error;
          return null;
        });
      return asked;
    },
  };
}

/**
 * Deliver what the vendored tools produced, or hand back the reader's own
 * refusal. `source` is `primary` when they were asked first and `fallback` when
 * the old reader had already come back empty.
 */
async function deliver(advised, outputPath, inputPath, source, external, error) {
  let written;
  try {
    written = await external.deliver(advised, outputPath, { inputPath });
  } catch (deliveryError) {
    // A delivery problem is not a deobfuscation: keep the reader's own answer.
    if (error) throw error;
    throw deliveryError;
  }
  return {
    inspectionOnly: true,
    externalAnalysis: {
      ...advised,
      delivered: written,
      source,
      // `cause` says who answered first: `primary` is the normal path now, and a
      // refusal code means the old reader was tried and had nothing.
      cause: source === 'primary' ? 'primary' : error.code,
      // What our own reader measured before it gave up: the tables, the
      // instruction count and the opcodes it could not name. On a build the
      // vendored tools also fail, those numbers are the only map of the gap.
      builtin: error
        ? { code: error.code, reason: error.reason ?? null, detail: error.detail ?? null, read: error.read ?? null }
        : null,
    },
  };
}

async function runVmp(mode, inputPath, outputPath, options = {}) {
  if (mode !== 'mnv' && mode !== 'mnv2') throw fail('VMP_FAILED');
  reportProgress(options, 'moonveil-inspecting');
  const env = options.env || process.env;
  const { external, ask, failure } = adviser(inputPath, options, env);
  const externalOn = external.enabled(env);

  // 1. The vendored tools first. A candidate they export is the answer; an
  //    analysis bundle is kept aside, because the old reader may still deliver
  //    more than comments.
  let advised = null;
  if (externalOn && primaryTools(env)) {
    reportProgress(options, 'moonveil-static-analysis');
    advised = await ask();
    if (advised?.candidate) {
      // The verdict travels with the delivery either way: a candidate that
      // prints something else is still the user's call, but it is not presented
      // as if it had been proved.
      advised = { ...advised, verification: await verifyCandidate(advised.candidate.text, inputPath, options, env) };
      reportProgress(options, 'moonveil-delivery');
      return deliver(advised, outputPath, inputPath, 'primary', external, null);
    }
    if (external.hasNoExecutableCode(advised)) throw fail('MNV_INPUT_NO_CODE');
  }

  // 2. This bot's own reader.
  // Which pieces it needs is decided by the file, not by the command: a 2.x chunk
  // sent to `.mnv` is read by the 2.x reader (interpreter), and a 1.x build sent
  // to `.mnv2` needs the CLI. Asking for the wrong half sends the reader to the
  // wrong fix.
  reportProgress(options, 'moonveil-version-detection');
  const v2 = Boolean(versionOf(await familySample(inputPath)));
  reportProgress(options, 'moonveil-runtime-check');
  const state = availability(env, { mode: v2 ? 'v2' : 'v1' });
  try {
    if (!state.available) {
      const refusal = fail(state.reason === 'disabled' ? 'MNV_RUNTIME_DISABLED' : 'MNV_RUNTIME_UNAVAILABLE');
      refusal.detail = state.reason;
      throw refusal;
    }
    reportProgress(options, 'moonveil-runtime');
    return await runMoonVeilRuntime(inputPath, outputPath, { ...options, mode: mode === 'mnv2' ? 'v2' : 'v1' });
  } catch (error) {
    // 3. The old reader had nothing to say. An analysis already in hand is the
    //    answer; otherwise the vendored tools get the one chance they have not
    //    had yet.
    if (!externalOn || !ANSWERABLE.has(error?.code)) throw error;
    reportProgress(options, 'moonveil-fallback-analysis');
    advised = advised || (await ask());
    if (!advised) {
      // The refusal that reaches the reader is the runtime's, but the reason the
      // static path stayed silent is the one the operator needs — "set
      // MOONVEIL_EXTERNAL_ANALYSIS=1" is a lie once the flag was already on and
      // the vendored tools could not run. Name their real failure alongside.
      const cause = failure();
      if (cause) {
        error.external = {
          code: /^[A-Z0-9_]{1,48}$/.test(String(cause.code || '')) ? cause.code : 'EXT_FAILED',
          message: String(cause.message || cause.code || '')
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300),
        };
      }
      throw error;
    }
    // Nothing executable in the upload: no tool can recover a program from
    // comments, and the stub a pipeline exports for that input is not the user's
    // code. Say what it is instead of handing over a file.
    if (external.hasNoExecutableCode(advised)) throw fail('MNV_INPUT_NO_CODE');
    if (advised.candidate) {
      advised = { ...advised, verification: await verifyCandidate(advised.candidate.text, inputPath, options, env) };
    }
    reportProgress(options, 'moonveil-delivery');
    return deliver(advised, outputPath, inputPath, 'fallback', external, error);
  }
}

module.exports = { runVmp, primaryTools, verifyCandidate };
