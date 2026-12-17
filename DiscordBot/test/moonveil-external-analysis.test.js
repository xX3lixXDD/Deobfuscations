'use strict';

// Two third-party MoonVeil projects are vendored under MoonVeil/external/ and
// wired in as a fallback reader. These tests pin the two things that make that
// wiring honest: which builds each tool actually accepts, and that whatever it
// produces is delivered as theirs — a candidate behind a banner, an analysis as
// comments with no Lua in it at all.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const external = require('../src/moonveil-v2/external-analysis');
const { runVmp } = require('../src/moonveil-v1/luauvmp');

const archive = path.join(__dirname, '..', '..', 'MoonVeil', 'external');
const sample210 = path.join(archive, 'moonveil-2.1.0', 'samples', 'sample_6.obfuscated.lua');
const sample226 = path.join(archive, 'axom-moonveil-deobfuscator', 'samples', '2.0.26', '1c063e429950c5ff.lua');
const sample212 = path.join(archive, 'axom-moonveil-deobfuscator', 'samples', '2.0.12-beta', '2b82cbb0937dffba.lua');
const hasSample = fs.existsSync(sample210) && fs.existsSync(sample226) && fs.existsSync(sample212);

// 3.10 is the floor both projects declare; an older interpreter would make the
// end-to-end test fail for a reason that is not the code's fault.
const python = (() => {
  const probe = spawnSync('python3', ['-c', 'import sys;print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const [major, minor] = probe.stdout.trim().split('.').map(Number);
  return major > 3 || (major === 3 && minor >= 10) ? probe.stdout.trim() : null;
})();

// axom needs three packages that a plain host may not have. The candidate path is
// only asserted where they are: MOONVEIL_AXOM_PYTHON points the test at an
// interpreter that has them, and the test skips otherwise.
const axomPython = (() => {
  const candidates = [process.env.MOONVEIL_AXOM_PYTHON, 'python3'].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'import luaparser, tree_sitter, tree_sitter_luau'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  return null;
})();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mnv-ext-test-'));
}

test('each tool is offered exactly the builds it was measured on', () => {
  // Nonition's extractor refuses any head that is not `MoonVeil 2.1.0`; axom
  // branches on the family, so it takes every v1. and 2. build it has samples
  // for and nothing else.
  assert.deepEqual(external.toolsFor('2.1.0'), ['moonveil21', 'axom']);
  assert.deepEqual(external.toolsFor('2.0.12-beta'), ['axom']);
  assert.deepEqual(external.toolsFor('2.0.5-beta'), ['axom']);
  assert.deepEqual(external.toolsFor('2.0.26'), ['axom']);
  assert.deepEqual(external.toolsFor('v1.0.5'), ['axom']);
  assert.deepEqual(external.toolsFor('v1.4.5'), ['axom']);
  // Neither project guesses at a build it cannot name, and a family outside
  // these two reaches no tool at all.
  assert.deepEqual(external.toolsFor('3.0.0'), []);
  assert.deepEqual(external.toolsFor('2.x'), []);
  assert.deepEqual(external.toolsFor(null), []);
});

test('the claimed build is read the way the tools read it', () => {
  assert.equal(external.claimedVersion('--[[ generated using MoonVeil 2.1.0 ]]'), '2.1.0');
  assert.equal(external.claimedVersion('-- Obfuscated using MoonVeil Obfuscator v1.4.5\nreturn'), 'v1.4.5');
  assert.equal(external.claimedVersion('-- MoonVeil 2.0.12-beta'), '2.0.12-beta');
  // A banner from some other obfuscator is not a MoonVeil build.
  assert.equal(external.claimedVersion('-- protected by SomethingElse 3.1.0'), null);
  assert.equal(external.claimedVersion('return({}):H()'), null);
});

test('both tools are vendored, and nothing is imported out of the archive', () => {
  for (const id of external.ORDER) {
    const tool = external.TOOLS[id];
    assert.ok(fs.existsSync(tool.dir), `${id} is vendored`);
    assert.ok(fs.existsSync(tool.licencePath), `${id} keeps its licence`);
    assert.match(tool.licence, /MIT/);
    assert.match(tool.commit, /^[0-9a-f]{40}$/);
  }
  // The archive is data, not a dependency: no `require` may point into it.
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'moonveil-v2', 'external-analysis.js'), 'utf8');
  for (const line of source.split('\n').filter(item => /require\(/.test(item))) {
    assert.doesNotMatch(line, /external|moonveil-2\.1\.0|axom/, line);
  }
});

test('the fallback is opt-in, and a disabled fallback says so', async () => {
  assert.equal(external.enabled({}), false);
  assert.equal(external.enabled({ MOONVEIL_EXTERNAL_ANALYSIS: '1' }), true);
  await assert.rejects(
    external.analyse('moonveil21', hasSample ? sample210 : __filename, { env: {}, version: '2.1.0' }),
    error => error.code === 'EXT_DISABLED',
  );
});

test('a build no tool claims is refused before anything is spawned', async () => {
  await assert.rejects(
    external.analyse('moonveil21', hasSample ? sample226 : __filename, {
      env: { MOONVEIL_EXTERNAL_ANALYSIS: '1' }, version: '2.0.26',
    }),
    error => error.code === 'EXT_UNSUPPORTED_VERSION' && error.tool === 'moonveil21',
  );
  // And a missing interpreter is named, not guessed at.
  const state = await external.availability({ MOONVEIL_PYTHON: path.join(os.tmpdir(), 'no-such-python') });
  for (const id of external.ORDER) assert.equal(state[id].reason, 'no-python', id);
});

test('an interpreter too old to run either project is refused as too old', async () => {
  const fake = path.join(tmp(), 'python3');
  fs.writeFileSync(fake, '#!/bin/sh\necho 3.8\n', { mode: 0o755 });
  const state = await external.availability({ MOONVEIL_PYTHON: fake });
  assert.equal(state.moonveil21.reason, 'python-too-old');
  assert.equal(state.axom.reason, 'python-too-old');
});

test('the 2.1.0 analyzer is run for real, and delivered as comments only', { skip: !(python && hasSample) }, async () => {
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  const advised = await external.advise(sample210, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '1' }, tools: ['moonveil21'], timeoutMs: 120000,
  });
  assert.equal(advised.version, '2.1.0');
  assert.equal(advised.tools.length, 1);
  const [ran] = advised.tools;
  assert.equal(ran.status, 'analysis');
  // The numbers are the tool's own report, not a summary this module invented.
  assert.equal(ran.report.header, 'MoonVeil 2.1.0');
  assert.equal(ran.report.universalDecompiler, false);
  assert.ok(ran.report.constantsDecoded > 0);
  assert.equal(advised.candidate, null, 'an analysis bundle is not a candidate');

  await external.deliver(advised, output, { inputPath: sample210 });
  const text = fs.readFileSync(output, 'utf8');
  // The one comment this bot puts on a delivered file, and nothing else of
  // anybody's: no tool name, no channel link, no per-file lecture.
  assert.equal(text.split('\n')[0], require('../src/output-branding').BANNER);
  assert.doesNotMatch(text, /Nonition|MoonveilDeobfuscator|axom/i);
  // Comments only: a file delivered as analysis must contain no Lua at all.
  for (const line of text.split('\n').filter(Boolean)) {
    assert.match(line, /^--/, `analysis output is comment-only: ${line}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a candidate is delivered as the program, under the bot\'s one comment', () => {
  const toolPreamble = '--[[\n\ndeobfuscated by SomeTool\n\nour yt channel : https://youtube.com/@someone\n\n]]\n\n-- EXPORTED CANDIDATE\n';
  const rendered = external.render({
    version: '2.0.12-beta',
    tools: [{
      tool: 'axom',
      label: external.TOOLS.axom.label,
      upstream: external.TOOLS.axom.upstream,
      commit: external.TOOLS.axom.commit,
      licence: external.TOOLS.axom.licence,
      version: '2.0.12-beta',
      status: 'candidate',
      report: { status: 'partial', detectedVersion: '2.0.12-beta', recoveryComplete: false, equivalenceProven: false, syntaxValid: true },
      warnings: ['Third-party candidate'],
    }],
    skipped: [],
    candidate: { tool: 'axom', text: `${toolPreamble}for i = 1, 3 do print(i) end -- inline note`, filename: 'x.deobf.txt', complete: false },
  });
  assert.equal(rendered.split('\n')[0], require('../src/output-branding').BANNER);
  // The tool's preamble is gone, including its banner and its links.
  assert.doesNotMatch(rendered, /SomeTool|youtube\.com|discord\.gg|CANDIDATE/);
  // The program — and a comment that belongs to the program — is untouched.
  assert.match(rendered, /for i = 1, 3 do print\(i\) end -- inline note/);
  assert.equal(rendered.trimEnd().split('\n').pop(), 'for i = 1, 3 do print(i) end -- inline note');
});

test('only the leading comment block is stripped', () => {
  const source = '-- one\n-- two\n\nlocal x = 1 -- not a preview\n--[[ block ]]\nreturn x\n';
  const out = external.stripPreamble(source);
  assert.equal(out, 'local x = 1 -- not a preview\n--[[ block ]]\nreturn x\n');
});

test('the fallback never overwrites the upload', async () => {
  const advised = { version: '2.1.0', tools: [], skipped: [], candidate: null };
  await assert.rejects(
    external.deliver(advised, sample210, { inputPath: sample210 }),
    error => error.code === 'EXT_OUTPUT_CONFLICT',
  );
});

test('.mnv rethrows its own refusal when the fallback is off or has nothing', async () => {
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  const input = hasSample ? sample210 : path.join(dir, 'missing.lua');
  // No flag: the runtime's own answer is the answer, and there is no static
  // attempt to explain.
  await assert.rejects(
    runVmp('mnv2', input, output, { env: {} }),
    error => error.code === 'MNV_RUNTIME_DISABLED' && error.external === undefined,
  );
  assert.equal(fs.existsSync(output), false, 'a refusal writes nothing');
  // Flag on, but no interpreter to run anything: still the runtime's answer —
  // now carrying why the static path produced nothing, so the operator is not
  // told to set a flag that was already on.
  await assert.rejects(
    runVmp('mnv2', input, output, {
      env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_PYTHON: path.join(dir, 'no-python') },
    }),
    error => error.code === 'MNV_RUNTIME_DISABLED'
      && ['EXT_NO_RESULT', 'EXT_UNSUPPORTED_VERSION'].includes(error.external?.code)
      && Boolean(error.external.message),
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('.mnv falls back to the vendored analyzer when the old reader declines', { skip: !(python && hasSample) }, async () => {
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  // `MOONVEIL_PRIMARY_TOOLS=0` keeps the old order so the fallback itself is
  // what is being measured here.
  const result = await runVmp('mnv2', sample210, output, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_PRIMARY_TOOLS: '0', MOONVEIL_PYTHON: 'python3' },
    externalTools: ['moonveil21'],
    externalTimeoutMs: 120000,
  });
  // Flagged as an inspection, never as a reading of our own.
  assert.equal(result.inspectionOnly, true);
  assert.equal(result.externalAnalysis.source, 'fallback');
  assert.equal(result.externalAnalysis.cause, 'MNV_RUNTIME_DISABLED');
  assert.equal(result.externalAnalysis.version, '2.1.0');
  assert.deepEqual(result.externalAnalysis.tools.map(item => item.tool), ['moonveil21']);
  const text = fs.readFileSync(output, 'utf8');
  assert.match(text, /comments only/);
  for (const line of text.split('\n').filter(Boolean)) assert.match(line, /^--/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the vendored tools read first, and the old reader is only reached after them', { skip: !(python && hasSample) }, async () => {
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  const result = await runVmp('mnv2', sample210, output, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_PYTHON: 'python3' },
    externalTools: ['moonveil21'],
    externalTimeoutMs: 120000,
  });
  // The 2.1.0 analyzer exports no candidate, so the delivery is its analysis —
  // and it was the first thing asked, not a consolation prize.
  assert.deepEqual(result.externalAnalysis.tools.map(item => item.tool), ['moonveil21']);
  assert.equal(result.externalAnalysis.candidate, null);
  assert.equal(fs.existsSync(output), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a build no vendored tool claims still reaches the old reader', async () => {
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  const input = hasSample ? sample226 : path.join(dir, 'missing.lua');
  // 2.0.26 is axom's, and axom is unavailable here, so the chain has to fall
  // through to the reader — which is switched off — and say so, carrying axom's
  // own reason on the refusal.
  await assert.rejects(
    runVmp('mnv2', input, output, {
      env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_PYTHON: 'python3', MOONVEIL_AXOM_PYTHON: path.join(dir, 'no-python') },
      externalTools: ['axom'],
    }),
    error => error.code === 'MNV_RUNTIME_DISABLED'
      && ['EXT_NO_RESULT', 'EXT_UNSUPPORTED_VERSION'].includes(error.external?.code),
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the primary switch defaults to on and can be turned off', () => {
  assert.equal(require('../src/moonveil-v1/luauvmp').primaryTools({}), true);
  assert.equal(require('../src/moonveil-v1/luauvmp').primaryTools({ MOONVEIL_PRIMARY_TOOLS: '0' }), false);
  assert.equal(require('../src/moonveil-v1/luauvmp').primaryTools({ MOONVEIL_PRIMARY_TOOLS: 'off' }), false);
  assert.equal(require('../src/moonveil-v1/luauvmp').primaryTools({ MOONVEIL_PRIMARY_TOOLS: '1' }), true);
});

test('for a 2.0.12-beta upload the delivered answer is axom, not the machine dump', {
  skip: !(hasSample && axomPython),
}, async () => {
  // The case that started this: `.mnv2` used to answer with our machine, because
  // our reader ran first and succeeded. Now the vendored candidate is the answer,
  // and it is Lua a reader can follow rather than a register dump.
  const dir = tmp();
  const output = path.join(dir, 'out.lua');
  const result = await runVmp('mnv2', sample212, output, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_AXOM_PYTHON: axomPython, MOONVEIL_PYTHON: 'python3' },
    externalTimeoutMs: 180000,
  });
  assert.equal(result.externalAnalysis.source, 'primary');
  assert.equal(result.externalAnalysis.candidate.tool, 'axom');
  const text = fs.readFileSync(output, 'utf8');
  // Delivered as the user's file: the bot's one comment, then the program.
  assert.equal(text.split('\n')[0], require('../src/output-branding').BANNER);
  assert.doesNotMatch(text, /axom|Axomic|youtube\.com|discord\.gg/i, 'no third-party credit or advert in the delivered file');
  assert.match(text, /for v1 = 1, 10 do/, 'the candidate is the program, not the machine');
  assert.doesNotMatch(text, /machine\.lua/, 'the machine dump is not what is delivered');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a sample that exports no candidate still gets its stages and its strings', {
  skip: !(python && axomPython && fs.existsSync(path.join(archive, 'moonveil-2.1.0', 'samples', 'sample_6.obfuscated.lua'))),
}, async () => {
  // A sample axom never published, from a different project. It exports nothing;
  // the report is what the user gets, so the numbers and the decoded calls have to
  // be in it.
  const other = path.join(archive, 'moonveil-2.1.0', 'samples', 'sample_6.obfuscated.lua');
  const dir = tmp();
  const output = path.join(dir, 'out.txt');
  const advised = await external.advise(other, {
    env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_AXOM_PYTHON: axomPython },
    timeoutMs: 300000,
  });
  assert.equal(advised.candidate, null);
  const axom = advised.tools.find(item => item.tool === 'axom');
  assert.ok(axom, 'axom ran');
  assert.equal(axom.report.detectedVersion, '2.1.0');
  assert.ok(axom.report.decoderAttempts > 0, 'decoder attempts are reported');
  assert.ok(axom.report.decodedCalls > 0, 'decoded calls are reported');
  assert.ok(axom.report.strings.length > 0, 'decoded strings are kept, not thrown away');
  await external.deliver(advised, output, { inputPath: other });
  const text = fs.readFileSync(output, 'utf8');
  assert.match(text, /decoded calls \d+/);
  assert.match(text, /VM stage: /);
  assert.match(text, /decoded string\(s\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the built-in reader's own measurement is carried into the report", () => {
  const rendered = external.render({
    version: '2.0.12-beta',
    tools: [],
    skipped: [],
    candidate: null,
    builtin: { code: 'MNV_V2_NOT_LIFTED', reason: null, detail: '2.0.12-beta', read: { instructions: 254, tables: 5, opcodes: 30, named: 10, unnamed: 20, reason: 'LIFT_VERSION_INCOMPLETE' } },
  });
  assert.match(rendered, /built-in reader: 254 instructions · 5 table\(s\) · 30 opcodes · 10 named · 20 unnamed/);
  assert.match(rendered, /stopped at: LIFT_VERSION_INCOMPLETE/);
});

test('the pipeline\'s fixed stub is never delivered as someone\'s source', () => {
  // This is the shape that reached a user: axom exports a canned banner for an
  // input it considers code-free, and that banner — not the upload — came back as
  // the deobfuscated file.
  const stub = '--[[\n\ndeobfuscated by Axomic moonveil deobfuscator\n\nour yt channel : https://youtube.com/@axos0022\n\nour discord server : https://discord.gg/Sps39CydcZ\n\n]]\n\nprint(\'hi, this is skid vm WITH antitamper/safeEnv\')\nprint(\'~ brought to you by discord.gg/25ms ~\')\n';
  const tool = {
    tool: 'axom',
    label: external.TOOLS.axom.label,
    licence: external.TOOLS.axom.licence,
    commit: external.TOOLS.axom.commit,
    upstream: external.TOOLS.axom.upstream,
    version: '2.0.26',
    status: 'analysis',
    report: { status: 'no_executable_input', exportedStatus: 'exported_noop', noExecutableCode: true, strings: [] },
    warnings: [],
  };
  assert.equal(external.hasNoExecutableCode({ version: '2.0.26', tools: [tool], skipped: [], candidate: null }), true);
  assert.equal(external.hasNoExecutableCode({ version: '2.0.26', tools: [{ ...tool, report: { ...tool.report, noExecutableCode: false } }], skipped: [], candidate: null }), false);
  const rendered = external.render({ version: '2.0.26', tools: [tool], skipped: [], candidate: null });
  assert.doesNotMatch(rendered, /skid vm|25ms/);
  assert.match(rendered, /no executable code/);
});

test('a comment-only upload is refused, not answered with a stub', {
  skip: !(python && axomPython),
}, async () => {
  const dir = tmp();
  const input = path.join(dir, 'comments.lua');
  const output = path.join(dir, 'out.lua');
  // The loop that produced the stub: a delivered report fed back in as if it
  // were an upload. It carries a MoonVeil version in a comment and no code.
  fs.writeFileSync(input, '-- This File Deobfuscation With Arena Devs.\n-- MoonVeil 2.1.0 read statically. Comments only.\n');
  await assert.rejects(
    runVmp('mnv2', input, output, {
      env: { MOONVEIL_EXTERNAL_ANALYSIS: '1', MOONVEIL_AXOM_PYTHON: axomPython },
      externalTimeoutMs: 120000,
    }),
    error => error.code === 'MNV_INPUT_NO_CODE',
  );
  assert.equal(fs.existsSync(output), false, 'no stub is written');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the reply is two lines, and names nobody', () => {
  const { t } = require('../src/i18n');
  for (const key of ['note_mnv_external_primary', 'note_mnv_external_analysis']) {
    const text = t(key, 'en', { version: '2.0.26', what: 'a partial candidate — expect gaps' });
    assert.ok(text.length <= 200, `${key} stays short (${text.length} chars)`);
    assert.doesNotMatch(text, /axom|nonition|third-party|vendored|MoonVeil\/external|commit/i, key);
  }
  // Both branches of the delivery sentence, too.
  assert.doesNotMatch(t('note_mnv_external_candidate', 'en'), /axom|tool|banner/i);
  assert.doesNotMatch(t('note_mnv_external_comments', 'en'), /axom|tool|banner/i);
});

test('the delivered catalogue is the one that is documented', () => {
  const rows = external.catalogue();
  assert.deepEqual(rows.map(row => row.id), ['moonveil21', 'axom']);
  assert.deepEqual(rows.map(row => row.versions), ['2.1.0', 'v1.x, 2.x']);
  // The archive README is what a reader will check these against.
  const readme = fs.readFileSync(path.join(archive, 'README.md'), 'utf8');
  assert.match(readme, /f2fcc68bae5b9cfbab92cd58a722db3eabccdf50/);
  assert.match(readme, /518e8546d341d26e42e423e8ea4f64a46dc4405a/);
});

// The candidate is a third party's reading, so the one fact worth adding is
// whether it behaves like the upload. That needs an interpreter; without one the
// check is skipped, never guessed.
const luau = process.env.LUAU_BIN || '';

test('a candidate is checked against the upload when luau is present', { skip: !luau || !fs.existsSync(luau) }, async () => {
  const { verifyCandidate } = require('../src/moonveil-v1/luauvmp');
  const dir = tmp();
  const upload = path.join(dir, 'upload.lua');
  fs.writeFileSync(upload, "local t = {} for i = 1, 3 do t[i] = i * 2 end print(t[1], t[2], t[3])\n");
  const env = { LUAU_BIN: luau, MOONVEIL_CS_ENABLED: '1' };
  assert.equal((await verifyCandidate('print(2, 4, 6)\n', upload, {}, env)).status, 'same');
  assert.equal((await verifyCandidate("print(2, 4, 7)\n", upload, {}, env)).status, 'differs');
  // No runtime, no claim: the check reports that it was skipped.
  assert.equal((await verifyCandidate('print(1)\n', upload, {}, {})).status, 'skipped');
  assert.equal((await verifyCandidate('print(1)\n', upload, {}, { LUAU_BIN: luau, MOONVEIL_CS_ENABLED: '0' })).status, 'skipped');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the verified and the unverified sentence are different claims', () => {
  const { t } = require('../src/i18n');
  const same = t('note_mnv_external_verified', 'en', { version: '2.0.26' });
  const differs = t('note_mnv_external_differs', 'en', { version: '2.0.26' });
  assert.notEqual(same, differs);
  assert.match(same, /exactly the same thing/);
  assert.match(differs, /does not print the same thing/);
  for (const text of [same, differs]) {
    assert.ok(text.length <= 220, `short (${text.length})`);
    assert.doesNotMatch(text, /axom|nonition|third-party|vendored/i);
  }
});
