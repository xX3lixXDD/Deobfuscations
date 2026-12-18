'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const download = require('../src/download');
const tools = require('../src/tools');
const raw = Buffer.from([0, 255, 1, 13, 10]);
let calls = 0;
download.fetchRobloxUrl = async url => { calls++; assert.equal(url, 'https://example.org/?key=secret'); return { buffer: raw, status: 403, encoded: false }; };
download.downloadFromUrl = async () => { throw new Error('unexpected engine download'); };
tools.runTool = async () => { throw new Error('unexpected engine'); };
const { parseCommand } = require('../src/commands');
const { handleMessage } = require('../src/index');

test('get parsing finds the link inside text and inside a loader call', () => {
  assert.equal(parseCommand('.GET https://example.org/a').kind, 'get');
  assert.equal(parseCommand('.get').url, null);
  assert.equal(parseCommand('.get 6445818981071594971').url, 'https://api.obscuravm.com/scripts/6445818981071594971');
  assert.equal(parseCommand('.get --key abc123 6445818981071594971').scriptKey,'abc123');
  assert.equal(parseCommand('.get fetch https://example.org/a please').url, 'https://example.org/a');
  assert.equal(parseCommand('.get loadstring(game:HttpGet("https://example.org/a"))()').url, 'https://example.org/a');
  assert.equal(parseCommand('.get https://example.org/a https://example.org/b').url, 'https://example.org/a');
});

test('Discord get attaches exact bytes and status without executing or exposing URL', async () => {
  let sent; let removed = false;
  const channel = { send: async payload => { sent = payload; return { attachments: { size: 1 } }; } };
  const message = { content: '.get https://example.org/?key=secret', attachments: { values: () => [] }, author: { id: 'get-user-1', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel,
    reply: async () => ({ channel, delete: async () => { removed = true; } }) };
  await handleMessage(message);
  assert.equal(calls, 1); assert.deepEqual(sent.files[0].attachment, raw); assert.equal(sent.files[0].name, 'response.txt');
  assert.match(JSON.stringify(sent.components), /HTTP 403/); assert.doesNotMatch(JSON.stringify(sent.components), /secret/);
  assert.deepEqual(sent.allowedMentions, { parse: [] }); assert.equal(removed, true);
});

test('a missing link and a wrong attachment are rejected before fetch', async () => {
  const forms = [ ['.get', false], ['.get just words with no link', false], ['.get https://example.org/a', true] ];
  for (const [i, [content, attachment]] of forms.entries()) {
    let answer;
    await handleMessage({ content, attachments: { values: () => attachment ? [{}] : [] }, author: { id: `bad-get-${i}`, bot: false }, guildId: '1562196937506295928', channelId: 'c', reply: async payload => { answer = payload; } });
    assert.match(JSON.stringify(answer), /\.get/);
  }
  assert.equal(calls, 1);
});

test('a reply that carries the link is accepted, and its text around it is ignored', async () => {
  const before = calls;
  const sent = [];
  const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 1 } }; } };
  const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
  const message = {
    content: '.get', attachments: { values: () => [] },
    author: { id: 'get-reply-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel,
    reply: async () => status,
    reference: { channelId: 'c' },
    fetchReference: async () => ({ channelId: 'c', guildId: '1562196937506295928', content: 'خد هذا https://example.org/?key=secret وشكرا', attachments: { values: () => [] } }),
  };
  await handleMessage(message);
  assert.equal(calls, before + 1);
  assert.ok(sent.length >= 1);
});

test('a known script host goes through the request ladder, an ordinary host does not', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  const ladder = [];
  const before = calls;
  scriptHost.fetchScriptHost = async url => {
    ladder.push(url);
    return { buffer: Buffer.from('local x = 1\nreturn x\n'), status: 200, profile: 'roblox-session', extracted: 'json', attempts: [] };
  };
  try {
    const run = async (content, id) => {
      const sent = [];
      const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 1 } }; } };
      const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
      await handleMessage({ content, attachments: { values: () => [] }, author: { id, bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
      return sent;
    };

    const sent = await run('.get https://api.obscuravm.com/scripts/6445818981071594971', 'script-host-1');
    assert.deepEqual(ladder, ['https://api.obscuravm.com/scripts/6445818981071594971']);
    assert.equal(calls, before, 'a script host must not also be fetched directly');
    const payload = sent[sent.length - 1];
    assert.deepEqual(payload.files[0].attachment, Buffer.from('local x = 1\nreturn x\n'));
    // The note names the shape that worked so a later refusal is diagnosable.
    assert.match(JSON.stringify(payload.components), /roblox-session/);
    assert.match(JSON.stringify(payload.components), /JSON wrapper/);

    await run('.get https://example.org/?key=secret', 'script-host-2');
    assert.equal(calls, before + 1, 'an ordinary host is fetched once, with no ladder');
    assert.equal(ladder.length, 1);
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('Obscura script IDs in .get invoke the full Fetcher and attach its payload', async () => {
  const fetcher=require('../src/obscura-fetcher');
  const original=fetcher.fetchLoader;let received;
  const payload=Buffer.from('local recovered_payload = true\\nreturn recovered_payload\\n');
  fetcher.fetchLoader=async (url,options)=>{received={url,options};return {buffer:payload,status:200,manifest:{files:{'payload.lua':{bytes:payload.length}}}};};
  try{
    const sent=[];const channel={send:async p=>{sent.push(p);return {attachments:{size:1}};}};
    const status={channel,edit:async p=>{sent.push(p);return status;},delete:async()=>{}};
    await handleMessage({content:'.get --key abc123 6445818981071594971',attachments:{values:()=>[]},author:{id:'obscura-fetcher-get',bot:false},
      guildId:'1562196937506295928',channelId:'c',channel,reply:async()=>status});
    assert.equal(received.url,'https://api.obscuravm.com/scripts/6445818981071594971');
    assert.equal(received.options.scriptKey,'abc123');
    assert.deepEqual(sent.at(-1).files[0].attachment,payload);
    assert.equal(sent.at(-1).files[0].name,'payload.lua');
    assert.doesNotMatch(JSON.stringify(sent),/abc123/,'the script key never leaks into bot responses');
  }finally{fetcher.fetchLoader=original;}
});

test('a refused script host reports the failure instead of attaching nothing', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  scriptHost.fetchScriptHost = async () => { throw Object.assign(new Error('Every shape refused'), { code: 'GET_REFUSED', attempts: [{ profile: 'roblox-wininert', status: 403, ok: false }] }); };
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 0 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/1', attachments: { values: () => [] }, author: { id: 'script-host-3', bot: false },
      guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    assert.ok(sent.length >= 1);
    assert.ok(sent.every(payload => !payload.files), 'nothing is attached when the ladder fails');
    // Internal request diagnostics stay out of the reply.
    assert.doesNotMatch(JSON.stringify(sent), /Every shape refused/);
    // The refusal names the shapes and statuses so the operator can compare
    // them with a real capture, without exposing the request itself.
    assert.match(JSON.stringify(sent), /roblox-wininert: HTTP 403/);
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('the Obscura decoy comment is refused instead of attached as the script', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  const decoy = '-- Your dumper got detected and blocked by Obscura v5.3.4 | https://obscuravm.com | discord.gg/CC4Tgft5w7\n';
  scriptHost.fetchScriptHost = async () => {
    throw Object.assign(new Error('decoy'), {
      code: 'GET_DECOY',
      attempts: [{ profile: 'roblox-id', status: 200, ok: false, reason: 'decoy', contentType: 'text/plain', bytes: 121 }],
    });
  };
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 0 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/6445818981071594971', attachments: { values: () => [] },
      author: { id: 'decoy-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    const text = JSON.stringify(sent);
    assert.ok(sent.every(payload => !payload.files), 'a decoy must never be attached');
    assert.match(text, /decoy/);
    assert.match(text, /roblox-id: HTTP 200 \(decoy, text\/plain, 121 B\)/);
    assert.doesNotMatch(text, /Your dumper got detected/, 'the decoy text is not passed through as content');
    assert.doesNotMatch(text, new RegExp(decoy.trim()));
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('a host refusal is shown with the host code, not as a bare error', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  scriptHost.fetchScriptHost = async () => {
    throw Object.assign(new Error("Every request shape was refused; the host's own code is ua."), {
      code: 'GET_NO_SCRIPT',
      hostError: 'ua',
      attempts: [{ profile: 'roblox-executor', status: 403, ok: false, reason: 'no-script', hostError: 'ua', contentType: 'application/json', bytes: 23 }],
    });
  };
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 0 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265', attachments: { values: () => [] },
      author: { id: 'host-code-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    const text = JSON.stringify(sent);
    assert.ok(sent.every(payload => !payload.files), 'a refusal attaches nothing');
    assert.match(text, /named its own reason/);
    assert.match(text, /ua/);
    assert.match(text, /roblox-executor: HTTP 403 \(no-script, host says ua, application\/json, 23 B\)/);
    assert.doesNotMatch(text, /Every request shape was refused/, 'internal wording stays out of the reply');
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('a base64 text layer is noted instead of being passed off as Lua', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  const body = Buffer.from('QUJDREVGR0g'.repeat(60));
  scriptHost.fetchScriptHost = async () => ({ buffer: body, status: 200, profile: 'roblox-full-session', extracted: 'handshake', attempts: [] });
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 1 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265', attachments: { values: () => [] },
      author: { id: 'base64-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    const text = JSON.stringify(sent);
    assert.match(text, /base64/);
    // It is still attached byte-for-byte.
    assert.deepEqual(sent.at(-1).files[0].attachment, body);
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('a handshake refusal names the step and its code, never a bare sentence', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  const run = async (error) => {
    scriptHost.fetchScriptHost = async () => { throw error; };
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 0 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265', attachments: { values: () => [] },
      author: { id: `handshake-${Math.random()}`, bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    return JSON.stringify(sent);
  };
  try {
    const attempts = [{ profile: 'roblox-executor', status: 200, ok: false, reason: 'OBSCURA_ERR_UA',
      stages: [{ stage: 'nonce', variant: 'plain', ok: false, err: 'ua', status: 403 }] }];

    const refused = await run(Object.assign(new Error('handshake'), { code: 'OBSCURA_ERR_UA', attempts, stages: attempts[0].stages }));
    assert.match(refused, /refused the handshake step/);
    assert.match(refused, /ua/);
    assert.match(refused, /nonce plain: err ua/);
    assert.doesNotMatch(refused, /The request failed/, 'the generic sentence is not used when the step is known');

    const banner = await run(Object.assign(new Error('banner'), { code: 'OBSCURA_PAYLOAD_REFUSED', attempts, banner: 'Dumper Detect | blocked by Obscura v5.3.4' }));
    assert.match(banner, /refused the payload as an unauthorized dump/);
    assert.match(banner, /Dumper Detect/);

    const noNonce = await run(Object.assign(new Error('nonce'), { code: 'OBSCURA_NO_NONCE', attempts }));
    assert.match(noNonce, /returned no nonce/);

    // An unknown code still carries the evidence instead of a bare sentence.
    const unknown = (await run(Object.assign(new Error('odd'), { code: 'GET_SOMETHING_NEW', attempts }))).replace(/\\+/g, '');
    assert.match(unknown, /The request failed/);
    assert.match(unknown, /roblox-executor: HTTP 200/);
    assert.match(unknown, /get_something_new/);
  } finally {
    scriptHost.fetchScriptHost = original;
  }
});

test('a HAR capture supplies the body instead of a refused host', async () => {
  const scriptHost = require('../src/script-host');
  const originalHostFetch = scriptHost.fetchScriptHost;
  const originalFetch = download.fetchRobloxUrl;
  const body = '-- protected payload\n' + 'local chunk = 1\n'.repeat(80);
  const capture = JSON.stringify({ log: { entries: [{
    request: { url: 'https://api.obscuravm.com/scripts/8329488671867840265' },
    response: { status: 200, content: { mimeType: 'text/plain', text: body } },
  }] } });
  let hostCalls = 0;
  scriptHost.fetchScriptHost = async () => { hostCalls += 1; throw new Error('must not be called'); };
  // The only download is the capture itself.
  download.fetchRobloxUrl = async (url) => {
    assert.match(url, /capture\.har$/);
    return { buffer: Buffer.from(capture, 'utf8'), status: 200, headers: {} };
  };
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 1 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265',
      attachments: { values: () => [{ name: 'capture.har', size: capture.length, url: 'https://cdn.discordapp.com/x/capture.har' }] },
      author: { id: 'har-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    assert.equal(hostCalls, 0, 'the host is not contacted at all when a capture is given');
    const payload = sent.at(-1);
    assert.deepEqual(payload.files[0].attachment, Buffer.from(body, 'utf8'));
    assert.match(JSON.stringify(payload.components), /Taken from the capture/);
  } finally {
    scriptHost.fetchScriptHost = originalHostFetch;
    download.fetchRobloxUrl = originalFetch;
  }
});

test('a capture without that URL says which URLs it has', async () => {
  const originalFetch = download.fetchRobloxUrl;
  const capture = JSON.stringify({ log: { entries: [{
    request: { url: 'https://example.org/other' },
    response: { status: 200, content: { mimeType: 'text/plain', text: 'x' } },
  }] } });
  download.fetchRobloxUrl = async () => ({ buffer: Buffer.from(capture, 'utf8'), status: 200, headers: {} });
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 0 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/1',
      attachments: { values: () => [{ name: 'c.har', size: capture.length, url: 'https://cdn.discordapp.com/x/c.har' }] },
      author: { id: 'har-miss', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    const text = JSON.stringify(sent);
    assert.match(text, /holds no response for that URL/);
    assert.match(text, /example\.org\/other/);
    assert.ok(sent.every(item => !item.files));
  } finally { download.fetchRobloxUrl = originalFetch; }
});

test('`--raw` takes the URL answer as-is and skips the handshake', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  scriptHost.fetchScriptHost = async () => { throw new Error('the ladder must not run in raw mode'); };
  const originalDownload = download.fetchRobloxUrl;
  const bootstrap = 'local B,PT,DL,DLs="https://api.obscuravm.com","aa","bb","?"';
  let asked = null;
  download.fetchRobloxUrl = async url => { asked = url; return { buffer: Buffer.from(bootstrap, 'utf8'), status: 200, headers: {} }; };
  try {
    const sent = [];
    const channel = { send: async payload => { sent.push(payload); return { attachments: { size: 1 } }; } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265 --raw', attachments: { values: () => [] },
      author: { id: 'raw-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    assert.equal(asked, 'https://api.obscuravm.com/scripts/8329488671867840265');
    const payload = sent.at(-1);
    assert.deepEqual(payload.files[0].attachment, Buffer.from(bootstrap, 'utf8'));
    assert.match(JSON.stringify(payload.components), /Raw mode/);
    assert.match(JSON.stringify(payload.components), /bootstrap and not the payload/);
  } finally {
    scriptHost.fetchScriptHost = original;
    download.fetchRobloxUrl = originalDownload;
  }
});

test('a refused payload attaches the bootstrap, labelled as the bootstrap', async () => {
  const scriptHost = require('../src/script-host');
  const original = scriptHost.fetchScriptHost;
  const bootstrap = 'local B,PT,DL,DLs="https://api.obscuravm.com","pt","https://api.obscuravm.com/scripts/1","?"\nlocal KK,SD="k","s"';
  scriptHost.fetchScriptHost = async () => {
    throw Object.assign(new Error('refused'), {
      code: 'OBSCURA_PAYLOAD_REFUSED',
      banner: 'Unauthorized script dump detected | https://obscuravm.com',
      bootstrap,
      attempts: [{ profile: 'roblox-executor', status: 200, ok: false, reason: 'OBSCURA_PAYLOAD_REFUSED',
        stages: [{ stage: 'payload', variant: 'plain', ok: false, banner: 'Unauthorized script dump detected' }] }],
    });
  };
  try {
    const sent = [];
    const channel = { send: async payload => {
      if (payload.files) payload.fileContents = fs.readFileSync(payload.files[0].attachment, 'utf8');
      sent.push(payload);
      return { attachments: { size: 1 } };
    } };
    const status = { channel, edit: async payload => { sent.push(payload); return status; }, delete: async () => {} };
    await handleMessage({ content: '.get https://api.obscuravm.com/scripts/8329488671867840265', attachments: { values: () => [] },
      author: { id: 'bootstrap-user', bot: false }, guildId: '1562196937506295928', channelId: 'c', channel, reply: async () => status });
    const payload = sent.at(-1);
    assert.equal(payload.files[0].name, 'bootstrap.lua');
    assert.equal(payload.fileContents, bootstrap, 'the bootstrap is attached unchanged');
    const text = JSON.stringify(payload.components);
    assert.match(text, /bootstrap/);
    assert.match(text, /not the protected script/);
  } finally { scriptHost.fetchScriptHost = original; }
});
