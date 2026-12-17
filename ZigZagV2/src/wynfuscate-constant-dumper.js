'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { runProcess } = require(path.join(config.discordBotSrc, 'process-runner'));

const MAX_POOL_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_POOL_RECORDS = 100_000;
const MAX_PROCESS_OUTPUT_BYTES = 512 * 1024;

function dumperError(code, message, cause) {
  return Object.assign(new Error(message), { code, cause });
}

function translateProcessError(error) {
  if (error?.code === 'ETIMEDOUT') return error;
  if (['ENOENT', 'EACCES', 'EPERM'].includes(error?.code)) {
    return dumperError('WYN_PYTHON_UNAVAILABLE', 'The static wYnFuscate dumper runtime is unavailable.', error);
  }
  const output = `${error?.stdout || ''}\n${error?.stderr || ''}`;
  const marker = /WYN_ERROR_V1:([A-Z_]+)/.exec(output)?.[1];
  const messages = {
    INPUT_LIMIT: ['INPUT_LIMIT', 'The sample exceeds the configured static dumper input limit.'],
    UNSUPPORTED_LAYOUT: ['WYN_UNSUPPORTED_LAYOUT', 'The sample does not match a supported wYnFuscate constant-pool layout.'],
    INVALID_POOL: ['WYN_INVALID_POOL', 'The static dumper found malformed or inconsistent constant-pool data.'],
    KEY_NOT_FOUND: ['WYN_KEY_NOT_FOUND', 'The static key search could not validate a wYnFuscate constant-pool key.'],
    OUTPUT_LIMIT: ['OUTPUT_LIMIT', 'The reconstructed constant pool exceeds the configured output limit.'],
    OUTPUT_WRITE_FAILED: ['WYN_OUTPUT_FAILED', 'The reconstructed constant pool could not be written.'],
    OUTPUT_PATH_INVALID: ['WYN_OUTPUT_FAILED', 'The static dumper rejected an unsafe output path.'],
    INPUT_NOT_FILE: ['WYN_INPUT_INVALID', 'The static dumper could not read the submitted sample.'],
    INPUT_READ_FAILED: ['WYN_INPUT_INVALID', 'The static dumper could not read the submitted sample.'],
    LIMIT_INVALID: ['WYN_DUMPER_FAILED', 'The static dumper has invalid resource limits.'],
    INTERRUPTED: ['WYN_DUMPER_FAILED', 'The static key search was interrupted.'],
  };
  const [code, message] = messages[marker] || ['WYN_DUMPER_FAILED', 'The static wYnFuscate constant dumper could not process this sample.'];
  return dumperError(code, message, error);
}

function boundedWorkers(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? Math.min(parsed, 2) : 2;
}

async function runWynFuscateConstantDumper(inputPath, outputPath, options = {}) {
  const maxInputBytes = options.maxInputBytes || config.maxInputBytes;
  const maxOutputBytes = options.maxOutputBytes || config.maxOutputBytes;
  if (path.resolve(inputPath) === path.resolve(outputPath)) {
    throw dumperError('WYN_OUTPUT_FAILED', 'Input and output paths must differ.');
  }
  const inputStat = await fs.lstat(inputPath).catch(() => null);
  if (!inputStat?.isFile() || inputStat.isSymbolicLink()) {
    throw dumperError('WYN_INPUT_INVALID', 'The submitted sample is not a regular file.');
  }
  if (inputStat.size > maxInputBytes) {
    throw dumperError('INPUT_LIMIT', 'The sample exceeds the configured static dumper input limit.');
  }

  const workDir = options.tmpDir || path.dirname(inputPath);
  const scriptPath = path.join(__dirname, 'wynfuscate-constant-dumper.py');
  const python = process.env.ZIGZAG_PYTHON_BIN || process.env.PYTHON_BIN || 'python3';
  const progress = typeof options.onProgress === 'function';
  const args = [
    '-B', '-s', '-E', scriptPath,
    inputPath,
    outputPath,
    '--max-input-bytes', String(maxInputBytes),
    '--max-output-bytes', String(maxOutputBytes),
    '--max-buffer-bytes', String(MAX_POOL_BUFFER_BYTES),
    '--max-records', String(MAX_POOL_RECORDS),
    ...(progress ? ['--progress-protocol'] : []),
  ];
  try {
    await runProcess(python, args, {
      cwd: workDir,
      env: {
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        HOME: workDir,
        TMPDIR: workDir,
        LANG: 'C.UTF-8',
        PYTHONDONTWRITEBYTECODE: '1',
        WYNFUSCATE_WORKERS: String(boundedWorkers(process.env.ZIGZAG_WYNFUSCATE_WORKERS)),
      },
      timeoutMs: options.timeoutMs || config.processTimeoutMs,
      maxOutputBytes: MAX_PROCESS_OUTPUT_BYTES,
      progressProtocol: progress,
      onProgress: options.onProgress,
      cleanupProcessGroup: true,
      sandbox: true,
      engineDir: path.resolve(__dirname, '..'),
    });
  } catch (error) {
    throw translateProcessError(error);
  }

  const outputStat = await fs.lstat(outputPath).catch(() => null);
  if (!outputStat?.isFile() || outputStat.isSymbolicLink()) {
    throw dumperError('OUTPUT_MISSING', 'The static dumper did not produce a regular output file.');
  }
  if (outputStat.size < 1 || outputStat.size > maxOutputBytes) {
    throw dumperError(outputStat.size > maxOutputBytes ? 'OUTPUT_LIMIT' : 'OUTPUT_EMPTY', 'The static dumper output is empty or exceeds the configured limit.');
  }
  return { outputPath, size: outputStat.size, staticOnly: true };
}

module.exports = { runWynFuscateConstantDumper };
