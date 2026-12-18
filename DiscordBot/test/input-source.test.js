'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {firstUrl, urlsIn, fencedCode, looksLikeLua, sourceFromText, stripUrlTail} = require('../src/input-source');
const {parseCommand, resolveInputChoice} = require('../src/commands');

const noAttachments = { attachments: { values: () => [] } };

test('a URL is taken out of a loader call, brackets and quotes included', () => {
  const text = '.get loadstring(game:HttpGet("https://raw.githubusercontent.com/a/b/v5.luau"))()';
  assert.equal(parseCommand(text).url, 'https://raw.githubusercontent.com/a/b/v5.luau');
  assert.equal(firstUrl('game:HttpGet("https://x.example/a.lua")()'), 'https://x.example/a.lua');
  assert.equal(firstUrl("require('https://x.example/b.lua')"), 'https://x.example/b.lua');
  assert.equal(stripUrlTail('https://x.example/a.lua))(),'), 'https://x.example/a.lua');
  assert.equal(urlsIn('a https://x.example/1.lua and https://x.example/2.lua').length, 2);
  assert.equal(firstUrl('http://x.example/a.lua'), null);
  assert.equal(firstUrl('https://localhost/a'), null);
});

test('fenced, inline and bare Lua are all recognised as code', () => {
  assert.equal(fencedCode('```lua\nprint(1)\n```').code, 'print(1)');
  assert.equal(fencedCode('```lua\nprint(1)\n```').language, 'lua');
  assert.equal(fencedCode('```print(2)```').code, 'print(2)');
  assert.equal(fencedCode('`print(3)`').code, 'print(3)');
  assert.equal(fencedCode('print(4)'), null);
  assert.equal(looksLikeLua('print("7")'), true);
  assert.equal(looksLikeLua('local x = 1'), true);
  assert.equal(looksLikeLua('x = 2'), true);
  assert.equal(looksLikeLua('مرحبا كيف حالك'), false);
  assert.equal(looksLikeLua('https://example.org/a.lua'), false);
});

test('one source is chosen and the surrounding text is reported as ignored', () => {
  const markdown = 'https://raw.githubusercontent.com/terrorlua/obfuscator-samples/refs/heads/main/Luraph/v14.7/e4a2e31b70c699df.lua';
  assert.equal(urlsIn(`[${markdown}](${markdown})`).length, 1);
  assert.equal(sourceFromText(`.lurp [${markdown}](${markdown})`).url, markdown);

  const buried = sourceFromText('جرب هذا الكود https://example.org/a.lua ثم شغله');
  assert.equal(buried.kind, 'url');
  assert.equal(buried.url, 'https://example.org/a.lua');
  assert.match(buried.ignored, /ignored/);

  const fenced = sourceFromText('```luau\nprint("hi")\n```');
  assert.equal(fenced.kind, 'code');
  assert.equal(fenced.code, 'print("hi")');
  assert.equal(sourceFromText('`print(1)`').kind, 'code');
  assert.equal(sourceFromText('print("7")').kind, 'code');
  assert.equal(sourceFromText('كلام عادي فقط'), null);

  const linkInCode = sourceFromText('```lua\nloadstring(game:HttpGet("https://example.org/x.lua"))()\n```');
  assert.equal(linkInCode.kind, 'url');
  assert.equal(linkInCode.url, 'https://example.org/x.lua');
});

test('the command accepts pasted source, a fenced block, a buried link or a reply', () => {
  const pasted = resolveInputChoice(noAttachments, parseCommand('.dump print("7")'));
  assert.equal(pasted.kind, 'code');
  assert.equal(pasted.code, 'print("7")');

  const fenced = resolveInputChoice(noAttachments, parseCommand('.dump ```lua\nreturn 1\n```'));
  assert.equal(fenced.kind, 'code');
  assert.equal(fenced.code, 'return 1');

  const junk = resolveInputChoice(noAttachments, parseCommand('.ms2 شوف https://example.org/a.lua هنا'));
  assert.equal(junk.kind, 'url');
  assert.equal(junk.url, 'https://example.org/a.lua');

  const reply = {attachments: {values: () => []}, content: 'الرابط: https://example.org/b.lua شكرا'};
  assert.equal(resolveInputChoice(noAttachments, parseCommand('.ms3'), reply).url, 'https://example.org/b.lua');

  const codeReply = {attachments: {values: () => []}, content: '```lua\nprint("reply")\n```'};
  assert.equal(resolveInputChoice(noAttachments, parseCommand('.ms3'), codeReply).code, 'print("reply")');

  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms2 كلام فقط')), /Attach one file/);
  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms2 http://example.org/a.lua')), /Attach one file/);
});
