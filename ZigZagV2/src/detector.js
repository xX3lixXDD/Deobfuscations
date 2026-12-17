'use strict';

const path = require('node:path');
const defaultConfig = require('./config');

const MAX_CHAOTIC_GOOD_BYTES = 1024 * 1024;
const MAX_25MS_BYTES = 2 * 1024 * 1024;
const HEADER_25MS = /^\s*--\[\[[^\]]{0,256}discord\.gg\/25ms[^\]]{0,256}(?:--)?\]\]/i;

function familyOf(candidate) {
  if (typeof candidate === 'string') return candidate.replace(/^\s*\d+(?:\.\d+)?\s*%\s*/, '').trim().toLowerCase();
  return String(candidate?.family ?? candidate?.displayFamily ?? candidate?.name ?? '').trim().toLowerCase();
}

function statusFor(candidates) {
  return candidates.length === 0 ? 'unknown' : candidates.length === 1 ? 'identified' : 'conflict';
}

function withCandidate(report, candidate, { replaceFamilies = [] } = {}) {
  const existing = Array.isArray(report?.candidates) ? report.candidates : [];
  const replace = new Set(replaceFamilies.map(name => name.toLowerCase()));
  const kept = existing.filter(item => !replace.has(familyOf(item)));
  const candidates = [...kept, candidate];
  return {
    ...(report && typeof report === 'object' ? report : {}),
    status: statusFor(candidates),
    candidates,
    sourceType: 'unknown',
  };
}

function has25msShape(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_25MS_BYTES) return false;
  return HEADER_25MS.test(source);
}

// The shared detector's Prometheus AST signature is intentionally broad and
// can overlap real Hercules VM output (notably generated short locals and
// semicolon-heavy code). In ZigZag, prefer Hercules only when the detector has
// both the Hercules VM shape and an assigned wrapper marker; preserve conflicts
// with any other family and preserve bare/forgeable Hercules banner conflicts.
function resolveHerculesPrometheusConflict(report) {
  const candidates = Array.isArray(report?.candidates) ? report.candidates : [];
  if (report?.status !== 'conflict') return report;
  const hercules = candidates.find(candidate => familyOf(candidate) === 'hercules');
  const prometheus = candidates.find(candidate => familyOf(candidate) === 'prometheus');
  if (!hercules || !prometheus) return report;
  const herculesEvidence = new Set(Array.isArray(hercules?.evidence) ? hercules.evidence : []);
  const prometheusEvidence = Array.isArray(prometheus?.evidence) ? prometheus.evidence : [];
  const hasSpecificHerculesShape = herculesEvidence.has('herculesShape') && herculesEvidence.has('wrapperMarker');
  const isOnlyGenericPrometheusShape = prometheusEvidence.length > 0
    && prometheusEvidence.every(evidence => evidence === 'prometheusShape');
  if (!hasSpecificHerculesShape || !isOnlyGenericPrometheusShape) return report;
  const resolved = candidates.filter(candidate => candidate !== prometheus);
  return {
    ...report,
    status: resolved.length === 1 ? 'identified' : 'conflict',
    candidates: resolved,
  };
}

async function detectChaoticGood(source, runtimeConfig, options = {}) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_CHAOTIC_GOOD_BYTES) return false;
  if (!source.includes('bit32') && !source.includes('LuaObfuscator.com') && !source.includes('LOL!')) return false;

  const detectorPath = path.join(runtimeConfig.toolsRoot, 'LuaObfuscator-Deobfuscator', 'Utils', 'io.js');
  const script = [
    `const { det } = require(${JSON.stringify(detectorPath)});`,
    'let source = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", chunk => { source += chunk; });',
    'process.stdin.on("end", () => {',
    '  let family = null;',
    '  try { family = det(source)?.family || null; } catch {}',
    '  process.stdout.write(family === "luaobfuscator-chaotic-good" ? "CHAOTIC_GOOD_V1:YES\\n" : "CHAOTIC_GOOD_V1:NO\\n");',
    '});',
  ].join('\n');

  try {
    const { runProcess } = require(path.join(runtimeConfig.discordBotSrc, 'process-runner'));
    const result = await runProcess(process.execPath, ['--max-old-space-size=128', '-e', script], {
      cwd: runtimeConfig.toolsRoot,
      input: source,
      timeoutMs: options.chaoticGoodTimeoutMs || 10000,
      maxOutputBytes: 1024,
      env: {
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        NODE_PATH: process.env.NODE_PATH || '',
        TOOLS_ROOT: runtimeConfig.toolsRoot,
        LANG: 'C.UTF-8',
      },
    });
    return String(result.stdout || '').trim() === 'CHAOTIC_GOOD_V1:YES';
  } catch {
    return false;
  }
}

async function detectForZigZag(source, options = {}) {
  const runtimeConfig = options.config || defaultConfig;
  let report;
  if (typeof options.detectStatic === 'function') {
    report = await options.detectStatic(source);
  } else {
    const detectorPath = path.join(runtimeConfig.discordBotSrc, 'detect');
    const { detectStatic } = require(detectorPath);
    report = await detectStatic(source, { timeoutMs: options.timeoutMs || 12000 });
  }

  let candidates = Array.isArray(report?.candidates) ? report.candidates : [];
  if (has25msShape(source) && !candidates.some(candidate => familyOf(candidate) === '25ms')) {
    report = withCandidate(report, {
      family: '25ms',
      confidence: 'medium',
      evidence: ['25msBanner'],
    });
    candidates = report.candidates;
  }

  if (await detectChaoticGood(source, runtimeConfig, options)) {
    const onlyGenericLuaObfuscator = candidates.length > 0
      && candidates.every(candidate => familyOf(candidate) === 'luaobfuscator');
    if (candidates.length === 0 || onlyGenericLuaObfuscator) {
      return withCandidate(report, {
        family: 'ChaoticGood',
        confidence: 'medium',
        evidence: ['zigzagChaoticGoodStaticFamilyCheck'],
      }, { replaceFamilies: onlyGenericLuaObfuscator ? ['LuaObfuscator'] : [] });
    }
    if (!candidates.some(candidate => familyOf(candidate) === 'chaoticgood')) {
      return withCandidate(report, {
        family: 'ChaoticGood',
        confidence: 'medium',
        evidence: ['zigzagChaoticGoodStaticFamilyCheck'],
      });
    }
  }

  return resolveHerculesPrometheusConflict(report);
}

module.exports = { detectForZigZag, has25msShape, detectChaoticGood, resolveHerculesPrometheusConflict };
