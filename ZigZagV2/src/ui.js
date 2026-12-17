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
  Object.freeze({ id: 'preparing-choices', label: 'Preparing choices' }),
]);

const DUMPER_STEPS = Object.freeze([
  Object.freeze({ id: 'dump-reading-input', label: 'Reading sample' }),
  Object.freeze({ id: 'dump-static-analysis', label: 'Running static constants analysis' }),
  Object.freeze({ id: 'luraph-capture', label: 'Running Luraph constants capture' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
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
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
// 25ms has two paths: the default static macro repair, and the opted-in
// runtime tracer (SAFE_MODE=0 + ZIGZAG_25MS_RUNTIME=1). engineProgressSteps
// picks the list from the reported stage so each path shows only its own
// phases instead of one generic loading step.
const TWENTYFIVE_MS_STATIC_STEPS = Object.freeze([
  Object.freeze({ id: 'engine-start', label: 'Inspecting 25ms sample' }),
  Object.freeze({ id: '25ms-inspecting', label: 'Reading operator macros' }),
  Object.freeze({ id: '25ms-normalizing', label: 'Reconstructing operator macros' }),
  Object.freeze({ id: '25ms-validating', label: 'Verifying the reconstruction' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);
const TWENTYFIVE_MS_RUNTIME_STEPS = Object.freeze([
  Object.freeze({ id: 'engine-start', label: 'Inspecting 25ms sample' }),
  Object.freeze({ id: '25ms-inspecting', label: 'Reading operator macros' }),
  Object.freeze({ id: '25ms-devirtualizing', label: 'Dumping the VM program' }),
  Object.freeze({ id: '25ms-validating', label: 'Verifying the reconstruction' }),
  Object.freeze({ id: 'verifying-source', label: 'Verifying output' }),
  Object.freeze({ id: 'preparing-download', label: 'Preparing download' }),
]);

const DUMPER_SPONSOR_FOOTER = '[Sponsored by Veltrix](https://discord.gg/r6siege) · Cheapest & most reliable game cheats & accounts!';

const PROMETHEUS_STEPS = Object.freeze([
  Object.freeze({ id: 'prometheus-parsing', label: 'Parsing Prometheus source' }),
  Object.freeze({ id: 'prometheus-wrappers', label: 'Removing wrappers' }),
  Object.freeze({ id: 'prometheus-constants', label: 'Recovering constants' }),
  Object.freeze({ id: 'prometheus-strings', label: 'Decrypting strings' }),
  Object.freeze({ id: 'prometheus-vmify', label: 'Removing Vmify layers' }),
  Object.freeze({ id: 'prometheus-restructure', label: 'Restructuring source' }),
  Object.freeze({ id: 'prometheus-compile-decompile', label: 'Compiling/decompiling source' }),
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
  const buttons = ENGINES.map(engine => new ButtonBuilder()
    .setCustomId(selectionId(token, engine.id))
    .setLabel(engineButtonLabel(engine))
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(!enabled.has(engine.id)));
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

function buildDumperRows(token) {
  return [new ActionRowBuilder().addComponents(...DUMPERS.map(dumper => new ButtonBuilder()
    .setCustomId(selectionId(token, dumper.id))
    .setLabel(dumper.label)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(false)))];
}

function buildDumperPickerCard(token) {
  return v2Payload({
    title: 'Choose constants dumper',
    tone: null,
    lead: 'No dumper was selected automatically. Choose only if you know the obfuscator.',
    rows: buildDumperRows(token),
    footer: DUMPER_SPONSOR_FOOTER,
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
        .setLabel(engineButtonLabel(engine))
        .setStyle(ButtonStyle.Secondary)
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
  const steps = prepareChoices ? ANALYSIS_STEPS : ANALYSIS_STEPS.slice(0, 2);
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
    ironbrew2: 'IronBrew 2',
    moonveil: 'MoonVeil',
    '25ms': '25ms',
    rename: 'Lua',
    'luraph-constants': 'Luraph',
    'wynfuscate-constants': 'wYnFuscate',
  };
  return names[engine?.id] || cleanText(engine?.label || 'Deobfuscator', 100);
}

function engineProgressSteps(engine, stage) {
  if (engine?.id === 'wynfuscate-constants') return WYNFUSCATE_DUMPER_STEPS;
  if (DUMPER_BY_ID.has(engine?.id)) return DUMPER_STEPS;
  if (engine?.id === 'prometheus') return PROMETHEUS_STEPS;
  if (engine?.id === 'moonveil') return MOONVEIL_STEPS;
  if (engine?.id === '25ms') {
    return stage === '25ms-devirtualizing' ? TWENTYFIVE_MS_RUNTIME_STEPS : TWENTYFIVE_MS_STATIC_STEPS;
  }
  return Object.freeze([
    Object.freeze({ id: 'engine-start', label: `Running ${engineName(engine)} engine` }),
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

function successTitle(engine, inspectionOnly = false) {
  if (inspectionOnly) return `${engineName(engine)} Inspection Result Ready`;
  if (engine?.id === 'rename') return 'Lua Renamed!';
  if (engine?.id === 'wynfuscate-constants') return 'wYnFuscate Constant Pool Dump Ready';
  if (DUMPER_BY_ID.has(engine?.id)) return `${engineName(engine)} Static Inventory Ready`;
  return `${engineName(engine)} Deobfuscated!`;
}

function buildSuccessCard({ engine, durationMs, buffer, extraNote, inspectionOnly }, { attachmentName, file } = {}) {
  const title = successTitle(engine, inspectionOnly);
  const duration = Number.isFinite(durationMs) ? `${(durationMs / 1000).toFixed(4)}s` : '—';
  return v2Payload({
    title: `${SUCCESS_EMOJI} ${title}`,
    accentColor: CARD_ACCENTS.success,
    tone: null,
    subject: inspectionOnly ? 'Inspection output; this is not a proven deobfuscation.' : title,
    blocks: [
      `Preview (first 5 lines):\n\n${safeCodePreview(buffer)}`,
      ...(extraNote ? [block('Scope', cleanText(extraNote, 1000))] : []),
    ],
    footer: `This file was generated in ${duration}`,
    files: attachmentName ? [fileComponent(attachmentName)] : [],
  }, { files: file ? [file] : [] });
}

function safeSourceLabel(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password) return 'HTTPS URL';
    // Do not echo query strings or fragments, which can contain access tokens.
    return cleanText(`${url.origin}${url.pathname}`.slice(0, 240), 240);
  } catch {
    return 'HTTPS URL';
  }
}

function buildFetchedCard({ name, size, durationMs, buffer, attachmentName, file, sourceUrl, detectionReport } = {}) {
  const title = 'Script Fetched!';
  const duration = Number.isFinite(durationMs) ? `${(durationMs / 1000).toFixed(4)}s` : '—';
  const bytes = Number.isSafeInteger(size) ? `${size.toLocaleString('en-US')} bytes` : 'size unknown';
  const source = safeSourceLabel(sourceUrl);
  const result = detectionResult(detectionReport);
  const safetyText = result.kind === 'identified' && result.loaderOnly
    ? 'The downloaded file is a loader; referenced payload URLs were not followed or executed.'
    : 'The downloaded source was not executed, and its referenced URLs were not followed.';
  return v2Payload({
    title: `${SUCCESS_EMOJI} ${title}`,
    accentColor: CARD_ACCENTS.fetch,
    tone: null,
    lead: 'Fetch successful; the downloaded bytes are attached unchanged.',
    blocks: [
      block('Fetch', `Source: ${source}`),
      `Preview (first 5 lines):\n\n${safeCodePreview(buffer)}`,
      block('Detect', detectionSummaryText(detectionReport)),
      block('Safety', safetyText),
    ],
    footer: `Fetched unchanged in ${duration} • ${bytes}`,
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
    `**${prefix}deobf** - Deobfuscate a Lua/Luau sample with an existing engine.`,
    `**${prefix}dump** - Choose Luraph or wYnFuscate manually; the sample is never executed.`,
    `**${prefix}detect** - Identify the likely obfuscator with static heuristics.`,
    `**${prefix}rename** - Conservatively rename Lua/Luau identifiers.`,
    `**${prefix}get <url>** - Fetch a Lua/Luau source file from an HTTPS URL.`,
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
      lines: ['Attach a .lua/.luau/.txt file, paste code, provide a URL, or reply to a sample.', `Then run **${prefix}deobf** to begin.`],
    },
    deobfuscation: {
      title: 'Deobfuscation',
      lines: [`Run **${prefix}deobf** with an attachment, pasted source, a reply, or one HTTPS URL.`, 'Only the matching supported engine is enabled; the other visible choices are disabled.'],
    },
    dump: {
      title: 'Dump',
      lines: [`Run **${prefix}dump** with an attachment, pasted source, a reply, or one HTTPS URL.`, 'Choose Luraph or wYnFuscate manually; no dumper is selected automatically and the sample is not executed.'],
    },
    tools: {
      title: 'Tools',
      lines: ENGINES.map(engine => `**${engine.label}** - ${engine.note}`),
    },
  };
  const panel = panels[action];
  if (!panel) return null;
  return v2Payload({ title: panel.title, tone: null, blocks: [boundedBlocks(panel.lines).join('\n')] }, { ephemeral: true });
}

function buildEnginesCard() {
  const lines = ENGINES.map(engine => `**${engine.label}** - ${engine.note}`);
  return v2Payload({ title: 'Tools', tone: null, blocks: [boundedBlocks(lines).join('\n')] });
}

module.exports = {
  ANALYSIS_STEPS,
  CARD_ACCENTS,
  DUMPER_STEPS,
  DUMPER_SPONSOR_FOOTER,
  LOADING_EMOJI,
  MOONVEIL_STEPS,
  PROMETHEUS_STEPS,
  SUCCESS_EMOJI,
  TWENTYFIVE_MS_RUNTIME_STEPS,
  TWENTYFIVE_MS_STATIC_STEPS,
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
  buildPickerCard,
  buildPickerRows,
  buildProcessingCard,
  buildSuccessCard,
  engineProgressKey,
  engineProgressSteps,
  safeCodePreview,
  selectionDescription,
};
