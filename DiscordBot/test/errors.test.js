'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { userError } = require('../src/index');

test('does not expose engine stack traces or temporary paths to Discord users', () => {
  const message = userError(Object.assign(new Error('Unhandled exception /tmp/deobfs-bot-secret'), {
    code: 'ENGINE_EXIT',
    stderr: 'Unhandled exception. System.NullReferenceException at /tmp/deobfs-bot-secret/input.lua',
  }));
  assert.match(message, /supported format/);
  assert.doesNotMatch(message, /NullReferenceException|deobfs-bot-secret|Unhandled exception/);
});

test('uses safe messages for timeouts and output size limits', () => {
  assert.match(userError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), /timed out/);
  assert.match(userError(Object.assign(new Error('too large'), { code: 'OUTPUT_LIMIT' })), /too large/);
  assert.match(userError(Object.assign(new Error('raw parser details'), { code: 'MOONSEC_DECOMPILE_FAILED' })), /readable Lua source/);
});

test('explains when an engine output is invalid Luau and no file is attached', () => {
  const error = Object.assign(new Error('private StyLua parser detail'), { code: 'OUTPUT_SYNTAX_INVALID' });
  assert.match(userError(error, 'ar'), /not valid Luau syntax/);
  assert.match(userError(error, 'en'), /not valid Luau syntax/);
});

test('Clyde errors distinguish unrecognized input from a failed lift', () => {
  const unrecognized = userError(Object.assign(new Error('this does not look like Clyde output, so there is nothing here I know how to undo.'), { code: 'CLYDE_FAILED' }));
  assert.match(unrecognized, /did not recognize/);
  assert.doesNotMatch(unrecognized, /recognized successfully/);
  const failed = userError(Object.assign(new Error('failed [stack-max-v2, inner-vm-lift]: no dispatch'), { code: 'CLYDE_FAILED' }));
  assert.match(failed, /stack-max-v2, inner-vm-lift/);
});

test('Clyde failure detail is localized instead of hardcoded Arabic', () => {
  const detail = 'failed [stack-max-v2, inner-vm-opcode-map]: unmapped shuffled opcode 47';
  const error = Object.assign(new Error(detail), { code: 'CLYDE_FAILED' });
  for (const lang of ['en', 'ar', 'rs']) {
    const message = userError(error, lang);
    assert.match(message, /stack-max-v2, inner-vm-opcode-map/, `stage/reason lost for ${lang}`);
    assert.doesNotMatch(message, /internal error|خطأ داخلي|interne greške/i, `generic text leaked for ${lang}`);
  }
  // English users must not receive an Arabic sentence wrapper.
  assert.match(userError(error, 'en'), /^Clyde deobfuscation failed:/);
});

test('an engine that writes no output is explained, not reported as an internal error', () => {
  const error = Object.assign(new Error('engine produced no output file'), { code: 'NO_OUTPUT' });
  for (const lang of ['en', 'ar', 'rs']) {
    const message = userError(error, lang);
    assert.doesNotMatch(message, /internal error|خطأ داخلي|interne greške/i, `generic text leaked for ${lang}`);
    assert.ok(message.length > 5 && message.length < 100, `not concise for ${lang}: ${message}`);
  }
});

test('a missing or non-executable engine is explained instead of becoming an internal error', () => {
  for (const code of ['ENOENT', 'EACCES']) {
    const message = userError(Object.assign(new Error(`spawn failed: ${code}`), { code }));
    assert.doesNotMatch(message, /internal error|خطأ داخلي/i, code);
    assert.match(message, /unavailable/i, code);
  }
});

test('an unmapped engine failure code is explained with its code, not as an internal error', () => {
  const message = userError(Object.assign(new Error('engine detail'), { code: 'SOMEVENDOR_REJECTED' }));
  assert.doesNotMatch(message, /internal error|خطأ داخلي/i);
  assert.match(message, /SOMEVENDOR_REJECTED/);
});

test('delivery failures are named as delivery failures', () => {
  for (const code of ['ATTACHMENT_UPLOAD_FAILED']) {
    const message = userError(Object.assign(new Error('x'), { code }));
    assert.doesNotMatch(message, /internal error/i, code);
    assert.match(message, /delivered to Discord/i, code);
  }
});

test('the internal fallback self-reports a bounded code and stage', () => {
  const { internalFailureNotice } = require('../src/index');
  const warnings = [];
  const original = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  let notice;
  try { notice = internalFailureNotice(Object.assign(new Error('secret /tmp/x'), { code: '50035' }), 'en', 'deliver'); }
  finally { console.warn = original; }
  assert.match(notice, /Ref: [0-9a-f]{6} · code: 50035/);
  assert.match(warnings.join(' '), /code=50035 stage=deliver ref=/);
  assert.doesNotMatch(notice, /secret|tmp/);
});

test('a build the 2.x reader cannot follow says so, and does not blame the file', () => {
  const notRead = userError(Object.assign(new Error('x'),
    { code: 'MNV_V2_NOT_READ', detail: '2.0.26', pass: 'no dispatch state (one that reads an instruction and its opcode)' }));
  assert.match(notRead, /MoonVeil 2\.0\.26/);
  assert.match(notRead, /read as one/);
  assert.match(notRead, /no dispatch state/);
  assert.match(notRead, /gap in the reader/);
  // The old wording said this was the wrong engine and that re-uploading would
  // never help. Both were wrong for a 2.x file sent to the 2.x command.
  assert.doesNotMatch(notRead, /different machine from the 1\.4\.x builds/);
  assert.doesNotMatch(notRead, /not a damaged file/);
});

test('a file that is not 2.x is told which command reads it', () => {
  const v2 = userError(Object.assign(new Error('x'), { code: 'MNV_V2_UNSUPPORTED' }));
  assert.match(v2, /not a MoonVeil 2\.x chunk/);
  assert.match(v2, /1\.4\.x build is read by `\.mnv`/);
});

test('a 2.x chunk that could not be lifted is told which opcode stopped it', () => {
  const refused = userError(Object.assign(new Error('x'),
    { code: 'MNV_V2_NOT_LIFTED', detail: '2.0.5-beta', opcode: 213 }));
  assert.match(refused, /2\.0\.5-beta/);
  assert.match(refused, /opcode 213/);
  // The point of the refusal is unchanged — the machine is not the answer — and
  // it now also says what would close the gap, because "send it again after the
  // next update" was true but useless to the person holding one file.
  assert.match(refused, /Nothing is sent in place of source/);
  assert.match(refused, /not source/);
  assert.match(refused, /same build seen a second time/);
  assert.doesNotMatch(refused, /Send the same file again after the next update/);
  const unmapped = userError(Object.assign(new Error('x'), { code: 'MNV_V2_NOT_LIFTED' }));
  assert.match(unmapped, /MoonVeil 2\.x/);

  // With the machine's inventory attached, the refusal counts both halves: what
  // is named and what is not, so the gap reads as naming work, not damage.
  const counted = userError(Object.assign(new Error('x'), {
    code: 'MNV_V2_NOT_LIFTED', detail: '2.0.12-beta', opcode: 83,
    read: { held: 254, executed: 228, tables: 5, opcodes: 30, unnamed: 30, named: 10 },
  }));
  assert.match(counted, /254 instructions across 5 table/);
  assert.match(counted, /10 of them are named by measurement/);
  assert.match(counted, /30 have no rule yet/);
});

test('a MoonVeil failure repeats the deobfuscator reason and points somewhere', () => {
  const noEntry = userError(Object.assign(new Error('x'),
    { code: 'MNV_RUNTIME_FAILED', detail: 'exit code 1: FAILED: no entry' }));
  assert.match(noEntry, /FAILED: no entry/);
  assert.match(noEntry, /\.detect/);
  const killed = userError(Object.assign(new Error('x'),
    { code: 'MNV_RUNTIME_FAILED', detail: 'signal SIGXFSZ' }));
  assert.match(killed, /signal SIGXFSZ/);
  assert.match(killed, /resource limit/);
  const runtime = userError(Object.assign(new Error('x'),
    { code: 'MNV_RUNTIME_FAILED', detail: 'Failed to create CoreCLR, HRESULT: 0x8007000E' }));
  assert.match(runtime, /CoreCLR/);
  assert.match(runtime, /image is the suspect/);
  const variant = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 1: FAILED: VMSpecError: unsupported opcode handler count' }));
  assert.match(variant, /unsupported variant of the format/);
  const timeout = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 1: FAILED: InvalidOperationException: VM program extraction failed: TIMEOUT' }));
  assert.match(timeout, /did not finish inside its own budget/);
  const crash = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 1: FAILED: IndexOutOfRangeException: Index was outside the bounds of the array.' }));
  assert.match(crash, /bug in MoonVeil/);
  const chunk = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 1: Unhandled exception. System.Exception: VM program extraction failed: no chunk' }));
  assert.match(chunk, /no chunk/);
  assert.match(chunk, /limit of MoonVeil/);
  // A patched loader whose hook never fired is an envelope this build cannot
  // see into; it must not be reported as a broken .NET image or a crash.
  const noDump = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 1: FAILED: InvalidOperationException: VM program extraction failed: ' }));
  assert.match(noDump, /never produced one/);
  assert.doesNotMatch(noDump, /image is the suspect/);
  assert.doesNotMatch(noDump, /bug in MoonVeil/);
  // The dump stage runs the file in plain luau; a Roblox call at load time
  // stops it before the VM entry, which is the environment, not the file.
  const noEnv = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: "exit code 1: FAILED: InvalidOperationException: VM program extraction failed: attempt to index nil with 'IsLoaded'" }));
  assert.match(noEnv, /no Roblox API/);
  assert.doesNotMatch(noEnv, /never produced one/);
  // A success that wrote nothing is the tool, not the file.
  const empty = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED',
    detail: 'exit code 0 with no output file' }));
  assert.match(empty, /wrote no file/);
  assert.match(empty, /failing to start/);
  // Nothing is invented when the process said nothing at all.
  const silent = userError(Object.assign(new Error('x'), { code: 'MNV_RUNTIME_FAILED' }));
  assert.match(silent, /exited without a message/);
  assert.match(silent, /without a word on stderr/);
  assert.doesNotMatch(silent, /no reason was printed/);
});

// A raw resolver/socket code must never reach the user as "internal error":
// that is what turned a DNS hiccup into "Ref: f760b1 · code: ENOTFOUND".
test('transport failures are explained instead of reported as internal errors', () => {
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'GET_DNS', 'GET_NETWORK', 'GET_TIMEOUT']) {
    const message = userError(Object.assign(new Error(`getaddrinfo ${code} cdn.discordapp.com`), { code }));
    assert.doesNotMatch(message, /internal error|خطأ داخلي|interne greške/i, code);
    assert.match(message, code === 'GET_TIMEOUT' ? /download timed out/i : /network failure/i, code);
    assert.doesNotMatch(message, /getaddrinfo|cdn\.discordapp\.com/, `${code} leaked the transport detail`);
  }
});

test('an empty or non-text body is explained, not escalated', () => {
  assert.match(userError(Object.assign(new Error('The downloaded file is empty.'), { code: 'GET_EMPTY' })), /empty body/);
  assert.match(userError(Object.assign(new Error('x'), { code: 'GET_NOT_TEXT' })), /did not return Lua text/);
});

// The picker used to fail with one message for every cause: "check the bot's
// channel permissions". When the payload itself was rejected the permissions
// were fine, so the reason now decides what the user is told.
test('a selection that does not fit is not blamed on channel permissions', () => {
  const delivery = Object.assign(new Error('selection delivery failed'), {
    code: 'SELECTION_DELIVERY_FAILED', reason: 'delivery',
  });
  const oversized = Object.assign(new Error('selection delivery failed'), {
    code: 'SELECTION_DELIVERY_FAILED', reason: 'payload',
  });
  assert.match(userError(delivery), /permissions/);
  const message = userError(oversized);
  assert.doesNotMatch(message, /permissions/);
  assert.match(message, /did not fit/);
});

// Every Components V2 message goes through the same guard, so the limits are
// enforced once: a big card loses decoration, a hopeless one never reaches the
// API where the 400 carries no reason.
test('the V2 guard trims what it can and refuses what it cannot', () => {
  const { withComponentsV2Flag } = require('../src/index');
  const row = (count) => ({
    type: 1,
    components: Array.from({ length: count }, (_, index) => ({ type: 2, label: 'b', custom_id: `c${index}` })),
  });
  const big = {
    components: [{
      type: 17,
      components: [
        { type: 10, content: '## Card' },
        { type: 10, content: '-# label' },
        ...Array.from({ length: 6 }, () => row(5)),
        { type: 14, divider: true },
        { type: 10, content: '-# brand' },
      ],
    }],
  };
  const fitted = withComponentsV2Flag(big);
  assert.ok(fitted.flags & 32768, 'the Components V2 flag is set');
  assert.equal(fitted.components[0].components.some(component => component.content === '-# label'), false, 'the label went');

  const hopeless = {
    components: [{
      type: 17,
      components: [{ type: 10, content: '## Card' }, ...Array.from({ length: 8 }, () => row(5)), { type: 10, content: '-# brand' }],
    }],
  };
  assert.throws(() => withComponentsV2Flag(hopeless), error => error.code === 'COMPONENTS_TOO_LARGE');
});

test('MoonSec V3 lift errors identify the stage without claiming the file is invalid', () => {
  const error = Object.assign(new Error('private /tmp/path'), {code:'MOONSEC_LIFT_FAILED'});
  const message = userError(error, 'en');
  assert.match(message, /MoonSec V3.*bytecode/);
  assert.match(message, /may be unsupported or the engine may have failed/);
  assert.doesNotMatch(message, /private|\/tmp/);
});

test('download timeout explains input failed before engine execution', () => {
  const message=userError(Object.assign(new Error('private network detail'),{code:'GET_TIMEOUT'}),'en');
  assert.match(message,/download timed out before analysis started/i);
  assert.match(message,/attach the file/i);
  assert.doesNotMatch(message,/private network detail/);
});
