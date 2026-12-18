'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HELP, parseCommand, resolveInputChoice } = require('../src/commands');

const noAttachments = { attachments: { values: () => [] } };

test('Goofy raw option works with a URL or attachment and is not treated as input', () => {
  const withUrl = parseCommand('.gof --raw https://example.org/file.lua');
  assert.equal(withUrl.rawGoofy, true);
  assert.equal(withUrl.remainder, 'https://example.org/file.lua');
  const withAttachment = parseCommand('.gof --raw');
  assert.equal(withAttachment.rawGoofy, true);
  assert.equal(withAttachment.remainder, '');
  assert.equal(parseCommand('.gof https://example.org/file.lua').rawGoofy, undefined);
});

test('parses every engine command and maps ms3/msc to V3 separately from ms2', () => {
  const cases = [
    ['.decomplier', 'decomplier'],
    ['.DECOMPLIER', 'decomplier'],
    ['.hec', 'hercules'],
    ['.hec Hercules', 'hercules'],
    ['.irv', 'ironveil'],
    ['.gof', 'goofy'],
    ['.msc MoonSec V3', 'moonsec'],
    ['.ms3 MoonSec V3', 'moonsec'],
    ['.MS3', 'moonsec'],
    ['.ms2 MoonSec V2', 'moonsecv2'],
    ['.MS2', 'moonsecv2'],
    ['.clyd Clyde V2', 'clyde'],
    ['.rename', 'rename'],
    ['.names', 'namelogger'],
    ['.format', 'format'],
    ['.reconstruct', 'reconstruct'],
    ['.rbx Rbx.lol', 'rbxlol'],
    ['.dump Dumper', 'dump'],
    ['.lob LuaObfuscator Deobf', 'luaobfuscator'],
    ['.wrd WeAreDevs', 'wearedevs'],
    ['.LOB', 'luaobfuscator'],
  ];
  for (const [input, expected] of cases) {
    const parsed = parseCommand(input);
    assert.equal(parsed.kind, 'tool', input);
    assert.equal(parsed.tool.key, expected, input);
    assert.equal(parsed.remainder, '', input);
  }
  assert.equal(parseCommand('.ms2').tool.outputExtension, '.lua');
  assert.equal(parseCommand('.gof').tool.outputExtension, '.lua');
  assert.equal(parseCommand('.gof').tool.label, 'Goofy');
  assert.equal(parseCommand('.msc').tool.key, parseCommand('.ms3').tool.key);
  assert.notEqual(parseCommand('.ms2').tool.key, parseCommand('.ms3').tool.key);
});

test('.lurp is a dedicated Luraph version-selection command', () => {
  const parsed = parseCommand('.lurp https://example.org/script.lua');
  assert.equal(parsed.kind, 'tool');
  assert.equal(parsed.command, '.lurp');
  assert.equal(parsed.tool.key, 'luraph');
  assert.equal(parsed.remainder, 'https://example.org/script.lua');
});

test('parses direct HTTPS URLs and documents both MoonSec versions', () => {
  assert.equal(parseCommand('.rbx https://example.org/script.lua').remainder, 'https://example.org/script.lua');
  assert.equal(parseCommand('.help').kind, 'help');
  assert.equal(parseCommand('.مساعدة'), null);
  assert.match(HELP, /\.ms3/);
  assert.match(HELP, /\.msc/);
  assert.match(HELP, /\.ms2/);
  assert.match(HELP, /\.clyd/);
  assert.match(HELP, /\.rbx/);
  assert.match(HELP, /\.dump/);
  assert.match(HELP, /\.lob/);
  assert.match(HELP, /\.wrd/);
  assert.match(HELP, /\.irv/);
  assert.match(HELP, /\.gof/);
  assert.match(HELP, /\.hec/);
  assert.match(HELP, /\.decomplier/);
  assert.match(HELP, /partial behavior/);
  assert.match(HELP, /not original source/);
});

test('ignores non-commands and rejects missing or multiple input sources', () => {
  assert.equal(parseCommand('hello .msc'), null);
  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms2')), /Attach one file/);
  const twoFiles = { attachments: { values: () => [{ name: 'a.lua' }, { name: 'b.lua' }] } };
  assert.throws(() => resolveInputChoice(twoFiles, parseCommand('.ms3')), /Attach only one file/);
  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms2 https://a.example/a.lua https://b.example/b.lua')), /Send one HTTPS URL/);
});

test('accepts exactly one attachment or HTTPS URL', () => {
  const attachment = { name: 'payload.luau', size: 42, url: 'https://cdn.example/payload.luau' };
  assert.equal(resolveInputChoice({ attachments: { values: () => [attachment] } }, parseCommand('.ms2')).attachment, attachment);
  assert.equal(resolveInputChoice(noAttachments, parseCommand('.rbx https://example.org/raw.txt')).url, 'https://example.org/raw.txt');
});

test('accepts one source from a replied-to attachment or direct URL', () => {
  const command = { attachments: { values: () => [] } };
  const attachment = { name: 'source.lua', size: 20, url: 'https://cdn.example/source.lua' };
  const repliedAttachment = { attachments: { values: () => [attachment] }, content: '' };
  assert.equal(resolveInputChoice(command, parseCommand('.ms2'), repliedAttachment).attachment, attachment);
  const repliedUrl = { attachments: { values: () => [] }, content: 'https://example.org/script.lua' };
  assert.equal(resolveInputChoice(command, parseCommand('.ms3'), repliedUrl).url, repliedUrl.content);
});

test('accepts a command source when the replied-to message has no input', () => {
  const reply = { attachments: { values: () => [] }, content: 'هذا النص لا يحتوي على ملف أو رابط.' };
  assert.equal(resolveInputChoice(noAttachments, parseCommand('.ms2 https://example.org/script.lua'), reply).url, 'https://example.org/script.lua');
});

test('rejects ambiguous sources across the command and replied-to message', () => {
  const oneAttachment = { name: 'source.lua', size: 20, url: 'https://cdn.example/source.lua' };
  const command = { attachments: { values: () => [oneAttachment] } };
  const reply = { attachments: { values: () => [] }, content: 'https://example.org/other.lua' };
  assert.throws(() => resolveInputChoice(command, parseCommand('.ms3'), reply), /Attach one file/);
  const twoAttachments = { attachments: { values: () => [oneAttachment, { ...oneAttachment, name: 'other.lua' }] } };
  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms3'), twoAttachments), /Attach only one file/);
});

test('a reply may wrap its link in prose, but never in plaintext HTTP', () => {
  const withProse = { attachments: { values: () => [] }, content: 'شاهد هذا: https://example.org/script.lua' };
  assert.equal(resolveInputChoice(noAttachments, parseCommand('.ms2'), withProse).url, 'https://example.org/script.lua');
  const insecure = { attachments: { values: () => [] }, content: 'http://example.org/script.lua' };
  assert.throws(() => resolveInputChoice(noAttachments, parseCommand('.ms2'), insecure), /HTTPS/);
});
test('PSU runtime tracing is integrated into .psu, not a separate command',()=>{
 assert.equal(parseCommand('.psulog'),null);assert.equal(parseCommand('.psulog --explore'),null);
 assert.equal(parseCommand('.psu').tool.key,'psu');assert.doesNotMatch(HELP,/\.psulog/);
});
