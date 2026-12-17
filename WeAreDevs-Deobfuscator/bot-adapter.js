'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { deobfuscate } = require('./src/index');

const TOP_LEVEL_PROGRESS = Object.freeze({
  parsing: 'prometheus-parsing',
  'compile-decompile': 'prometheus-compile-decompile',
});
const STEP_PROGRESS = Object.freeze({
  '01-wrap': 'prometheus-wrappers',
  '02-fold': 'prometheus-constants',
  '03-str': 'prometheus-strings',
  '04-lift': 'prometheus-vmify',
  '05-if': 'prometheus-restructure',
  '06-proxy': 'prometheus-restructure',
  '07-opt': 'prometheus-restructure',
  '08-vars': 'prometheus-restructure',
  '09-fmt': 'prometheus-restructure',
  '10-name': 'prometheus-restructure',
  '11-scope': 'prometheus-restructure',
});

function emitProgress(stage) {
  if (/^prometheus-[a-z-]+$/.test(stage)) process.stdout.write(`ZZ_PROGRESS_V1:${stage}\n`);
}

async function main() {
  const argv = process.argv.slice(2);
  // --no-detect skips the Prometheus detector. Callers pass it only when the
  // file's own banner already proved the family; it is never a way to make an
  // unknown file "succeed".
  const noDetect = argv.includes('--no-detect');
  const [inputPath, outputPath] = argv.filter(argument => argument !== '--no-detect');
  if (!inputPath || !outputPath) throw new Error('usage: bot-adapter.js <input> <output> [--no-detect]');
  const source = await fs.promises.readFile(inputPath, 'latin1');
  const progressOptions = process.env.WEAREDEVS_PROGRESS === '1' ? {
    onStage: stage => emitProgress(TOP_LEVEL_PROGRESS[stage] || ''),
    onProgress: (event, details) => {
      if (event !== 'start') return;
      const stage = STEP_PROGRESS[details?.step];
      if (stage) emitProgress(stage);
    },
  } : {};
  const result = deobfuscate(source, {
    name: path.basename(inputPath),
    ...(noDetect ? { detect: false } : {}),
    ...progressOptions,
  });
  if (!result || typeof result.code !== 'string' || !result.code.trim()) throw new Error('empty WeAreDevs output');
  // Never overwrite the submitted source or a previous result on failure.
  await fs.promises.writeFile(outputPath, result.code, { encoding: 'latin1', mode: 0o600, flag: 'wx' });
  // Only fixed review codes cross into Discord; warnings can contain user code.
  const warnings = result.warnings;
  const codes = !Array.isArray(warnings) ? ['unavailable'] : warnings.length
    ? [...new Set(warnings.map(w => String(w?.message || '').startsWith('step failed:') ? 'step-failed' : 'warning'))]
    : ['ok'];
  process.stdout.write(`WRD_REVIEW_V1:${codes.join(',')}\n`);
  // Fixed numeric review for callers that must distinguish a lifted VM from
  // merely parseable (and possibly still virtualized) output. Never print
  // source text or arbitrary warnings on this protocol.
  const lifted = Number(result.stats?.['devirtualize.functions'] || 0);
  const missing = Number(result.stats?.['lift.missing-entry'] || 0);
  process.stdout.write(`ZZ_VM_REVIEW_V1:lifted=${Number.isSafeInteger(lifted) ? lifted : 0},missing=${Number.isSafeInteger(missing) ? missing : 0}\n`);
}

main().catch(() => {
  // Parser errors may include untrusted source and paths; report only a fixed message.
  process.stderr.write('WeAreDevs deobfuscation failed.\n');
  process.exitCode = 1;
});
