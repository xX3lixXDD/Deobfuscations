'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { analyze, detectStatic } = require('../src/detect');
const { parseCommand, resolveInputChoice } = require('../src/commands');
const { isToolCommand } = require('../src/index');
const { t } = require('../src/i18n');

const family = source => analyze(source).candidates.map(c => c.family);
test('signature-only findings are tentative; normal code, embedded strings, and unrelated mentions are unknown', () => {
  assert.deepEqual(family('return loadstring("hi")'), []);
  assert.deepEqual(family('local s="MoonVeil"; return s'), []);
  assert.deepEqual(family('-- generated using MoonVeil\nreturn 42'), ['MoonVeil']);
  assert.equal(analyze('-- generated using MoonVeil\nreturn 42').candidates[0].confidence, 'low');
  assert.equal(analyze('-- generated using MoonVeil\n-- LuaObfuscator.com\nreturn 42').status, 'conflict');
});

test('distinguishes MoonSec wrappers and recognizes Clyde without running samples', () => {
  assert.deepEqual(family("_, Protected_by_MoonSecV2, Discord = 'x', nil, nil; return 1"), ['MoonSec V2']);
  assert.deepEqual(family('([[This file was protected with MoonSec V3]]):gsub(".+", function(a) end); return 1'), ['MoonSec V3']);
  const clyde = fs.readFileSync(path.join(__dirname, '../../Clyde/test/fixtures/stack-v2-site-normal.lua'), 'utf8');
  assert.ok(family(clyde).includes('Clyde'));
});

test('MoonSec V3 marker alone is an unverified low-confidence claim', () => {
  const source = '([[This file was protected with MoonSec V3]]):gsub(".+", function(a) end); return 1';
  const result = analyze(source);
  assert.equal(result.candidates[0].family, 'MoonSec V3');
  assert.equal(result.candidates[0].confidence, 'low');
  assert.deepEqual(result.candidates[0].evidence, ['moonsecV3']);
  assert.match(t('detect_moonsecV3', 'en'), /unverified claim/);
});

test('IronBrew-like shape is structural and low-confidence, not a claim of version or support', () => {
  const prefix = 'local a=string.byte;local b=string.char;local c=string.sub;local d=table.concat;local e=table.insert;local f=math.ldexp;';
  const sample = `${prefix}\n-- ${'x'.repeat(4100)}\nreturn 1`;
  assert.deepEqual(family(sample), ['IronBrew-like']);
  assert.deepEqual(family(sample.replace('local f=math.ldexp', 'local f=other.ldexp') + '\n-- math.ldexp'), []);
});

test('detector subprocess analyzes source without executing it', async () => {
  const marker = path.join(require('node:os').tmpdir(), 'arena-detection-never-run-' + process.pid);
  fs.rmSync(marker, { force: true });
  const input = `-- generated using MoonVeil\nos.execute("touch ${marker}")`;
  const result = await detectStatic(input);
  assert.equal(result.candidates[0].family, 'MoonVeil');
  assert.equal(fs.existsSync(marker), false);
});

test('.detect accepts all current source forms and has localized explanations', () => {
  assert.ok(isToolCommand('.detect'));
  const attachment = { name: 'source.lua', url: 'https://example.com/a.lua', size: 10 };
  const empty = { attachments: { values: () => [] } };
  const parsed = parseCommand('.detect https://example.com/a.lua');
  assert.equal(resolveInputChoice(empty, parsed).kind, 'url');
  const command = parseCommand('.detect');
  assert.equal(resolveInputChoice({ attachments: { values: () => [attachment] } }, command).kind, 'attachment');
  assert.equal(resolveInputChoice(empty, command, { ...empty, content: 'https://example.com/a.lua' }).kind, 'url');
  assert.equal(resolveInputChoice(empty, command, { attachments: { values: () => [attachment] }, content: '' }).kind, 'attachment');
  for (const lang of ['en', 'ar', 'rs']) for (const key of ['help_cmd_detect', 'detect_unknown', 'detect_conflict', 'detect_banner', 'detect_disclaimer']) assert.notEqual(t(key, lang), key);
});

test('related WeAreDevs and Prometheus banners do not create a false conflict', () => {
  assert.deepEqual(family('-- Prometheus https://wearedevs.net/obfuscator\nreturn 1'), ['Prometheus / WeAreDevs']);
});

test('optional external sample corpus remains static and identifies families conservatively', { skip: !process.env.DETECT_SAMPLE_DIR }, () => {
  const root = process.env.DETECT_SAMPLE_DIR;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.commit, '6fe426e556401fe204e704f3d424f0cdc90232dc');
  assert.equal(manifest.files.length, 27);
  let recognized = 0, unknown = 0;
  for (const item of manifest.files) {
    const bytes = fs.readFileSync(path.join(root, item.path));
    const hash = require('node:crypto').createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(hash, item.sha);
    if (item.path.startsWith('Luraph/')) continue;
    const result = analyze(bytes.toString('utf8'));
    const expected = item.path.startsWith('MoonSec/V2') ? 'MoonSec V2'
      : item.path.startsWith('MoonSec/V3') ? 'MoonSec V3'
      : item.path.startsWith('LuaObfuscator/') ? 'LuaObfuscator'
      : item.path.startsWith('Prometheus/WeAreDevs') ? 'Prometheus / WeAreDevs'
      : item.path.startsWith('Prometheus/') ? 'Prometheus'
      : 'IronBrew-like';
    if (result.status === 'unknown') { unknown++; continue; }
    assert.equal(result.status, 'identified', item.path);
    assert.equal(result.candidates[0].family, expected, item.path);
    recognized++;
  }
  assert.equal(recognized + unknown, manifest.files.filter(x => !x.path.startsWith('Luraph/')).length);
});

test('static detector recognizes stripped Clyde wrappers without executing their contents', async () => {
  const engine = require('../../Clyde/clyde_static_deob');
  for (const name of ['stack-v2-nested.lua', 'stack-v2-site-normal.lua', 'stack-v2-site-maximum.lua', 'stack-v2-attached-maximum.lua', 'stack-v2-protecth.lua']) {
    const source = fs.readFileSync(path.join(__dirname, '../../Clyde/test/fixtures', name), 'utf8').replace(/^\s*--\[\[[\s\S]*?\]\]\s*/, '');
    assert.equal(source.includes('clydeprotectionde.cloud'), false, name);
    const report = await detectStatic(source);
    assert.equal(report.status, 'identified', name);
    assert.equal(report.candidates[0].family, 'Clyde', name);
    assert.ok(report.candidates[0].evidence.includes('clydeShape'), name);
    assert.equal(engine.detectClyde(source).structural, true, name);
    assert.equal(engine.deobfuscateClyde(source).success, true, name);
  }
});

test('Clyde structural checks reject incomplete wrappers and prose with fake markers', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../Clyde/test/fixtures/stack-v2-site-normal.lua'), 'utf8')
    .replace(/^\s*--\[\[[\s\S]*?\]\]\s*/, '');
  assert.deepEqual(family(source.slice(0, 3000)), []);
  assert.deepEqual(family(`local example = [====[${source}]====]; return example`), []);
  assert.deepEqual(family(`--[====[${source}]====]\nreturn 1`), []);
  assert.deepEqual(family(`local text = [=[${'Clyde clydeprotectionde.cloud '.repeat(150)}]=]; return text`), []);
});

test('identifies observed family banners and wrappers without confusing unrelated strings', () => {
  for (const [src, expected] of [
    ['--[Obfuscated by Hercules v1.6.2 | example]\nreturn 1', 'Hercules'],
    ['-- This script was generated using the MoonVeil Obfuscator v1.3.3\nreturn 1', 'MoonVeil'],
    ['-- This script was generated using MoonVeil 2.0.26\nreturn 1', 'MoonVeil 2.x'],
    ['-- This script was protected using the MoonVeil Obfuscator v1.0.1\nreturn 1', 'MoonVeil'],
    ['--[[ herrtt\'s obfuscator, v0.2.4 ]]\nreturn 1', 'Boronide'],
    ['-- this file was generated using ironbrew1\nreturn 1', 'IronBrew 1'],
    ['--ironbrew3:tm:, v0.248\nreturn 1', 'IronBrew 3'],
    ['-- IronBrew2\nreturn 1', 'IronBrew 2'],
    ['-- Protected by wYnFuscate\nreturn 1', 'wYnFuscate'],
    ['--[[ Synapse Xen v1.1.1 ]]\nreturn 1', 'SynapseXen'],
    ['do local x=[[77fuscator 0.4.8]];return(function() return 1 end)() end', '77fuscator'],
    ['do local x=[[77fuscator 0.6.1 EARLY BUILD]];local a,b=0;return a end', '77fuscator'],
    ['local x=[[77fuscator 0.6.1 EARLY BUILD]];return(function() return 1 end)()', '77fuscator'],
    ['local SynapseXen_llII=select;local SynapseXen_IIll=string.byte;return 1', 'SynapseXen'],
  ]) {
    const result = analyze(src);
    assert.equal(result.status, 'identified', expected);
    assert.equal(result.candidates[0].family, expected);
    assert.equal(result.candidates[0].confidence, 'low');
  }
  assert.equal(analyze('-- This script was generated using the MoonVeil Obfuscator v1.3.3\nreturn 1').candidates[0].version, 'v1.3.3');
  assert.equal(analyze('-- This script was protected using the MoonVeil Obfuscator v1.0.1\nreturn 1').candidates[0].version, 'v1.0.1');
  assert.deepEqual(family('local x = "This script was generated using MoonVeil"; return x'), []);
  assert.deepEqual(family('-- Obfuscated by Hercules\n-- This script was generated using MoonVeil\nreturn 1').sort(), ['Hercules', 'MoonVeil']);
  assert.equal(analyze('-- Obfuscated by Hercules\n-- This script was generated using MoonVeil\nreturn 1').status, 'conflict');
});

test('PSU marker must appear as an actual assigned string, not in a comment', () => {
  const marker = 'This file was obfuscated using PSU Obfuscator';
  const padding = ' '.repeat(2100);
  assert.deepEqual(family(`local marker="${marker}";${padding}return 1`), ['PSU']);
  assert.deepEqual(family(`-- ${marker}\n${padding}return 1`), []);
});

test('optional static Hercules, MoonVeil and other sample families', { skip: !process.env.DETECT_FAMILIES_DIR }, () => {
  const crypto = require('node:crypto');
  const root = process.env.DETECT_FAMILIES_DIR;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.commit, '6fe426e556401fe204e704f3d424f0cdc90232dc');
  const aliases = { Hercules:'Hercules', MoonVeil:'MoonVeil', '77fuscator':'77fuscator', Boronide:'Boronide', Ironbrew1:'IronBrew 1', Ironbrew3:'IronBrew 3', PSU:'PSU', SynapseXen:'SynapseXen', wYnFuscate:'wYnFuscate' };
  const counts = {};
  for (const item of manifest.files) {
    const bytes = fs.readFileSync(path.join(root, item.path));
    assert.equal(crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), item.sha);
    const result = analyze(bytes.toString('utf8'));
    const label = item.path.split('/')[0];
    if (label === 'LPS') { assert.equal(result.status, 'unknown', item.path); continue; }
    assert.equal(result.status, 'identified', item.path);
    assert.equal(result.candidates[0].family, aliases[label], item.path);
    if (label === 'Hercules') {
      const headerless = bytes.toString('utf8').replace(/^--[^\n]*\n/, '');
      const strippedResult = analyze(headerless);
      assert.equal(strippedResult.status, 'identified', item.path);
      assert.equal(strippedResult.candidates[0].family, 'Hercules', item.path);
    }
    counts[label] = (counts[label] || 0) + 1;
  }
  assert.deepEqual(counts, { Hercules: 9, MoonVeil: 14, '77fuscator': 5, Boronide: 6, Ironbrew1: 3, Ironbrew3: 6, PSU: 6, SynapseXen: 6, wYnFuscate: 6 });
});


test('version banners remain tentative, conflicts are visible, and wrapper markers are not arbitrary strings', () => {
  assert.equal(analyze('-- IronBrew2\nreturn 1').candidates[0].confidence, 'low');
  assert.equal(analyze('-- IronBrew1\n-- IronBrew3\nreturn 1').status, 'conflict');
  assert.deepEqual(family('local x = "77fuscator 0.6.1"; return x'), []);
  assert.deepEqual(family('-- 77fuscator 0.6.1\nreturn 1'), []);
});


test('stripped wYn-like wrapper requires real indexed calls inside the returned function', () => {
  const calls = ['103,101,116,102,101,110,118', '115,101,116,109,101,116,97,116,97,98,108,101', '114,97,119,103,101,116'].map(x => `string.char(${x})`);
  const src = `return(function() local e={} local a=e[${calls[0]}] local b=e[${calls[1]}] local c=e[${calls[2]}] -- ${'x'.repeat(2100)}\nreturn a,b,c end)()`;
  assert.deepEqual(family(src), ['wYnFuscate']);
  assert.equal(analyze(src).candidates[0].confidence, 'low');
  assert.deepEqual(family(src.replace(`e[${calls[1]}]`, 'nil') + `\n-- ${calls[1]}`), []);
  assert.deepEqual(family(`local text=[=[${src}]=]; return text`), []);
});

test('optional pinned requested-family corpus through the bounded worker', { skip: !process.env.DETECT_COMPLETE_DIR, timeout: 240000 }, async () => {
  const crypto = require('node:crypto');
  const root = process.env.DETECT_COMPLETE_DIR;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.commit, '6fe426e556401fe204e704f3d424f0cdc90232dc');
  assert.equal(manifest.files.length, 58);
  const counts = {};
  let next = 0;
  async function run() {
    while (next < manifest.files.length) {
      const item = manifest.files[next++], label = item.path.split('/')[0];
      const bytes = fs.readFileSync(path.join(root, item.path));
      assert.equal(crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), item.sha);
      const source = bytes.toString('utf8'), stripped = source.replace(/^\s*(?:--[^\n]*\n\s*)+/, '');
      const expected = { '77fuscator': '77fuscator', wYnFuscate: 'wYnFuscate', Ironbrew1: 'IronBrew 1', IronBrew2: 'IronBrew-like', Ironbrew3: 'IronBrew 3' }[label];
      const plain = await detectStatic(source);
      assert.equal(plain.status, 'identified', item.path);
      assert.equal(plain.candidates[0].family, expected, item.path);
      let without = plain;
      if (source !== stripped) {
        try { without = await detectStatic(stripped); }
        catch (e) {
          // The subprocess timeout is deliberately retained for hostile inputs.
          assert.equal(label, 'Ironbrew3', item.path);
          assert.match(e.message, /timed out/, item.path);
          without = { status: 'timeout', candidates: [] };
        }
      }
      if (label === '77fuscator' || label === 'IronBrew2') assert.equal(without.candidates[0]?.family, expected, item.path);
      if (label === 'Ironbrew1' || label === 'Ironbrew3') assert.ok(['unknown', 'timeout'].includes(without.status), item.path);
      if (label === 'wYnFuscate') {
        assert.ok(without.status === 'unknown' || without.candidates[0]?.family === expected, item.path);
        if (without.status === 'identified') counts.wynStripped = (counts.wynStripped || 0) + 1;
      }
      counts[label] = (counts[label] || 0) + 1;
    }
  }
  await Promise.all([run(), run(), run()]);
  assert.deepEqual(counts, { '77fuscator': 30, wYnFuscate: 10, wynStripped: 6, Ironbrew1: 5, IronBrew2: 5, Ironbrew3: 8 });
});

test('bounded detector worker inherits configured module lookup for Clyde', t => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detect-node-path-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'root');
  const modules = path.join(dir, 'modules');
  fs.mkdirSync(path.join(root, 'Clyde'), { recursive: true });
  fs.mkdirSync(path.join(modules, 'worker-fixture'), { recursive: true });
  fs.writeFileSync(path.join(modules, 'worker-fixture', 'index.js'), 'module.exports = true;');
  fs.writeFileSync(path.join(root, 'Clyde', 'clyde_static_deob.js'),
    "exports.detectClydeStructure = () => require('worker-fixture');");
  const script = `require(${JSON.stringify(path.join(__dirname, '../src/detect'))}).detectStatic('return 1').then(r => console.log(JSON.stringify(r))).catch(() => process.exit(1))`;
  const result = spawnSync(process.execPath, ['-e', script], {
    env: { PATH: process.env.PATH || '', NODE_PATH: modules, TOOLS_ROOT: root }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'identified');
  assert.deepEqual(report.candidates[0].evidence, ['clydeShape']);
});

test('Luarmor-like loader detection is syntax-based, tentative, and does not follow or execute code', async () => {
  // Synthetic loader; no subscription identifiers or upstream payloads are included.
  const source = `local data = {123, "encrypted"}
local saved, version = "cache", "synthetic"
local init = game:HttpGet("https://cdn.luarmor.net/bootstrap.lua" .. (suffix or ""))
return loadstring(init)(version)`;
  const report = await detectStatic(source);
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, 'Luarmor-like loader');
  assert.equal(report.candidates[0].confidence, 'low');
  assert.equal(report.candidates[0].displayFamily, 'PlainLoader-no-payload');
  assert.equal(report.candidates[0].confidencePercent, 94);
  assert.deepEqual(report.candidates[0].evidence, ['luarmorLoader']);
  const examples = [
    '-- game:HttpGet("https://cdn.luarmor.net/bootstrap.lua") loadstring(x)\nreturn 1',
    'local x = [=[game:HttpGet("https://cdn.luarmor.net/bootstrap.lua") loadstring(x)]=]; return x',
    'local x = "https://cdn.luarmor.net/bootstrap.lua"; return loadstring(x)',
    'local x = game:HttpGet("https://cdn.luarmor.net.evil.test/bootstrap.lua"); return loadstring(x)',
    'local x = other:HttpGet("https://cdn.luarmor.net/bootstrap.lua"); return loadstring(x)',
    'local x = game:HttpGet("https://cdn.luarmor.net/bootstrap.lua"); return x',
    'local x = game:HttpGet("https://cdn.luarmor.net/bootstrap.lua"); return loadstring(',
  ];
  for (const sample of examples) assert.ok(!family(sample).includes('Luarmor-like loader'), sample);
  for (const lang of ['en', 'ar', 'rs']) assert.notEqual(t('detect_luarmorLoader', lang), 'detect_luarmorLoader');
});

test('Goofy V11 banner is a tentative hint, not code recovery',()=>{
  for(const version of ['V11','V11 BETA-1']) {
    const report=analyze(`-- This file is protected by goofyscator ${version} >> goofyscator.lua.cz <<\nreturn ({entry=function() end}):entry()`);
    assert.equal(report.status,'identified');assert.equal(report.candidates[0].family,'Goofy');assert.equal(report.candidates[0].confidence,'low');
  }
  assert.deepEqual(family('local s="goofyscator V11";return s'),[]);
});

test('Luraph 14.3 and 14.7 banner detection is tentative and version-specific', () => {
  for (const version of ['14.3', '14.7']) {
    const header = `-- This file was protected using Luraph Obfuscator v${version} [https://lura.ph/]\n`;
    const report = analyze(header + 'return 1');
    assert.equal(report.candidates[0].family, `Luraph v${version}`);
    assert.equal(report.candidates[0].confidence, 'low');
    assert.deepEqual(family(header.replace(`v${version}`, `v${version}0`) + 'return 1'), []);
    assert.deepEqual(family('local s=' + JSON.stringify(header)), []);
    assert.equal(analyze(header + '-- LuaObfuscator.com\nreturn 1').status, 'conflict');
  }
});


test('every wYnFuscate banner spelling is recognised', () => {
  // Four of five real banner shapes used to report `unknown` because only
  // "protected by wYnFuscate" was matched.
  const shapes = [
    '-- Protected by wYnFuscate: https://wynfuscate.com',
    '-- wYnFuscate v4',
    '-- wynfuscate v4 anti tamper',
    '-- https://wynfuscate.com',
    '-- WYNFUSCATE OBFUSCATOR',
  ];
  for (const banner of shapes) {
    const result = analyze(`${banner}\nlocal a = 1\nreturn a`);
    assert.strictEqual(result.status, 'identified', `failed for: ${banner}`);
    assert.ok(result.candidates.some(c => c.family === 'wYnFuscate'), `no wYnFuscate for: ${banner}`);
  }
});

test('plain source is reported separately from unsupported or minified Lua', () => {
  const plain = analyze('-- hand-written source\nlocal greeting = "hello"\nreturn greeting');
  assert.equal(plain.status, 'unknown');
  assert.equal(plain.sourceType, 'plain');

  const minified = `${Array.from({ length: 120 }, (_, index) => `local x${index}=1`).join(';')};return x119`;
  const unsupported = analyze(minified);
  assert.equal(unsupported.status, 'unknown');
  assert.equal(unsupported.sourceType, 'unknown');
  assert.equal(analyze('-- only a comment').sourceType, 'unknown');
});

test('an unrelated banner still reports unknown', () => {
  const result = analyze('-- some other tool\nlocal a = 1\nreturn a');
  assert.strictEqual(result.status, 'unknown');
  assert.equal(result.sourceType, 'plain');
});

test('Obscura is identified by its banner and by its VM shape', () => {
  const banner = analyze('-- Protected and obfuscated by Obscura | https://obscuravm.com\nreturn(function(...)end)');
  assert.strictEqual(banner.status, 'identified');
  assert.strictEqual(banner.candidates[0].family, 'Obscura');
  assert.strictEqual(banner.candidates[0].confidence, 'low');

  const handlers = Array.from({length: 9}, (_, i) => `lah[h${i}]=function(a,b,c,ip)end`).join(';');
  const shape = analyze(`local laf={13,37,79,39,75}\nlocal lck=16777213\nlocal lcl=14890753\n${handlers}\nreturn laf`);
  const found = shape.candidates.find(c => c.family === 'Obscura');
  assert.ok(found, JSON.stringify(shape));
  assert.strictEqual(found.confidence, 'medium');
  assert.ok(found.evidence.includes('obscuraVmShape'));
});

test('an incomplete Obscura-like shape is not claimed', () => {
  const partial = analyze('local laf={13,37,79}\nlocal lck=1\nlocal lcl=2\nlah[a]=function()end\nreturn laf');
  assert.ok(!partial.candidates.some(c => c.family === 'Obscura'), JSON.stringify(partial.candidates));
});

// The four anti-tamper suites captured for the environment work fingerprint the
// engine, so their identifiers are load-bearing rather than cosmetic. They are
// asserted here as synthetic sources: the suites themselves are third-party code
// and stay out of the repository (see test/fixtures/anti-tamper/README.md).
test('anti-tamper guard suites are named by their guard markers, not a banner', () => {
  const goofy = analyze([
    'local function fail() error("runtime error-1501", 0) end',
    'local handle = InstanceHandle.new(game)',
    'local m = game:GetService("MaterialService"):GetBaseMaterialOverride(Enum.Material.SmoothPlastic)',
    'local token = 13907906',
    'return handle, m, token',
  ].join('\n'));
  assert.strictEqual(goofy.status, 'identified');
  assert.strictEqual(goofy.candidates[0].family, 'Goofy');
  assert.strictEqual(goofy.candidates[0].confidence, 'medium');

  const volt = analyze([
    'local function verify_roblox_environment() end',
    'local function verify_native_behavior() end',
    'local marker = "__voltfuscator_pHjdKmFTwArhAp"',
    'local note = "File protected by Voltfuscator v8.1"',
    'return {verify_roblox_environment = verify_roblox_environment, verify_native_behavior = verify_native_behavior}, marker, note',
  ].join('\n'));
  assert.strictEqual(volt.status, 'identified');
  assert.deepStrictEqual(volt.candidates.map(c => c.family), ['Voltfuscator']);

  const centurion = analyze([
    'local function collect_environment(vm_register_integrity, vm_constant_pool_integrity)',
    '  local hash = 112365269 + 4196069975',
    '  return hash, vm_register_integrity, vm_constant_pool_integrity',
    'end',
    'return collect_environment',
  ].join('\n'));
  assert.strictEqual(centurion.candidates[0].family, 'Centurion');

  const snowveil = analyze([
    'local function native_api_fingerprint() return 1758982442 end',
    'local function mix_marker(digest, marker) return digest end',
    'return native_api_fingerprint, mix_marker, 3914134211',
  ].join('\n'));
  assert.strictEqual(snowveil.candidates[0].family, 'SnowVeil');
  assert.strictEqual(snowveil.candidates[0].confidence, 'medium');
});

test('a single guard marker is not enough to name a product', () => {
  assert.deepStrictEqual(family('local a = InstanceHandle.new(game)\nreturn a'), []);
  assert.deepStrictEqual(family('local a = game:GetService("TextService")\nreturn a'), []);
  assert.deepStrictEqual(family('local s = "runtime error-1301"\nreturn s'), []);
});

test('the SnowVeil generator banner names the family', () => {
  const result = analyze('-- This file was generated using SnowVeil v3.9 [ https://discord.gg/x ]\nreturn 1');
  assert.strictEqual(result.status, 'identified');
  assert.strictEqual(result.candidates[0].family, 'SnowVeil');
  assert.strictEqual(result.candidates[0].confidence, 'low');
  assert.deepStrictEqual(family('local s = "generated using SnowVeil"\nreturn s'), []);
});

test('every MoonVeil the detector can name leads to its own engine', () => {
  // The detector proves a version only for the 1.4.5 banner; older builds come
  // back as the plain family. Both must reach `.mnv`, because the vendored CLI
  // is the only engine for the format and it reads 1.3.1 through 1.4.5.
  const index = require('../src/index');
  assert.equal(index.engineForFamily('MoonVeil'), 'mnv');
  assert.equal(index.engineForFamily('MoonVeil v1.4.5'), 'mnv');
  // 2.x is its own command now: it reads the instruction stream and writes Lua
  // back out, which is not what the 1.x dumper does.
  assert.equal(index.engineForFamily('MoonVeil 2.x'), 'mnv2');
  assert.equal(index.engineForFamily(undefined), null);
});
