'use strict';
// Real-world 25ms/Prometheus acceptance: inputs a user can actually upload
// must come back as an output file through recoverSourceFile — never as an
// unexplained crash — and files the chain genuinely cannot deliver must
// refuse with their own fixed code instead of writing something broken.
//
// Fixtures: 25ms/samples/real25ms (19 wild samples from the public
// terrorlua/obfuscator-samples Prometheus corpus + the cookieys pair) and
// 25ms/samples/matrix25ms (eight emitter outputs covering every macro the
// rewriter consumes, including the --pretty renders that parse as Lua 5.3).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { recoverSourceFile } = require('../src/twentyfive-ms.js');

const REAL_DIR = path.resolve(__dirname, '../../25ms/samples/real25ms');
const MATRIX_DIR = path.resolve(__dirname, '../../25ms/samples/matrix25ms');
const USER_DIR = path.resolve(__dirname, '../../artifacts/user-25ms');
const RECOVERED_HEADER = '-- 25ms recovered source:';
const NORMALIZED_HEADER = '-- 25ms normalized source:';

// Known refusals: the engine cannot deliver these three, and each must fail
// with TWENTYFIVE_MS_BANNER (family gate after both direct attempts declined)
// rather than a generic error or a broken file.
// Known refusals: samples nothing in the chain can honestly recover.
// The Python string-table decoder now recovers 0003d9, 003983 and
// 00f10f7b with decrypted strings, so they left this map.
const KNOWN_REFUSALS = {};

const KNOWN_CODES = new Set([
  'TWENTYFIVE_MS_BANNER',
  'TWENTYFIVE_MS_NO_MACROS',
  'TWENTYFIVE_MS_UNSUPPORTED',
  'ETIMEDOUT',
  'ENGINE_FAILED',
]);

async function withTempInputOutput(inputPath, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'real25ms-'));
  try {
    return await fn(path.join(dir, 'out.lua'), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertDelivered(result, outputPath, label) {
  assert.ok(fs.existsSync(outputPath), `${label}: output file must exist on disk`);
  const bytes = fs.statSync(outputPath).size;
  assert.ok(bytes > 0, `${label}: output file must not be empty`);
  const text = fs.readFileSync(outputPath, 'latin1');
  const expectedHeader = result.method === 'macro-reconstruction' ? NORMALIZED_HEADER : RECOVERED_HEADER;
  assert.ok(
    text.startsWith(expectedHeader),
    `${label}: output must open with its honest header (${expectedHeader})`
  );
  assert.ok(!text.includes('\0'), `${label}: output must be text, not binary`);
  assert.ok(
    result.method === 'static-source-recovery'
      || result.method === 'macro-reconstruction'
      || result.method === 'string-table-recovery',
    `${label}: unexpected method ${result.method}`
  );
}

test('the four user-provided samples recover through the intended chain', async () => {
  const cases = [
    ['message-3.lua', 'string-table-recovery'],
    ['message (11).lua', 'string-table-recovery'],
    ['testing2-1.lua.lua', 'static-source-recovery'],
    ['testing2.lua.lua', 'static-source-recovery'],
  ];
  for (const [file, method] of cases) {
    const input = path.join(USER_DIR, file);
    await withTempInputOutput(input, async (output) => {
      const result = await recoverSourceFile(input, output, {
        env: { SAFE_MODE: '1' },
        timeoutMs: 60000,
      });
      assertDelivered(result, output, file);
      assert.equal(result.method, method, `${file}: expected the validated ${method} path`);
    });
  }
});

test('wild 25ms samples recover to an output file', async () => {
  const files = fs.readdirSync(REAL_DIR).filter(name => name.endsWith('.lua')).sort();
  const recoverable = files.filter(name => !KNOWN_REFUSALS[name]);
  assert.ok(recoverable.length >= 15, `need at least 15 recoverable wild samples, got ${recoverable.length}`);

  for (const file of recoverable) {
    const input = path.join(REAL_DIR, file);
    await withTempInputOutput(input, async (output) => {
      const result = await recoverSourceFile(input, output, {
        env: { SAFE_MODE: '1' },
        timeoutMs: 30000,
      });
      assertDelivered(result, output, file);
    });
  }
});

test('known engine-limit samples refuse with their own code and write nothing', async () => {
  for (const [file, expectedCode] of Object.entries(KNOWN_REFUSALS)) {
    const input = path.join(REAL_DIR, file);
    await withTempInputOutput(input, async (output) => {
      await assert.rejects(
        recoverSourceFile(input, output, { env: { SAFE_MODE: '1' }, timeoutMs: 30000 }),
        (error) => {
          assert.equal(error.code, expectedCode, `${file}: wrong refusal code`);
          assert.ok(error.reason, `${file}: refusal must carry its reason`);
          return true;
        },
        `${file}: must refuse`
      );
      assert.ok(!fs.existsSync(output), `${file}: a refused run must not write an output file`);
    });
  }
});

test('emitter outputs covering every macro recover through the chain', async () => {
  const files = fs.readdirSync(MATRIX_DIR).filter(name => name.endsWith('.lua')).sort();
  assert.ok(files.length >= 8, `expected the full macro matrix, got ${files.length}`);

  for (const file of files) {
    const input = path.join(MATRIX_DIR, file);
    await withTempInputOutput(input, async (output) => {
      const result = await recoverSourceFile(input, output, {
        env: { SAFE_MODE: '1' },
        timeoutMs: 30000,
      });
      assertDelivered(result, output, file);
    });
  }
});

test('random garbage is refused with a known code, never a crash or a file', async () => {
  const samples = [
    'while true do end banana = ))',
    'local x = "unclosed string',
    Buffer.from([0x00, 0xff, 0x13, 0x37, 0x41, 0x42, 0x43, 0x0a]).toString('latin1'),
  ];

  for (const [index, source] of samples.entries()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'garbage25ms-'));
    try {
      const input = path.join(dir, 'garbage.lua');
      const output = path.join(dir, 'out.lua');
      fs.writeFileSync(input, source, 'latin1');
      await assert.rejects(
        recoverSourceFile(input, output, { env: { SAFE_MODE: '1' }, timeoutMs: 30000 }),
        (error) => {
          assert.ok(KNOWN_CODES.has(error.code), `sample ${index}: unexpected code ${error.code}: ${error.message}`);
          return true;
        },
        `sample ${index}: must refuse`
      );
      assert.ok(!fs.existsSync(output), `sample ${index}: refused garbage must not produce a file`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
