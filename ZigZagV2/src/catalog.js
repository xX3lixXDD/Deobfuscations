'use strict';

const ENGINES = Object.freeze([
  Object.freeze({
    id: 'hercules', label: 'Hercules', toolKey: 'hercules',
    extension: '.lua', note: 'Primary static engine. Uses Hercules VM Decompiler v2 by default and automatically normalizes synthetic names; optional Name Logger observations are never attached.',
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

const DUMPERS = Object.freeze([
  Object.freeze({
    id: 'luraph-constants', label: 'Luraph', toolKey: 'luraph-static', extension: '.json', staticOnly: true,
    note: 'Luraph v14.7 constants capture runs in the same fail-closed OS sandbox as .lurp when SAFE_MODE=0; SAFE_MODE=1 keeps the non-executing wrapper inventory. v14.8 capture is unsupported.',
  }),
  Object.freeze({
    id: 'wynfuscate-constants', label: 'wYnFuscate', toolKey: 'wynfuscate-constant-dumper', extension: '.lua', staticOnly: true,
    note: 'Static wYnFuscate constant-pool reconstruction for matching layouts; the sample is never executed.',
  }),
  Object.freeze({
    id: 'arena-env-logger', label: 'Logger', toolKey: 'dump', extension: '.luau', runtime: true,
    note: 'Runs Logger in its isolated runtime. It records observed behavior, not recovered original source; SAFE_MODE=0 is required.',
  }),
]);
const DUMPER_BY_ID = new Map(DUMPERS.map(dumper => [dumper.id, dumper]));
const SELECTABLE_BY_ID = new Map([...ENGINE_BY_ID, ...DUMPER_BY_ID]);

const RENAME = Object.freeze({
  id: 'rename', label: 'Rename', toolKey: 'rename', extension: '.lua',
  note: 'Uses the scope-aware Prometheus25 semantic Renamer to create a separate copy; inferred role labels are not recovered original names.',
});

module.exports = { ENGINES, ENGINE_BY_ID, DUMPERS, DUMPER_BY_ID, SELECTABLE_BY_ID, RENAME };
