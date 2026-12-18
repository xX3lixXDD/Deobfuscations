'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sendResult } = require('../src/index');

test('bot result delivery attaches only Lua/Luau files and explains omitted sidecars', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lua-only-delivery-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const lua = path.join(dir, 'result.luau');
  const report = path.join(dir, 'report.json');
  const text = path.join(dir, 'notes.txt');
  await Promise.all([fs.writeFile(lua, 'return true'), fs.writeFile(report, '{}'), fs.writeFile(text, 'details')]);
  let sent;
  const channel = {send: async payload => {
    sent = payload;
    return {attachments: payload.files.map(file => ({name:file.name}))};
  }};
  const status = {channel, delete: async () => {}};
  await sendResult(status, {success:true, engine:'Test engine', outputFilename:'result.luau'}, 'en', {
    path:lua, name:'result.luau', additional:[{path:report, name:'report.json'}, {path:text, name:'notes.txt'}],
  });
  assert.deepEqual(sent.files.map(file => file.name), ['result.luau']);
  const rendered = JSON.stringify(sent.components);
  assert.ok(rendered.includes('Only Lua/Luau files are attached'));
  assert.ok(!rendered.includes('report.json') && !rendered.includes('notes.txt'));
});

test('bot result delivery does not attach a report as if it were Lua source', async () => {
  let sends = 0;
  const channel = {send: async () => { sends++; }};
  const status = {channel, editable:true, edit:async payload => { status.payload = payload; return status; }};
  await sendResult(status, {success:true, engine:'Test engine', outputFilename:'report.json'}, 'en', {
    path:'/tmp/report.json', name:'report.json',
  });
  assert.equal(sends, 0);
  assert.ok(status.payload);
});
