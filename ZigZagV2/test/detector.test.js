'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const config = require('../src/config');
const { detectForZigZag, has25msShape, resolveHerculesPrometheusConflict } = require('../src/detector');
const { supportedEngineIds } = require('../src/detection');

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

test('ZigZag resolves Hercules VM output that overlaps only the generic Prometheus shape', async () => {
  const input = '-- synthetic Hercules VM wrapper\nlocal marker = "Protected By Hercules"\nreturn marker\n';
  let checked;
  const report = await detectForZigZag(input, {
    detectStatic: async source => {
      checked = source;
      return {
        status: 'conflict', sourceType: 'unknown', candidates: [
          { family: 'Hercules', confidence: 'low', evidence: ['banner', 'herculesShape', 'wrapperMarker'] },
          { family: 'Prometheus', confidence: 'medium', evidence: ['prometheusShape'] },
        ],
      };
    },
  });
  assert.equal(checked, input);
  assert.equal(report.status, 'identified');
  assert.deepEqual(report.candidates.map(candidate => candidate.family), ['Hercules']);
  assert.deepEqual(supportedEngineIds(report), ['hercules']);
});

test('Hercules priority requires both specific markers and does not hide other family conflicts', () => {
  const bannerOnly = { status: 'conflict', candidates: [
    { family: 'Hercules', evidence: ['banner'] },
    { family: 'Prometheus', evidence: ['prometheusShape'] },
  ] };
  assert.equal(resolveHerculesPrometheusConflict(bannerOnly), bannerOnly);

  const otherFamily = { status: 'conflict', candidates: [
    { family: 'Hercules', evidence: ['herculesShape', 'wrapperMarker'] },
    { family: 'Prometheus', evidence: ['prometheusShape'] },
    { family: 'MoonVeil', evidence: ['banner'] },
  ] };
  const resolved = resolveHerculesPrometheusConflict(otherFamily);
  assert.equal(resolved.status, 'conflict');
  assert.deepEqual(resolved.candidates.map(candidate => candidate.family), ['Hercules', 'MoonVeil']);

  const detailedPrometheus = { status: 'conflict', candidates: [
    { family: 'Hercules', evidence: ['herculesShape', 'wrapperMarker'] },
    { family: 'Prometheus', evidence: ['prometheusShape', 'prometheusBanner'] },
  ] };
  assert.equal(resolveHerculesPrometheusConflict(detailedPrometheus), detailedPrometheus);
});
