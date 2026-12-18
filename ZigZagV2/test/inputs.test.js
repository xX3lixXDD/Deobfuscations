'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { obtainFetch, obtainSource } = require('../src/inputs');

function downloader(buffer, name = 'remote.lua') {
  return async () => ({ buffer: Buffer.from(buffer), name });
}

test('reads pasted Lua source without fetching or executing it', async () => {
  const result = await obtainSource({ attachments: [] }, '```lua\nprint("zigzag")\n```', 4096);
  assert.equal(result.name, 'pasted-source.lua');
  assert.equal(result.buffer.toString(), 'print("zigzag")');
  assert.equal(result.source, 'pasted');
});

test('uses a replied-to message as the source when no command input is supplied', async () => {
  let referenceFetched = false;
  const result = await obtainSource({
    attachments: [],
    reference: { messageId: 'source-message' },
    async fetchReference() {
      referenceFetched = true;
      return { attachments: [], content: '```lua\nreturn 42\n```' };
    },
  }, '', 4096);
  assert.equal(referenceFetched, true);
  assert.equal(result.buffer.toString(), 'return 42');
  assert.equal(result.source, 'pasted');
});

test('reads a forwarded-message snapshot containing one public HTTPS source', async () => {
  let requested;
  const result = await obtainSource({
    attachments: [],
    messageSnapshots: new Map([['snapshot-1', {content:'Original file: https://files.example/forwarded.lua', attachments:[]}]]),
  }, '', 4096, {downloadFromUrl: async url => {
    requested = url;
    return {buffer:Buffer.from('return 42'), name:'forwarded.lua'};
  }});
  assert.equal(requested, 'https://files.example/forwarded.lua');
  assert.equal(result.buffer.toString(), 'return 42');
  assert.equal(result.source, 'url');
});

test('reads a forwarded-message snapshot attachment', async () => {
  const result = await obtainSource({
    attachments: [],
    messageSnapshots: new Map([['snapshot-1', {content:'', attachments:[{
      name:'forwarded.lua', size:9, url:'https://files.example/forwarded.lua',
    }]}]]),
  }, '', 4096, {downloadFromUrl: downloader('return 42')});
  assert.equal(result.name, 'forwarded.lua');
  assert.equal(result.buffer.toString(), 'return 42');
  assert.equal(result.source, 'attachment');
});

test('URL inputs are passed through the injected bounded downloader', async () => {
  let requested;
  const result = await obtainSource({ attachments: [] }, 'https://files.example/payload.lua', 4096, {
    downloadFromUrl: async (url, maxBytes) => {
      requested = { url, maxBytes };
      return { buffer: Buffer.from('return 42'), name: 'payload.lua' };
    },
  });
  assert.deepEqual(requested, { url: 'https://files.example/payload.lua', maxBytes: 4096 });
  assert.equal(result.buffer.toString(), 'return 42');
  assert.equal(result.source, 'url');
});

test('Obscura .get reuses Arena Bot ladder and preserves its blocker response unchanged',async()=>{
  const url='https://api.obscuravm.com/scripts/6445818981071594971';
  const banner=Buffer.from('-- Your dumper got detected and blocked by Obscura v5.3.4\nreturn\n');
  const calls=[];
  const result=await obtainFetch({attachments:[]},`.get ${url}`,4096,{
    fetchScriptHost:async(requested,maxBytes,options)=>{
      calls.push('arena-ladder');assert.equal(requested,url);assert.equal(maxBytes,4096);
      assert.equal(options.headers,undefined);assert.equal(options.robloxId,undefined);
      throw Object.assign(new Error('blocker'),{code:'GET_DECOY'});
    },
    fetchRobloxUrl:async(requested,maxBytes,options)=>{
      calls.push('arena-raw');assert.equal(requested,url);assert.equal(maxBytes,4096);assert.equal(options.timeoutMs,30000);
      return {buffer:banner,status:403};
    },
    downloadFromUrl:async()=>{throw Error('ordinary file downloader must not run for the endpoint');},
  });
  assert.deepEqual(calls,['arena-ladder','arena-raw']);
  assert.deepEqual(result.buffer,banner);
  assert.equal(result.status,403);
  assert.equal(result.name,'obscura-6445818981071594971.lua');
});

test('Obscura .get uses the Arena ladder result directly when it succeeds',async()=>{
  const url='https://api.obscuravm.com/scripts/6445818981071594971';
  const source=Buffer.from('return "authorized"');let rawCalls=0;
  const result=await obtainFetch({attachments:[]},`.get ${url}`,4096,{
    fetchScriptHost:async()=>({buffer:source,status:200}),
    fetchRobloxUrl:async()=>{rawCalls++;throw Error('must not raw-fetch successful ladder response');},
  });
  assert.deepEqual(result.buffer,source);assert.equal(result.status,200);assert.equal(rawCalls,0);
});

test('Luarmor and FlowAuth URLs use one bounded fetch only; no loader fallback chain runs',async()=>{
  const urls=[
    'https://flowauth.net/v1/loaders/0abf31a5f82d70de1b6a9aa17e8049dc.lua',
    'https://api.luarmor.net/files/v4/loaders/b4d1d34547bdd5e1d7a4579d5bb02ec5.lua',
  ];
  const body=Buffer.from('-- public loader response\n');
  for(const url of urls){
    const calls=[];
    const result=await obtainFetch({attachments:[]},`.get ${url}`,4096,{
      downloadFromUrl:async(requested,maxBytes,options)=>{
        calls.push({requested,maxBytes,timeoutMs:options.timeoutMs});
        return {buffer:body,name:'loader.lua',status:200};
      },
      fetchRobloxUrl:async()=>{throw Error('no Roblox request ladder should run');},
    });
    assert.deepEqual(calls,[{requested:url,maxBytes:4096,timeoutMs:30000}]);
    assert.deepEqual(result.buffer,body);
    assert.equal(result.name,'loader.lua');
  }
});

test('refuses multiple source URLs and binary/oversized files', async () => {
  await assert.rejects(obtainSource({ attachments: [] }, 'https://a.example/a.lua https://b.example/b.lua', 4096), /one HTTPS URL/);
  await assert.rejects(obtainSource({ attachments: [] }, 'return "x"', 4), /size limit/);
  await assert.rejects(obtainSource({ attachments: [] }, 'https://files.example/binary.lua', 4096, {
    downloadFromUrl: downloader(Buffer.from([0, 1, 2])),
  }), /binary data/);
});

test('Get/Fetch accepts exactly one HTTPS URL and preserves the returned file bytes', async () => {
  const result = await obtainFetch({ attachments: [] }, '.get https://files.example/f.lua', 4096, {
    downloadFromUrl: downloader('print(1)', 'f.lua'),
  });
  assert.equal(result.name, 'f.lua');
  assert.equal(result.buffer.toString(), 'print(1)');
  assert.equal(result.sourceUrl, 'https://files.example/f.lua');
  await assert.rejects(obtainFetch({ attachments: [] }, 'http://files.example/f.lua', 4096), /exactly one public HTTPS URL/);
  await assert.rejects(obtainFetch({ attachments: [] }, 'https://a.example/a.lua https://b.example/b.lua', 4096), /exactly one/);
});
