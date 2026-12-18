'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const config = require('../src/config');
const { detectForZigZag, has25msShape, resolveHerculesPrometheusConflict } = require('../src/detector');
const { supportedEngineIds, recommendedDumperId } = require('../src/detection');

test('dump recommendations select only known supported dumpers and default unknown input to Logger', () => {
  assert.equal(recommendedDumperId('-- This file was protected using Luraph Obfuscator v14.8\nreturn 1', null), 'luraph-constants');
  assert.equal(recommendedDumperId('-- This file was protected using Luraph Obfuscator v15.0\nreturn 1', null), 'arena-env-logger');
  assert.equal(recommendedDumperId('return 1', { status: 'identified', candidates: [{ family: 'wYnFuscate', confidence: 'high' }] }), 'wynfuscate-constants');
  assert.equal(recommendedDumperId('return 1', null), 'arena-env-logger');
});

function ironbrewLikeSample() {
  return [
    'local a=string.byte;local b=string.char;local c=string.sub;local d=table.concat;local e=table.insert;local f=math.ldexp;',
    `--${'x'.repeat(4100)}`,
    'return 1',
  ].join('\n');
}

function chaoticGoodSample() {
  return [
    '-- LuaObfuscator.com',
    'local v0=string.char',
    'local v1=string.byte',
    'local v2=string.sub',
    'local v3=bit32 or bit',
    'local v4=v3.bxor',
    'local v5=table.concat',
    'local v6=table.insert',
    'function v7(a,b) return string.char(bit32.bxor(a,b)%256) end',
    "print('ok')",
  ].join('\n');
}

test('ZigZag keeps the existing low-confidence IronBrew-like match selectable without touching Arena detection', { timeout: 30000 }, async () => {
  const { detectStatic } = require(path.join(config.discordBotSrc, 'detect'));
  const report = await detectForZigZag(ironbrewLikeSample(), { config, detectStatic });
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, 'IronBrew-like');
  assert.equal(report.candidates[0].confidence, 'low');
  assert.deepEqual(supportedEngineIds(report), ['ironbrew2']);
});

test('ZigZag identifies the 25ms banner and routes the canonical Prometheus25 adapter', async () => {
  const source = [
    '--[[', 'discord.gg/25ms', '--]]',
    'local _25msEQ=function(a,b) return a==b end',
    'if _25msEQ(1,1) then return true end',
  ].join('\n');
  assert.equal(has25msShape(source), true);
  assert.equal(has25msShape('--[[ obfuscated @ discord.gg/25ms ]]\nreturn 7'), true,
    'the Prometheus25 adapter also accepts banner-only files without operator macros');
  const report = await detectForZigZag(source, { config });
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, '25ms');
  assert.equal(report.candidates[0].confidence, 'medium');
  assert.deepEqual(supportedEngineIds(report), ['25ms']);
});

test('ZigZag resolves the real generic LuaObfuscator report to ChaoticGood only after its static verifier passes', { timeout: 30000 }, async () => {
  const report = await detectForZigZag(chaoticGoodSample(), { config });
  assert.equal(report.status, 'identified');
  assert.equal(report.candidates[0].family, 'ChaoticGood');
  assert.deepEqual(supportedEngineIds(report), ['chaoticgood']);
});

test('ZigZag does not enable a route when specific family checks leave conflicting candidates', async () => {
  const source = [
    '--[[', 'discord.gg/25ms', '--]]',
    'local _25msEQ=function(a,b) return a==b end',
    'if _25msEQ(1,1) then return true end',
  ].join('\n');
  const report = await detectForZigZag(source, {
    config,
    detectStatic: async () => ({
      status: 'conflict',
      candidates: [
        { family: 'MoonSec V3', confidence: 'low' },
        { family: 'Prometheus', confidence: 'low' },
      ],
    }),
  });
  assert.equal(report.status, 'conflict');
  assert.deepEqual(supportedEngineIds(report), []);
});

test('Hercules detections route to the primary ZigZag engine', async () => {
  const report = await detectForZigZag('-- Hercules sample\nreturn true\n', {
    detectStatic: async () => ({
      status: 'identified', sourceType: 'unknown', candidates: [
        { family: 'Hercules', confidence: 'high', evidence: ['banner', 'herculesShape'] },
      ],
    }),
  });
  assert.equal(report.status, 'identified');
  assert.deepEqual(supportedEngineIds(report), ['hercules']);
});

test('Hercules VM shape resolves only a generic Prometheus conflict and preserves other families', () => {
  const genericConflict = { status: 'conflict', candidates: [
    { family: 'Hercules', evidence: ['herculesShape', 'wrapperMarker'] },
    { family: 'Prometheus', evidence: ['prometheusShape'] },
  ] };
  const resolved = resolveHerculesPrometheusConflict(genericConflict);
  assert.equal(resolved.status, 'identified');
  assert.deepEqual(resolved.candidates.map(candidate => candidate.family), ['Hercules']);
  assert.deepEqual(supportedEngineIds(resolved), ['hercules']);

  const otherFamily = { status: 'conflict', candidates: [
    ...genericConflict.candidates,
    { family: 'MoonVeil', evidence: ['banner'] },
  ] };
  const stillConflict = resolveHerculesPrometheusConflict(otherFamily);
  assert.equal(stillConflict.status, 'conflict');
  assert.deepEqual(stillConflict.candidates.map(candidate => candidate.family), ['Hercules', 'MoonVeil']);
});
