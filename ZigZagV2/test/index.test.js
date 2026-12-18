'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { ButtonStyle, MessageFlags } = require('discord.js');
const config = require('../src/config');
const { createBot, moonVeilStaticStatus, publicError } = require('../src/index');
const { LOADING_EMOJI, SUCCESS_EMOJI } = require('../src/ui');

function assertV2Payload(payload, { ephemeral = false } = {}) {
  assert.ok(payload.flags & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.equal(payload.components.length, 1);
  assert.equal(payload.components[0].type, 17);
  if (ephemeral) assert.ok(payload.flags & MessageFlags.Ephemeral);
  return payload.components[0];
}

function v2Nodes(payload) {
  const nodes = [];
  const visit = node => {
    nodes.push(node);
    for (const child of node.components || []) visit(child);
    if (node.accessory) visit(node.accessory);
  };
  for (const component of payload.components || []) visit(component);
  return nodes;
}

function v2Text(payload) {
  return v2Nodes(payload).filter(component => component.type === 10).map(component => component.content).join('\n');
}

function assertSuccessIcon(payload) {
  assert.ok(v2Text(payload).includes(SUCCESS_EMOJI), 'success uses the inline bot emoji');
  assert.equal(v2Nodes(payload).some(component => component.type === 11), false, 'success emoji is not a thumbnail');
}


class FakeClient extends EventEmitter {
  destroy() {}
}

function testConfig() {
  return {
    ...config,
    token: 'test-token',
    prefix: '.',
    allowedGuildIds: new Set(),
    maxInputBytes: 4096,
    maxOutputBytes: 4096,
    processTimeoutMs: 1000,
    maxConcurrentJobs: 1,
    maxQueuedJobs: 2,
    maxPendingSelections: 4,
    maxPendingBytes: 8192,
    selectionTtlMs: 60_000,
  };
}

function fakeMessage(content, authorId = 'user-1') {
  const status = {
    id: 'picker-message',
    payload: null,
    edits: [],
    async edit(payload) { this.payload = payload; this.edits.push(payload); return this; },
  };
  return {
    content,
    author: { id: authorId, bot: false },
    guildId: 'test-guild',
    attachments: [],
    status,
    async reply(payload) { status.payload = payload; status.edits.push(payload); return status; },
  };
}

function fakeInteraction(customId, userId = 'user-1', messageId = 'picker-message') {
  return {
    customId,
    user: { id: userId },
    message: { id: messageId },
    replied: false,
    deferred: false,
    payload: null,
    edits: [],
    updated: false,
    isButton: () => true,
    async update(payload) { this.updated = true; this.payload = payload; this.edits.push(payload); return payload; },
    async deferUpdate() { this.deferred = true; },
    async editReply(payload) { this.payload = payload; this.edits.push(payload); return payload; },
    async reply(payload) { this.replied = true; this.payload = payload; return payload; },
    async followUp(payload) { this.payload = payload; return payload; },
  };
}

test('.lurp shows the detected version to the configured bot owner only', async t => {
  const ownerId = String(require(require('node:path').join(config.discordBotSrc, 'config')).ownerId);
  let called = null;
  const bot = createBot({
    client: new FakeClient(), config: testConfig(), ownerId,
    obtainSource: async () => ({buffer:Buffer.from('-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\\nreturn 1'), name:'sample.lua'}),
    runEngine: async (engineId, input, options) => {
      called = {engineId, input, options};
      return {engine:{id:'luraph',label:'Luraph v14.7'}, outputName:'sample.luau', buffer:Buffer.from('return 1'), durationMs:10};
    },
  });
  t.after(() => bot.stop());
  const owner = fakeMessage('.lurp', ownerId);
  await bot.handleMessage(owner);
  const analysisHistory = owner.status.edits.map(v2Text).join('\n');
  assert.match(analysisHistory, /Analyzing sample/);
  assert.match(analysisHistory, /Reading sample/);
  assert.match(analysisHistory, /Detecting obfuscator/);
  assert.match(analysisHistory, /Detecting VM structure/);
  assert.match(analysisHistory, /Preparing choices/);
  assert.match(v2Text(owner.status.payload), /Detected Luraph v14\.7/);
  const buttons = v2Nodes(owner.status.payload).filter(node => node.type === 2);
  assert.deepEqual(buttons.slice(0, 4).map(button => button.disabled), [false, true, true, true]);
  assert.equal(buttons[4].label, 'Run Logger');
  assert.equal(buttons[4].disabled, false);
  const token = buttons[0].custom_id.match(/^zigzag:lurp:([a-f0-9]{20}):14-7$/)[1];
  const click = fakeInteraction(`zigzag:lurp:${token}:14-7`, ownerId, owner.status.id);
  click.guildId = owner.guildId;
  await bot.handleInteraction(click);
  assert.equal(called.engineId, 'luraph');
  assert.equal(called.options.luraphVersion, '14.7');

  const other = fakeMessage('.lurp', 'not-owner');
  await bot.handleMessage(other);
  assert.match(v2Text(other.status.payload), /restricted to the bot owner/i);
});

test('.lurp panel exposes Logger separately from the versioned Luraph deobfuscator', async t => {
  const ownerId = String(require(require('node:path').join(config.discordBotSrc, 'config')).ownerId);
  let selected = null;
  const bot = createBot({
    client:new FakeClient(), config:testConfig(), ownerId,
    obtainSource:async()=>({buffer:Buffer.from('-- This file was protected using Luraph Obfuscator v14.7\\nreturn true'),name:'sample.lua'}),
    runEngine:async engineId=>{selected=engineId;return {engine:{id:engineId,label:engineId},outputName:'trace.luau',buffer:Buffer.from('return true'),durationMs:5};},
  });
  t.after(()=>bot.stop());
  const owner=fakeMessage('.lurp',ownerId);
  await bot.handleMessage(owner);
  const logger=v2Nodes(owner.status.payload).find(node=>node.type===2&&node.label==='Run Logger');
  assert.ok(logger);
  const click=fakeInteraction(logger.custom_id,ownerId,owner.status.id);
  click.guildId=owner.guildId;
  await bot.handleInteraction(click);
  assert.equal(selected,'arena-env-logger');
});

test('help and engine-list replies match the ZigZag V2 Components V2 layout', async t => {
  const bot = createBot({ client: new FakeClient(), config: testConfig() });
  t.after(() => bot.stop());
  const help = fakeMessage('.help');
  await bot.handleMessage(help);
  const helpContainer = assertV2Payload(help.status.payload);
  const helpText = v2Text(help.status.payload);
  assert.match(helpText, /^## ZigZag V2$/m);
  assert.ok(helpText.includes('ZigZag V2 · by `mrd.dev`'));
  for (const command of ['.deobf', '.dump', '.detect', '.rename', '.get <url>']) assert.ok(helpText.includes(command));
  assert.match(helpText, /Attach a \.lua\/\.luau\/\.txt file, paste code, provide a URL, or reply to a sample\./);
  const helpRow = helpContainer.components.find(component => component.type === 1);
  assert.deepEqual(helpRow.components.map(button => button.label), ['Start', 'Deobfuscation', 'Dump', 'Tools']);

  const engines = fakeMessage('.engines');
  await bot.handleMessage(engines);
  assertV2Payload(engines.status.payload);
  assert.match(v2Text(engines.status.payload), /## Tools/);
  assert.match(v2Text(engines.status.payload), /MoonSec Engine/);
  assert.match(v2Text(engines.status.payload), /Prometheus/);
  assert.doesNotMatch(v2Text(engines.status.payload), /WeAreDevs/i);
});

test('ZigZag V2 help buttons update the existing Components V2 message', async t => {
  const bot = createBot({ client: new FakeClient(), config: testConfig() });
  t.after(() => bot.stop());
  for (const action of ['start', 'deobfuscation', 'dump', 'tools']) {
    const interaction = fakeInteraction(`zigzag-help:${action}`);
    await bot.handleInteraction(interaction);
    const container = assertV2Payload(interaction.payload);
    assert.equal(interaction.updated, true, 'component click edits its source message');
    assert.equal(interaction.replied, false, 'no second reply is sent');
    assert.match(v2Text(interaction.payload), new RegExp(`## ${action === 'deobfuscation' ? 'Deobfuscation' : action[0].toUpperCase() + action.slice(1)}`));
    assert.ok(container.components.some(component => component.type === 10));
    assert.ok(container.components.some(component => component.type === 1), 'section navigation stays available');
  }
});

test('`.deobf` shows the picker and a valid click runs exactly the selected engine', async t => {
  let selectedEngine = null;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'input.lua', buffer: Buffer.from('print(1)'), source: 'pasted' }),
    detectStatic: async () => ({
      status: 'identified', candidates: [{ family: 'Prometheus', confidence: 'medium' }],
    }),
    progressIntervalMs: 0,
    runEngine: async (engineId, input, runOptions) => {
      selectedEngine = engineId;
      for (const stage of [
        'prometheus-parsing',
        'prometheus-wrappers',
        'prometheus-constants',
        'prometheus-strings',
        'prometheus-vmify',
        'prometheus-restructure',
        'prometheus-compile-decompile',
        'verifying-source',
        'preparing-download',
      ]) runOptions.onProgress(stage);
      return {
        engine: { id: engineId, label: 'Prometheus', note: 'Static test result.' },
        inputName: input.name,
        outputName: 'input.zigzag-prometheus.lua',
        buffer: Buffer.from('print(1)\n'),
        additionalFiles: [{ name: 'sample-report.json', buffer: Buffer.from('{"report":true}') }],
        durationMs: 100,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf print(1)');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  assert.match(v2Text(message.status.payload), /Choose a deobfuscator/);
  const analysisHistory = message.status.edits.map(v2Text).join('\n');
  assert.match(analysisHistory, new RegExp(`${LOADING_EMOJI} Analyzing sample`));
  assert.match(analysisHistory, /Reading sample/);
  assert.match(analysisHistory, /Detecting obfuscator/);
  assert.match(analysisHistory, /Detecting VM structure/);
  assert.match(analysisHistory, /Preparing choices/);
  const engineButtons = picker.components.filter(component => component.type === 1).flatMap(row => row.components);
  const prometheusButton = engineButtons.find(button => button.custom_id.endsWith(':prometheus'));
  assert.ok(prometheusButton);
  const interaction = fakeInteraction(prometheusButton.custom_id);
  await bot.handleInteraction(interaction);

  assert.equal(selectedEngine, 'prometheus');
  const engineHistory = interaction.edits.map(v2Text).join('\n');
  assert.match(engineHistory, /Running Prometheus Deobfuscator/);
  for (const stage of ['Parsing Prometheus source', 'Recovering constants', 'Decrypting strings', 'Removing wrappers',
    'Removing Vmify layers', 'Restructuring source', 'Compiling/decompiling source', 'Verifying reconstructed source', 'Preparing download']) {
    assert.ok(engineHistory.includes(stage), `progress history includes ${stage}`);
  }
  assert.match(engineHistory, /8 bytes input/);
  const resultCard = assertV2Payload(interaction.payload);
  assertSuccessIcon(interaction.payload);
  assert.deepEqual(interaction.payload.files.map(file => file.name), ['input.zigzag-prometheus.lua']);
  assert.equal(resultCard.components.filter(component => component.type === 1).length, 0, 'completed card has no picker buttons');
  const pickerRows = picker.components.filter(component => component.type === 1);
  const pickerButtons = pickerRows.flatMap(row => row.components);
  assert.deepEqual(pickerRows.map(row => row.components.length), [3, 4], 'all seven engine buttons remain visible');
  assert.deepEqual(pickerButtons.map(button => button.disabled), [true, false, true, true, true, true, true]);
  assert.equal(bot.pendingSelections.size, 0, 'selection is one-use');
});

test('`.deobf` keeps all engine buttons visible but disables unsupported inputs', async t => {
  const cases = [
    {
      report: { status: 'unknown', sourceType: 'unknown', candidates: [] },
      expected: 'Unknown / unsupported',
    },
    {
      report: { status: 'unknown', sourceType: 'plain', candidates: [] },
      expected: 'Plain Lua / Open Source Code',
    },
  ];
  for (const item of cases) {
    const bot = createBot({
      client: new FakeClient(),
      config: testConfig(),
      obtainSource: async () => ({ name: 'input.lua', buffer: Buffer.from('return 1') }),
      detectStatic: async () => item.report,
      runEngine: async () => { throw new Error('disabled engine buttons must never run'); },
    });
    t.after(() => bot.stop());
    const message = fakeMessage('.deobf');
    await bot.handleMessage(message);
    const container = assertV2Payload(message.status.payload);
    const text = v2Text(message.status.payload);
    assert.match(text, new RegExp(item.expected));
    const rows = container.components.filter(component => component.type === 1);
    const buttons = rows.flatMap(row => row.components);
    assert.deepEqual(rows.map(row => row.components.length), [3, 4]);
    assert.equal(buttons.length, 7);
    assert.ok(buttons.every(button => button.disabled), 'unsupported input keeps every engine visible but disabled');
    assert.equal(container.accent_color, 0x808080);
    assert.equal(bot.pendingSelections.size, 0);
  }
});

test('the default detector enables IronBrew 2 for the existing low-confidence IronBrew-like sample', { timeout: 30000 }, async t => {
  const source = [
    'local a=string.byte;local b=string.char;local c=string.sub;local d=table.concat;local e=table.insert;local f=math.ldexp;',
    `--${'x'.repeat(4100)}`,
    'return 1',
  ].join('\n');
  let selectedEngine = null;
  const bot = createBot({
    client: new FakeClient(),
    config: { ...testConfig(), maxInputBytes: 16384 },
    obtainSource: async () => ({ name: 'ironbrew.lua', buffer: Buffer.from(source) }),
    progressIntervalMs: 0,
    runEngine: async (engineId, input) => {
      selectedEngine = engineId;
      return {
        engine: { id: engineId, label: 'IronBrew 2', note: 'Static test result.' },
        inputName: input.name,
        outputName: 'ironbrew.zigzag-ironbrew2.lua',
        buffer: Buffer.from('return 1\n'),
        durationMs: 20,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const buttons = picker.components.filter(component => component.type === 1)
    .flatMap(row => row.components);
  const ironbrewButton = buttons.find(button => button.custom_id.endsWith(':ironbrew2'));
  assert.ok(ironbrewButton);
  assert.equal(ironbrewButton.disabled, false);
  assert.match(v2Text(message.status.payload), /This Obfuscator Is Supported/);

  const interaction = fakeInteraction(ironbrewButton.custom_id);
  await bot.handleInteraction(interaction);
  assert.equal(selectedEngine, 'ironbrew2');
  assertSuccessIcon(interaction.payload);
});

test('`.deobf` offers an IronBrew-like match to IronBrew 2 and keeps v1/v3 disabled', async t => {
  let selectedEngine = null;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'ironbrew.lua', buffer: Buffer.from('-- protected') }),
    detectStatic: async () => ({
      status: 'identified', candidates: [{ family: 'IronBrew-like', confidence: 'low', evidence: ['ironbrewShape'] }],
    }),
    progressIntervalMs: 0,
    runEngine: async (engineId, input) => {
      selectedEngine = engineId;
      return {
        engine: { id: engineId, label: 'IronBrew 2', note: 'Static test result.' },
        inputName: input.name,
        outputName: 'ironbrew.zigzag-ironbrew2.lua',
        buffer: Buffer.from('return 1\n'),
        durationMs: 20,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const buttons = picker.components.filter(component => component.type === 1)
    .flatMap(row => row.components);
  const ironbrewButton = buttons.find(button => button.custom_id.endsWith(':ironbrew2'));
  assert.ok(ironbrewButton);
  assert.equal(ironbrewButton.disabled, false);
  assert.deepEqual(buttons.map(button => button.disabled), [true, true, true, true, false, true, true]);

  const interaction = fakeInteraction(ironbrewButton.custom_id);
  await bot.handleInteraction(interaction);
  assert.equal(selectedEngine, 'ironbrew2');
  assertSuccessIcon(interaction.payload);
  assert.equal(interaction.payload.files[0].name, 'ironbrew.zigzag-ironbrew2.lua');
});

test('MoonSec Engine picker selection routes to the real MoonSec engine key', async t => {
  let selectedEngine = null;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'moonsec.lua', buffer: Buffer.from('-- protected sample') }),
    detectStatic: async () => ({
      status: 'identified', candidates: [{ family: 'MoonSec V3', confidence: 'high' }],
    }),
    progressIntervalMs: 0,
    runEngine: async (engineId, input, runOptions) => {
      selectedEngine = engineId;
      for (const stage of ['moonsec-lifting', 'moonsec-decompiling', 'moonsec-simplifying', 'verifying-source', 'preparing-download']) {
        runOptions.onProgress(stage);
      }
      return {
        engine: { id: engineId, label: 'MoonSec Engine', note: 'MoonSec V3 bytecode decompilation.' },
        inputName: input.name,
        outputName: 'moonsec.zigzag-moonsec.lua',
        buffer: Buffer.from('return true\n'),
        durationMs: 125,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const moonsecButton = picker.components.flatMap(row => row.components || [])
    .find(button => button.custom_id.endsWith(':moonsec'));
  assert.ok(moonsecButton, 'MoonSec appears as a selectable button');

  const interaction = fakeInteraction(moonsecButton.custom_id);
  await bot.handleInteraction(interaction);
  assert.equal(selectedEngine, 'moonsec');
  const history = interaction.edits.map(v2Text).join('\n');
  assert.match(history, /Running MoonSec Engine Deobfuscator/);
  assert.match(history, /Running MoonSec Engine engine/);
  assertSuccessIcon(interaction.payload);
  assert.equal(interaction.payload.files[0].name, 'moonsec.zigzag-moonsec.lua');
});

test('MoonVeil 2.x detection enables the MoonVeil engine route', async t => {
  let selectedEngine = null;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'moonveil.lua', buffer: Buffer.from('-- MoonVeil 2.x sample') }),
    detectStatic: async () => ({
      status: 'identified',
      candidates: [{ family: 'MoonVeil 2.x', version: '2.x', confidence: 'medium' }],
    }),
    progressIntervalMs: 0,
    runEngine: async (engineId, input) => {
      selectedEngine = engineId;
      return {
        engine: { id: engineId, label: 'MoonVeil', note: 'Static inspection candidate.' },
        inputName: input.name,
        outputName: 'moonveil.zigzag-moonveil.luau',
        buffer: Buffer.from('-- static candidate\nreturn true\n'),
        durationMs: 20,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const buttons = picker.components.filter(component => component.type === 1)
    .flatMap(row => row.components);
  const moonveilButton = buttons.find(button => button.custom_id.endsWith(':moonveil'));
  assert.ok(moonveilButton);
  assert.equal(moonveilButton.disabled, false);

  await bot.handleInteraction(fakeInteraction(moonveilButton.custom_id));
  assert.equal(selectedEngine, 'moonveil');
});

test('picker clicks are limited to the author and wrong users do not consume the choice', async t => {
  let engineCalls = 0;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'input.lua', buffer: Buffer.from('print(1)') }),
    detectStatic: async () => ({
      status: 'identified', candidates: [{ family: 'Prometheus', confidence: 'medium' }],
    }),
    runEngine: async () => { engineCalls += 1; throw new Error('must not run'); },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const firstButton = picker.components.find(component => component.type === 1).components[0];
  const unauthorized = fakeInteraction(firstButton.custom_id, 'user-2');
  await bot.handleInteraction(unauthorized);
  assert.equal(unauthorized.replied, true);
  assertV2Payload(unauthorized.payload, { ephemeral: true });
  assert.equal(engineCalls, 0);
  assert.equal(bot.pendingSelections.size, 1);
});

test('picker interactions reject engines outside the pending support allowlist', async t => {
  let engineCalls = 0;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'input.lua', buffer: Buffer.from('return 1') }),
    detectStatic: async () => ({
      status: 'identified', candidates: [{ family: 'Prometheus', confidence: 'high' }],
    }),
    runEngine: async () => { engineCalls += 1; throw new Error('a forged engine id must not run'); },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.deobf');
  await bot.handleMessage(message);
  const picker = assertV2Payload(message.status.payload);
  const button = picker.components.find(component => component.type === 1).components[0];
  const entry = [...bot.pendingSelections.values()][0];
  entry.allowedEngineIds = [];

  const forged = fakeInteraction(button.custom_id);
  await bot.handleInteraction(forged);
  assert.equal(forged.replied, true);
  assertV2Payload(forged.payload, { ephemeral: true });
  assert.match(v2Text(forged.payload), /not available for this selection/);
  assert.equal(engineCalls, 0);
  assert.equal(bot.pendingSelections.size, 1);
});

test('`.get` attaches and previews the fetched source without adding verbose detect or safety sections', async t => {
  const source = 'local url = "https://payload.example/script.lua"\nreturn loadstring(game:HttpGet(url))()';
  let detectedSource = null;
  let engineCalls = 0;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainFetch: async () => ({
      name: 'remote.lua',
      buffer: Buffer.from(source),
      sourceUrl: 'https://files.example/remote.lua?token=not-shown',
    }),
    detectStatic: async input => {
      detectedSource = input;
      return {
        status: 'identified',
        candidates: [{ family: 'PlainLoader-no-payload', confidencePercent: 94 }],
      };
    },
    runEngine: async () => { engineCalls += 1; throw new Error('fetch detection must not run an engine'); },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.get https://files.example/remote.lua');
  await bot.handleMessage(message);
  assert.equal(detectedSource, null, 'fetch output is not redundantly re-detected');
  assert.equal(engineCalls, 0);
  assertV2Payload(message.status.payload);
  assertSuccessIcon(message.status.payload);
  assert.equal(message.status.payload.files[0].name, 'remote.lua');
  const text = v2Text(message.status.payload);
  assert.match(text, /Script Fetched!/);
  assert.match(text, /Fetch successful/);
  assert.doesNotMatch(text, /Source: https:\/\/files\.example/);
  assert.doesNotMatch(text, /not-shown/);
  assert.match(text, /Preview \(first 5 lines\)/);
  assert.doesNotMatch(text, /\*\*(?:Safety|Detect|Note|Report)\*\*/);
  assert.doesNotMatch(text, /Sponsored by Veltrix|discord\.gg\/r6siege/);
  assert.match(text, /Fetched unchanged in/);
  assert.ok(text.includes('ZigZag V2 · by `mrd.dev`'));
  assert.doesNotMatch(text, /SynCrypt|\.gg\/syncrypt/);
  assert.equal(message.status.payload.components[0].accent_color, 0x000000);
  assert.ok(message.status.payload.components[0].components.some(component => component.type === 13));
});

test('`.detect` shows support status and a one-click button for the matching deobfuscator', async t => {
  let detectedSource = null;
  let selectedEngine = null;
  let engineCalls = 0;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    obtainSource: async () => ({ name: 'sample.lua', buffer: Buffer.from('-- source\nprint(1)') }),
    detectStatic: async source => {
      detectedSource = source;
      return { status: 'identified', candidates: [{ family: 'Prometheus', confidence: 'medium', evidence: ['prometheusShape'] }] };
    },
    runEngine: async engineId => {
      engineCalls += 1;
      selectedEngine = engineId;
      return {
        engine: { id: engineId, label: 'Prometheus', note: 'Static test result.' },
        inputName: 'sample.lua',
        outputName: 'sample.out.lua',
        buffer: Buffer.from('print(1)'),
        durationMs: 100,
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.detect');
  await bot.handleMessage(message);
  assert.equal(detectedSource, '-- source\nprint(1)');
  assert.equal(engineCalls, 0);
  assertV2Payload(message.status.payload);
  const card = message.status.payload.components[0];
  const text = v2Text(message.status.payload);
  assertSuccessIcon(message.status.payload);
  assert.match(text, /Detection complete/);
  assert.match(text, /Prometheus/);
  assert.match(text, /66\.67%/);
  assert.match(text, /Status.*This Obfuscator Is Supported \(Prometheus\)/);
  assert.doesNotMatch(text, /Action|Click Button To Deobf/);
  assert.doesNotMatch(text, /Note|heuristic score only/);
  assert.equal(card.accent_color, 0x23a559);
  const button = card.components.find(component => component.type === 1).components[0];
  assert.equal(button.label, 'Prometheus (Recommend)');
  assert.equal(button.disabled, false);
  assert.equal(button.style, ButtonStyle.Success);

  const interaction = fakeInteraction(button.custom_id);
  await bot.handleInteraction(interaction);
  assert.equal(selectedEngine, 'prometheus');
  assert.equal(engineCalls, 1);
  assertSuccessIcon(interaction.payload);
  assert.equal(bot.pendingSelections.size, 0);
});

test('`.dump` detects a recommendation but leaves all three dumper choices visible', async t => {
  let selectedDumper = null;
  let detectionCalls = 0;
  let legacyEngineCalls = 0;
  const bot = createBot({
    client: new FakeClient(),
    config: testConfig(),
    progressIntervalMs: 0,
    obtainSource: async () => ({ name: 'sample.lua', buffer: Buffer.from('-- sample\nreturn 1') }),
    detectStatic: async () => { detectionCalls += 1; throw new Error('simulate detector unavailable; Logger should be recommended'); },
    runEngine: async () => { legacyEngineCalls += 1; throw new Error('`.dump` must not use the deobfuscator runner'); },
    runDumper: async (dumperId, input, runOptions) => {
      selectedDumper = dumperId;
      for (const stage of ['dump-static-analysis', 'wynfuscate-key-search', 'wynfuscate-decoding', 'verifying-source', 'preparing-download']) runOptions.onProgress(stage);
      return {
        engine: { id: dumperId, label: 'wYnFuscate', note: 'Static wYnFuscate constant-pool reconstruction for matching layouts; the sample is never executed.' },
        inputName: input.name,
        outputName: 'sample.zigzag-wynfuscate-constants.lua',
        buffer: Buffer.from('-- static recovered data\nreturn {}\n'),
        durationMs: 100,
        extraNote: 'Static wYnFuscate constant-pool reconstruction for matching layouts; the sample is never executed.',
      };
    },
  });
  t.after(() => bot.stop());

  const message = fakeMessage('.dump');
  await bot.handleMessage(message);
  const analysisHistory = message.status.edits.map(v2Text).join('\n');
  assert.match(analysisHistory, /Analyzing sample/);
  assert.match(analysisHistory, /Reading sample/);
  assert.match(analysisHistory, /Detecting obfuscator/);
  assert.match(analysisHistory, /Detecting VM structure/);
  assert.match(analysisHistory, /Preparing choices/);
  assert.equal(detectionCalls, 1, 'dump checks for a known supported static dumper first');
  assert.equal(legacyEngineCalls, 0, 'input is not passed to the legacy engine');
  assert.equal(selectedDumper, null, 'no dumper is started before the user chooses');
  const picker = assertV2Payload(message.status.payload);
  const pickerText = v2Text(message.status.payload);
  assert.match(pickerText, /^## Choose constants dumper$/m);
  assert.match(pickerText, /Recommended option is highlighted in green/);
  assert.doesNotMatch(pickerText, /Sponsored by Veltrix|discord\.gg\/r6siege|game cheats/i);
  const buttons = picker.components.filter(component => component.type === 1).flatMap(row => row.components);
  assert.equal(buttons.length, 3);
  assert.ok(buttons.every(button => !button.disabled));
  assert.deepEqual(buttons.map(button => button.style), [ButtonStyle.Secondary, ButtonStyle.Secondary, ButtonStyle.Success]);
  assert.equal(buttons[2].label, 'Logger (Recommend)');

  const interaction = fakeInteraction(buttons[1].custom_id);
  await bot.handleInteraction(interaction);
  assert.equal(selectedDumper, 'wynfuscate-constants');
  assert.equal(legacyEngineCalls, 0);
  assert.equal(detectionCalls, 1);
  const history = interaction.edits.map(v2Text).join('\n');
  assert.match(history, /Running wYnFuscate Constant Dumper/);
  assert.match(history, /Parsing wYnFuscate wrapper/);
  assert.match(history, /Searching for the constant-pool key/);
  assert.match(history, /Decoding the constant pool/);
  assert.match(history, /Verifying output/);
  assert.match(history, /Preparing download/);
  assertV2Payload(interaction.payload);
  assertSuccessIcon(interaction.payload);
  assert.equal(interaction.payload.files[0].name, 'sample.zigzag-wynfuscate-constants.lua');
  assert.match(v2Text(interaction.payload), /wYnFuscate Constant Pool Dump Ready/);
  assert.doesNotMatch(v2Text(interaction.payload), /\*\*Note\*\*|constant-pool reconstruction for matching layouts/i);
  assert.equal(bot.pendingSelections.size, 0, 'selection is one-use');
});

test('MoonVeil runtime refusals name the static analysis failure when there is one', () => {
  // No static attempt (the flag was off): the generic guidance still applies.
  const plain = publicError(Object.assign(new Error('MNV_RUNTIME_DISABLED'), { code: 'MNV_RUNTIME_DISABLED' }));
  assert.match(plain, /Set MOONVEIL_EXTERNAL_ANALYSIS=1/);
  assert.match(plain, /SAFE_MODE=0/);

  // The flag was on and the vendored tools failed: their cause replaces the
  // blame aimed at a variable that was already set.
  const caused = publicError(Object.assign(new Error('MNV_RUNTIME_DISABLED'), {
    code: 'MNV_RUNTIME_DISABLED',
    external: { code: 'EXT_NO_RESULT', message: 'axom: axom0022/moonveil-deobfuscator-byaxom cannot run: missing-dependencies' },
  }));
  assert.match(caused, /EXT_NO_RESULT/);
  assert.match(caused, /missing-dependencies/);
  assert.match(caused, /requirements\.txt/, 'a missing dependency names the install command');
  assert.match(caused, /SAFE_MODE=0/, 'the runtime half of the refusal is still explained');
  assert.doesNotMatch(caused, /Set MOONVEIL_EXTERNAL_ANALYSIS=1/);

  // Other failures are passed through without the dependency install hint.
  const timedOut = publicError(Object.assign(new Error('MNV_RUNTIME_DISABLED'), {
    code: 'MNV_RUNTIME_DISABLED',
    external: { code: 'EXT_TIMEOUT', message: 'axom did not finish in time.' },
  }));
  assert.match(timedOut, /EXT_TIMEOUT/);
  assert.doesNotMatch(timedOut, /requirements\.txt/);
});

test('Luraph v15 failures explain sandbox or deployment causes instead of using a generic error', () => {
  const cases = [
    ['LURAPH_V15_UNSUPPORTED_VERSION', /supports v15, v15\.0, and v15\.1/],
    ['LURAPH_V15_UNAVAILABLE', /assets are missing from this deployment/],
    ['LURAPH_V15_SANDBOX_FAILED', /isolated Luraph v15 sandbox/],
    ['LURAPH_V15_TIMEOUT', /time limit/],
    ['LURAPH_V15_NO_OUTPUT', /neither a candidate nor a behavior trace/],
    ['LURAPH_V15_NO_TRACE', /could not record any source statements/],
  ];
  for (const [code, expected] of cases) {
    const message = publicError(Object.assign(new Error('private sandbox details'), { code }));
    assert.match(message, expected);
    assert.doesNotMatch(message, /request could not be completed|private sandbox details/i);
  }
});

test('Luraph empty-trace errors include a bounded sandbox diagnosis when available', () => {
  const error = Object.assign(new Error('private detail'), {
    code: 'LURAPH_V15_NO_TRACE',
    analysisSummary: "script error: Script:3: attempt to call missing method pW of table; static VM scan: 4 dispatcher loop(s), 2 closure-entry point(s)",
  });
  const message = publicError(error);
  assert.match(message, /missing method pW of table/);
  assert.doesNotMatch(message, /private detail|request could not be completed/i);
});

test('Hercules failures explain why no output was attached instead of using the generic error', () => {
  const cases = [
    ['HERCULES_FAILED', /validated output file/],
    ['HERCULES_INVALID_OUTPUT', /syntax validation/],
    ['HERCULES_UNAVAILABLE', /not available in this bot deployment/],
    ['HERCULES_UNSUPPORTED_FORMAT', /did not recognize a supported VM/],
    ['HERCULES_INCOMPLETE', /could not safely reconstruct/],
  ];
  for (const [code, expected] of cases) {
    const error = Object.assign(new Error('private parser details'), { code });
    const message = publicError(error);
    assert.match(message, expected);
    assert.doesNotMatch(message, /request could not be completed/i);
    assert.doesNotMatch(message, /private parser details/);
  }
});

test('startup MoonVeil status says whether the static path can answer, with no settings touched', async () => {
  // Flag off: the line must say uploads will refuse — no python is probed.
  const off = await moonVeilStaticStatus({});
  assert.match(off, /static inspection is off/);
  assert.match(off, /MOONVEIL_EXTERNAL_ANALYSIS/);

  // Flag on: the line reports the real analyzer state of this host (ready, or
  // exactly which one cannot run). Either way it starts from "on".
  const on = await moonVeilStaticStatus({ MOONVEIL_EXTERNAL_ANALYSIS: '1' });
  assert.match(on, /^MoonVeil static inspection is on/);
  assert.match(on, /analyzers|ready/);
});
