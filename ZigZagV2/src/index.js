'use strict';

const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
} = require('discord.js');
const config = require('./config');
const { parseCommand, parseSelectionId } = require('./commands');
const { DUMPERS, DUMPER_BY_ID, ENGINE_BY_ID, RENAME } = require('./catalog');
const { supportedEngineIds, recommendedDumperId } = require('./detection');
const { detectForZigZag } = require('./detector');
const { InputError, obtainFetch, obtainSource } = require('./inputs');
const { createJobQueue } = require('./queue');
const { runEngine } = require('./runner');
const {
  buildAnalysisProgressCard,
  buildDetectionCard,
  buildDumperPickerCard,
  buildEngineProcessingCard,
  buildEnginesCard,
  buildErrorCard,
  buildFetchedCard,
  buildHelpActionCard,
  buildHelpCard,
  buildLuraphVersionCard,
  buildPickerCard,
  buildProcessingCard,
  buildSuccessCard,
  engineProgressKey,
} = require('./ui');

const ALLOWED_MENTIONS = Object.freeze({ parse: [] });

function cleanErrorCode(error) {
  return /^[A-Z0-9_]{1,48}$/.test(String(error?.code || '')) ? error.code : 'UNKNOWN';
}

function elapsedText(startedAt) {
  return `${Math.max(0, (performance.now() - startedAt) / 1000).toFixed(1)}s elapsed`;
}

// Engine callbacks can arrive faster than Discord permits message edits. Keep
// edits ordered, coalesce short-lived intermediate stages, and flush the latest
// real stage before replacing the progress card with the result or error.
function createProgressReporter({ edit, render, keyOf = value => value, minIntervalMs = 900, now = Date.now } = {}) {
  const interval = Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) : 900;
  let stopped = false;
  let lastKey = null;
  let lastAt = 0;
  let pendingStage = null;
  let timer = null;
  let tail = Promise.resolve();

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function draw(stage) {
    if (stopped || typeof edit !== 'function' || typeof render !== 'function') return tail;
    let payload;
    try { payload = render(stage); } catch { return tail; }
    if (!payload) return tail;
    lastAt = now();
    tail = tail.catch(() => {}).then(() => edit(payload)).catch(() => {});
    return tail;
  }

  function flushPending() {
    clearTimer();
    if (stopped || pendingStage === null) return tail;
    const stage = pendingStage;
    pendingStage = null;
    return draw(stage);
  }

  function report(stage, { force = false } = {}) {
    if (stopped) return tail;
    let key;
    try { key = keyOf(stage); } catch { key = stage; }
    if (key === lastKey && !force) return tail;
    lastKey = key;
    const wait = interval - (now() - lastAt);
    if (force || interval === 0 || !lastAt || wait <= 0) {
      pendingStage = null;
      clearTimer();
      return draw(stage);
    }
    pendingStage = stage;
    if (!timer) {
      timer = setTimeout(flushPending, wait);
      timer.unref?.();
    }
    return tail;
  }

  async function stop() {
    if (!stopped && pendingStage !== null) flushPending();
    else clearTimer();
    stopped = true;
    await tail;
  }

  return { report, stop };
}

function publicError(error) {
  if (error instanceof InputError) return error.message;
  const code = cleanErrorCode(error);
  const known = {
    SAFE_MODE: 'SAFE_MODE is on. This command executes submitted code; set SAFE_MODE=0 only in an isolated deployment.',
    MNV_RUNTIME_DISABLED: 'MoonVeil’s interpreter-backed runtime is disabled. Set MOONVEIL_EXTERNAL_ANALYSIS=1 for static inspection; execution also requires SAFE_MODE=0 and ZIGZAG_MOONVEIL_CS_ENABLED=1.',
    DUMPER_UNAVAILABLE: 'The selected dumper is not available.',
    WYN_UNSUPPORTED_LAYOUT: 'This sample does not match a supported wYnFuscate constant-pool layout.',
    WYN_INVALID_POOL: 'The wYnFuscate constant-pool data is malformed or inconsistent.',
    WYN_KEY_NOT_FOUND: 'The static key search could not validate a wYnFuscate constant-pool key.',
    WYN_PYTHON_UNAVAILABLE: 'The Python runtime for the static wYnFuscate dumper is unavailable.',
    WYN_OUTPUT_FAILED: 'The static wYnFuscate constants could not be written safely.',
    WYN_INPUT_INVALID: 'The static wYnFuscate dumper could not read this sample.',
    WYN_DUMPER_FAILED: 'The static wYnFuscate constant dumper could not process this sample.',
    LURAPH_VERSION_UNSUPPORTED: 'The static Luraph inventory only accepts wrappers marked v14.7 or v14.8.',
    LURAPH_V15_UNSUPPORTED_VERSION: 'The Luraph sandbox supports v15, v15.0, and v15.1 banners only.',
    LURAPH_V15_PLATFORM_UNSUPPORTED: 'The Luraph v15 sandbox requires Linux; no unsafe execution fallback was attempted.',
    LURAPH_V15_UNAVAILABLE: 'The Luraph v15 sandbox assets are missing from this deployment. Redeploy with the current tools and DiscordBot source.',
    LURAPH_V15_SANDBOX_FAILED: 'The host could not start the isolated Luraph v15 sandbox. No unconfined retry was attempted.',
    LURAPH_V15_TIMEOUT: 'Luraph v15 analysis exceeded its sandbox time limit and did not produce a trace.',
    LURAPH_V15_NO_OUTPUT: 'Luraph v15 analysis produced neither a candidate nor a behavior trace for this sample.',
    LURAPH_V15_NO_TRACE: 'Luraph v15 could not record any source statements in the sandbox; this sample produced no usable trace or recovered source.',
    LURAPH_V15_INVALID_OUTPUT: 'The Luraph v15 sandbox output was not valid UTF-8; no file was attached.',
    LURAPH_ALT_NO_OUTPUT: 'Luraph v14.7 did not produce a devirtualized candidate or behavior trace for this input. Confirm it is the original v14.7 protected wrapper; no output was attached.',
    LURAPH_STATIC_PARSE_FAILED: 'The Luraph wrapper could not be parsed statically. No interpreter fallback was used.',
    LURAPH_STATIC_LIMIT: 'The Luraph wrapper exceeds the static analysis complexity limit.',
    SYNTAX_INVALID: 'The input could not be parsed by the available Lua/Luau runtime.',
    MNV_RUNTIME_UNAVAILABLE: 'MoonVeil’s required runtime tools are not available on this host.',
    MNV_RUNTIME_FAILED: 'MoonVeil could not process this input. No output file was attached.',
    MOONSEC_LIFT_FAILED: 'MoonSec could not extract supported bytecode from this input. No output file was attached.',
    MOONSEC_DECOMPILE_FAILED: 'MoonSec did not recover readable Lua from its bytecode. No output file was attached.',
    MOONSEC_QUALITY_REJECTED: 'MoonSec produced no recoverable Lua statements. No output file was attached.',
    HERCULES_ANALYSIS_REPORT: 'Hercules produced an analysis report rather than a decompiled program; no Lua file was attached.',
    HERCULES_UNSUPPORTED_FORMAT: 'Hercules did not recognize a supported VM or BytecodeEncoder input.',
    HERCULES_NO_PAYLOAD: 'Hercules found no supported VM or BytecodeEncoder payload in this file.',
    HERCULES_MALFORMED_VM: 'The Hercules VM payload is malformed or incomplete.',
    HERCULES_MALFORMED_BYTECODE: 'The embedded bytecode is malformed or uses an unsupported format.',
    HERCULES_TRUNCATED_PAYLOAD: 'The Hercules payload is truncated; upload the complete original file.',
    HERCULES_INTERNAL_ERROR: 'Hercules encountered an internal parser error. No output file was attached.',
    HERCULES_INCOMPLETE: 'Hercules could not safely reconstruct this sample, so no output file was attached.',
    HERCULES_FAILED: 'Hercules could not produce a validated output file. The sample may be unsupported or its reconstructed source may not pass syntax validation.',
    HERCULES_UNAVAILABLE: 'Hercules is not available in this bot deployment. Redeploy with the current Hercules files included.',
    HERCULES_INVALID_OUTPUT: 'Hercules produced source that failed Lua/Luau syntax validation; no file was attached.',
    HERCULES_LUAU_SYNTAX: 'Hercules output failed Luau syntax validation; no file was attached.',
    CHAOTIC_GOOD_ONLY: 'The selected engine accepts ChaoticGood LuaObfuscator files only; this input did not match that family.',
    CHAOTIC_GOOD_LIMIT: 'ChaoticGood uses the existing LuaObfuscator detector limit of 1 MiB.',
    INPUT_LIMIT: 'The input exceeds the configured size limit.',
    OUTPUT_LIMIT: 'The output exceeds the configured size limit.',
    OUTPUT_EMPTY: 'The engine returned an empty file; no output was attached.',
    OUTPUT_MISSING: 'The engine did not produce a downloadable output.',
    OUTPUT_PATH_INVALID: 'The engine output failed a workspace safety check.',
    OUTPUT_SYNTAX_INVALID: 'The engine output did not pass the available Lua/Luau syntax checks.',
    INVALID_SOURCE: 'The input is not valid Lua/Luau text for this engine.',
    ENGINE_EXIT: 'The selected engine could not process this input. No output file was attached.',
    ENGINE_FAILED: 'The selected engine could not process this input. No output file was attached.',
    NOT_25MS: 'The Prometheus25 adapter requires the 25ms discord.gg/25ms banner. No output file was created.',
    ENGINE_EMPTY: 'The Prometheus25 engine returned no raw output. No file was attached.',
    ETIMEDOUT: 'The selected engine exceeded its time limit. No output file was attached.',
    QUEUE_FULL: 'ZigZag is busy right now. Please try again shortly.',
    UNKNOWN_ENGINE: 'That engine is not available in ZigZag v2.',
  };
  if (known[code]) {
    // When the static MoonVeil path was asked and failed, its real cause travels
    // on the refusal; the generic "set the flag" text would blame a variable
    // that was already on.
    if (code === 'MNV_RUNTIME_DISABLED' && error?.external) {
      const cause = `${error.external.code}: ${error.external.message}`.replace(/\s+/g, ' ').trim().slice(0, 400);
      const hint = /missing-dependencies/i.test(cause)
        ? ' Install axom\'s pinned packages with `pip install -r MoonVeil/external/axom-moonveil-deobfuscator/moonveil-deobfuscator/requirements.txt`, or point MOONVEIL_AXOM_PYTHONPATH at an interpreter that has them.'
        : '';
      return `Static MoonVeil inspection could not run (${cause}).${hint} The interpreter-backed runtime is also disabled; it requires SAFE_MODE=0 and ZIGZAG_MOONVEIL_CS_ENABLED=1.`;
    }
    if (code === 'LURAPH_V15_NO_TRACE' && typeof error?.analysisSummary === 'string' && error.analysisSummary) {
      return `${known[code]} Sandbox status: ${error.analysisSummary}`;
    }
    return known[code];
  }
  if (['ENOENT', 'EACCES', 'EPERM'].includes(code)) return 'The selected engine is not installed or could not be started on this host.';
  return 'The request could not be completed. No output file was attached.';
}

/**
 * One line about whether a MoonVeil upload can be answered statically *here*.
 * Printed to the deploy log on startup so an operator who cannot reach the
 * host's settings can still see, without changing anything, whether the static
 * path is on and whether the vendored analyzers can actually run.
 */
async function moonVeilStaticStatus(env = process.env) {
  try {
    if (String(env.MOONVEIL_EXTERNAL_ANALYSIS || '').trim() !== '1') {
      return 'MoonVeil static inspection is off (MOONVEIL_EXTERNAL_ANALYSIS is not 1); MoonVeil uploads will refuse while its runtime stays disabled.';
    }
    const external = require(path.join(config.discordBotSrc, 'moonveil-v2', 'external-analysis'));
    const state = await external.availability(env);
    const broken = Object.entries(state).filter(([, value]) => !value.available);
    if (broken.length) {
      return `MoonVeil static inspection is on, but these analyzers cannot run here: ${JSON.stringify(state)}; MoonVeil uploads will report this cause instead of a result.`;
    }
    return 'MoonVeil static inspection is on; both vendored analyzers are ready (static only — nothing submitted is executed).';
  } catch (error) {
    return `MoonVeil static inspection status could not be checked (${cleanErrorCode(error)}).`;
  }
}

function safeFilename(value, fallback = 'fetched.lua') {
  const base = path.basename(String(value || fallback))
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 120);
  return base || fallback;
}

function createBot(options = {}) {
  const botConfig = options.config || config;
  const client = options.client || new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Channel],
  });
  const queue = options.queue || createJobQueue({
    concurrency: botConfig.maxConcurrentJobs,
    maxQueued: botConfig.maxQueuedJobs,
  });
  const run = options.runEngine || runEngine;
  const runDumper = options.runDumper || run;
  const sourceReader = options.obtainSource || obtainSource;
  const fetchReader = options.obtainFetch || obtainFetch;
  const ownerId = String(options.ownerId || process.env.BOT_OWNER_ID || require(path.join(botConfig.discordBotSrc, 'config')).ownerId || '').trim();
  const pendingSelections = new Map();
  const pendingLuraphSelections = new Map();
  const activeUsers = new Set();
  let botReady = false;
  let healthServer = null;

  function pruneSelections() {
    const now = Date.now();
    for (const [token, entry] of pendingSelections) {
      if (entry.expiresAt <= now) pendingSelections.delete(token);
    }
  }

  function totalPendingBytes() {
    let bytes = 0;
    for (const entry of pendingSelections.values()) bytes += entry.input.buffer.length;
    return bytes;
  }

  function createPendingSelection({ userId, messageId, input, allowedEngineIds, selectionKind = 'engine' }) {
    pruneSelections();
    if (!Array.isArray(allowedEngineIds) || !allowedEngineIds.length) return null;
    if (pendingSelections.size >= botConfig.maxPendingSelections
      || totalPendingBytes() + input.buffer.length > botConfig.maxPendingBytes) {
      throw Object.assign(new Error('Too many waiting engine selections.'), { code: 'QUEUE_FULL' });
    }
    const token = randomBytes(10).toString('hex');
    pendingSelections.set(token, {
      userId,
      messageId,
      input,
      allowedEngineIds,
      selectionKind,
      expiresAt: Date.now() + botConfig.selectionTtlMs,
    });
    return token;
  }

  function permitted(message) {
    if (!botConfig.allowedGuildIds.size) return true;
    return Boolean(message.guildId && botConfig.allowedGuildIds.has(String(message.guildId)));
  }

  async function editStatus(status, data) {
    return status.edit({ ...data, allowedMentions: ALLOWED_MENTIONS });
  }

  async function sendError(status, target, error) {
    const payload = buildErrorCard(publicError(error));
    if (status?.edit) return status.edit(payload);
    return target.reply(payload);
  }

  async function detect(source) {
    return detectForZigZag(source, {
      config: botConfig,
      detectStatic: options.detectStatic,
      timeoutMs: 12000,
    });
  }

  async function runWithProgress(engineId, input, edit, jobOptions = {}) {
    const dumper = DUMPER_BY_ID.get(engineId);
    const engine = dumper || (engineId === 'rename' ? RENAME : engineId === 'luraph'
      ? {id:'luraph', label:`Luraph v${jobOptions.luraphVersion}`, toolKey:'luraph', extension:'.luau'}
      : ENGINE_BY_ID.get(engineId));
    if (!engine) throw Object.assign(new Error('Unknown ZigZag engine.'), { code: 'UNKNOWN_ENGINE' });
    const execute = dumper ? runDumper : run;
    const startedAt = performance.now();
    let currentStage = 'engine-start';
    let heartbeat = null;
    const progress = createProgressReporter({
      edit,
      render: stage => buildEngineProcessingCard(engine, input, stage, elapsedText(startedAt)),
      keyOf: stage => engineProgressKey(engine, stage),
      minIntervalMs: options.progressIntervalMs ?? (DUMPER_BY_ID.has(engineId) ? 0 : 900),
    });
    try {
      return await queue.enqueue(async () => {
        await progress.report(currentStage);
        heartbeat = setInterval(() => { void progress.report(currentStage, { force: true }); }, 8000);
        heartbeat.unref?.();
        return execute(engineId, input, {
          maxInputBytes: botConfig.maxInputBytes,
          maxOutputBytes: botConfig.maxOutputBytes,
          timeoutMs: botConfig.processTimeoutMs,
          onProgress: stage => {
            currentStage = stage;
            void progress.report(stage);
          },
          ...(engineId === 'luraph' ? {luraphVersion:jobOptions.luraphVersion} : {}),
        });
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      await progress.stop();
    }
  }

  async function handleMessage(message) {
    if (!message || message.author?.bot) return;
    const command = parseCommand(message.content, botConfig.prefix);
    if (!command) return;
    if (!permitted(message)) return;
    if (command.name === 'lurp' && (!ownerId || String(message.author.id) !== ownerId)) {
      await message.reply(buildErrorCard('The Luraph panel is currently restricted to the bot owner.', {title:'Owner only'}));
      return;
    }

    if (command.name === 'help') {
      await message.reply(buildHelpCard(botConfig.prefix));
      return;
    }
    if (command.name === 'engines') {
      await message.reply(buildEnginesCard());
      return;
    }

    const userId = String(message.author.id);
    if (activeUsers.has(userId)) {
      await message.reply(buildErrorCard('You already have a ZigZag job in progress.', { title: 'Request already running' }));
      return;
    }
    activeUsers.add(userId);

    let status;
    let analysisHeartbeat = null;
    let analysisStage = 'reading-sample';
    let analysisInputBytes;
    const analysisStartedAt = performance.now();
    const runsDetection = command.name === 'detect' || command.name === 'deobf';
    const prepareChoices = command.name === 'deobf';
    const analysisCard = () => ['detect', 'deobf', 'dump', 'lurp'].includes(command.name)
      ? buildAnalysisProgressCard(analysisStage, elapsedText(analysisStartedAt), analysisInputBytes, { prepareChoices: true })
      : buildProcessingCard('Analyzing sample', 'Working on your sample.', {
        stage: 'Reading sample',
        meta: elapsedText(analysisStartedAt),
      });
    const setAnalysisStage = async (stage, inputBytes) => {
      analysisStage = stage;
      if (Number.isSafeInteger(inputBytes)) analysisInputBytes = inputBytes;
      return editStatus(status, analysisCard());
    };
    const stopAnalysisHeartbeat = () => {
      if (analysisHeartbeat) clearInterval(analysisHeartbeat);
      analysisHeartbeat = null;
    };
    try {
      if (command.name === 'get') {
        // No intermediate "Fetching" card: reply once with the fetched
        // result. Errors fall through to sendError, which replies fresh.
        const startedAt = performance.now();
        const fetched = await queue.enqueue(() => fetchReader(message, command.args, botConfig.maxInputBytes));
        const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
        const attachmentName = safeFilename(fetched.name);
        const file = { attachment: fetched.buffer, name: attachmentName };
        status = await message.reply(buildFetchedCard({
          name: fetched.name,
          size: fetched.buffer.length,
          durationMs,
          buffer: fetched.buffer,
          attachmentName,
          file,
        }));
        return;
      }

      status = await message.reply(analysisCard());
      analysisHeartbeat = setInterval(() => {
        void editStatus(status, analysisCard()).catch(() => {});
      }, 8000);
      analysisHeartbeat.unref?.();
      const input = await queue.enqueue(() => sourceReader(message, command.args, botConfig.maxInputBytes));
      if (command.name === 'lurp') {
        const source = new TextDecoder('utf-8', {fatal:true}).decode(input.buffer);
        await setAnalysisStage('detecting-obfuscator', input.buffer.length);
        const match = /^\s*--\s*This file was protected using Luraph Obfuscator v(14\.7|14\.8|14\.9|15(?:\.0)?)(?:\s|\[|$)/im.exec(source.slice(0, 8192));
        const detectedVersion = match?.[1]?.startsWith('15') ? '15.0' : match?.[1] || null;
        await setAnalysisStage('detecting-vm', input.buffer.length);
        try { await queue.enqueue(() => detect(source)); } catch { /* the Luraph version panel remains useful */ }
        for (const [oldToken, entry] of pendingLuraphSelections) {
          if (entry.userId === userId) pendingLuraphSelections.delete(oldToken);
        }
        if (pendingLuraphSelections.size >= botConfig.maxPendingSelections) {
          throw new InputError('Too many pending Luraph panels. Try again after an earlier panel expires.', 'SELECTION_BUSY');
        }
        const token = randomBytes(10).toString('hex');
        const expiresAt = Date.now() + botConfig.selectionTtlMs;
        await setAnalysisStage('preparing-choices', input.buffer.length);
        stopAnalysisHeartbeat();
        pendingLuraphSelections.set(token, {userId, messageId:status.id, input, detectedVersion, expiresAt});
        await editStatus(status, buildLuraphVersionCard(token, detectedVersion));
        return;
      }
      if (runsDetection) {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer);
        await setAnalysisStage('detecting-obfuscator', input.buffer.length);
        await setAnalysisStage('detecting-vm', input.buffer.length);
        let report;
        try { report = await queue.enqueue(() => detect(source)); }
        catch (error) {
          if (command.name === 'detect') throw error;
          report = null;
        }
        if (command.name === 'detect') {
          stopAnalysisHeartbeat();
          const allowedEngineIds = supportedEngineIds(report);
          const token = createPendingSelection({ userId, messageId: status.id, input, allowedEngineIds });
          try {
            await editStatus(status, buildDetectionCard(report, token));
          } catch (error) {
            if (token) pendingSelections.delete(token);
            throw error;
          }
          return;
        }
        const allowedEngineIds = supportedEngineIds(report);
        stopAnalysisHeartbeat();
        await setAnalysisStage('preparing-choices', input.buffer.length);
        const token = createPendingSelection({ userId, messageId: status.id, input, allowedEngineIds })
          || randomBytes(10).toString('hex');
        try {
          await editStatus(status, buildPickerCard(report, token, allowedEngineIds));
        } catch (error) {
          pendingSelections.delete(token);
          throw error;
        }
        return;
      }

      if (command.name === 'dump') {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer);
        await setAnalysisStage('detecting-obfuscator', input.buffer.length);
        await setAnalysisStage('detecting-vm', input.buffer.length);
        let dumpReport = null;
        try { dumpReport = await queue.enqueue(() => detect(source)); } catch { /* unknown defaults to Logger */ }
        await setAnalysisStage('preparing-choices', input.buffer.length);
        stopAnalysisHeartbeat();
        const recommendedId = recommendedDumperId(source, dumpReport);
        const allowedEngineIds = DUMPERS.map(dumper => dumper.id);
        const token = createPendingSelection({
          userId,
          messageId: status.id,
          input,
          allowedEngineIds,
          selectionKind: 'dumper',
        });
        try {
          await editStatus(status, buildDumperPickerCard(token, recommendedId));
        } catch (error) {
          pendingSelections.delete(token);
          throw error;
        }
        return;
      }

      const result = await runWithProgress('rename', input, payload => editStatus(status, payload));
      const attachmentName = safeFilename(result.outputName, 'renamed.lua');
      await editStatus(status, buildSuccessCard(result, {
        attachmentName,
        file: { attachment: result.buffer, name: attachmentName },
      }));
    } catch (error) {
      await sendError(status, message, error).catch(() => {});
      console.error(`[ZigZag v2] command failed (${cleanErrorCode(error)})`);
    } finally {
      stopAnalysisHeartbeat();
      activeUsers.delete(userId);
    }
  }

  async function ephemeralError(interaction, text) {
    const payload = buildErrorCard(text, { ephemeral: true, title: 'Unable to continue' });
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload).catch(() => {});
      return;
    }
    await interaction.reply(payload).catch(() => {});
  }

  async function handleInteraction(interaction) {
    if (!interaction?.isButton?.()) return;
    const helpAction = /^zigzag-help:(start|deobfuscation|dump|tools)$/.exec(String(interaction.customId || ''));
    if (helpAction) {
      const payload = buildHelpActionCard(helpAction[1], botConfig.prefix);
      if (!payload) return;
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply(payload).catch(() => {});
      } else if (typeof interaction.update === 'function') {
        await interaction.update(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
      return;
    }
    const luraphSelection = /^zigzag:lurp:([a-f0-9]{20}):(14-7|14-8|14-9|15-0|logger)$/.exec(String(interaction.customId || ''));
    if (luraphSelection) {
      const [, token, selection] = luraphSelection;
      const useLogger = selection === 'logger';
      const version = useLogger ? null : selection.replace('-', '.');
      const entry = pendingLuraphSelections.get(token);
      if (!entry || entry.expiresAt <= Date.now() || entry.messageId !== interaction.message?.id ||
          !interaction.guildId || (botConfig.allowedGuildIds.size && !botConfig.allowedGuildIds.has(String(interaction.guildId)))) {
        pendingLuraphSelections.delete(token);
        await ephemeralError(interaction, 'This Luraph selection has expired. Run .lurp again.');
        return;
      }
      if (String(interaction.user?.id) !== ownerId || String(interaction.user?.id) !== entry.userId) {
        await ephemeralError(interaction, 'Only the bot owner can use the Luraph panel.');
        return;
      }
      if (!useLogger && (entry.detectedVersion !== version || !['14.7', '15.0'].includes(version))) {
        await ephemeralError(interaction, 'That Luraph version is unavailable for this sample.');
        return;
      }
      if (activeUsers.has(entry.userId)) {
        await ephemeralError(interaction, 'You already have a ZigZag job in progress.');
        return;
      }
      pendingLuraphSelections.delete(token);
      activeUsers.add(entry.userId);
      let acknowledged = false;
      try {
        await interaction.deferUpdate();
        acknowledged = true;
        const selectedEngine = useLogger ? 'arena-env-logger' : 'luraph';
        const result = await runWithProgress(selectedEngine, entry.input, payload => interaction.editReply({
          ...payload, allowedMentions: ALLOWED_MENTIONS,
        }), useLogger ? {} : {luraphVersion:version});
        const attachmentName = safeFilename(result.outputName, 'luraph-output.luau');
        await interaction.editReply(buildSuccessCard(result, {
          attachmentName,
          file: {attachment:result.buffer, name:attachmentName},
        }));
      } catch (error) {
        const payload = buildErrorCard(publicError(error));
        if (acknowledged) await interaction.editReply(payload).catch(() => {});
        else await ephemeralError(interaction, publicError(error));
        console.error(`[ZigZag v2] engine job failed (${cleanErrorCode(error)})`);
      } finally {
        activeUsers.delete(entry.userId);
      }
      return;
    }
    if (String(interaction.customId || '').startsWith('zigzag:lurp:')) {
      await ephemeralError(interaction, 'That Luraph button is invalid or disabled.');
      return;
    }
    const selected = parseSelectionId(interaction.customId);
    if (!selected) return;
    pruneSelections();
    const entry = pendingSelections.get(selected.token);
    if (!entry || entry.expiresAt <= Date.now() || entry.messageId !== interaction.message?.id) {
      pendingSelections.delete(selected.token);
      await ephemeralError(interaction, 'This selection has expired. Run the original command again.');
      return;
    }
    if (entry.userId !== String(interaction.user?.id)) {
      await ephemeralError(interaction, 'Only the person who opened this engine selection can use it.');
      return;
    }
    if (activeUsers.has(entry.userId)) {
      await ephemeralError(interaction, 'You already have a ZigZag job in progress.');
      return;
    }

    const dumper = DUMPER_BY_ID.get(selected.engineId);
    const engine = dumper || ENGINE_BY_ID.get(selected.engineId);
    if (!engine) {
      await ephemeralError(interaction, 'That engine or constants dumper is not available in ZigZag v2.');
      return;
    }
    const expectedKind = dumper ? 'dumper' : 'engine';
    if (entry.selectionKind !== expectedKind) {
      await ephemeralError(interaction, 'That choice does not belong to this selection.');
      return;
    }
    if (!Array.isArray(entry.allowedEngineIds) || !entry.allowedEngineIds.includes(selected.engineId)) {
      await ephemeralError(interaction, 'That choice is not available for this selection.');
      return;
    }
    pendingSelections.delete(selected.token);
    activeUsers.add(entry.userId);
    let acknowledged = false;
    try {
      await interaction.deferUpdate();
      acknowledged = true;
      const result = await runWithProgress(engine.id, entry.input, payload => interaction.editReply({
        ...payload,
        allowedMentions: ALLOWED_MENTIONS,
      }));
      const attachmentName = safeFilename(result.outputName, dumper ? 'constants.json' : 'deobfuscated.lua');
      await interaction.editReply(buildSuccessCard(result, {
        attachmentName,
        file: { attachment: result.buffer, name: attachmentName },
      }));
    } catch (error) {
      const payload = buildErrorCard(publicError(error));
      if (acknowledged) await interaction.editReply(payload).catch(() => {});
      else await ephemeralError(interaction, publicError(error));
      console.error(`[ZigZag v2] engine job failed (${cleanErrorCode(error)})`);
    } finally {
      activeUsers.delete(entry.userId);
    }
  }

  const selectionTimer = setInterval(pruneSelections, 60_000);
  selectionTimer.unref?.();
  client.on(Events.MessageCreate, message => { void handleMessage(message).catch(error => console.error(`[ZigZag v2] message handler failed (${cleanErrorCode(error)})`)); });
  client.on(Events.InteractionCreate, interaction => { void handleInteraction(interaction).catch(error => console.error(`[ZigZag v2] interaction handler failed (${cleanErrorCode(error)})`)); });
  client.once(Events.ClientReady, readyClient => {
    botReady = true;
    console.log(`ZigZag v2 is ready as ${readyClient.user?.tag || 'Discord bot'}.`);
    void moonVeilStaticStatus().then(line => console.log(`[ZigZag v2] ${line}`));
  });

  return {
    client,
    pendingSelections,
    queue,
    handleMessage,
    handleInteraction,
    async start() {
      if (!botConfig.token) throw new Error('DISCORD_TOKEN is required; set it in Railway Variables or ZigZagV2/.env.');
      const rawPort = String(process.env.PORT ?? '').trim();
      if (rawPort) {
        if (!/^[1-9]\d*$/.test(rawPort) || Number(rawPort) > 65535) {
          throw new Error('PORT must be a valid TCP port.');
        }
        const { startHealthServer } = require(path.join(botConfig.discordBotSrc, 'health'));
        healthServer = await startHealthServer({
          port: Number(rawPort),
          isReady: () => botReady && (typeof client.isReady !== 'function' || client.isReady() === true),
          commit: process.env.RAILWAY_GIT_COMMIT_SHA,
        });
        healthServer.on('error', error => {
          console.error(`[ZigZag v2] health server failed (${cleanErrorCode(error)})`);
          process.exitCode = 1;
        });
      }
      try {
        await client.login(botConfig.token);
        return client;
      } catch (error) {
        if (healthServer) {
          await new Promise(resolve => healthServer.close(() => resolve()));
          healthServer = null;
        }
        client.destroy();
        throw error;
      }
    },
    async stop() {
      clearInterval(selectionTimer);
      client.destroy();
      if (healthServer) {
        const server = healthServer;
        healthServer = null;
        await new Promise(resolve => server.close(() => resolve()));
      }
    },
  };
}

async function start() {
  const bot = createBot();
  await bot.start();
  const shutdown = () => { void bot.stop().finally(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return bot;
}

if (require.main === module) {
  start().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { cleanErrorCode, createBot, moonVeilStaticStatus, publicError, safeFilename, start };
