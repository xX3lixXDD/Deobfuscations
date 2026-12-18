'use strict';

const path = require('node:path');
const config = require('./config');
// Use the same discord.js installation as the shared card shell. The combined
// image contains two discord.js versions; mixing their builders creates invalid
// nested Components V2 payloads.
const discord = require(require.resolve('discord.js', { paths: [config.discordBotSrc] }));
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  FileBuilder,
  escapeMarkdown,
} = discord;
const { card, cardMessage, block, fact } = require(path.join(config.discordBotSrc, 'card'));
const { ENGINES, ENGINE_BY_ID, DUMPERS, DUMPER_BY_ID } = require('./catalog');
const { selectionId } = require('./commands');
const { detectionResult, possibleMatchLines, supportedEngineIds } = require('./detection');
const { getEmojiTokens } = require('./emoji-assets');

const { success: SUCCESS_EMOJI, loading: LOADING_EMOJI } = getEmojiTokens();
const BRAND_LINE = 'ZigZag V2 · by `mrd.dev`';
const CARD_BODY_LIMIT = 3300;
const ALLOWED_MENTIONS = Object.freeze({ parse: [] });
const CARD_ACCENTS = Object.freeze({
  loading: 0x808080,
  success: 0x23a559,
  unknown: 0x000000,
  fetch: 0x000000,
  failure: 0xe74c3c,
});

const ANALYSIS_STEPS = Object.freeze([
  Object.freeze({ id: 'reading-sample', label: 'Reading sample' }),
  Object.freeze({ id: 'detecting-obfuscator', label: 'Detecting obfuscator' }),
  Object.freeze({ id: 'detecting-vm', label: 'Detecting VM structure' }),
  Object.freeze({ id: 'preparing-choices', label: 'Preparing choices' }),
]);

const DUMPER_STEPS = Object.freeze([
  Object.freeze({ id: 'dump-reading-input', label: 'Reading sample' }),
  Object.freeze({ id: 'dump-static-analysis', label: 'Running static constants analysis' }),
  Object.freeze({ id: 'luraph-capture', label: 'Running Luraph constants capture' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
const ARENA_ENV_LOGGER_STEPS = Object.freeze([
  Object.freeze({ id: 'dump-reading-input', label: 'Reading sample' }),
  Object.freeze({ id: 'dump-static-analysis', label: 'Running Logger in isolated runtime' }),
  Object.freeze({ id: 'verifying-source', label: 'Validating observation output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
const WYNFUSCATE_DUMPER_STEPS = Object.freeze([
  Object.freeze({ id: 'dump-reading-input', label: 'Reading sample' }),
  Object.freeze({ id: 'wynfuscate-parsing', label: 'Parsing wYnFuscate wrapper' }),
  Object.freeze({ id: 'wynfuscate-key-search', label: 'Searching for the constant-pool key' }),
  Object.freeze({ id: 'wynfuscate-decoding', label: 'Decoding the constant pool' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
// MoonVeil reports its real phases from the shared engine; the card lists them
// so a run no longer sits on a single "loading" step. Branches (static vs
// runtime vs fallback) reuse the closest listed step — see engineProgressKey.
const MOONVEIL_STEPS = Object.freeze([
  Object.freeze({ id: 'engine-start', label: 'Inspecting MoonVeil build' }),
  Object.freeze({ id: 'moonveil-static-analysis', label: 'Running static analyzers' }),
  Object.freeze({ id: 'moonveil-version-detection', label: 'Detecting MoonVeil version' }),
  Object.freeze({ id: 'moonveil-runtime-check', label: 'Checking the runtime engine' }),
  Object.freeze({ id: 'moonveil-runtime', label: 'Dumping the VM program' }),
  Object.freeze({ id: 'moonveil-delivery', label: 'Preparing the result' }),
  Object.freeze({ id: 'source-ast-cleanup', label: 'Applying bounded AST cleanup when supported' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
// One canonical 25ms route remains: the static Prometheus25 adapter. It
// preserves the raw engine output and reports validation independently.
const TWENTYFIVE_MS_STEPS = Object.freeze([
  Object.freeze({ id: 'engine-start', label: 'Inspecting 25ms sample' }),
  Object.freeze({ id: '25ms-inspecting', label: 'Checking the 25ms banner' }),
  Object.freeze({ id: '25ms-prometheus', label: 'Running static Prometheus analysis' }),
  Object.freeze({ id: '25ms-validating', label: 'Checking syntax and lift report' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output file' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
const HERCULES_STEPS = Object.freeze([
  Object.freeze({ id: 'engine-start', label: 'Starting the static engine' }),
  Object.freeze({ id: 'hercules-v2-decompile', label: 'Running Hercules VM Decompiler v2' }),
  Object.freeze({ id: 'hercules-auto-rename', label: 'Automatically normalizing synthetic names' }),
  Object.freeze({ id: 'source-ast-cleanup', label: 'Applying bounded AST cleanup when supported' }),
  Object.freeze({ id: 'hercules-name-logger', label: 'Collecting optional sandboxed Name Logger observations' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying reconstructed source' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing the output file' }),
]);

const PROMETHEUS_STEPS = Object.freeze([
  Object.freeze({ id: 'prometheus-parsing', label: 'Parsing Prometheus source' }),
  Object.freeze({ id: 'prometheus-wrappers', label: 'Removing wrappers' }),
  Object.freeze({ id: 'prometheus-constants', label: 'Recovering constants' }),
  Object.freeze({ id: 'prometheus-strings', label: 'Decrypting strings' }),
  Object.freeze({ id: 'prometheus-vmify', label: 'Removing Vmify layers' }),
  Object.freeze({ id: 'prometheus-restructure', label: 'Restructuring source' }),
  Object.freeze({ id: 'prometheus-compile-decompile', label: 'Compiling/decompiling source' }),
  Object.freeze({ id: 'source-ast-cleanup', label: 'Applying bounded AST cleanup when supported' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying reconstructed source' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);

function cleanText(value, limit = 120) {
  return escapeMarkdown(String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, limit));
}

function boundedBlocks(blocks, limit = CARD_BODY_LIMIT) {
  const result = [];
  let remaining = limit;
  for (const value of blocks) {
    const text = String(value ?? '').trim();
    if (!text || remaining <= 0) continue;
    if (text.length <= remaining) {
      result.push(text);
      remaining -= text.length + 2;
      continue;
    }
    if (remaining > 40) result.push(`${text.slice(0, remaining - 24)}\n… (details trimmed)`);
    break;
  }
  return result;
}

function v2Payload(options, { files = [], ephemeral = false } = {}) {
  const footer = options.footer ? `${options.footer} · ${BRAND_LINE}` : BRAND_LINE;
  const container = card({ ...options, footer });
  const accentColor = Number.isInteger(options.accentColor)
    && options.accentColor >= 0 && options.accentColor <= 0xffffff
    ? options.accentColor
    : CARD_ACCENTS.loading;
  container.setAccentColor(accentColor);
  const payload = cardMessage([container], {
    ephemeral,
    allowedMentions: ALLOWED_MENTIONS,
  });
  if (files.length) payload.files = files;
  return payload;
}

function fileComponent(name) {
  return new FileBuilder().setURL(`attachment://${name}`);
}

function inputSizeLabel(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return 'Input size unknown';
  if (bytes < 1024) return `${bytes} bytes input`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB input`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB input`;
}

function renderSteps(steps, currentId) {
  const currentIndex = steps.findIndex(step => step.id === currentId);
  return steps.map((step, index) => {
    if (index < currentIndex) return `${SUCCESS_EMOJI} ~~${step.label}~~`;
    if (index === currentIndex) return `${LOADING_EMOJI} **${step.label}**`;
    return `${LOADING_EMOJI} ${step.label}`;
  }).join('\n');
}

function engineButtonLabel(engine) {
  if (engine?.id === 'moonsec') return 'MoonSec';
  return engine?.label || 'Deobfuscator';
}

function selectionDescription(report) {
  const result = detectionResult(report);
  if (result.kind === 'identified' && result.supported) {
    const engine = ENGINE_BY_ID.get(result.engineId);
    return `Status: This Obfuscator Is Supported\nClick Button To Deobf (${cleanText(engineButtonLabel(engine), 60)})`;
  }
  if (result.kind === 'identified') {
    return `Status: This Obfuscator Isn't Supported Yet\nDetected **${cleanText(result.family, 100)}** version **${cleanText(result.version, 40)}** at **${result.confidence}**.`;
  }
  if (result.kind === 'plain') {
    return 'Status: Plain Lua / Open Source Code\nNo deobfuscator is needed.';
  }
  if (result.reason === 'conflict') {
    return 'Status: Conflicting detection signals';
  }
  return 'Status: Unknown / unsupported\nA reliable obfuscator match is not available.';
}

function buildPickerRows(token, enabledEngineIds = []) {
  const enabled = new Set(Array.isArray(enabledEngineIds) ? enabledEngineIds : []);
  const buttons = ENGINES.map(engine => {
    const recommended = enabled.has(engine.id);
    return new ButtonBuilder()
      .setCustomId(selectionId(token, engine.id))
      .setLabel(recommended ? `${engineButtonLabel(engine)} (Recommend)` : engineButtonLabel(engine))
      .setStyle(recommended ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!recommended);
  });
  return [
    new ActionRowBuilder().addComponents(...buttons.slice(0, 3)),
    new ActionRowBuilder().addComponents(...buttons.slice(3)),
  ];
}

function buildPickerCard(report, token, engineIds = supportedEngineIds(report)) {
  const supported = new Set(supportedEngineIds(report));
  const enabled = Array.isArray(engineIds) ? engineIds.filter(engineId => supported.has(engineId)) : [];
  return v2Payload({
    title: 'Choose a deobfuscator',
    tone: null,
    lead: selectionDescription(report),
    rows: buildPickerRows(token, enabled),
  });
}

function buildDumperRows(token, recommendedId = 'arena-env-logger') {
  return [new ActionRowBuilder().addComponents(...DUMPERS.map(dumper => {
    const recommended = dumper.id === recommendedId;
    return new ButtonBuilder()
      .setCustomId(selectionId(token, dumper.id))
      .setLabel(recommended ? `${dumper.label} (Recommend)` : dumper.label)
      .setStyle(recommended ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(false);
  }))];
}

function buildLuraphVersionCard(token, detectedVersion) {
  const versions = ['14.7', '14.8', '14.9', '15.0'];
  const rows = [new ActionRowBuilder().addComponents(...versions.map(version => {
    const supported = version === '14.7' || version === '15.0';
    const recommended = detectedVersion === version;
    return new ButtonBuilder()
      .setCustomId(`zigzag:lurp:${token}:${version.replace('.', '-')}`)
      .setLabel(`Luraph v${version}${recommended ? ' · Recommended' : ''}`)
      .setStyle(recommended ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!supported || !recommended);
  })), new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`zigzag:lurp:${token}:logger`)
      .setLabel('Run Logger')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(false),
  )];
  return v2Payload({
    title: 'Luraph · version analysis',
    tone: null,
    lead: detectedVersion ? `Detected Luraph v${detectedVersion}; the matching option is highlighted.` : 'No supported Luraph version banner was detected.',
    facts: [fact('Detected version', detectedVersion ? `Luraph v${detectedVersion}` : 'Unknown / unsupported')],
    blocks: [block('Versions and Logger', 'Choose the detected supported Luraph version for deobfuscation, or run Logger separately to capture sandbox-observed behavior. Logger is not a deobfuscator and cannot recover unobserved branches. v14.7 uses the existing Arena Bot deobfuscator. v15.0 is experimental; v14.8 and v14.9 remain disabled.')],
    rows,
  });
}

function buildDumperPickerCard(token, recommendedId = 'arena-env-logger') {
  return v2Payload({
    title: 'Choose constants dumper',
    tone: null,
    lead: 'Recommended option is highlighted in green. Logger runs the sample in its isolated runtime and requires SAFE_MODE=0.',
    rows: buildDumperRows(token, recommendedId),
  });
}

function safePossibleMatches(report) {
  return possibleMatchLines(report).map(line => {
    const match = /^(\d+(?:\.\d+)?%)\s+(.+)$/.exec(line);
    return match ? `${match[1]} ${cleanText(match[2], 120)}` : cleanText(line, 200);
  });
}

function detectionSummaryText(report) {
  const result = detectionResult(report);
  if (result.kind === 'plain') {
    return [
      'Status: Plain Lua / Open Source Code',
      'No supported obfuscator was identified.',
    ].join('\n');
  }
  if (result.kind === 'identified') {
    const engine = result.engineId ? ENGINE_BY_ID.get(result.engineId) : null;
    if (result.loaderOnly) {
      return [
        'Type: Loader only',
        `Possible match: ${result.confidence} ${cleanText(result.family, 120)}`,
        'Status: No bundled obfuscator payload was detected.',
        'External payload URLs were not followed or executed.',
      ].join('\n');
    }
    return [
      'Type: Encrypted / obfuscated',
      `Obfuscator: ${cleanText(result.family, 120)}`,
      `Version: ${cleanText(result.version, 40)}`,
      `Confidence: ${result.confidence}`,
      `Status: ${result.supported ? `This Obfuscator Is Supported (${cleanText(engineButtonLabel(engine), 60)})` : "This Obfuscator Isn't Supported Yet"}`,
    ].join('\n');
  }
  return [
    'Status: Unknown / unsupported',
    'A reliable match is not available.',
    'Possible matches:',
    ...safePossibleMatches(report),
  ].join('\n');
}

function buildDetectionCard(report, selectionToken) {
  const result = detectionResult(report);
  if (result.kind === 'plain') {
    return v2Payload({
      title: `${SUCCESS_EMOJI} Detection complete`,
      accentColor: CARD_ACCENTS.success,
      tone: null,
      facts: [
        fact('File type', 'Plain Lua / Open Source Code'),
        fact('Status:', 'No obfuscator detected; no deobfuscator is needed.'),
      ],
    });
  }

  if (result.kind === 'identified') {
    const engine = result.engineId ? ENGINE_BY_ID.get(result.engineId) : null;
    const status = result.supported
      ? `This Obfuscator Is Supported (${engineButtonLabel(engine)})`
      : "This Obfuscator Isn't Supported Yet";
    const rows = result.supported && selectionToken
      ? [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(selectionId(selectionToken, result.engineId))
        .setLabel(`${engineButtonLabel(engine)} (Recommend)`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(false))]
      : [];
    return v2Payload({
      title: `${SUCCESS_EMOJI} Detection complete`,
      accentColor: CARD_ACCENTS.success,
      tone: null,
      facts: [
        fact('File type', result.loaderOnly ? 'Loader only' : 'Encrypted / obfuscated'),
        fact('Obfuscator', cleanText(result.family, 120)),
        fact('Version', cleanText(result.version, 40)),
        fact('Confidence', result.confidence),
        fact('Status:', status),
      ],
      rows,
    });
  }

  const unavailable = result.reason === 'unavailable';
  return v2Payload({
    title: 'Unknown / unsupported',
    accentColor: CARD_ACCENTS.unknown,
    tone: null,
    lead: unavailable ? 'A reliable match is not available; the static detector could not complete.' : 'A reliable match is not available.',
    facts: [fact('Status:', 'Unknown / unsupported')],
    blocks: boundedBlocks([
      block('Possible matches', safePossibleMatches(report).join('\n')),
    ]),
  });
}

function buildProcessingCard(title = 'Analyzing sample', description = 'Working on your sample.', {
  stage = 'Reading sample',
  steps = [],
  meta = '0.0s elapsed',
} = {}) {
  const body = steps.length
    ? renderSteps(steps, stage)
    : String(stage || 'Reading sample');
  return v2Payload({
    title: `${LOADING_EMOJI} ${title || 'Analyzing sample'}`,
    tone: null,
    subject: description || 'Working on your sample.',
    blocks: [body],
    footer: meta || undefined,
  });
}

function buildAnalysisProgressCard(stage = 'reading-sample', elapsed = '0.0s elapsed', inputBytes, { prepareChoices = true } = {}) {
  const steps = prepareChoices ? ANALYSIS_STEPS : ANALYSIS_STEPS.slice(0, 3);
  const currentId = steps.some(step => step.id === stage) ? stage : 'reading-sample';
  const meta = inputBytes === undefined
    ? elapsed
    : `${inputSizeLabel(inputBytes)} • ${elapsed}`;
  return buildProcessingCard('Analyzing sample', 'Working on your sample.', {
    stage: currentId,
    steps,
    meta,
  });
}

function engineName(engine) {
  const names = {
    prometheus: 'Prometheus',
    chaoticgood: 'ChaoticGood',
    hercules: 'Hercules',
    ironbrew2: 'IronBrew 2',
    moonveil: 'MoonVeil',
    '25ms': '25ms',
    rename: 'Lua',
    'luraph-constants': 'Luraph',
    'wynfuscate-constants': 'wYnFuscate',
    'arena-env-logger': 'Logger',
  };
  return names[engine?.id] || cleanText(engine?.label || 'Deobfuscator', 100);
}

function engineProgressSteps(engine, stage) {
  if (engine?.id === 'arena-env-logger') return ARENA_ENV_LOGGER_STEPS;
  if (engine?.id === 'wynfuscate-constants') return WYNFUSCATE_DUMPER_STEPS;
  if (DUMPER_BY_ID.has(engine?.id)) return DUMPER_STEPS;
  if (engine?.id === 'prometheus') return PROMETHEUS_STEPS;
  if (engine?.id === 'hercules') return HERCULES_STEPS;
  if (engine?.id === 'moonveil') return MOONVEIL_STEPS;
  if (engine?.id === '25ms') return TWENTYFIVE_MS_STEPS;
  return Object.freeze([
    Object.freeze({ id: 'engine-start', label: `Running ${engineName(engine)} engine` }),
    ...(['rename', '25ms'].includes(engine?.id) ? [] : [
      Object.freeze({ id: 'source-ast-cleanup', label: 'Applying bounded AST cleanup when supported' }),
    ]),
    Object.freeze({ id: 'verifying-source', label: 'Verifying reconstructed source' }),
    Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
  ]);
}

function engineProgressKey(engine, stage) {
  const steps = engineProgressSteps(engine, stage);
  if (stage === 'engine-start' && engine?.id === 'prometheus') return 'prometheus-parsing';
  if (DUMPER_BY_ID.has(engine?.id) && ['engine-start', 'engine-preflight'].includes(stage)) return 'dump-reading-input';
  if (engine?.id === 'wynfuscate-constants' && stage === 'dump-static-analysis') return 'wynfuscate-parsing';
  if (engine?.id === 'moonveil') {
    // Preflight and the shared "inspecting" open stay on the first step.
    if (['engine-preflight', 'engine-start', 'moonveil-inspecting'].includes(stage)) return 'engine-start';
    // The static branch: analysis, its candidate check, and the runtime-failure
    // fallback all read as one step.
    if (['moonveil-static-analysis', 'moonveil-fallback-analysis', 'moonveil-candidate-verification'].includes(stage)) return 'moonveil-static-analysis';
    // Writing and delivery are the same "result is being prepared" moment.
    if (['moonveil-writing-output', 'moonveil-delivery'].includes(stage)) return 'moonveil-delivery';
    return steps.some(step => step.id === stage) ? stage : 'engine-start';
  }
  return steps.some(step => step.id === stage) ? stage : 'engine-start';
}

function buildEngineProcessingCard(engine, input, stage = 'engine-start', elapsed = '0.0s elapsed') {
  const name = engineName(engine);
  const steps = engineProgressSteps(engine, stage);
  const current = engineProgressKey(engine, stage);
  const title = DUMPER_BY_ID.has(engine?.id)
    ? `Running ${name} Constant Dumper`
    : engine?.id === 'rename'
      ? 'Renaming Lua sample'
      : `Running ${name} Deobfuscator`;
  const bytes = input?.buffer?.length;
  const meta = `${inputSizeLabel(bytes)} • ${elapsed}`;
  return buildProcessingCard(title, 'Working on your sample.', {
    stage: current,
    steps,
    meta,
  });
}

function safeCodePreview(buffer) {
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return 'Preview unavailable; see the attached file.'; }
  const lines = source.split(/\r\n|\n|\r/);
  if (/[\n\r]$/.test(source) && lines.at(-1) === '') lines.pop();
  let preview = lines.slice(0, 5).map(line => line.replace(/```/g, '`\u200b``')).join('\n');
  if (preview.length > 850) preview = `${preview.slice(0, 847)}…`;
  return `\`\`\`lua\n\n${preview || '(empty)'}\n\n\`\`\``;
}

function successTitle(engine, inspectionOnly = false, staticOnly = true, runtimeError = false, luraphV15 = null) {
  if (luraphV15?.mode === 'vm_analysis_report' && engine?.id === 'luraph-constants') return 'Luraph v15 VM Analysis Report Ready';
  if (runtimeError && engine?.id === 'arena-env-logger') return 'Logger Runtime Error · Partial Trace';
  if (inspectionOnly) return `${engineName(engine)} Inspection Result Ready`;
  if (engine?.id === 'luraph-constants' && !staticOnly) return 'Luraph v15 Sandbox Result Ready';
  if (engine?.id === 'rename') return 'Lua Renamed!';
  if (engine?.id === 'wynfuscate-constants') return 'wYnFuscate Constant Pool Dump Ready';
  if (engine?.id === 'arena-env-logger') return 'Logger Dump Ready';
  if (DUMPER_BY_ID.has(engine?.id)) return `${engineName(engine)} Static Inventory Ready`;
  return `${engineName(engine)} Deobfuscated!`;
}

function buildSuccessCard({ engine, durationMs, buffer, inspectionOnly, staticOnly = true, runtimeError = false, luraphV15, extraNote }, {
  attachmentName, file,
} = {}) {
  const title = successTitle(engine, inspectionOnly, staticOnly, runtimeError, luraphV15);
  const duration = Number.isFinite(durationMs) ? `${(durationMs / 1000).toFixed(4)}s` : '—';
  return v2Payload({
    title: `${SUCCESS_EMOJI} ${title}`,
    accentColor: CARD_ACCENTS.success,
    tone: null,
    subject: luraphV15?.mode === 'vm_analysis_report'
      ? 'Analysis report only; the sandbox did not recover source code.'
      : runtimeError && engine?.id === 'arena-env-logger'
        ? 'The logger stopped on a runtime error; this is an incomplete behavior trace, not recovered source.'
      : engine?.id === 'luraph-constants' && staticOnly === false
        ? 'Luraph v15 sandbox result; candidate/trace only, completeness and equivalence are unverified.'
      : inspectionOnly ? 'Inspection-only candidate; incomplete and unverified, not recovered source.' : title,
    blocks: [
      `Preview (first 5 lines):\n\n${safeCodePreview(buffer)}`,
    ],
    footer: `This file was generated in ${duration}`,
    files: attachmentName ? [fileComponent(attachmentName)] : [],
  }, { files: file ? [file] : [] });
}

function buildFetchedCard({ name, size, durationMs, buffer, attachmentName, file } = {}) {
  const fetchedText=Buffer.isBuffer(buffer)?buffer.subarray(0,4096).toString('utf8'):String(buffer||'').slice(0,4096);
  const obscuraBlocked=/your dumper got detected and blocked by obscura/i.test(fetchedText);
  const title = obscuraBlocked ? 'Obscura Blocked Fetch' : 'Script Fetched!';
  const duration = Number.isFinite(durationMs) ? `${(durationMs / 1000).toFixed(4)}s` : '—';
  const bytes = Number.isSafeInteger(size) ? `${size.toLocaleString('en-US')} bytes` : 'size unknown';
  return v2Payload({
    title: `${SUCCESS_EMOJI} ${title}`,
    accentColor: obscuraBlocked ? CARD_ACCENTS.failure : CARD_ACCENTS.fetch,
    tone: null,
    lead: obscuraBlocked
      ? 'Obscura returned its dumper-detected block banner; the protected script was not provided.'
      : 'Fetch successful; the downloaded bytes are attached unchanged.',
    blocks: [
      `Preview (first 5 lines):\n\n${safeCodePreview(buffer)}`,
    ],
    footer: `${obscuraBlocked?'Obscura response':'Fetched unchanged'} in ${duration} • ${bytes}`,
    files: attachmentName ? [fileComponent(attachmentName)] : [],
  }, { files: file ? [file] : [] });
}

function buildErrorCard(message, { ephemeral = false, title = 'Unable to complete' } = {}) {
  return v2Payload({
    title,
    accentColor: CARD_ACCENTS.failure,
    tone: null,
    blocks: [block('Details', cleanText(message || 'The request could not be completed.', 1800))],
  }, { ephemeral });
}

function helpButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('zigzag-help:start').setLabel('Start').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('zigzag-help:deobfuscation').setLabel('Deobfuscation').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('zigzag-help:dump').setLabel('Dump').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('zigzag-help:tools').setLabel('Tools').setStyle(ButtonStyle.Secondary),
  );
}

function buildHelpCard(prefix = '.') {
  const lines = [
    `**${prefix}deobf** - Detect and choose a supported Lua/Luau deobfuscator.`,
    `**${prefix}dump** - Choose a constants dumper; static analysis is the default.`,
    `**${prefix}detect** - Identify likely obfuscator families without running the sample.`,
    `**${prefix}rename** - Create a separate, conservative renamed copy.`,
    `**${prefix}get <url>** - Fetch one public HTTPS source file unchanged.`,
  ];
  return v2Payload({
    title: 'ZigZag V2',
    tone: null,
    blocks: [lines.join('\n')],
    rows: [helpButtons()],
    footer: 'Attach a .lua/.luau/.txt file, paste code, provide a URL, or reply to a sample.',
  });
}

function buildHelpActionCard(action, prefix = '.') {
  const panels = {
    start: {
      title: 'Start',
      lines: [
        'Attach one .lua/.luau/.txt file, paste source, provide one HTTPS URL, or reply to a message containing a sample.',
        `Run **${prefix}deobf** to detect the family and open its engine picker.`,
        `Use **${prefix}help** to reopen this guide; the buttons switch sections in this same message.`,
      ],
    },
    deobfuscation: {
      title: 'Deobfuscation',
      lines: [
        `Run **${prefix}deobf**. Every engine remains visible; a supported match is highlighted green as **(Recommend)**. Other engines stay visible but disabled unless the detector confirms them.`,
        ...ENGINES.map(engine => `**${engine.label}** - ${engine.note}`),
      ],
    },
    dump: {
      title: 'Dump',
      lines: [
        `Run **${prefix}dump**. A confident Luraph or wYnFuscate match is highlighted; unknown inputs recommend Logger. You still choose the button before a run starts.`,
        '**Luraph** - Static wrapper-literal inventory by default; it does not claim to decode the protected VM constant pool. Optional capture is gated and may produce partial results.',
        '**wYnFuscate** - Static constant-pool reconstruction for supported layouts; it does not execute the sample.',
        '**Logger** - Isolated simulated-runtime observation; requires SAFE_MODE=0 and is a partial behavior trace, not recovered source.',
        'A constants dump is data or a partial observation, not recovered source.',
      ],
    },
    tools: {
      title: 'Tools',
      lines: [
        `**${prefix}detect** - Static family detection and confidence report; does not run a deobfuscator.`,
        `**${prefix}rename** - Scope-aware semantic Renamer; writes a distinct copy and keeps uncertain bindings conservative.`,
        `**${prefix}get <url>** - Fetches one public HTTPS file unchanged; referenced URLs are not followed.`,
        `**${prefix}engines** - Lists the available deobfuscation engines.`,
      ],
    },
  };
  const panel = panels[action];
  if (!panel) return null;
  return v2Payload({
    title: panel.title,
    tone: null,
    blocks: [boundedBlocks(panel.lines).join('\n')],
    rows: [helpButtons()],
  });
}

function buildEnginesCard() {
  const lines = ENGINES.map(engine => `**${engine.label}** - ${engine.note}`);
  return v2Payload({ title: 'Tools', tone: null, blocks: [boundedBlocks(lines).join('\n')] });
}

module.exports = {
  ANALYSIS_STEPS,
  CARD_ACCENTS,
  DUMPER_STEPS,
  HERCULES_STEPS,
  LOADING_EMOJI,
  MOONVEIL_STEPS,
  PROMETHEUS_STEPS,
  SUCCESS_EMOJI,
  TWENTYFIVE_MS_STEPS,
  WYNFUSCATE_DUMPER_STEPS,
  buildAnalysisProgressCard,
  buildDetectionCard,
  buildDumperPickerCard,
  buildDumperRows,
  buildEngineProcessingCard,
  buildEnginesCard,
  buildErrorCard,
  buildFetchedCard,
  buildHelpActionCard,
  buildHelpCard,
  buildLuraphVersionCard,
  buildPickerCard,
  buildPickerRows,
  buildProcessingCard,
  buildSuccessCard,
  engineProgressKey,
  engineProgressSteps,
  safeCodePreview,
  selectionDescription,
};
