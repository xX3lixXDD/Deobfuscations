'use strict';

// Optional, stand-alone semantic renaming for a *copy* of Lua output.
// This tool is never invoked by adapter.js and never overwrites either input
// or an existing destination. It uses the repository's scope-aware renamer.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const botSrc = process.env.ZIGZAG_DISCORD_BOT_SRC || path.resolve(__dirname, '../../DiscordBot/src');
const { renameRegistersSemantically } = require(path.join(botSrc, 'semantic-renamer.js'));

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_RENAME_MAP_ENTRIES = 5000;

async function renameFile(inputPath, outputPath, reportPath) {
  inputPath = path.resolve(inputPath);
  outputPath = path.resolve(outputPath);
  reportPath = reportPath ? path.resolve(reportPath) : null;
  if (inputPath === outputPath || (reportPath && (reportPath === inputPath || reportPath === outputPath))) {
    throw Object.assign(new Error('input-output-path-conflict'), { code: 'PATH_CONFLICT' });
  }

  const stat = await fs.lstat(inputPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error('input-not-regular'), { code: 'INPUT_INVALID' });
  if (stat.size <= 0 || stat.size > MAX_INPUT_BYTES) throw Object.assign(new Error('input-size-limit'), { code: 'INPUT_LIMIT' });
  const inputBuffer = await fs.readFile(inputPath);
  const source = new TextDecoder('utf-8', { fatal: true }).decode(inputBuffer);

  // `f77` enables the existing semantic renamer's register/parameter naming
  // rules and flow-sensitive hints. It edits identifier tokens bound to the
  // same lexical symbol only; it does not change keys, strings, comments,
  // globals, expressions, or control flow. The map is a static call-site
  // manifest, not a runtime hook or execution trace.
  let renameMap = [];
  let renameMapCount = 0;
  const renamed = renameRegistersSemantically(source, {
    f77: true,
    prometheus25: true,
    onRename(entries) {
      renameMapCount = entries.length;
      renameMap = entries.slice(0, MAX_RENAME_MAP_ENTRIES);
    },
  });
  const outputBuffer = Buffer.from(renamed, 'utf8');
  const report = {
    tool: 'Prometheus25 optional semantic renamer',
    input: path.basename(inputPath),
    inputSha256: crypto.createHash('sha256').update(inputBuffer).digest('hex'),
    outputSha256: crypto.createHash('sha256').update(outputBuffer).digest('hex'),
    changed: renamed !== source,
    mode: 'separate-copy; source and Prometheus raw outputs are never overwritten',
    strategy: 'scope-aware lexical binding analysis with conservative semantic hints',
    execution: 'none; input was parsed statically only',
    staticHookMap: renameMap,
    staticCallHooks: renameMap.filter(entry => entry.localCallSites > 0),
    temporaryPlaceholders: renameMap.filter(entry => entry.nameSource === 'temporary-placeholder'),
    renameMapCount,
    renameMapTruncated: renameMapCount > renameMap.length,
    limitation: 'call hooks are resolved local call-site counts only, not runtime traces; suggested names describe observed roles and are not recovered original identifiers or behavior',
  };

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  if (reportPath) await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(outputPath, outputBuffer, { mode: 0o600, flag: 'wx' });
  try {
    if (reportPath) await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    await fs.rm(outputPath, { force: true });
    throw error;
  }
  return { outputPath, reportPath, report };
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length < 2 || argv.length > 3) {
    throw Object.assign(new Error('usage: node renamer.js <input.lua> <renamed-copy.lua> [report.json]'), { code: 'USAGE' });
  }
  const result = await renameFile(argv[0], argv[1], argv[2]);
  process.stdout.write(`PROMETHEUS25_RENAMER_V1:changed=${result.report.changed ? 'yes' : 'no'};raw-output-untouched=yes\n`);
}

if (require.main === module) {
  main().catch((error) => {
    const allowed = new Set(['PATH_CONFLICT', 'INPUT_INVALID', 'INPUT_LIMIT', 'USAGE']);
    process.stderr.write(`PROMETHEUS25_RENAMER_V1:ERROR=${allowed.has(error?.code) ? error.code : 'FAILED'}\n`);
    process.exitCode = 1;
  });
}

module.exports = { renameFile, MAX_INPUT_BYTES };
