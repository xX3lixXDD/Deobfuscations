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

test('URL inputs, including Discord markdown links, are passed through the injected bounded downloader', async () => {
  let requested;
  const target = 'https://files.example/payload.lua';
  const result = await obtainSource({ attachments: [] }, `.lurp [${target}](${target})`, 4096, {
    downloadFromUrl: async (url, maxBytes) => {
      requested = { url, maxBytes };
      return { buffer: Buffer.from('return 42'), name: 'payload.lua' };
    },
  });
  assert.deepEqual(requested, { url: 'https://files.example/payload.lua', maxBytes: 4096 });
  assert.equal(result.buffer.toString(), 'return 42');
  assert.equal(result.source, 'url');
});

test('refuses multiple source URLs and binary/oversized files with specific diagnostic codes', async () => {
  await assert.rejects(obtainSource({ attachments: [] }, 'https://a.example/a.lua https://b.example/b.lua', 4096), error => error.code === 'INPUT_MULTIPLE_SOURCES');
  await assert.rejects(obtainSource({ attachments: [] }, 'return "x"', 4), /size limit/);
  await assert.rejects(obtainSource({ attachments: [] }, 'https://files.example/binary.lua', 4096, {
    downloadFromUrl: downloader(Buffer.from([0, 1, 2])),
  }), error => error.code === 'INPUT_BINARY');
  await assert.rejects(obtainSource({ attachments: [] }, '', 4096), error => error.code === 'INPUT_NO_SOURCE');
  await assert.rejects(obtainSource({ attachments: [] }, 'I did not attach the Lua file', 4096), error => error.code === 'INPUT_NO_LUA_SOURCE');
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
