'use strict';

const ENGINES = Object.freeze([
  Object.freeze({
    id: 'hercules', label: 'Hercules V2 · Primary', toolKey: 'hercules',
    extension: '.lua', note: 'Primary static engine. Uses Hercules VM Decompiler v2 by default, automatically normalizes synthetic names, and attaches a sandboxed Name Logger observation when SAFE_MODE=0.',
  }),
  Object.freeze({
    id: 'prometheus', label: 'Prometheus', toolKey: 'wearedevs',
    extension: '.lua', note: 'Uses the repository’s static Prometheus reconstruction pipeline.',
  }),
  Object.freeze({
    id: 'moonsec', label: 'MoonSec Engine', toolKey: 'moonsec',
    extension: '.lua', note: 'Uses the existing MoonSec V3 bytecode-lifting and Lua decompilation pipeline; unsupported variants are rejected.',
  }),
  Object.freeze({
    id: 'chaoticgood', label: 'ChaoticGood', toolKey: 'luaobfuscator',
    extension: '.lua', note: 'Uses the existing LuaObfuscator engine and accepts only its Chaotic Good family.',
  }),
  Object.freeze({
    id: 'ironbrew2', label: 'IronBrew 2', toolKey: 'ironbrew2',
    extension: '.lua', note: 'Uses the repository’s existing IronBrew 2 pipeline.',
  }),
  Object.freeze({
    id: 'moonveil', label: 'MoonVeil', toolKey: 'mnv',
    extension: '.luau', note: 'MoonVeil routes through static analysis first; its interpreter-backed fallback is opt-in and requires safe mode off.',
  }),
  Object.freeze({
    id: '25ms', label: '25ms', toolKey: '25ms',
    extension: '.lua', note: 'Uses the Prometheus25 static adapter and returns raw engine output unchanged. No runtime trace or automatic Renamer; full recovery is not established.',
  }),
]);

const ENGINE_BY_ID = new Map(ENGINES.map(engine => [engine.id, engine]));
// Direct Luraph command route is separate from the detection picker and the
// static constants dumper. Its backend enforces the fail-closed Linux sandbox.
const DIRECT_ENGINES = new Map([['luraph', Object.freeze({
  id: 'luraph', label: 'Luraph v14.3 / v14.7 (experimental)', toolKey: 'luraph',
  extension: '.luau', note: 'Experimental isolated analysis; may return a partial behavior trace or unchanged wrapper, not guaranteed recovered source.',
})]]);

const DUMPERS = Object.freeze([
  Object.freeze({
    id: 'luraph-constants', label: 'Luraph', toolKey: 'luraph-static', extension: '.json', staticOnly: true,
    note: 'Wrapper-literal inventory for v14.7/v14.8; with ZIGZAG_LURAPH_DUMP=1 and SAFE_MODE=0 it renders the capture-based protos/wrapper_values constants dump instead.',
  }),
  Object.freeze({
    id: 'wynfuscate-constants', label: 'wYnFuscate', toolKey: 'wynfuscate-constant-dumper', extension: '.lua', staticOnly: true,
    note: 'Static wYnFuscate constant-pool reconstruction for matching layouts; the sample is never executed.',
  }),
]);
const DUMPER_BY_ID = new Map(DUMPERS.map(dumper => [dumper.id, dumper]));
const SELECTABLE_BY_ID = new Map([...ENGINE_BY_ID, ...DUMPER_BY_ID]);

const RENAME = Object.freeze({
  id: 'rename', label: 'Rename', toolKey: 'rename', extension: '.lua',
  note: 'Uses the scope-aware Prometheus25 semantic Renamer to create a separate copy; inferred role labels are not recovered original names.',
});

module.exports = { ENGINES, ENGINE_BY_ID, DIRECT_ENGINES, DUMPERS, DUMPER_BY_ID, SELECTABLE_BY_ID, RENAME };
