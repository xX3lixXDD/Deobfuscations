'use strict';
const test = require('node:test');
const {chooseMethod} = require('./helpers/method');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decodePrometheus } = require('../../UniversalDecryptionEngine/codec');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'strings-wrd-discord-'));
const original = `local function update45()
  a=z[E[2]] b=5 c=a*b a=7 d=c+a c=35184372088832 e=d%c z[E[2]]=e
end
local function update8()
  a=z[E[3]] b=3 c=a*b a=257 d=c%a z[E[3]]=d b=1 a=z[E[3]] c=a~=b
end
local function init()
  f,V=35184372088832,1 n=z[E[3]] U=n n=k%f Z,H,b=255,V,A(1) z[E[4]]=n
  V=0 G=k%Z Z,D=2,V>H f=G+Z z[E[5]]=f G=#C Z,B=A(1),1 I[k]=Z
  Z=9 e,o,V=G,123,B-H
end`;
const p = { mul45: 5, add45: 7, mul8: 3, initial: 9, seed: 1234 };
const plain = Buffer.from('Synthetic recovered string'), zeros = decodePrometheus(Buffer.alloc(plain.length), p);
const cipher = Buffer.from(plain.map((x,i) => (x - (i ? plain[i-1] : p.initial) - ((zeros[i] - (i ? zeros[i-1] : p.initial)) & 255) + 512) & 255));
const literal = '"' + [...cipher].map(x => `\\${String(x).padStart(3, '0')}`).join('') + '"';
const output = `local strings = {}
local proxy = (setmetatable({}, { __index = strings, __metatable = nil }))
local function decode(cipher, seed)
  local a = seed
  local b = strings
  if not strings[seed] then strings[seed] = "" return end
  return seed
end
return proxy[(decode(${literal}, 1234))]\n`;
// This is a trusted synthetic JS adapter, not the user's script or actual engine.
fs.writeFileSync(path.join(root, 'bot-adapter.js'), `require('node:fs').writeFileSync(process.argv[3], ${JSON.stringify(output)}); process.stdout.write('WRD_REVIEW_V1:ok\\n');`);
process.env.WEAREDEVS_DIR = root;
const download = require('../src/download');
download.downloadFromUrl = async () => ({ buffer: Buffer.from(original), name: 'input.lua' });
const detect = require('../src/detect');
detect.detectStatic = async () => ({ status: 'identified', candidates: [{ family: 'Prometheus' }] });
const { handleMessage, handleObfuscatorSelection } = require('../src/index');
const { runWithDeobfChoice } = require('./helpers/deobf-choice');
test.after(() => { delete process.env.WEAREDEVS_DIR; fs.rmSync(root, { recursive:true, force:true }); });

for (const command of ['.wrd', '.deobf']) {
  test(`${command} automatically attaches a separate decoded candidate`, async () => {
    const sends = [];
    const channel = { send: async payload => {
      sends.push({ ...payload, contents: payload.files.map(f => fs.readFileSync(f.attachment, 'utf8')) });
      return { attachments: { size: payload.files.length } };
    } };
    const message = { content: `${command} https://example.org/input.lua`, attachments: { values: () => [] },
      author: { id: `strings-e2e-${command}`, bot: false }, guildId: '1562196937506295928', channelId:'c', channel,
      reply: async () => ({ channel, delete: async () => {} }) };
    await runWithDeobfChoice(handleMessage, handleObfuscatorSelection, message);
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].files.map(f => f.name), ['input.deobfuscated.lua']);
    assert.doesNotMatch(sends[0].contents[0], /Synthetic recovered string/);
    assert.doesNotMatch(JSON.stringify(sends[0].components), /input.strings-candidate.txt/);
    assert.match(JSON.stringify(sends[0].components), /Unverified/);
  });
}
