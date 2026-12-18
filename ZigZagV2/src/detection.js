'use strict';

const { ENGINE_BY_ID, DUMPER_BY_ID } = require('./catalog');

// Only exact families with an engine in this ZigZag build are interactive.
// MoonVeil 2.x routes to the existing reader; SAFE_MODE separately controls
// whether its execution-backed runtime can be used.
const FAMILY_TO_ENGINE = new Map([
  ['prometheus', 'prometheus'],
  ['prometheus / wearedevs', 'prometheus'],
  ['moonsec v3', 'moonsec'],
  ['ironbrew', 'ironbrew2'],
  ['ironbrew 2', 'ironbrew2'],
  ['ironbrew-like', 'ironbrew2'],
  ['moonveil', 'moonveil'],
  ['moonveil v1.4.5', 'moonveil'],
  ['moonveil 2.x', 'moonveil'],
  ['chaoticgood', 'chaoticgood'],
  ['chaoticgood luaobfuscator', 'chaoticgood'],
  ['hercules', 'hercules'],
  ['hercules vm', 'hercules'],
  ['hercules bytecodeencoder', 'hercules'],
  ['hercules vm/bytecodeencoder', 'hercules'],
  ['25ms', '25ms'],
]);

const CONFIDENCE_SCORES = Object.freeze({
  low: 33.33,
  medium: 66.67,
  high: 99.99,
});

function reportCandidates(report) {
  if (Array.isArray(report?.possibleMatches) && report.possibleMatches.length) return report.possibleMatches;
  return Array.isArray(report?.candidates) ? report.candidates : [];
}

function candidateFamily(candidate) {
  if (typeof candidate === 'string') {
    return candidate.replace(/^\s*\d+(?:\.\d+)?\s*%\s*/, '').trim() || 'Unknown / unsupported';
  }
  return String(candidate?.displayFamily ?? candidate?.family ?? candidate?.name ?? candidate?.obfuscator ?? 'Unknown / unsupported').trim()
    || 'Unknown / unsupported';
}

function numericPercent(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, value >= 0 && value <= 1 ? value * 100 : value));
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const percent = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(text);
  if (percent) return Math.max(0, Math.min(100, Number(percent[1])));
  if (/^-?\d+(?:\.\d+)?$/.test(text)) {
    const number = Number(text);
    return Math.max(0, Math.min(100, number >= 0 && number <= 1 ? number * 100 : number));
  }
  return null;
}

function candidateConfidencePercent(candidate, report) {
  if (typeof candidate === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*%\s+/.exec(candidate);
    if (match) return Math.max(0, Math.min(100, Number(match[1])));
  }
  const direct = candidate?.confidencePercent ?? candidate?.percentage ?? candidate?.percent;
  const directPercent = numericPercent(direct);
  if (directPercent !== null) return directPercent;
  const confidence = candidate?.confidence ?? report?.confidencePercent ?? report?.confidence;
  const numeric = numericPercent(confidence);
  if (numeric !== null) return numeric;
  return CONFIDENCE_SCORES[String(confidence || '').toLowerCase()] ?? 0;
}

function formatConfidence(candidate, report) {
  return `${candidateConfidencePercent(candidate, report).toFixed(2)}%`;
}

function candidateVersion(candidate) {
  const explicit = candidate?.version ?? candidate?.obfuscatorVersion;
  if ((typeof explicit === 'string' && explicit.trim() || typeof explicit === 'number' && Number.isFinite(explicit))
    && !/^unknown$/i.test(String(explicit).trim())) {
    return String(explicit).trim().slice(0, 40);
  }
  const match = /\b(v\d+(?:\.\d+)*(?:\.x|x)?|\d+(?:\.\d+)*(?:\.x|x)?)\b/i.exec(candidateFamily(candidate));
  return match ? match[1] : 'Unknown';
}

function supportedEngineId(candidate) {
  const family = candidateFamily(candidate).toLowerCase().replace(/\s+/g, ' ').trim();
  const version = candidateVersion(candidate);
  // IronBrew-like is the detector's structural label for an unversioned
  // IronBrew family. Offer the available static IB2 reader for that ambiguous
  // signature, but never route any explicit non-v2 major to the v2 reader.
  if (family.startsWith('ironbrew')) {
    const familyMajor = /(?:^|\s)([123])(?:\s|$)/.exec(family)?.[1];
    const claimedMajor = /^v?(\d+)/i.exec(version)?.[1];
    if ((familyMajor && familyMajor !== '2') || (claimedMajor && claimedMajor !== '2')) return null;
  }
  // Do not guess an unversioned generic MoonVeil match into a supported route.
  // The known 1.3.1–1.4.5 v1 range requires a concrete version; the separate
  // 2.x family is handled by its existing MoonVeil reader below.
  if (family === 'moonveil') {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/i.exec(version);
    if (!match) return null;
    const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
    const supportedV1 = major === 1
      && (minor > 3 || (minor === 3 && patch >= 1))
      && (minor < 4 || (minor === 4 && patch <= 5));
    if (!supportedV1) return null;
  }
  if (family === 'moonveil 2.x' && !/^(?:v?2\.x|v?2(?:\.\d+)+(?:-beta)?)$/i.test(version)) return null;
  const engineId = FAMILY_TO_ENGINE.get(family);
  return engineId && ENGINE_BY_ID.has(engineId) ? engineId : null;
}

function supportedEngineIds(report) {
  const candidates = Array.isArray(report?.candidates) ? report.candidates : [];
  if (report?.status !== 'identified' || candidates.length !== 1) return [];
  const engineId = supportedEngineId(candidates[0]);
  return engineId ? [engineId] : [];
}

function recommendedDumperId(source, report) {
  const text = Buffer.isBuffer(source) ? source.toString('utf8') : String(source || '');
  const luraphVersion = /^\s*--\s*This file was protected using Luraph Obfuscator v(14\.(?:7|8))(?:\.\d+)?/im.exec(text.slice(0, 8192));
  if (luraphVersion && DUMPER_BY_ID.has('luraph-constants')) return 'luraph-constants';
  const candidates = [
    ...(Array.isArray(report?.candidates) ? report.candidates : []),
    ...(Array.isArray(report?.possibleMatches) ? report.possibleMatches : []),
  ];
  const unambiguousCandidate = report?.status === 'identified' && candidates.length === 1;
  if ((unambiguousCandidate && /wynfuscate/i.test(candidateFamily(candidates[0])))
    || /--\s*(?:wYnFuscate|protected using wYnFuscate)\b/i.test(text.slice(0, 8192))) {
    return 'wynfuscate-constants';
  }
  return 'arena-env-logger';
}

function detectionResult(report) {
  const candidates = Array.isArray(report?.candidates) ? report.candidates : [];
  if (report?.status === 'identified' && candidates.length === 1 && candidateFamily(candidates[0]) !== 'Unknown / unsupported') {
    const candidate = candidates[0];
    return {
      kind: 'identified',
      candidate,
      family: candidateFamily(candidate),
      version: candidateVersion(candidate),
      confidence: formatConfidence(candidate, report),
      engineId: supportedEngineId(candidate),
      supported: Boolean(supportedEngineId(candidate)),
      loaderOnly: /loader/i.test(candidateFamily(candidate)),
    };
  }
  const possible = reportCandidates(report);
  const sourceType = String(report?.sourceType || '').toLowerCase();
  if (possible.length === 0 && candidates.length === 0 && ['plain', 'plain-lua', 'open-source'].includes(sourceType)) {
    return { kind: 'plain', supported: false, candidates: [] };
  }
  return {
    kind: 'unknown',
    supported: false,
    candidates: possible,
    reason: report?.status === 'unavailable' ? 'unavailable' : report?.status || 'unknown',
  };
}

function possibleMatchLines(report, limit = 8) {
  const candidates = reportCandidates(report).slice(0, limit);
  const lines = candidates.map(candidate => `${formatConfidence(candidate, report)} ${candidateFamily(candidate)}`);
  if (reportCandidates(report).length > limit) lines.push(`${reportCandidates(report).length - limit} additional possible match(es) omitted.`);
  if (!lines.length) lines.push('0.00% Unknown / unsupported');
  return lines;
}

module.exports = {
  CONFIDENCE_SCORES,
  candidateConfidencePercent,
  candidateFamily,
  candidateVersion,
  detectionResult,
  formatConfidence,
  possibleMatchLines,
  recommendedDumperId,
  reportCandidates,
  supportedEngineId,
  supportedEngineIds,
};
