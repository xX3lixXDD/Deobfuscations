'use strict';

// One switch that turns off engines which execute submitted files without a
// mandatory OS sandbox, while read-only and fail-closed sandboxed paths remain available.
//
// This is the "protection without friction" setting. The risk in this bot is not
// reading a file — a parser cannot steal a token — it is executing one: the dump
// sandbox, the Polsec path lift, the PSU runtime, the external capture backends. In
// safe mode those commands answer "off" and the static ones (`.detect`, `.hook`,
// `.deobf`, `.flc --static`-style readers, `.format`, `.clean`) are untouched, so a
// server can keep the tool useful to its members while running no submitted code.
//
// The list is explicit on purpose: a new engine that executes input must be added
// here, and `test/safe-mode.test.js` fails if a command that reaches a sandbox is
// missing from it.
const EXECUTING_TOOLS = Object.freeze([
  'goofyenv',  // Goofy v14 environment logger executes input in isolated Env
  'namelogger', // Runtime names logger executes input in the mandatory Logger Sandbox
  'dump',      // Arena Env: runs the input in a Lua/Luau VM
  'snv',       // SnowVeil: same sandbox for the decoder
  'psu',       // bounded run of the original input
  'flc',       // Polsec/Fulcrum path lift: runs the wrapper with a loop budget
  'exfenv',    // ExFuscator environment replay
  'luraph',    // Luraph wrapper capture (must remain disabled without sandbox validation)
  'mnv',       // MoonVeil runtime engine
  'mnv2',
]);

const ON = new Set(['1', 'true', 'yes', 'on']);

function safeModeOn(env = process.env) {
  return ON.has(String(env.SAFE_MODE || '').trim().toLowerCase());
}

function isExecutingTool(toolKey) {
  return EXECUTING_TOOLS.includes(toolKey);
}

/**
 * Throws `SAFE_MODE` for an engine that would execute the submission. Called before
 * the file is even read, so nothing runs and nothing is written.
 */
function assertToolAllowed(toolKey, env = process.env) {
  if (!safeModeOn(env) || !isExecutingTool(toolKey)) return;
  throw Object.assign(new Error('safe mode: this engine executes the submitted file'), {
    code: 'SAFE_MODE', toolKey,
  });
}

function describeSafeMode(env = process.env) {
  return safeModeOn(env)
    ? `on — executing engines disabled (${EXECUTING_TOOLS.map(key => `.${key === 'goofyenv' ? 'gof14' : key === 'namelogger' ? 'names' : key}`).join(', ')}); static commands still work`
    : `off — executing engines enabled (${EXECUTING_TOOLS.join(', ')})`;
}

module.exports = { EXECUTING_TOOLS, safeModeOn, isExecutingTool, assertToolAllowed, describeSafeMode };
