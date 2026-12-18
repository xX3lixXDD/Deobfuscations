'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const config = require('./config');

const MAX_CLEAN_BYTES = 1024 * 1024;
const MAX_CLEAN_MS = 15000;

function runCleaner(source, { toolsRoot = config.toolsRoot, timeoutMs = MAX_CLEAN_MS, dialect = 'lua51', stripDecompilerComments = false, stripComments = false } = {}) {
  return new Promise(resolve => {
    let worker;
    let timer;
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker) void worker.terminate();
      resolve(result);
    };
    try {
      worker = new Worker(path.join(toolsRoot, 'ArenaCleaner', 'src', 'worker.js'), {
        workerData: {
          source,
          options: { dialect, strict: false, stripDecompilerComments, stripComments },
          summaryOnly: false,
        },
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
      timer = setTimeout(() => finish({ ok: false, code: 'TIME_LIMIT' }),
        Math.max(1, Math.min(timeoutMs, MAX_CLEAN_MS)));
      worker.once('message', finish);
      worker.once('error', () => finish({ ok: false, code: 'PROCESSING_FAILED' }));
      worker.once('exit', code => {
        if (code !== 0) finish({ ok: false, code: 'PROCESSING_FAILED' });
      });
    } catch {
      finish({ ok: false, code: 'PROCESSING_FAILED' });
    }
  });
}

/**
 * Apply only ArenaCleaner's parse-checked AST transformations to decoded
 * source files. The worker handles untrusted source as data; failures leave the
 * original engine output unchanged.
 */
async function cleanSourceFile(outputPath, {
  toolsRoot = config.toolsRoot,
  timeoutMs = MAX_CLEAN_MS,
  maxOutputBytes = 8 * 1024 * 1024,
  dialect = 'lua51',
  stripDecompilerComments = false,
  stripComments = false,
} = {}) {
  const absolutePath = path.resolve(outputPath);
  const stat = await fs.lstat(absolutePath).catch(() => null);
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    return { status: 'skipped', reason: 'OUTPUT_NOT_REGULAR' };
  }
  if (stat.size < 1 || stat.size > Math.min(maxOutputBytes, MAX_CLEAN_BYTES)) {
    return { status: 'skipped', reason: stat.size < 1 ? 'OUTPUT_EMPTY' : 'CLEAN_SIZE_LIMIT' };
  }
  let source;
  try {
    source = await fs.readFile(absolutePath, 'utf8');
    if (Buffer.byteLength(source, 'utf8') !== stat.size) return { status: 'skipped', reason: 'OUTPUT_ENCODING' };
  } catch {
    return { status: 'skipped', reason: 'OUTPUT_READ_FAILED' };
  }

  const startedAt = performance.now();
  let effectiveDialect = dialect;
  let cleaned = await runCleaner(source, { toolsRoot, timeoutMs, dialect: effectiveDialect, stripDecompilerComments, stripComments });
  const luaParseRejected = !cleaned?.ok && ['PARSE_FAILED', 'UNSUPPORTED_SYNTAX'].includes(cleaned.code);
  if (luaParseRejected && effectiveDialect !== 'luau') {
    const remaining = timeoutMs - Math.max(0, Math.round(performance.now() - startedAt));
    if (remaining > 0) {
      effectiveDialect = 'luau';
      cleaned = await runCleaner(source, { toolsRoot, timeoutMs: remaining, dialect: effectiveDialect, stripDecompilerComments, stripComments });
    }
  }
  if (!cleaned?.ok || typeof cleaned.code !== 'string' || !cleaned.code.trim()) {
    return { status: 'skipped', reason: /^[A-Z_]+$/.test(String(cleaned?.code || '')) ? cleaned.code : 'CLEAN_FAILED', dialect: effectiveDialect };
  }

  // Formatting is a distinct, syntax-verified pass. If StyLua is unavailable
  // or rejects a dialect, keep the already parse-checked AST result unchanged.
  let outputCode = cleaned.code;
  let formatting = 'unchanged';
  const remainingMs = timeoutMs - Math.max(0, Math.round(performance.now() - startedAt));
  if (remainingMs > 0) {
    let formatTimer;
    try {
      const { formatSource } = require(path.join(config.discordBotSrc, 'lua-formatter'));
      const formatted = await Promise.race([
        formatSource(outputCode, {
          timeoutMs: Math.min(remainingMs, MAX_CLEAN_MS),
          maxInputBytes: MAX_CLEAN_BYTES,
          maxOutputBytes: Math.min(maxOutputBytes, MAX_CLEAN_BYTES),
        }),
        new Promise((_, reject) => {
          formatTimer = setTimeout(() => reject(new Error('formatting time limit')), remainingMs);
        }),
      ]);
      if (typeof formatted.source === 'string' && formatted.source.trim()) {
        formatting = formatted.source === outputCode ? 'unchanged' : 'applied';
        outputCode = formatted.source;
      }
    } catch {
      formatting = 'skipped';
    } finally {
      clearTimeout(formatTimer);
    }
  } else {
    formatting = 'skipped';
  }
  if (outputCode === source) return { status: 'unchanged', formatting, dialect: effectiveDialect,
    transformations:0,transformationKinds:{},inputBytes:stat.size,outputBytes:stat.size,
    contentInventory:cleaned.report?.quality?.contentInventory??null,
    remainingSyntheticVariables:cleaned.report?.quality?.counts?.syntheticVariablesRemaining??null,
    unresolvedReferences:cleaned.report?.cleaned?.unresolvedCount??null,
    semanticEquivalence:'not-verified'};

  const output = Buffer.from(outputCode, 'utf8');
  if (!output.length || output.length > Math.min(maxOutputBytes, MAX_CLEAN_BYTES)) {
    return { status: 'skipped', reason: 'CLEAN_SIZE_LIMIT' };
  }
  const temporaryPath = `${absolutePath}.zigzag-clean.tmp`;
  try {
    await fs.rm(temporaryPath, { force: true });
    await fs.writeFile(temporaryPath, output, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporaryPath, absolutePath);
    return {
      status: 'applied',
      size: output.length,
      transformations: Array.isArray(cleaned.report?.transformations)
        ? cleaned.report.transformations.length
        : 0,
      transformationKinds:cleaned.report?.quality?.codeCleanup?.transformationKinds??{},
      formatting,
      dialect: cleaned.report?.dialect || effectiveDialect,
      inputBytes:stat.size,outputBytes:output.length,
      contentInventory:cleaned.report?.quality?.contentInventory??null,
      remainingSyntheticVariables:cleaned.report?.quality?.counts?.syntheticVariablesRemaining??null,
      unresolvedReferences:cleaned.report?.cleaned?.unresolvedCount??null,
      semanticEquivalence:'not-verified',
    };
  } catch {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    return { status: 'skipped', reason: 'CLEAN_WRITE_FAILED' };
  }
}

module.exports = { MAX_CLEAN_BYTES, MAX_CLEAN_MS, cleanSourceFile, runCleaner };
