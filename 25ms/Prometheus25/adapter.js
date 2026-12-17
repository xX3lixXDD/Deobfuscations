'use strict';

// 25ms-specific Prometheus driver. It runs only static parsing/rewriting:
// 1) restore this fork's emitted operator macros when present;
// 2) invoke the already vendored Prometheus VM-lifter;
// 3) preserve the exact engine-emitted Lua and report validation separately.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalize } = require('../normalize-macros');
const { deobfuscate } = require('../../WeAreDevs-Deobfuscator/src');
function loadLuaParse() {
  const searchRoots = [
    process.env.ZIGZAG_DISCORD_BOT_SRC,
    process.env.ZIGZAG_DISCORD_BOT_NODE_MODULES,
    path.resolve(__dirname, '../../DiscordBot'),
    path.resolve(__dirname, '../../../..'),
  ].filter(Boolean);
  for (const root of searchRoots) {
    try { return require(require.resolve('luaparse', { paths: [root] })); } catch { /* try the next installed layout */ }
  }
  throw new Error('luaparse dependency is unavailable');
}
const luaparse = loadLuaParse();

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const BANNER = /^\s*--\[\[[^\]]{0,256}discord\.gg\/25ms[^\]]{0,256}(?:--)?\]\]/i;

function validateLua(code) {
  const failures = [];
  for (const luaVersion of ['5.1', '5.3']) {
    try {
      luaparse.parse(code, { luaVersion, scope: true });
      return { valid: true, version: luaVersion, failures };
    } catch (error) {
      // Expose only parser class, never source snippets or user-controlled text.
      failures.push({ version: luaVersion, line: Number.isSafeInteger(error.line) ? error.line : null });
    }
  }
  return { valid: false, version: null, failures };
}

async function deobfuscateFile(inputPath, outputPath, reportPath) {
  inputPath = path.resolve(inputPath);
  outputPath = path.resolve(outputPath);
  if (inputPath === outputPath) throw Object.assign(new Error('input-output-path-conflict'), { code: 'PATH_CONFLICT' });
  const stat = await fs.lstat(inputPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error('input-not-regular'), { code: 'INPUT_INVALID' });
  if (stat.size <= 0 || stat.size > MAX_INPUT_BYTES) throw Object.assign(new Error('input-size-limit'), { code: 'INPUT_LIMIT' });

  const inputBuffer = await fs.readFile(inputPath);
  const source = new TextDecoder('utf-8', { fatal: true }).decode(inputBuffer);
  if (!BANNER.test(source)) throw Object.assign(new Error('25ms-banner-required'), { code: 'NOT_25MS' });

  let normalizedSource = source;
  let macroCalls = 0;
  let macroPass = 'not-needed';
  try {
    const normalized = normalize(source);
    normalizedSource = normalized.output;
    macroCalls = normalized.count;
    macroPass = 'applied';
  } catch {
    // Many 25ms builds have no operator macros. Fall back only for the fixed
    // "no supported calls" condition; unsafe/unknown macro forms are refused.
    macroPass = /\b_25ms(?:LE|GR|LEEQ|GREQ|UNEQ|EQ|NOT|LEN|OR|AND|WHILE|REPEAT|IF|ELSEIF|INDEX)\s*\(/.test(source)
      ? 'skipped-unsupported-form'
      : 'absent';
  }

  const engine = deobfuscate(normalizedSource, { detect: false, name: path.basename(inputPath) });
  if (!engine || typeof engine.code !== 'string' || !engine.code.trim()) {
    throw Object.assign(new Error('prometheus-engine-empty'), { code: 'ENGINE_EMPTY' });
  }
  const validation = validateLua(engine.code);
  const stats = engine.stats || {};
  const warnings = Array.isArray(engine.warnings) ? engine.warnings.length : 0;
  const report = {
    tool: 'Prometheus25 static adapter',
    input: path.basename(inputPath),
    inputSha256: crypto.createHash('sha256').update(inputBuffer).digest('hex'),
    engine: 'WeAreDevs-Deobfuscator static Prometheus pipeline',
    macroPass,
    macroCalls,
    outputSha256: crypto.createHash('sha256').update(Buffer.from(engine.code, 'latin1')).digest('hex'),
    vmFunctionsLifted: Number(stats['devirtualize.functions'] || 0),
    vmBlocksLifted: Number(stats['devirtualize.blocks'] || 0),
    missingEntries: Number(stats['lift.missing-entry'] || 0),
    warnings,
    syntax: validation,
    recoveryClaim: 'not-established',
    outputPolicy: 'exact engine output; no post-format, renaming, label repair, or source rewriting after the Prometheus pipeline',
  };

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, engine.code, { encoding: 'latin1', mode: 0o600, flag: 'wx' });
  if (reportPath) {
    const absoluteReport = path.resolve(reportPath);
    if (absoluteReport === inputPath || absoluteReport === outputPath) {
      await fs.rm(outputPath, { force: true });
      throw Object.assign(new Error('report-path-conflict'), { code: 'PATH_CONFLICT' });
    }
    await fs.mkdir(path.dirname(absoluteReport), { recursive: true });
    await fs.writeFile(absoluteReport, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  }
  return { outputPath, reportPath: reportPath ? path.resolve(reportPath) : null, report };
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length < 2 || argv.length > 3) {
    throw Object.assign(new Error('usage: node adapter.js <25ms-input> <raw-engine-output.lua> [report.json]'), { code: 'USAGE' });
  }
  const result = await deobfuscateFile(argv[0], argv[1], argv[2]);
  process.stdout.write(`PROMETHEUS25_V1:lifted=${result.report.vmFunctionsLifted},missing=${result.report.missingEntries},syntax=${result.report.syntax.valid ? 'valid' : 'invalid'},recovery=not-established\n`);
}

if (require.main === module) {
  main().catch((error) => {
    const allowed = new Set(['PATH_CONFLICT', 'INPUT_INVALID', 'INPUT_LIMIT', 'NOT_25MS', 'MACRO_UNSUPPORTED', 'ENGINE_EMPTY', 'USAGE']);
    process.stderr.write(`PROMETHEUS25_V1:ERROR=${allowed.has(error?.code) ? error.code : 'FAILED'}\n`);
    process.exitCode = 1;
  });
}

module.exports = { deobfuscateFile, validateLua, MAX_INPUT_BYTES };
