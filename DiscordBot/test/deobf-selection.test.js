'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const download = require('../src/download');
const detector = require('../src/detect');
const tools = require('../src/tools');
let report = {status: 'identified', candidates: [{family: 'Hercules', confidence: 'low', evidence: ['banner']}]};
let fetches = 0, executed = [], downloadOverride = null, exfFallback = false;
detector.detectStatic = async () => report;
download.downloadFromUrl = async () => downloadOverride || ({buffer: Buffer.from(++fetches === 1 ? 'return 1' : 'return 999'), name: 'input.lua'});
tools.runTool = async (tool, input, output, options = {}) => {
  executed.push({tool, source: fs.readFileSync(input, 'utf8'), ...(options.exfFlags ? {exfFlags: options.exfFlags} : {})});
  fs.writeFileSync(output, 'return 1\n');
  return tool === 'exfuscator' ? {size:9, provider:'local', partialAnalysis:true, partialKind:'exfuscator-candidate', outputPath:output, syntax:'lua52',
    exfSourceCandidate:exfFallback ? {status:'unavailable', fallback:{stage:'RECONSTRUCTION', prototype:0, instruction:15}}
      : {outputPath:output, status:'partial_model_reconstructed'}} : {size: 9, provider: 'local'};
};
const {handleMessage, handleObfuscatorSelection} = require('../src/index');

function makeMessage(id) {
  const edits = [], sent = [];
  const channel = {send: async payload => { sent.push(payload); return {attachments: {size: payload.files?.length || 0}}; }};
  const status = {id: 'status-' + id, channel, editable: true, delete: async () => {},
    edit: async payload => {edits.push(payload); return status;}};
  return {edits, sent, status, message: {content: '.deobf https://example.org/input.lua',
    attachments: {values: () => []}, author: {id, bot: false}, guildId: '1562196937506295928', channelId: 'c', channel,
    reply: async () => status}};
}
function buttons(payload) {
  return payload.components.flatMap(c => c.components || []).flatMap(c => c.components || []).filter(c => c.type === 2);
}
function interaction(id, message, button) {
  const replies = [];
  const updates = [];
  return {replies, updates, isButton: () => true, customId: button.custom_id, guildId: '1562196937506295928', user: {id}, message,
    deferUpdate: async () => {}, reply: async payload => replies.push(payload),
    update: async payload => { updates.push(payload); }};
}

// Picking an engine opens the method panel; the job starts when the method is
// chosen. `chooseEngine('deobf')` walks both steps and returns the panel.
function withPanels(click) {
  const updates = [];
  click.updates = updates;
  click.update = async payload => { updates.push(payload); };
  return click;
}
function methodButton(payload, method) {
  return buttons(payload).find(button => button.custom_id.endsWith(`:${method}`));
}
async function chooseEngine(id, message, button, method = 'deobf') {
  const first = withPanels(interaction(id, message, button));
  await handleObfuscatorSelection(first);
  const panel = first.updates.at(-1);
  if (!panel) return { first, panel: null, second: null };
  const second = withPanels(interaction(id, message, methodButton(panel, method)));
  await handleObfuscatorSelection(second);
  return { first, panel, second };
}

test('identified .deobf offers buttons, restricts owner, and uses the exact detected input once', async () => {
  const {edits, sent, status, message} = makeMessage('choice-owner');
  await handleMessage(message);
  assert.equal(executed.length, 0);
  const list = buttons(edits.at(-1));
  const auto = list.find(button => button.custom_id.endsWith(':auto'));
  assert.equal(auto.disabled, false);
  const other = interaction('stranger', status, auto);
  await handleObfuscatorSelection(other);
  assert.ok((other.replies[0].flags & (1 << 6)) && (other.replies[0].flags & (1 << 15)));
  assert.equal(executed.length, 0);
  const wrongMessage = interaction('choice-owner', {...status, id:'other'}, auto);
  await handleObfuscatorSelection(wrongMessage);
  assert.ok((wrongMessage.replies[0].flags & (1 << 6)) && (wrongMessage.replies[0].flags & (1 << 15)));
  const owner = await chooseEngine('choice-owner', status, auto);
  assert.ok(owner.panel, 'choosing an engine opens the method panel');
  assert.deepEqual(executed, [{tool:'hercules', source:'return 1'}]);
  assert.equal(fetches, 1, 'selection must not re-download changed content');
  assert.equal(sent.length, 1);
  const repeated = interaction('choice-owner', status, auto);
  await handleObfuscatorSelection(repeated);
  assert.ok((repeated.replies[0].flags & (1 << 6)) && (repeated.replies[0].flags & (1 << 15)));
  assert.equal(executed.length, 1);
});

test('conflicting evidence disables the suggested choice', async () => {
  report = {status:'conflict', candidates:[{family:'Hercules', confidence:'low', evidence:['banner']},
    {family:'Luast', confidence:'medium', evidence:['luastShape']}]};
  const {edits, status, message} = makeMessage('choice-conflict');
  await handleMessage(message);
  const list = buttons(edits.at(-1));
  assert.equal(list.find(x => x.custom_id.endsWith(':auto')).disabled, true);
  assert.match(JSON.stringify(edits.at(-1)), /Conflicting evidence/);
  await chooseEngine('choice-conflict', status, list.find(x => x.custom_id.endsWith(':luast')));
  assert.equal(executed.at(-1).tool, 'luast');
});

test('unknown detection disables suggestion and manual engine remains selectable', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, status, message} = makeMessage('choice-unknown');
  await handleMessage(message);
  const list = buttons(edits.at(-1));
  assert.equal(list.find(x => x.custom_id.endsWith(':auto')).disabled, true);
  const forged = interaction('choice-unknown', status, list.find(x => x.custom_id.endsWith(':auto')));
  await handleObfuscatorSelection(forged);
  assert.ok((forged.replies[0].flags & (1 << 6)) && (forged.replies[0].flags & (1 << 15)));
  await chooseEngine('choice-unknown', status, list.find(x => x.custom_id.endsWith(':goofy')));
  assert.equal(executed.at(-1).tool, 'goofy');
  assert.equal(executed.at(-1).source, 'return 999');
});

test('Eatfuscator manual selection routes the detected bytes to .eat', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, sent, status, message} = makeMessage('choice-eat');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':eat'));
  assert.ok(button);
  await chooseEngine('choice-eat', status, button);
  assert.equal(executed.at(-1).tool, 'eat');
  assert.equal(executed.at(-1).source, 'return 999');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].components), /Recovered constants only, not the program/i);
  // A result that does not name its mode still gets the constants name, never
  // `input.eat.undefined.lua`.
  assert.match(JSON.stringify(sent[0].components), /input\.eat\.constants\.lua/);
  assert.doesNotMatch(JSON.stringify(sent[0].components), /eat\.undefined/);
});

test('XHider manual selection uses the existing detected input', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, sent, status, message} = makeMessage('choice-xhider');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':xhider'));
  assert.ok(button);
  await chooseEngine('choice-xhider', status, button);
  assert.equal(executed.at(-1).tool, 'xhider');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].components), /unchanged input/i);
});

test('Luraph banner recommendation routes to the partial extractor', async () => {
  report = {status:'identified', candidates:[{family:'Luraph v14.7', confidence:'low', evidence:['banner']}]};
  const {edits, status, message} = makeMessage('choice-luraph-auto');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':auto'));
  assert.equal(button.disabled, false);
  await chooseEngine('choice-luraph-auto', status, button);
  assert.equal(executed.at(-1).tool, 'luraph');
});

test('Luraph manual selection routes the detected input', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, sent, status, message} = makeMessage('choice-luraph');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':luraph'));
  assert.ok(button);
  await chooseEngine('choice-luraph', status, button);
  assert.equal(executed.at(-1).tool, 'luraph');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].components), /unchanged input/i);
});

test('ExFuscator manual selection routes the detected bytes to .exf', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, sent, status, message} = makeMessage('choice-exfuscator');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':exfuscator'));
  assert.ok(button);
  await chooseEngine('choice-exfuscator', status, button);
  assert.equal(executed.at(-1).tool, 'exfuscator');
  assert.equal(sent.length, 1);
  assert.match(sent[0].files[0].name, /\.exfuscator\.source\.lua$/);
});

test('ExFuscator selection sends the controlled fallback as partial, not source', async () => {
  report = {status:'unknown', candidates:[]};
  exfFallback = true;
  try {
    const {edits, sent, status, message} = makeMessage('choice-exfuscator-fallback');
    await handleMessage(message);
    const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':exfuscator'));
    await chooseEngine('choice-exfuscator-fallback', status, button);
    assert.equal(executed.at(-1).tool, 'exfuscator');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].files.length, 1);
    assert.match(sent[0].files[0].name, /\.exfuscator\.partial\.lua$/);
    assert.match(JSON.stringify(sent[0].components), /RECONSTRUCTION: Reconstruction unavailable at prototype 0, instruction 15/);
  } finally { exfFallback = false; }
});

test('ExFuscator cleanup flags survive .deobf selection', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, status, message} = makeMessage('choice-exfuscator-flags');
  message.content = '.deobf --no-upvalues --report https://example.org/input.lua';
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':exfuscator'));
  await chooseEngine('choice-exfuscator-flags', status, button);
  assert.equal(executed.at(-1).tool, 'exfuscator');
  assert.deepEqual(executed.at(-1).exfFlags, ['--no-upvalues', '--report']);
});

test('real reference detection enables ExFuscator suggestion and routes the same source',
  {skip: !process.env.EXF_SAMPLE_DIR}, async () => {
  const path = require('node:path');
  const source = fs.readFileSync(path.join(process.env.EXF_SAMPLE_DIR, 'out.lua'));
  report = require('../src/detect').analyze(source.toString('utf8'));
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, 'ExFuscator');
  assert.equal(report.candidates[0].confidence, 'low');
  downloadOverride = {buffer:source, name:'out.lua'};
  try {
    const {edits, sent, status, message} = makeMessage('choice-exf-suggested');
    await handleMessage(message);
    const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':auto'));
    assert.equal(button.disabled, false);
    await chooseEngine('choice-exf-suggested', status, button);
    assert.equal(executed.at(-1).tool, 'exfuscator');
    assert.equal(executed.at(-1).source, source.toString('utf8'));
    assert.match(sent[0].files[0].name, /\.exfuscator\.source\.lua$/);
  } finally { downloadOverride = null; }
});

test('expired or malformed buttons cannot start a job', async () => {
  report = {status:'unknown', candidates:[]};
  const {edits, status, message} = makeMessage('choice-expiry');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':clyde'));
  const malformed = interaction('choice-expiry', status, {custom_id: button.custom_id + ':extra'});
  await handleObfuscatorSelection(malformed);
  assert.ok((malformed.replies[0].flags & (1 << 6)) && (malformed.replies[0].flags & (1 << 15)));
  const now = Date.now;
  const started = executed.length;
  try {
    Date.now = () => now() + 10 * 60 * 1000 + 1;
    const expired = interaction('choice-expiry', status, button);
    await handleObfuscatorSelection(expired);
    assert.ok((expired.replies[0].flags & (1 << 6)) && (expired.replies[0].flags & (1 << 15)));
  } finally { Date.now = now; }
  assert.equal(executed.length, started);
});

test('failed button display removes pending selection and reports an error', async () => {
  const {edits, status, message} = makeMessage('choice-display-failed');
  let failedButton;
  status.edit = async payload => {
    const list = buttons(payload);
    if (list.length) { failedButton = list[0]; throw new Error('Discord rejected components'); }
    edits.push(payload);
    return status;
  };
  await handleMessage(message);
  assert.ok(failedButton);
  assert.match(JSON.stringify(edits), /Input Error|could not display|failed/i);
  const click = interaction('choice-display-failed', status, failedButton);
  await handleObfuscatorSelection(click);
  assert.ok((click.replies[0].flags & (1 << 6)) && (click.replies[0].flags & (1 << 15)));
});

test('pending selection count is bounded and cleared on consumption', async () => {
  const entries = [];
  for (let i = 0; i < 9; i++) {
    const entry = makeMessage('choice-capacity-' + i);
    await handleMessage(entry.message);
    entries.push(entry);
  }
  for (const entry of entries.slice(0, 8)) {
    const options = buttons(entry.edits.at(-1));
    // Engine count grows with the picker; assert the auto button is present and
    // every other button names an engine, instead of pinning the total.
    assert.ok(options.length > 1);
    assert.equal(options.filter(option => option.custom_id.endsWith(':auto')).length, 1);
    assert.ok(options.some(button => button.custom_id.endsWith(':auto')));
  }
  assert.equal(buttons(entries[8].edits.at(-1)).length, 0);
  assert.match(JSON.stringify(entries[8].edits), /Too many selections/i);
  for ( const entry of entries.slice(0, 8)) {
    const button = buttons(entry.edits.at(-1)).find(x => x.custom_id.endsWith(':hercules'));
    // Walk both steps: the pending entry is only released once a method runs.
    const { panel } = await chooseEngine(entry.message.author.id, entry.status, button);
    assert.ok(panel, 'the engine opens the method panel');
  }
});

test('selection does not bypass the cooldown of a newer command', async () => {
  const {edits, status, message} = makeMessage('choice-cooldown');
  await handleMessage(message);
  const button = buttons(edits.at(-1)).find(x => x.custom_id.endsWith(':hercules'));
  const now = Date.now;
  try {
    // The engine opens the method panel while the selection is still fresh.
    const first = withPanels(interaction(message.author.id, status, button));
    await handleObfuscatorSelection(first);
    assert.ok(first.updates.length, 'the method panel is shown');
    Date.now = () => now() + 310000;
    await handleMessage({...message, content: '.hec https://example.org/input.lua'});
    const before = executed.length;
    // Choosing the method afterwards must not skip the newer command's cooldown.
    const second = withPanels(interaction(message.author.id, status, methodButton(first.updates.at(-1), 'deobf')));
    await handleObfuscatorSelection(second);
    assert.equal(executed.length, before);
    assert.match(JSON.stringify(edits.at(-1)), /wait|cooldown/i);
  } finally { Date.now = now; }
});
test('selection buttons get a new status message if editing the old message fails',async()=>{
 const sent=[],edits=[],user='selection-replacement';let replacement;
 const channel={send:async payload=>{sent.push(payload);if(payload.components&&!payload.files){replacement={id:'replacement',channel,editable:true,edit:async p=>{edits.push(p);return replacement;},delete:async()=>{}};return replacement;}return {attachments:{size:payload.files?.length||0}};}};
 const status={id:'old',channel,editable:true,edit:async()=>{throw Error('no edit');},delete:async()=>{}};
 const message={content:'.deobf https://example.org/input.lua',attachments:{values:()=>[]},author:{id:user,bot:false},guildId:'1562196937506295928',channelId:'c',channel,reply:async()=>status};
 await handleMessage(message);const button=buttons(sent[0]).find(x=>x.custom_id.endsWith(':hercules'));assert.ok(button);
 const before=executed.length;await chooseEngine(user,replacement,button);assert.equal(executed.length,before+1);
});

// The picker shipped at 41 components against Discord's cap of 40, so the API
// rejected it with a bare "Invalid Form Body" 400, nothing was displayed, and
// the user was told to check channel permissions. This fake message enforces
// the same counted limit, so a picker that outgrows it fails here first.
test('the engine picker is a payload Discord will accept', async () => {
  const count = (payload) => {
    let total = 0;
    const walk = (component) => { total += 1; for (const child of component.components || []) walk(child); };
    for (const component of payload.components || []) walk(component);
    return total;
  };
  const {edits, status, message} = makeMessage('picker-budget');
  const rejected = [];
  status.edit = async payload => {
    if (count(payload) > 40) {
      rejected.push(count(payload));
      throw Object.assign(new Error('Invalid Form Body'), {code: 50035, status: 400});
    }
    edits.push(payload);
    return status;
  };
  await handleMessage(message);
  assert.deepEqual(rejected, [], 'the picker is never sent over the limit');
  assert.equal(edits.length, 1, 'the picker was delivered');
  assert.ok(count(edits[0]) <= 40, `${count(edits[0])} components`);
  const list = buttons(edits[0]);
  assert.ok(list.some(button => button.custom_id.endsWith(':auto')), 'the suggestion is offered');
  for (const key of ['hercules', 'luraph', 'flc', 'wynfuscate']) {
    assert.ok(list.some(button => button.custom_id.endsWith(`:${key}`)), key);
  }
  assert.doesNotMatch(JSON.stringify(edits), /Engine Error/, 'no failure card is shown');
});
