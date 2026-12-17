'use strict';

// Optional post-engine source pass. It never executes Lua/Luau and never
// replaces the engine result unless the local Renamer reports a validated,
// identifier-only transformation.
const fs = require('node:fs/promises');
const path = require('node:path');
const { TextDecoder } = require('node:util');
const { runProcess } = require('./process-runner');

const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_RENAME_TIMEOUT_MS = 8000;
const SUMMARY = /(?:^|\n)Renamed bindings: (\d+) names \/ (\d+) identifier occurrences(?:\r?\n|$)/;

async function renameSourceFile(sourcePath, options = {}) {
  sourcePath = path.resolve(sourcePath);
  const skipped = (reason) => ({ status: 'skipped', reason, renamedNames: 0, renamedOccurrences: 0 });
  let workDir;
  try {
    const original = await fs.lstat(sourcePath);
    if (!original.isFile() || original.isSymbolicLink()) return skipped('not-regular-source');
    if (!/\.(?:lua|luau)$/i.test(sourcePath)) return skipped('not-lua-source');
    if (original.size < 1) return skipped('empty-source');
    if (original.size > Math.min(options.maxInputBytes || MAX_SOURCE_BYTES, MAX_SOURCE_BYTES)) return skipped('source-limit');

    // Reject binary and non-UTF-8 output before invoking Python. Lua text is
    // handed over as a file path; it is never interpolated into a command.
    const originalBytes = await fs.readFile(sourcePath);
    if (originalBytes.includes(0)) return skipped('binary-output');
    try { new TextDecoder('utf-8', { fatal: true }).decode(originalBytes); }
    catch { return skipped('non-utf8-output'); }

    const toolsRoot = path.resolve(options.toolsRoot || process.env.TOOLS_ROOT || path.resolve(__dirname, '../..'));
    const script = path.join(toolsRoot, 'Renamer', 'Renamer.py');
    const stat = await fs.stat(script).catch(() => null);
    if (!stat?.isFile()) return skipped('renamer-unavailable');

    // Keep the candidate beside the engine output for same-filesystem atomic
    // replacement. The original output stays untouched until validation passes.
    workDir = await fs.mkdtemp(path.join(path.dirname(sourcePath), '.rename-stage-'));
    const candidate = path.join(workDir, path.basename(sourcePath));
    const runner = options.runProcess || runProcess;
    const timeoutMs = Math.min(
      Math.max(1, Number(options.timeoutMs) || MAX_RENAME_TIMEOUT_MS),
      MAX_RENAME_TIMEOUT_MS,
    );
    const processResult = await runner(process.env.PYTHON_BIN || 'python3', [script, sourcePath, '--output', candidate], {
      cwd: workDir,
      timeoutMs,
      maxOutputBytes: 4096,
      env: {
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        HOME: workDir,
        TMPDIR: workDir,
        LANG: 'C.UTF-8',
        PYTHONNOUSERSITE: '1',
      },
    });

    const summary = SUMMARY.exec(String(processResult?.stdout || ''));
    if (!summary) return skipped('invalid-renamer-response');
    const renamedNames = Number(summary[1]);
    const renamedOccurrences = Number(summary[2]);
    if (!Number.isSafeInteger(renamedNames) || !Number.isSafeInteger(renamedOccurrences)
      || renamedNames < 0 || renamedOccurrences < renamedNames) return skipped('invalid-renamer-response');
    if (renamedNames === 0) return { status: 'unchanged', renamedNames: 0, renamedOccurrences: 0 };
    try { options.onProgress?.('rename-transforming'); } catch { /* progress cannot affect source changes */ }

    const candidateStat = await fs.lstat(candidate);
    if (!candidateStat.isFile() || candidateStat.isSymbolicLink()
      || candidateStat.size < 1 || candidateStat.size > (options.maxOutputBytes || 8 * 1024 * 1024)) {
      return skipped('invalid-renamer-output');
    }
    const candidateBytes = await fs.readFile(candidate);
    if (candidateBytes.includes(0)) return skipped('invalid-renamer-output');
    try { new TextDecoder('utf-8', { fatal: true }).decode(candidateBytes); }
    catch { return skipped('invalid-renamer-output'); }
    if (candidateBytes.equals(originalBytes)) return { status: 'unchanged', renamedNames: 0, renamedOccurrences: 0 };

    await fs.chmod(candidate, 0o600);
    await fs.rename(candidate, sourcePath);
    return { status: 'applied', renamedNames, renamedOccurrences, size: candidateBytes.length };
  } catch (error) {
    // Renaming is a best-effort reading aid. Failure must not invalidate or
    // remove a valid engine result; no untrusted diagnostic text is returned.
    const reason = error?.code === 'ETIMEDOUT' ? 'timeout'
      : error?.code === 'ENGINE_EXIT' ? 'renamer-refused'
        : error?.code === 'ENOENT' || error?.code === 'EACCES' ? 'renamer-unavailable'
          : 'renamer-failed';
    return { status: 'skipped', reason, renamedNames: 0, renamedOccurrences: 0 };
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { renameSourceFile, MAX_SOURCE_BYTES, MAX_RENAME_TIMEOUT_MS };
