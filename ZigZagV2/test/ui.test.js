'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ButtonStyle, MessageFlags } = require('discord.js');
const { EMOJI_TOKENS } = require('../src/emoji-assets');
const { ENGINES, DUMPERS } = require('../src/catalog');
const { supportedEngineIds } = require('../src/detection');
const {
  ANALYSIS_STEPS,
  CARD_ACCENTS,
  DUMPER_STEPS,
  HERCULES_STEPS,
  WYNFUSCATE_DUMPER_STEPS,
  LOADING_EMOJI,
  MOONVEIL_STEPS,
  PROMETHEUS_STEPS,
  SUCCESS_EMOJI,
  TWENTYFIVE_MS_STEPS,
  engineProgressKey,
  engineProgressSteps,
  buildAnalysisProgressCard,
  buildDetectionCard,
  buildDumperPickerCard,
  buildDumperRows,
  buildEngineProcessingCard,
  buildErrorCard,
  buildFetchedCard,
  buildHelpActionCard,
  buildHelpCard,
  buildLuraphVersionCard,
  buildPickerCard,
  buildSuccessCard,
} = require('../src/ui');

function assertComponentsV2(payload) {
  assert.ok(payload.flags & MessageFlags.IsComponentsV2, 'message has the Components V2 flag');
  assert.equal(payload.content, undefined, 'V2 messages do not use legacy content');
  assert.equal(payload.embeds, undefined, 'V2 messages do not use embeds');
  assert.equal(payload.components.length, 1);
  assert.equal(payload.components[0].type, 17, 'message uses a Container component');
  return payload.components[0];
}

function walk(container) {
  const nodes = [];
  const visit = node => {
    nodes.push(node);
    for (const child of node.components || []) visit(child);
    if (node.accessory) visit(node.accessory);
  };
  visit(container);
  return nodes;
}

function displayText(container) {
  return walk(container).filter(component => component.type === 10).map(component => component.content).join('\n');
}

test('engine picker keeps every engine visible, highlights the supported recommendation, and disables the rest', () => {
  const report = {
    status: 'identified',
    candidates: [{ family: 'Prometheus', confidence: 'medium', evidence: ['prometheusShape'] }],
  };
  const payload = buildPickerCard(report, '0123456789abcdefabcd');
  const container = assertComponentsV2(payload);
  assert.match(displayText(container), /Choose a deobfuscator/);
  assert.match(displayText(container), /Prometheus/);
  assert.match(displayText(container), /Status: This Obfuscator Is Supported/);
  assert.match(displayText(container), /Click Button To Deobf \(Prometheus\)/);

  const rows = container.components.filter(component => component.type === 1);
  const buttons = rows.flatMap(row => row.components);
  assert.deepEqual(rows.map(row => row.components.length), [3, 4]);
  assert.deepEqual(buttons.map(button => button.custom_id.split(':').at(-1)), ENGINES.map(engine => engine.id));
  assert.deepEqual(buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== 'prometheus'));
  assert.deepEqual(buttons.map(button => button.style), ENGINES.map(engine => engine.id === 'prometheus' ? ButtonStyle.Success : ButtonStyle.Secondary));
  assert.equal(buttons[1].label, 'Prometheus (Recommend)');

  const assertAllDisabled = card => {
    const disabledContainer = assertComponentsV2(card);
    const disabledRows = disabledContainer.components.filter(component => component.type === 1);
    const disabledButtons = disabledRows.flatMap(row => row.components);
    assert.deepEqual(disabledRows.map(row => row.components.length), [3, 4]);
    assert.deepEqual(disabledButtons.map(button => button.custom_id.split(':').at(-1)), ENGINES.map(engine => engine.id));
    assert.ok(disabledButtons.every(button => button.disabled));
  };
  const supportedV2 = buildPickerCard({
    status: 'identified', candidates: [{ family: 'MoonVeil 2.x', version: '2.x', confidence: 'high' }],
  }, '0123456789abcdefabcd');
  const supportedV2Buttons = assertComponentsV2(supportedV2).components
    .filter(component => component.type === 1).flatMap(row => row.components);
  assert.deepEqual(supportedV2Buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== 'moonveil'));
  assertAllDisabled(buildPickerCard({
    status: 'identified', candidates: [{ family: 'MoonVeil', confidence: 'high' }],
  }, '0123456789abcdefabcd'));

  const supportedV1 = buildPickerCard({
    status: 'identified', candidates: [{ family: 'MoonVeil', version: 'v1.3.3', confidence: 'high' }],
  }, '0123456789abcdefabcd');
  const supportedV1Buttons = assertComponentsV2(supportedV1).components
    .filter(component => component.type === 1).flatMap(row => row.components);
  assert.deepEqual(supportedV1Buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== 'moonveil'));

  assertAllDisabled(buildPickerCard({
    status: 'identified', candidates: [{ family: 'MoonVeil', version: '1.5.0', confidence: 'high' }],
  }, '0123456789abcdefabcd'));
  assertAllDisabled(buildPickerCard({
    status: 'identified', candidates: [{ family: 'MoonVeil 2.x', version: '1.4.5', confidence: 'high' }],
  }, '0123456789abcdefabcd'));
});

test('all seven ZigZag engines route their own single-family match even at low heuristic confidence', () => {
  const cases = [
    { family: 'Hercules', version: '2.0.1', engineId: 'hercules' },
    { family: 'Prometheus', engineId: 'prometheus' },
    { family: 'MoonSec V3', engineId: 'moonsec' },
    { family: 'ChaoticGood', engineId: 'chaoticgood' },
    { family: 'IronBrew-like', engineId: 'ironbrew2' },
    { family: 'MoonVeil', version: 'v1.4.5', engineId: 'moonveil' },
    { family: '25ms', engineId: '25ms' },
  ];
  assert.deepEqual(cases.map(item => item.engineId), ENGINES.map(engine => engine.id));

  for (const item of cases) {
    const report = {
      status: 'identified',
      candidates: [{ family: item.family, ...(item.version ? { version: item.version } : {}), confidence: 'low' }],
    };
    assert.deepEqual(supportedEngineIds(report), [item.engineId], item.family);
    const container = assertComponentsV2(buildPickerCard(report, '0123456789abcdefabcd'));
    const buttons = container.components.filter(component => component.type === 1)
      .flatMap(row => row.components);
    assert.deepEqual(buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== item.engineId), item.family);
  }

});

test('IronBrew-like and generic IronBrew matches offer IB2, but explicit v1/v3 stay disabled', () => {
  for (const family of ['IronBrew-like', 'IronBrew']) {
    const report = { status: 'identified', candidates: [{ family, confidence: 'low' }] };
    assert.deepEqual(supportedEngineIds(report), ['ironbrew2']);
    const container = assertComponentsV2(buildPickerCard(report, '0123456789abcdefabcd'));
    assert.match(displayText(container), /This Obfuscator Is Supported/);
    const buttons = container.components.filter(component => component.type === 1)
      .flatMap(row => row.components);
    assert.deepEqual(buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== 'ironbrew2'));
  }

  const specificV2 = { status: 'identified', candidates: [{ family: 'IronBrew 2', version: '2.x', confidence: 'medium' }] };
  assert.deepEqual(supportedEngineIds(specificV2), ['ironbrew2']);
  const v2Buttons = assertComponentsV2(buildPickerCard(specificV2, '0123456789abcdefabcd')).components
    .filter(component => component.type === 1).flatMap(row => row.components);
  assert.deepEqual(v2Buttons.map(button => button.disabled), ENGINES.map(engine => engine.id !== 'ironbrew2'));

  for (const candidate of [
    { family: 'IronBrew 1', version: 'v1' },
    { family: 'IronBrew 3', version: 'v3' },
    { family: 'IronBrew-like', version: 'v1.2.0' },
    { family: 'IronBrew', version: 'v3.0' },
    { family: 'IronBrew 2', version: 'v3.0' },
    { family: 'IronBrew 1', version: 'v2.0' },
    { family: 'IronBrew 3', version: 'v2.0' },
  ]) {
    const report = { status: 'identified', candidates: [{ ...candidate, confidence: 'low' }] };
    assert.deepEqual(supportedEngineIds(report), []);
    const container = assertComponentsV2(buildPickerCard(report, '0123456789abcdefabcd'));
    const buttons = container.components.filter(component => component.type === 1)
      .flatMap(row => row.components);
    assert.ok(buttons.every(button => button.disabled), JSON.stringify(candidate));
  }

  const luraph = { status: 'identified', candidates: [{ family: 'Luraph v14.8', version: 'v14.8', confidence: 'low' }] };
  assert.deepEqual(supportedEngineIds(luraph), [], 'Luraph is detected by version but is not a deobfuscator engine in this picker');
  const luraphCard = assertComponentsV2(buildDetectionCard(luraph, '0123456789abcdefabcd'));
  assert.match(displayText(luraphCard), /Luraph v14\.8/);
  assert.match(displayText(luraphCard), /Version\*\* v14\.8/);
  assert.equal(luraphCard.components.filter(component => component.type === 1).length, 0);
});

test('Luraph version panel keeps the four versions visible and enables only the detected supported option', () => {
  const payload = buildLuraphVersionCard('0123456789abcdefabcd', '14.7');
  assertComponentsV2(payload);
  const buttons = payload.components.flatMap(component => component.components || [])
    .flatMap(component => component.components || []).filter(component => component.type === 2);
  assert.deepEqual(buttons.map(button => button.label), [
    'Luraph v14.7 · Recommended', 'Luraph v14.8', 'Luraph v14.9', 'Luraph v15.0', 'Run Logger',
  ]);
  assert.deepEqual(buttons.map(button => button.disabled), [false, true, true, true, false]);
  assert.equal(buttons[0].style, ButtonStyle.Success);
  assert.equal(buttons[4].style, ButtonStyle.Secondary);
});

test('dumper picker keeps all choices visible and highlights the default Logger recommendation', () => {
  const container = assertComponentsV2(buildDumperPickerCard('0123456789abcdefabcd'));
  const text = displayText(container);
  assert.match(text, /^## Choose constants dumper$/m);
  assert.match(text, /Recommended option is highlighted in green/);
  assert.ok(text.includes('ZigZag V2 · by `mrd.dev`'));
  assert.doesNotMatch(text, /Sponsored by|discord\.gg\/r6siege|game cheats/i);

  const rows = container.components.filter(component => component.type === 1);
  const buttons = rows.flatMap(row => row.components);
  assert.deepEqual(rows.map(row => row.components.length), [3]);
  assert.deepEqual(buttons.map(button => button.custom_id.split(':').at(-1)), DUMPERS.map(dumper => dumper.id));
  assert.deepEqual(buttons.map(button => button.label), ['Luraph', 'wYnFuscate', 'Logger (Recommend)']);
  assert.ok(buttons.every(button => button.disabled === false));
  assert.deepEqual(buttons.map(button => button.style), [ButtonStyle.Secondary, ButtonStyle.Secondary, ButtonStyle.Success]);
});

test('ZigZag V2 help card matches the command, button, and branded footer layout in Components V2', () => {
  const payload = buildHelpCard('.');
  const container = assertComponentsV2(payload);
  const text = displayText(container);
  assert.match(text, /^## ZigZag V2$/m);
  assert.ok(text.includes('ZigZag V2 · by `mrd.dev`'));
  for (const command of ['.deobf', '.dump', '.detect', '.rename', '.get <url>']) assert.ok(text.includes(command));
  assert.match(text, /Attach a \.lua\/\.luau\/\.txt file, paste code, provide a URL, or reply to a sample\./);
  assert.doesNotMatch(text, /Sponsored by Veltrix|discord\.gg\/r6siege|\.gg\/syncrypt/);

  const row = container.components.find(component => component.type === 1);
  assert.deepEqual(row.components.map(button => button.label), ['Start', 'Deobfuscation', 'Dump', 'Tools']);
  assert.deepEqual(row.components.map(button => button.custom_id), [
    'zigzag-help:start',
    'zigzag-help:deobfuscation',
    'zigzag-help:dump',
    'zigzag-help:tools',
  ]);
  assert.ok(row.components.every(button => button.style === ButtonStyle.Secondary));
});

test('analysis progress uses only the inline bot emojis for steps and keeps elapsed-time metadata', () => {
  const reading = buildAnalysisProgressCard('reading-sample', '1.2s elapsed');
  const readingContainer = assertComponentsV2(reading);
  const readingText = displayText(readingContainer);
  assert.match(readingText, new RegExp(`^## ${LOADING_EMOJI} Analyzing sample$`, 'm'));
  assert.match(readingText, /^Working on your sample\.$/m);
  assert.match(readingText, /Reading sample/);
  assert.match(readingText, /Detecting obfuscator/);
  assert.match(readingText, /Preparing choices/);
  assert.match(readingText, /1\.2s elapsed/);
  assert.doesNotMatch(readingText, /Sponsored by Veltrix|discord\.gg\/r6siege|\.gg\/syncrypt/);
  assert.deepEqual(ANALYSIS_STEPS.map(step => step.label), ['Reading sample', 'Detecting obfuscator', 'Detecting VM structure', 'Preparing choices']);

  const detectingText = displayText(assertComponentsV2(buildAnalysisProgressCard('detecting-obfuscator', '2.3s elapsed', 1536)));
  assert.match(detectingText, /1\.5 KB input • 2\.3s elapsed/);
  assert.match(detectingText, new RegExp(`${LOADING_EMOJI} \\*\\*Detecting obfuscator\\*\\*`));
  const vmText = displayText(assertComponentsV2(buildAnalysisProgressCard('detecting-vm', '2.8s elapsed', 1536)));
  assert.match(vmText, /Detecting VM structure/);
  assert.match(vmText, new RegExp(`${LOADING_EMOJI} \\*\\*Detecting VM structure\\*\\*`));
  assert.doesNotMatch(detectingText, /✓|▼|▸|▫/);
});

test('Prometheus progress exposes the engine pipeline and bot emojis for each step', () => {
  const input = { buffer: Buffer.alloc(1536) };
  const payload = buildEngineProcessingCard({ id: 'prometheus', label: 'WeAreDevs / Prometheus' }, input, 'prometheus-strings', '4.2s elapsed');
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /^## .* Running Prometheus Deobfuscator$/m);
  assert.match(text, /Parsing Prometheus source/);
  assert.match(text, /Recovering constants/);
  assert.match(text, /Decrypting strings/);
  assert.match(text, /Removing wrappers/);
  assert.match(text, /Removing Vmify layers/);
  assert.match(text, /Restructuring source/);
  assert.match(text, /Compiling\/decompiling source/);
  assert.match(text, /Verifying reconstructed source/);
  assert.match(text, /Preparing download/);
  assert.match(text, new RegExp(`${LOADING_EMOJI} \\*\\*Decrypting strings\\*\\*`));
  assert.doesNotMatch(text, /✓|▼|▸|▫/);
  assert.match(text, /1\.5 KB input • 4\.2s elapsed/);
  assert.doesNotMatch(text, /Sponsored by Veltrix|discord\.gg\/r6siege|\.gg\/syncrypt/);
  assert.deepEqual(PROMETHEUS_STEPS.map(step => step.id), [
    'prometheus-parsing',
    'prometheus-wrappers',
    'prometheus-constants',
    'prometheus-strings',
    'prometheus-vmify',
    'prometheus-restructure',
    'prometheus-compile-decompile',
    'source-ast-cleanup',
    'verifying-source',
    'preparing-download',
  ]);
});

test('constant dumper progress reports static-analysis and output phases', () => {
  const payload = buildEngineProcessingCard({ id: 'luraph-constants', label: 'Luraph' }, { buffer: Buffer.alloc(1536) }, 'dump-static-analysis', '3.1s elapsed');
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /^## .* Running Luraph Constant Dumper$/m);
  assert.match(text, /Reading sample/);
  assert.match(text, new RegExp(`${LOADING_EMOJI} \\*\\*Running static constants analysis\\*\\*`));
  assert.match(text, /Verifying output/);
  assert.match(text, /Preparing download/);
  assert.match(text, /1\.5 KB input • 3\.1s elapsed/);
  assert.deepEqual(DUMPER_STEPS.map(step => step.id), [
    'dump-reading-input', 'dump-static-analysis', 'luraph-capture', 'verifying-source', 'preparing-download',
  ]);
});

test('wYnFuscate dumper progress exposes its parsing, key-search, decoding, and output stages', () => {
  const payload = buildEngineProcessingCard(
    { id: 'wynfuscate-constants', label: 'wYnFuscate' },
    { buffer: Buffer.alloc(2048) },
    'wynfuscate-key-search',
    '4.2s elapsed',
  );
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /^## .* Running wYnFuscate Constant Dumper$/m);
  assert.match(text, /Parsing wYnFuscate wrapper/);
  assert.match(text, new RegExp(`${LOADING_EMOJI} \\*\\*Searching for the constant-pool key\\*\\*`));
  assert.match(text, /Decoding the constant pool/);
  assert.match(text, /Verifying output/);
  assert.match(text, /Preparing download/);
  assert.deepEqual(WYNFUSCATE_DUMPER_STEPS.map(step => step.id), [
    'dump-reading-input', 'wynfuscate-parsing', 'wynfuscate-key-search', 'wynfuscate-decoding',
    'verifying-source', 'preparing-download',
  ]);
});

test('Luraph VM analysis reports are labeled as reports rather than recovered code', () => {
  const report = Buffer.from('Luraph v15.0 sandbox VM analysis report\\nStatic VM analysis: 4 dispatcher loops\\nConclusion: no source was recovered.');
  const text = displayText(assertComponentsV2(buildSuccessCard({
    engine: { id: 'luraph-constants', label: 'Luraph' },
    buffer: report,
    staticOnly: false,
    luraphV15: { mode: 'vm_analysis_report', sandboxed: true, completeness: 'analysis-only' },
  })));
  assert.match(text, /Luraph v15 VM Analysis Report Ready/);
  assert.match(text, /Analysis report only; the sandbox did not recover source code/);
  assert.doesNotMatch(text, /Luraph v15 Sandbox Result Ready/);
});

test('Logger runtime errors are titled as partial traces, not successful dumps', () => {
  const output = Buffer.from('-- Arena Env: Luau VM; Roblox values are simulated. Trace is partial.\\n-- Runtime error: target:3: attempt to index nil with \'IFKI\'\\n');
  const text = displayText(assertComponentsV2(buildSuccessCard({
    engine: { id: 'arena-env-logger', label: 'Logger' },
    buffer: output,
    runtimeError: true,
  })));
  assert.match(text, /Logger Runtime Error · Partial Trace/);
  assert.match(text, /incomplete behavior trace, not recovered source/);
  assert.doesNotMatch(text, /Logger Dump Ready/);
});

test('success card omits verbose notes and attaches only the primary output file', () => {
  const buffer = Buffer.from('one\ntwo\nthree\nfour\nfive\nsix');
  const namesReport = Buffer.from('{"names":[],"calls":[]}');
  const payload = buildSuccessCard({
    engine: { id: 'prometheus', label: 'WeAreDevs / Prometheus', note: 'Static test result.' },
    inputName: 'sample.lua', outputName: 'sample.out.lua', durationMs: 900, buffer,
    extraNote: 'Static cleanup note.',
  }, {
    attachmentName: 'sample.out.lua',
    file: { attachment: buffer, name: 'sample.out.lua' },
    additionalAttachments: [{ attachment: namesReport, name: 'sample.names.json' }],
  });
  const container = assertComponentsV2(payload);
  const text = displayText(container);
  assert.match(text, new RegExp(`^## ${SUCCESS_EMOJI} Prometheus Deobfuscated!$`, 'm'));
  assert.match(text, /^Prometheus Deobfuscated!$/m);
  assert.match(text, /^Preview \(first 5 lines\):$/m);
  assert.doesNotMatch(text, /\*\*Note\*\*|Static cleanup note\./);
  assert.doesNotMatch(text, /^Scope$/m);
  assert.match(text, /```lua\n\none\ntwo\nthree\nfour\nfive\n\n```/);
  assert.doesNotMatch(text, /\nsix/);
  assert.match(text, /This file was generated in 0\.9000s/);
  assert.ok(text.includes('ZigZag V2 · by `mrd.dev`'));
  assert.doesNotMatch(text, /SynCrypt|\.gg\/syncrypt|Sponsored by Veltrix|discord\.gg\/r6siege/);
  assert.equal(walk(container).some(component => component.type === 11), false, 'animated success emoji is inline, not a thumbnail');
  const attachedComponents = container.components.filter(component => component.type === 13);
  assert.deepEqual(attachedComponents.map(component => component.file?.url), [
    'attachment://sample.out.lua',
  ]);
  assert.deepEqual(payload.files.map(item => item.name), ['sample.out.lua']);
  assert.equal(SUCCESS_EMOJI, EMOJI_TOKENS.success);
  assert.equal(LOADING_EMOJI, EMOJI_TOKENS.loading);
  assert.equal(SUCCESS_EMOJI, '<a:43799:1582649832353304586>');
  assert.equal(LOADING_EMOJI, '<a:43798:1582649813466488906>');
});

test('MoonVeil inspection output is not presented as a successful deobfuscation', () => {
  const payload = buildSuccessCard({
    engine: { id: 'moonveil', label: 'MoonVeil' },
    inspectionOnly: true,
    extraNote: 'A vendored static analyzer produced an incomplete, unverified candidate; it is not recovered source.',
    buffer: Buffer.from('-- inspection candidate\nreturn true\n'),
  });
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /^## .* MoonVeil Inspection Result Ready$/m);
  assert.match(text, /incomplete and unverified, not recovered source/);
  assert.match(text, /Inspection-only candidate; incomplete and unverified, not recovered source/);
  assert.doesNotMatch(text, /A vendored static analyzer produced/);
  assert.doesNotMatch(text, /MoonVeil Deobfuscated!/);
});

test('loading, known-detection, uncertain-detection, fetch, and failure cards use their requested accents', () => {
  assert.deepEqual(CARD_ACCENTS, {
    loading: 0x808080,
    success: 0x23a559,
    unknown: 0x000000,
    fetch: 0x000000,
    failure: 0xe74c3c,
  });
  const accent = payload => assertComponentsV2(payload).accent_color;
  assert.equal(accent(buildAnalysisProgressCard()), CARD_ACCENTS.loading);
  assert.equal(accent(buildPickerCard({
    status: 'identified', candidates: [{ family: 'Prometheus', confidence: 'medium' }],
  }, '0123456789abcdefabcd')), CARD_ACCENTS.loading);
  assert.equal(accent(buildDetectionCard({
    status: 'identified', candidates: [{ family: 'MoonVeil 2.x', confidence: 'high' }],
  })), CARD_ACCENTS.success);
  assert.equal(accent(buildDetectionCard({ status: 'unknown', candidates: [] })), CARD_ACCENTS.unknown);
  assert.equal(accent(buildSuccessCard({ buffer: Buffer.from('return true') })), CARD_ACCENTS.success);
  assert.equal(accent(buildFetchedCard({ buffer: Buffer.from('return true') })), CARD_ACCENTS.fetch);
  assert.equal(accent(buildErrorCard('A safe error message.')), CARD_ACCENTS.failure);
});

test('Obscura dumper-block banners are reported as a block, not a successful payload fetch',()=>{
  const banner=Buffer.from('-- Your dumper got detected and blocked by Obscura v5.3.4\\n');
  const payload=buildFetchedCard({buffer:banner,size:banner.length,attachmentName:'obscura.lua',file:{attachment:banner,name:'obscura.lua'}});
  const text=displayText(assertComponentsV2(payload));
  assert.match(text,/Obscura Blocked Fetch/);
  assert.match(text,/the protected script was not provided/);
  assert.doesNotMatch(text,/Fetch successful|\*\*Safety\*\*|\*\*Detect\*\*|\*\*Note\*\*/);
  assert.equal(payload.files[0].attachment,banner);
  assert.equal(assertComponentsV2(payload).accent_color,CARD_ACCENTS.failure);
});

test('detection cards distinguish supported status, unknown matches, and plain Lua', () => {
  const detected = buildDetectionCard({
    status: 'identified',
    candidates: [{ family: 'MoonVeil 2.x', confidence: 'high', evidence: ['banner'] }],
  }, '0123456789abcdefabcd');
  const detectedContainer = assertComponentsV2(detected);
  const detectedText = displayText(detectedContainer);
  assert.equal((detectedText.match(/Detection complete/g) || []).length, 1);
  assert.match(detectedText, new RegExp(`^## ${SUCCESS_EMOJI} Detection complete$`, 'm'));
  assert.match(detectedText, /Obfuscator\*\* MoonVeil 2\.x/);
  assert.match(detectedText, /Version\*\* 2\.x/);
  assert.match(detectedText, /Confidence\*\* 99\.99%/);
  assert.match(detectedText, /Status.*This Obfuscator Is Supported \(MoonVeil\)/);
  assert.doesNotMatch(detectedText, /Note|heuristic score only/);
  assert.equal(detectedContainer.accent_color, CARD_ACCENTS.success);
  const moonveilAction = detectedContainer.components.find(component => component.type === 1)?.components[0];
  assert.ok(moonveilAction);
  assert.equal(moonveilAction.label, 'MoonVeil (Recommend)');
  assert.equal(moonveilAction.disabled, false);

  const supported = buildDetectionCard({
    status: 'identified',
    candidates: [{ family: 'MoonSec V3', confidence: 'high' }],
  }, '0123456789abcdefabcd');
  const supportedContainer = assertComponentsV2(supported);
  const supportedText = displayText(supportedContainer);
  assert.match(supportedText, /Status.*This Obfuscator Is Supported \(MoonSec\)/);
  assert.doesNotMatch(supportedText, /Action|Click Button To Deobf/);
  const deobfuscateButton = supportedContainer.components.find(component => component.type === 1).components[0];
  assert.equal(deobfuscateButton.label, 'MoonSec (Recommend)');
  assert.equal(deobfuscateButton.disabled, false);
  assert.equal(deobfuscateButton.style, ButtonStyle.Success);

  const unknown = buildDetectionCard({
    status: 'unknown',
    sourceType: 'unknown',
    candidates: [{ family: 'ChaoticGood-unknown', confidencePercent: 0 }],
  });
  const unknownContainer = assertComponentsV2(unknown);
  const unknownText = displayText(unknownContainer);
  assert.match(unknownText, /^## Unknown \/ unsupported$/m);
  assert.match(unknownText, /A reliable match is not available/);
  assert.match(unknownText, /Possible matches/);
  assert.match(unknownText, /0\.00% ChaoticGood-unknown/);
  assert.match(unknownText, /Status.*Unknown \/ unsupported/);
  assert.equal(unknownContainer.accent_color, CARD_ACCENTS.unknown);
  assert.doesNotMatch(unknownText, /Note/);
  assert.doesNotMatch(unknownText, new RegExp(SUCCESS_EMOJI));

  const plain = buildDetectionCard({ status: 'unknown', sourceType: 'plain', candidates: [] });
  const plainText = displayText(assertComponentsV2(plain));
  assert.match(plainText, /Plain Lua \/ Open Source Code/);
  assert.match(plainText, /Status.*No obfuscator detected/);
  assert.doesNotMatch(plainText, /Note/);
  assert.match(plainText, new RegExp(SUCCESS_EMOJI));

  const ordinary = buildErrorCard('A safe error message.');
  const ephemeral = buildErrorCard('An invalid interaction.', { ephemeral: true, title: 'Unable to continue' });
  assertComponentsV2(ordinary);
  assertComponentsV2(ephemeral);
  assert.ok(ephemeral.flags & MessageFlags.Ephemeral);
  assert.match(displayText(ephemeral.components[0]), /An invalid interaction/);
});

test('MoonVeil progress exposes its real engine phases instead of one loading step', () => {
  assert.deepEqual(MOONVEIL_STEPS.map(step => step.id), [
    'engine-start', 'moonveil-static-analysis', 'moonveil-version-detection',
    'moonveil-runtime-check', 'moonveil-runtime', 'moonveil-delivery', 'source-ast-cleanup',
    'verifying-source', 'preparing-download',
  ]);
  const engine = { id: 'moonveil', label: 'MoonVeil' };
  // Preflight and the shared open stay on the first step.
  assert.equal(engineProgressKey(engine, 'engine-preflight'), 'engine-start');
  assert.equal(engineProgressKey(engine, 'moonveil-inspecting'), 'engine-start');
  // The static branch — analysis, its verification and the runtime fallback —
  // reads as one step; the runtime phases pass through.
  assert.equal(engineProgressKey(engine, 'moonveil-static-analysis'), 'moonveil-static-analysis');
  assert.equal(engineProgressKey(engine, 'moonveil-fallback-analysis'), 'moonveil-static-analysis');
  assert.equal(engineProgressKey(engine, 'moonveil-candidate-verification'), 'moonveil-static-analysis');
  assert.equal(engineProgressKey(engine, 'moonveil-version-detection'), 'moonveil-version-detection');
  assert.equal(engineProgressKey(engine, 'moonveil-runtime-check'), 'moonveil-runtime-check');
  assert.equal(engineProgressKey(engine, 'moonveil-runtime'), 'moonveil-runtime');
  assert.equal(engineProgressKey(engine, 'moonveil-writing-output'), 'moonveil-delivery');
  assert.equal(engineProgressKey(engine, 'moonveil-delivery'), 'moonveil-delivery');
  // The card renders the phase label the engine actually reported.
  const payload = buildEngineProcessingCard(engine, { buffer: Buffer.alloc(100) }, 'moonveil-runtime', '3.1s elapsed');
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /Dumping the VM program/);
  assert.match(text, /Running static analyzers/);
});

test('common AST-cleanup progress appears for source engines but not raw output or dumpers', () => {
  assert.ok(engineProgressSteps({ id: 'moonsec', label: 'MoonSec' }).some(step => step.id === 'source-ast-cleanup'));
  assert.ok(engineProgressSteps({ id: 'ironbrew2', label: 'IronBrew 2' }).some(step => step.id === 'source-ast-cleanup'));
  assert.ok(!engineProgressSteps({ id: '25ms', label: '25ms' }).some(step => step.id === 'source-ast-cleanup'));
  assert.ok(!engineProgressSteps({ id: 'luraph-constants', label: 'Luraph' }).some(step => step.id === 'source-ast-cleanup'));
});

test('Hercules progress names the V2 decompiler, automatic renamer, and conditional Name Logger', () => {
  const engine = { id: 'hercules', label: 'Hercules V2 · Primary' };
  assert.deepEqual(engineProgressSteps(engine).map(step => step.id), [
    'engine-start', 'hercules-v2-decompile', 'hercules-auto-rename', 'source-ast-cleanup',
    'hercules-name-logger', 'verifying-source', 'preparing-download',
  ]);
  assert.match(HERCULES_STEPS.find(step => step.id === 'hercules-v2-decompile').label, /Decompiler v2/);
  assert.equal(engineProgressKey(engine, 'hercules-auto-rename'), 'hercules-auto-rename');
  const payload = buildEngineProcessingCard(engine, { buffer: Buffer.alloc(80) }, 'hercules-name-logger', '1.0s elapsed');
  assert.match(displayText(assertComponentsV2(payload)), /sandboxed Name Logger/);
});

test('25ms progress exposes only the canonical static Prometheus25 phases', () => {
  const engine = { id: '25ms', label: '25ms' };
  const expected = [
    'engine-start', '25ms-inspecting', '25ms-prometheus', '25ms-validating',
    'verifying-source', 'preparing-download',
  ];
  assert.deepEqual(engineProgressSteps(engine).map(step => step.id), expected);
  assert.deepEqual(engineProgressSteps(engine, '25ms-prometheus').map(step => step.id), expected);
  assert.equal(engineProgressKey(engine, 'engine-preflight'), 'engine-start');
  assert.equal(engineProgressKey(engine, '25ms-inspecting'), '25ms-inspecting');
  assert.equal(engineProgressKey(engine, '25ms-prometheus'), '25ms-prometheus');
  assert.equal(engineProgressKey(engine, '25ms-validating'), '25ms-validating');
  const payload = buildEngineProcessingCard(engine, { buffer: Buffer.alloc(100) }, '25ms-prometheus', '1.2s elapsed');
  const text = displayText(assertComponentsV2(payload));
  assert.match(text, /Running static Prometheus analysis/);
  assert.match(text, /Inspecting 25ms sample/);
});
