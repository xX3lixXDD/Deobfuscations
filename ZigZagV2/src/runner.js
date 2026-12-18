'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const config = require('./config');
const { ENGINE_BY_ID, DIRECT_ENGINES, DUMPER_BY_ID, RENAME } = require('./catalog');
const { validateTextBuffer } = require('./inputs');
const { runWynFuscateConstantDumper } = require('./wynfuscate-constant-dumper');

const { runTool: runSharedTool } = require(path.join(config.discordBotSrc, 'tools'));

function outputFilename(inputName, engine) {
  const raw = path.basename(String(inputName || 'input.lua'));
  const stem = path.parse(raw).name
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^\.+/, '')
    .slice(0, 64) || 'script';
  return `${stem}.zigzag-${engine.id}${engine.extension}`;
}

function moonveilInspectionNote(analysis) {
  if (!analysis?.candidate) {
    return 'The MoonVeil attachment is a static analysis report; no source candidate was produced.';
  }
  const verification = analysis.verification?.status;
  if (verification === 'same') {
    return 'A vendored static analyzer produced this candidate and an optional behavior check matched the input; this is still not proof of exact source recovery.';
  }
  if (verification === 'differs') {
    return 'A vendored static analyzer produced this candidate, but its optional behavior check differed from the input; treat it as an inspection lead, not recovered source.';
  }
  if (verification === 'failed') {
    return 'A vendored static analyzer produced this candidate, but the optional behavior check failed; it is not verified source.';
  }
  return analysis.candidate.complete
    ? 'A vendored static analyzer marked this candidate complete, but its equivalence to the original has not been proved.'
    : 'A vendored static analyzer produced an incomplete, unverified candidate; it is not recovered source.';
}

function inputExtension(name) {
  const extension = path.extname(String(name || '')).toLowerCase();
  return ['.lua', '.luau', '.txt'].includes(extension) ? extension : '.lua';
}

/**
 * The Arena bot's MoonVeil reply, verbatim: the same three deliveries its
 * `.mnv`/`.mnv2` commands describe (2.x pass, static analysis, runtime dump),
 * with the same routing prefixes, taken from DiscordBot's own i18n strings and
 * `v2Note` decision so the two bots can never drift apart.
 */
function moonveilResultNote(toolResult) {
  if (!toolResult || typeof toolResult !== 'object') return null;
  let t;
  try {
    ({ t } = require(path.join(config.discordBotSrc, 'i18n')));
  } catch { return null; }
  if (toolResult.moonveilV2) {
    try {
      const { v2Note } = require(path.join(config.discordBotSrc, 'moonveil-engine'));
      const note = v2Note(toolResult.moonveilV2);
      let text = t(note.key, 'en', note.params);
      if (toolResult.moonveilV2.routed) text = `${t('note_mnv_routed_v2', 'en')} ${text}`;
      return text;
    } catch { return null; }
  }
  if (toolResult.externalAnalysis) {
    const ext = toolResult.externalAnalysis;
    const version = ext.version || 'unbannered';
    const verdict = ext.verification?.status;
    if (ext.candidate) {
      if (verdict === 'same') return t('note_mnv_external_verified', 'en', { version });
      if (verdict === 'differs') return t('note_mnv_external_differs', 'en', { version });
      return t(ext.source === 'primary' ? 'note_mnv_external_primary' : 'note_mnv_external_analysis', 'en', {
        version,
        what: t(ext.candidate.complete ? 'note_mnv_external_candidate_complete' : 'note_mnv_external_candidate', 'en'),
      });
    }
    return t('note_mnv_external_no_candidate', 'en', { version });
  }
  if (toolResult.runtimeEngine) {
    return `${toolResult.routed ? `${t('note_mnv_routed_v1', 'en')} ` : ''}${t('status_mnv_runtime', 'en')}`;
  }
  return null;
}

function reportProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress must never break the engine job */ }
}

async function assertChaoticGood(inputPath, options = {}) {
  const stat = await fs.stat(inputPath);
  // The existing LuaObfuscator detector has a 1 MiB source boundary; reject
  // before starting its parser rather than spending unbounded time on a larger file.
  if (stat.size > 1024 * 1024) {
    throw Object.assign(new Error('ChaoticGood input exceeds the existing detector limit.'), { code: 'CHAOTIC_GOOD_LIMIT' });
  }
  const source = await fs.readFile(inputPath, 'utf8');
  const detectorPath = path.join(config.toolsRoot, 'LuaObfuscator-Deobfuscator', 'Utils', 'io.js');
  const script = [
    `const { det } = require(${JSON.stringify(detectorPath)});`,
    'let source = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", chunk => { source += chunk; });',
    'process.stdin.on("end", () => {',
    '  let valid = false;',
    '  try { const report = det(source); valid = report?.matched === true && report.family === "luaobfuscator-chaotic-good"; } catch {}',
    '  process.stdout.write(valid ? "CHAOTIC_GOOD_V1:YES\\n" : "CHAOTIC_GOOD_V1:NO\\n");',
    '});',
  ].join('\n');
  const { runProcess } = require(path.join(config.discordBotSrc, 'process-runner'));
  const result = await runProcess(process.execPath, ['--max-old-space-size=128', '-e', script], {
    cwd: config.toolsRoot,
    input: source,
    timeoutMs: options.detectionTimeoutMs || 10000,
    maxOutputBytes: 1024,
    env: {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      NODE_PATH: process.env.NODE_PATH || '',
      TOOLS_ROOT: config.toolsRoot,
      LANG: 'C.UTF-8',
    },
  });
  if (String(result.stdout || '').trim() !== 'CHAOTIC_GOOD_V1:YES') {
    throw Object.assign(new Error('Input does not match the selected ChaoticGood family.'), { code: 'CHAOTIC_GOOD_ONLY' });
  }
}

async function runEngine(engineId, input, options = {}) {
  const runTool = options.runTool || runSharedTool;
  const dumper = DUMPER_BY_ID.get(engineId);
  const engine = engineId === 'rename' ? RENAME : engineId === 'luraph' && options.luraphVersion
    ? { ...DIRECT_ENGINES.get('luraph'), label: `Luraph v${options.luraphVersion} (experimental)` }
    : ENGINE_BY_ID.get(engineId) || DIRECT_ENGINES.get(engineId);
  const selectedTool = dumper || engine;
  if (!selectedTool) throw Object.assign(new Error('Unknown ZigZag engine.'), { code: 'UNKNOWN_ENGINE' });
  // Static dumpers have separate read-only paths. Never route Luraph through
  // runTool('luraph') or wYnFuscate through the legacy report-only analyzer.
  if (dumper && dumper.staticOnly !== true) {
    throw Object.assign(new Error('The selected dumper is not a static-only implementation.'), { code: 'DUMPER_UNAVAILABLE' });
  }
  reportProgress(options, 'engine-preflight');
  const moonveilRuntimeEnabled = String(process.env.MOONVEIL_CS_ENABLED || '').trim() === '1';
  const moonveilRuntimeOff = engine?.id === 'moonveil' && !moonveilRuntimeEnabled;
  // MoonVeil's vendored analyzer can inspect the input without running it. Keep
  // that route available in SAFE_MODE, but only while the built-in runtime's
  // explicit opt-in is off. When enabled, the normal SAFE_MODE guard still
  // blocks it before any input is written to a job workspace.
  const isolatedLuraph147 = engine?.id === 'luraph' && options.luraphVersion === '14.7';
  if (!dumper && !moonveilRuntimeOff && !isolatedLuraph147) {
    require(path.join(config.discordBotSrc, 'safe-mode')).assertToolAllowed(engine.toolKey);
  }
  const maxInputBytes = options.maxInputBytes || config.maxInputBytes;
  const maxOutputBytes = options.maxOutputBytes || config.maxOutputBytes;
  const sourceBuffer = validateTextBuffer(input?.buffer, maxInputBytes);
  const startedAt = performance.now();
  const tempRoot = options.tempRoot || os.tmpdir();
  const workDir = await fs.mkdtemp(path.join(tempRoot, 'zigzag-v2-'));
  await fs.chmod(workDir, 0o700);

  try {
    const inputName = String(input?.name || 'input.lua');
    const inputPath = path.join(workDir, `input${inputExtension(inputName)}`);
    const outputPath = path.join(workDir, `output${selectedTool.extension}`);
    await fs.writeFile(inputPath, sourceBuffer, { mode: 0o600, flag: 'wx' });

    let toolResult;
    const additionalFiles = [];
    const integrationNotes = [];
    let nameLoggerMetadata = null;
    if (dumper) {
      reportProgress(options, 'dump-static-analysis');
      if (dumper.id === 'luraph-constants') {
        const source = await fs.readFile(inputPath, 'utf8');
        const { luraphCaptureEnabled, captureLuraphConstants } = require('./luraph-constants-dump');
        let captureError = null;
        if (luraphCaptureEnabled()) {
          try {
            reportProgress(options, 'luraph-capture');
            const lua = await captureLuraphConstants(source, {
              timeoutMs: options.timeoutMs || config.processTimeoutMs,
              tempRoot: options.tempRoot,
            });
            const capturePath = path.join(workDir, 'output-capture.lua');
            await fs.writeFile(capturePath, lua, { mode: 0o600, flag: 'wx' });
            toolResult = { outputPath: capturePath, size: Buffer.byteLength(lua, 'utf8'), staticOnly: true, capture: true };
          } catch (error) {
            captureError = typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'CAPTURE_FAILED';
          }
        }
        if (!toolResult) {
          const { inventoryLuraphWrapperConstants } = require('./constant-dumpers');
          let bytes = inventoryLuraphWrapperConstants(source, { maxInputBytes });
          if (captureError) {
            // Record the failed capture attempt inside the static report so a
            // fallback file never pretends the capture succeeded.
            try {
              const report = JSON.parse(bytes.toString('utf8'));
              report.capture = { attempted: true, ok: false, code: captureError };
              bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
            } catch { /* keep the original static report */ }
          }
          await fs.writeFile(outputPath, bytes, { mode: 0o600, flag: 'wx' });
          toolResult = { outputPath, size: bytes.length, staticOnly: true };
        }
      } else if (dumper.id === 'wynfuscate-constants') {
        toolResult = await runWynFuscateConstantDumper(inputPath, outputPath, {
          tmpDir: workDir,
          timeoutMs: options.timeoutMs || config.processTimeoutMs,
          maxInputBytes,
          maxOutputBytes,
          onProgress: stage => reportProgress(options, stage),
        });
      } else {
        throw Object.assign(new Error('Unknown static dumper.'), { code: 'DUMPER_UNAVAILABLE' });
      }
    } else {
      if (engine.id === 'chaoticgood') {
        reportProgress(options, 'chaoticgood-detection');
        await assertChaoticGood(inputPath);
      }
      reportProgress(options, 'engine-start');
      const toolOptions = {
        tmpDir: workDir,
        timeoutMs: options.timeoutMs || config.processTimeoutMs,
        maxInputBytes,
        maxOutputBytes,
        ...(engine?.id === 'luraph' ? { luraphVersion: options.luraphVersion } : {}),
        onProgress: stage => reportProgress(options, stage),
      };
      if (engine?.id === 'luraph' && options.luraphVersion === '14.7') {
        // This selector reaches only the v14.7 adapter, which fails closed unless
        // the mandatory Linux Landlock/seccomp sandbox is available.
        toolOptions.env = { ...process.env, SAFE_MODE: '0' };
      }
      if (moonveilRuntimeOff) {
        // tools.js has its own safe-mode gate. Supply a call-scoped environment
        // only for the read-only MoonVeil path, and pin the runtime opt-in off so
        // neither guard can accidentally authorize its interpreter-backed path.
        toolOptions.env = { ...process.env, SAFE_MODE: '0', MOONVEIL_CS_ENABLED: '0' };
      } else if (engine?.id === 'moonveil') {
        // The interpreter-backed runtime is opted in and can answer for the file
        // itself: give the vendored static tools a short first chance instead of
        // their full 90-second budget, so a slow analyzer (axom on a heavy build)
        // cannot stall the run for minutes before the dump gets its turn.
        toolOptions.externalTimeoutMs = 15000;
      }
      if (engine.id === 'rename') {
        const { renameFile } = require(path.join(config.toolsRoot, '25ms', 'Prometheus25', 'renamer.js'));
        const renamed = await renameFile(inputPath, outputPath);
        const stat = await fs.stat(outputPath);
        toolResult = {
          outputPath,
          size: stat.size,
          staticOnly: true,
          renameReport: renamed.report,
        };
      } else {
        if (engine.id === 'hercules') reportProgress(options, 'hercules-v2-decompile');
        toolResult = await runTool(engine.toolKey, inputPath, outputPath, toolOptions);
      }
    }

    if (engine?.id === 'hercules') {
      // The adapter applies its uploaded synthetic-name Renamer automatically;
      // DiscordBot's existing semantic Renamer then supplies its validated map.
      reportProgress(options, 'hercules-auto-rename');
      if (options.nameLogger === false) {
        nameLoggerMetadata = { status: 'disabled' };
        integrationNotes.push('Name Logger was explicitly disabled for this run.');
      } else {
        const safeMode = require(path.join(config.discordBotSrc, 'safe-mode'));
        if (safeMode.safeModeOn()) {
          nameLoggerMetadata = { status: 'safe-mode-blocked' };
          integrationNotes.push('Name Logger was skipped because SAFE_MODE is on: it executes the input in the isolated Logger Sandbox. Set SAFE_MODE=0 to attach its partial names/calls observation.');
        } else {
          reportProgress(options, 'hercules-name-logger');
          const namesPath = path.join(workDir, 'hercules-name-observations.json');
          try {
            const namesResult = await runTool('namelogger', inputPath, namesPath, {
              tmpDir: workDir,
              timeoutMs: Math.min(options.nameLoggerTimeoutMs || 45000, 45000),
              maxInputBytes,
              maxOutputBytes: Math.min(maxOutputBytes, 8 * 1024 * 1024),
            });
            const namesCandidate = path.resolve(namesResult?.outputPath || namesPath);
            const directNames = await fs.lstat(namesCandidate).catch(() => null);
            if (!directNames?.isFile() || directNames.isSymbolicLink() || directNames.size < 1
              || directNames.size > Math.min(maxOutputBytes, 8 * 1024 * 1024)) {
              throw Object.assign(new Error('Invalid Name Logger output file.'), { code: 'NAME_LOGGER_FAILED' });
            }
            const realNames = await fs.realpath(namesCandidate);
            const namesRelative = path.relative(await fs.realpath(workDir), realNames);
            if (!namesRelative || namesRelative.startsWith(`..${path.sep}`) || namesRelative === '..' || path.isAbsolute(namesRelative)) {
              throw Object.assign(new Error('Name Logger output escaped its workspace.'), { code: 'OUTPUT_PATH_INVALID' });
            }
            const namesBuffer = validateTextBuffer(await fs.readFile(namesCandidate), Math.min(maxOutputBytes, 8 * 1024 * 1024));
            let report;
            try { report = JSON.parse(namesBuffer.toString('utf8')); }
            catch { throw Object.assign(new Error('Invalid Name Logger JSON.'), { code: 'NAME_LOGGER_FAILED' }); }
            if (namesResult?.logger !== 'runtime-names' || namesResult?.partialAnalysis !== true
              || report?.kind !== 'arena-runtime-luau-names-observation' || report?.partial !== true
              || !Array.isArray(report.names) || !Array.isArray(report.calls)) {
              throw Object.assign(new Error('Name Logger did not return a validated observation.'), { code: 'NAME_LOGGER_FAILED' });
            }
            const attachment = {
              name: outputFilename(inputName, { id: 'hercules-names', extension: '.json' }),
              buffer: namesBuffer,
            };
            additionalFiles.push(attachment);
            nameLoggerMetadata = { status: 'attached', names: report.names.length, calls: report.calls.length };
            integrationNotes.push(`Name Logger attached a partial sandbox observation: ${report.names.length} function-name entry label(s), ${report.calls.length} call type(s). Only executed paths were observed; completeness and original-name correctness are not guaranteed.`);
          } catch (error) {
            const code = typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'LOGGER_FAILED';
            nameLoggerMetadata = { status: 'unavailable', code };
            integrationNotes.push(`Name Logger could not produce its supplementary observation (${code}); the static Hercules output is still attached.`);
          }
        }
      }
    }
    reportProgress(options, 'verifying-source');

    const candidatePath = path.resolve(toolResult?.outputPath || outputPath);
    const directFile = await fs.lstat(candidatePath).catch(() => null);
    if (!directFile?.isFile() || directFile.isSymbolicLink()) {
      throw Object.assign(new Error('The engine did not produce a regular output file.'), { code: 'OUTPUT_MISSING' });
    }
    const realWorkDir = await fs.realpath(workDir);
    const realCandidate = await fs.realpath(candidatePath);
    const relative = path.relative(realWorkDir, realCandidate);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
      throw Object.assign(new Error('Engine output escaped its temporary workspace.'), { code: 'OUTPUT_PATH_INVALID' });
    }
    if (directFile.size < 1 || directFile.size > maxOutputBytes) {
      throw Object.assign(new Error('Engine output is empty or exceeds the configured size limit.'), { code: directFile.size > maxOutputBytes ? 'OUTPUT_LIMIT' : 'OUTPUT_EMPTY' });
    }
    const outputBuffer = validateTextBuffer(await fs.readFile(candidatePath), maxOutputBytes);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const inspectionOnly = toolResult?.inspectionOnly === true;
    const inspectionAnalysis = toolResult?.externalAnalysis || null;
    const inspectionReportOnly = inspectionOnly && !inspectionAnalysis?.candidate && selectedTool.id !== 'luraph';
    const behaviorCheckRan = ['same', 'differs', 'failed'].includes(inspectionAnalysis?.verification?.status);
    const staticOnly = dumper?.staticOnly === true || toolResult?.staticOnly === true || (inspectionOnly && !behaviorCheckRan && selectedTool.id !== 'luraph');
    reportProgress(options, 'preparing-download');

    // Arena parity for MoonVeil deliveries: a delivered static candidate is a
    // `.lua` file, an analysis bundle and the 2.x machine artifact travel as
    // text — the same naming `.mnv`/`.mnv2` use in the Arena bot.
    const moonveilExtension = selectedTool?.id === 'moonveil'
      ? toolResult?.externalAnalysis?.delivered
        ? (toolResult.externalAnalysis.candidate ? '.lua' : '.txt')
        : toolResult?.partialKind === 'moonveil-machine' ? '.txt'
        : null
      : null;
    return {
      engine: selectedTool,
      inputName,
      outputName: outputFilename(inputName, inspectionReportOnly
        ? { ...selectedTool, extension: '.txt' }
        : toolResult?.capture === true
          ? { ...selectedTool, extension: '.lua' }
          : moonveilExtension
            ? { ...selectedTool, extension: moonveilExtension }
            : selectedTool),
      buffer: outputBuffer,
      additionalFiles,
      durationMs,
      inspectionOnly,
      extraNote: [
        dumper?.note || moonveilResultNote(toolResult) || (selectedTool.id === 'luraph'
          ? toolResult?.luraphMode === 'behavior_trace'
            ? 'Partial Luraph v14.7 behavior trace from the fail-closed sandbox; it is not recovered source and unobserved branches are missing.'
            : toolResult?.luraphMode === 'partial_candidate'
              ? 'Experimental partial Luraph candidate; completeness and behavior are unverified.'
              : toolResult?.luraphMode === 'candidate'
                ? 'Experimental Luraph candidate; source completeness and behavior are unverified.'
                : 'Luraph did not produce a verified source candidate; the attachment may be an unchanged or formatted wrapper.'
          : inspectionOnly
            ? moonveilInspectionNote(inspectionAnalysis)
            : toolResult?.partialAnalysis ? 'The engine marked this result as a partial analysis.' : null),
        selectedTool.id === '25ms'
          ? `Raw Prometheus25 engine output; ${toolResult.prometheus25.vmFunctionsLifted} VM function(s) lifted, ${toolResult.prometheus25.missingEntries} missing entry block(s), syntax ${toolResult.prometheus25.syntax.valid ? 'valid' : 'invalid'}. No renaming or output rewriting was applied; source recovery is not established.`
          : null,
        selectedTool.id === 'rename'
          ? (toolResult.renameReport.changed
            ? (() => {
              const report = toolResult.renameReport;
              const hooks = report.staticCallHooks || [];
              const examples = hooks.slice(0, 5).map(entry => `${entry.from} → ${entry.to} (${entry.localCallSites})`).join(', ');
              return `The scope-aware Renamer wrote a distinct copy. Static call map: ${hooks.length} bound local-call symbol(s); ${report.temporaryPlaceholders?.length || 0} ambiguous name(s) use temporary labels.`
                + (examples ? ` Examples: ${examples}.` : '')
                + ' No code was executed; names are inferred labels, not recovered originals.';
            })()
            : 'The scope-aware Renamer left the source unchanged; it found no safe rename or could not parse this syntax. No code was executed.')
          : null,
        toolResult?.renameStage?.status === 'applied'
          ? `A local static Renamer pass changed ${toolResult.renameStage.renamedNames} obfuscated binding name(s) across ${toolResult.renameStage.renamedOccurrences} declaration/reference occurrence(s). These are inferred reading names, not recovered original identifiers.`
          : null,
        ...integrationNotes,
      ].filter(Boolean).join('\n\n') || null,
      metadata: {
        syntax: toolResult?.syntax || null,
        partialAnalysis: toolResult?.partialAnalysis === true,
        inspectionOnly,
        staticOnly,
        luraphMode: toolResult?.luraphMode || null,
        luraphVersion: toolResult?.luraphVersion || null,
        luraphSandboxed: toolResult?.luraphSandboxed === true,
        renameStage: toolResult?.renameStage || null,
        renameReport: toolResult?.renameReport || null,
        nameLogger: nameLoggerMetadata,
        additionalFiles: additionalFiles.map(file => ({ name: file.name, size: file.buffer.length })),
        prometheus25: toolResult?.prometheus25 || null,
      },
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { assertChaoticGood, inputExtension, outputFilename, runEngine };
