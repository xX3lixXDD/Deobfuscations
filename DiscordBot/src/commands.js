'use strict';
const {firstUrl, urlsIn, sourceFromText, fencedCode} = require('./input-source');

const TOOLS = Object.freeze({
  '.loader': { key: 'loader', label: 'Loader Cracker', outputExtension: '.lua', outputNote: 'Experimental loader analysis; mapping and deobfuscation are unverified' },
  '.lbc': { key: 'luau-bytecode', label: 'Luau bytecode decompiler', outputExtension: '.luau', outputNote: 'Experimental static Luau bytecode decompilation; output is unverified' },
  '.luac': { key: 'luac', label: 'Lua bytecode decompiler', outputExtension: '.lua', outputNote: 'unluac output is unverified; supports compatible Lua bytecode, not Luau bytecode' },
  '.psu': { key: 'psu', label: 'PSU Deobfuscation', outputExtension: '.lua', outputNote: 'PSU candidate plus simulated Luau runtime observations; WASM is not an OS sandbox; names and behavior unverified' },
  '.ib2': { key: 'ironbrew2', label: 'IronBrew 2 (experimental)', outputExtension: '.lua', outputNote: 'Static narrow IronBrew 2.7 candidate, Lua 5.1; behavior unverified' },
  '.hec': { key: 'hercules', label: 'Hercules', outputExtension: '.lua', outputNote: 'Static Hercules VM/BytecodeEncoder deobfuscation; never executes Lua' },
  '.irv': { key: 'ironveil', label: 'IronVeil V1', outputExtension: '.lua', outputNote: 'Static IronVeil V1 deobfuscation; the input script is not executed' },
  '.azt': { key: 'azt', label: 'AZT (experimental)', outputExtension: '.txt', outputNote: 'Unverified static AST candidate; not original source' },
  '.phs': { key: 'phs1xo', label: 'PHS1XO (static)', outputExtension: '.lua', outputNote: 'Extracted literal payload; wrapper behavior and original source are unverified' },
  '.mnv': { key: 'mnv', label: 'MoonVeil v1.4.4 / 1.4.5 (experimental)', outputExtension: '.luau', outputNote: 'MoonVeil 1.x only. Reads the VM program by dumping it under a luau hook; output can be incomplete.' },
  '.mnv2': { key: 'mnv2', label: 'MoonVeil v2.x', outputExtension: '.lua', outputNote: 'MoonVeil 2.x only. Reads the instruction stream and writes the program back out as Lua source, proved by running it.' },
  '.eat': { key: 'eat', label: 'Eatfuscator (experimental)', outputExtension: '.txt', outputNote: 'Static unverified analysis or candidate; not complete source recovery.' },
  '.lph': { key: 'luraph', label: 'Luraph v14.3 / v14.7 (sandboxed) / v15.0 (experimental)', outputExtension: '.luau', outputNote: 'v14.7 uses the isolated larpcorrupt engine; output is experimental and unverified. v14.3 remains research-only; v15.0 is experimental.' },
  '.lurp': { key: 'luraph', label: 'Luraph version panel', outputExtension: '.luau', outputNote: 'Owner-only version detection and selection panel.' },
  '.xh': { key: 'xhider', label: 'XHider (experimental)', outputExtension: '.txt', outputNote: 'Unverified candidate or unchanged input; behavior not guaranteed.' },
  '.exf': { key: 'exfuscator', label: 'ExFuscator (partial)', outputExtension: '.lua', outputNote: 'Experimental partial static ExVM lift; Lua 5.2, not Luau' },
  '.exfenv': { key: 'exfenv', label: 'ExFuscator Env', outputExtension: '.luau', outputNote: 'Executes input in an isolated simulated environment; partial behavioral trace, not original source' },
  '.gofenv': { key: 'goofyenv', label: 'Goofyscator Environment Logger (experimental)', outputExtension: '.luau', outputNote: 'Partial simulated environment observation; protected inputs may stop before their payload' },
  '.gof14': { key: 'goofyenv', label: 'Goofy v14 Environment Logger', outputExtension: '.luau', outputNote: 'Partial simulated environment observation, not deobfuscated source' },
  '.gof': { key: 'goofy', label: 'Goofy', outputExtension: '.lua', outputNote: 'Reconstructs supported Goofy v11 formats' },
  '.lus': { key: 'luast', label: 'Luast Deobfuscation', outputExtension: '.luau', outputNote: 'Static Luast v1.0.x and selected v1.1.3 Level 1 shapes; partial results are rejected' },
  '.77': { key: 'f77', label: '77Fuscator', outputExtension: '.lua', outputNote: 'Experimental 77Fuscator 0.6.1 reconstruction; unliftable instructions are rejected' },
  '.77deobf': { key: 'f77', label: '77Fuscator', outputExtension: '.lua', outputNote: 'Experimental 77Fuscator 0.6.1 reconstruction; unliftable instructions are rejected' },
  '.decomplier': { key: 'decomplier', label: 'Decompiler plugins', outputExtension: '.lua', outputNote: 'Detects and deobfuscates supported inputs before matching a decompiler' },
  '.detect': { key: 'detect', label: 'Static detection', outputExtension: '.lua', outputNote: 'Static family identification, not deobfuscation' },
  '.deobf': { key: 'deobf', label: 'Deobfuscator selection', outputExtension: '.lua', outputNote: 'Choose a supported engine or the suggested detection' },
  '.lob': { key: 'luaobfuscator', label: 'LuaObfuscator Deobf', outputExtension: '.lua', outputNote: 'Static LuaObfuscator: selected Chaotic, BASIC GOOD and OBFUSCATE V1 wrappers; results unverified' },
  '.25ms': { key: '25ms', label: '25ms (experimental)', outputExtension: '.lua', outputNote: 'Runs the static Prometheus25 adapter and returns the exact raw engine output. No Renamer, anti-tamper stripping, runtime execution, or post-processing; source recovery is not established' },
  '.wyn': { key: 'wynfuscate', label: 'wYnFuscate Deobfuscator', outputExtension: '.lua', outputNote: 'Static wYnFuscate analysis; the input is never executed. Returns the recovered data as a valid Lua table (variant, plain strings, dispatch table shape, environment surface, trace stop) rather than a comment report. Pass --report for the annotated form. The encrypted body is never returned.' },
  '.wrd': { key: 'wearedevs', label: 'WeAreDevs Deobfuscator', outputExtension: '.lua', outputNote: 'Static WeAreDevs/Prometheus reconstruction; does not execute the script' },
  '.rename': { key: 'rename', label: 'Lua/Luau Rename + Format', outputExtension: '.lua', outputNote: 'Conservative renaming, formatting and syntax validation' },
  '.names': { key: 'namelogger', label: 'Runtime Luau Names Logger', outputExtension: '.json', outputNote: 'Runs in the isolated Logger Sandbox; reports observed function entries, calls and dynamically loaded source as partial evidence' },
  '.format': { key: 'format', label: 'Lua/Luau Formatter', outputExtension: '.lua', outputNote: 'Formatting only; names and logic are retained' },
  '.reconstruct': { key: 'reconstruct', label: 'Lua Reconstruction', outputExtension: '.lua', outputNote: 'Experimental local reconstruction, formatting and syntax validation' },
  '.msc': { key: 'moonsec', label: 'MoonSec V3', outputExtension: '.lua', outputNote: 'Locally deobfuscated and formatted Lua/Luau without AI' },
  '.ms3': { key: 'moonsec', label: 'MoonSec V3', outputExtension: '.lua', outputNote: 'Locally deobfuscated and formatted Lua/Luau without AI' },
  '.ms2': { key: 'moonsecv2', label: 'MoonSec V2', outputExtension: '.lua', outputNote: 'Experimental output; some MoonSec V2 variants are unsupported' },
  '.clyd': { key: 'clyde', label: 'Clyde V2', outputExtension: '.lua', outputNote: 'Static Clyde V2 output; input is not executed' },
  '.snv': { key: 'dump', label: 'SnowVeil Dumper', outputExtension: '.luau', outputNote: 'SnowVeil dump: wrapper anatomy, decoded payload slices and one bounded sandbox observation; not recovered source' },
  '.hook': { key: 'hook', label: 'Hook build (run it yourself)', outputExtension: '.luau', outputNote: 'The input with a logging block in front of it. Nothing is executed or recovered here: run this copy in the client where the script works, and every layer it decodes is printed, numbered and saved as hook-capture-N.lua when the executor has writefile. --plain keeps the readable logging block' },
  '.dump': { key: 'dump', label: 'Arena Env', outputExtension: '.luau', outputNote: 'Executes input in a simulated Roblox environment; output is a partial behavioral trace, not original source' },
  '.flc': { key: 'flc', label: 'Polsec / Fulcrum (dynamic recovery)', outputExtension: '.lua', outputNote: 'Runs the input in a simulated Luau state with a loop budget, records every dispatch step, and writes the branches it took back out as Lua with pure constants folded. Also lists the licence gate, decoded literals and host calls' },
  '.obs': { key: 'obscura', label: 'Obscura VM (static)', outputExtension: '.lua', outputNote: 'Static Obscura shape analysis: the family, the recovered strings and constants, and the bootstrap or loader fields. Nothing is decrypted, executed or lifted back into source' },
  '.obsc': { key: 'obscura', label: 'Obscura VM (static)', outputExtension: '.lua', outputNote: 'Static Obscura shape analysis: the family, the recovered strings and constants, and the bootstrap or loader fields. Nothing is decrypted, executed or lifted back into source' },
  '.rbx': { key: 'rbxlol', label: 'rbx.lol', outputExtension: '.lua', outputNote: 'Local analysis, semantic naming, formatting and syntax checks; critical data-flow defects are rejected' },
});

const { translations } = require('./i18n');
const HELP = Object.entries(translations.en).filter(([key]) => key.startsWith('help_cmd_')).map(([, value]) => value).join('\n');

const LABELS = {
  '.hec': /^Hercules\s*/i,
  '.msc': /^MoonSec\s*v?3\b\s*/i,
  '.ms3': /^MoonSec\s*v?3\b\s*/i,
  '.ms2': /^MoonSec\s*v?2\b\s*/i,
  '.clyd': /^Clyde\s*v?2\b\s*/i,
  '.dump': /^(?:(?:Environment\s+)?Dumper|Arena\s+Env)\b\s*/i,
  '.rbx': /^Rbx\.lol\b\s*/i,
  '.lob': /^LuaObfuscator(?:\s+Deobf)?\s*/i,
  '.77': /^77Fuscator(?:\s+Deobf)?\s*/i,
  '.77deobf': /^77Fuscator(?:\s+Deobf)?\s*/i,
  '.wrd': /^WeAreDevs(?:\s+Deobf)?\s*/i,
};

function parseCommand(content) {
  const text = String(content || '').trim();
  if (/^\.help(?:\s|$)/i.test(text)) {
    const page = /^\.help\s+(\d{1,2})\s*$/i.exec(text);
    return { kind: 'help', page: page ? Math.max(0, Number(page[1]) - 1) : 0 };
  }
  if (/^\.support\s*$/i.test(text)) return { kind: 'support' };
  // Informational commands: they never download, execute or decode anything.
  if (/^\.ping\s*$/i.test(text)) return { kind: 'ping' };
  if (/^\.status\s*$/i.test(text)) return { kind: 'status' };
  // `.dev on|off|status` parks the whole bot for everyone but its owner. It is
  // the one command that must keep working while it is on, so it is parsed like
  // any other and the handler decides who may use it.
  const dev = /^\.dev(?:\s+([\s\S]*))?$/i.exec(text);
  if (dev) {
    const action = String(dev[1] || '').trim().toLowerCase();
    if (!action) return { kind: 'dev', action: 'status' };
    if (!['on', 'off', 'status'].includes(action)) return { kind: 'dev', action, error: true };
    return { kind: 'dev', action };
  }
  // `.guard status|reset [@member]` is the administrator's view of the abuse
  // guard: it can lift a permanent block, so it is checked by the handler.
  const guard = /^\.guard(?:\s+([\s\S]*))?$/i.exec(text);
  if (guard) {
    const tokens = String(guard[1] || '').trim().split(/\s+/).filter(Boolean);
    const action = (tokens.shift() || '').toLowerCase();
    if (!action) return { kind: 'guard', action: 'status', target: null, error: false };
    if (!['status', 'reset'].includes(action)) return { kind: 'guard', action, target: null, error: true };
    const token = tokens.shift() || '';
    const mention = /^<@!?(\d{5,20})>$/.exec(token);
    const target = mention ? mention[1] : /^\d{5,20}$/.test(token) ? token : null;
    if (action === 'reset' && (!target || tokens.length)) return { kind: 'guard', action, target: null, error: true };
    if (action === 'status' && (token && !target || tokens.length)) return { kind: 'guard', action, target: null, error: true };
    return { kind: 'guard', action, target, error: false };
  }
  // `.emojis` manages the application's own emoji pack; it never touches an
  // attachment except the zip the user attaches to the message.
  if (/^\.decor(?:\s|$)/i.test(text)) {
    return { kind: 'decor', action: text.replace(/^\.decor\s*/i, '').trim() };
  }
  if (/^\.emojis(?:\s|$)/i.test(text)) return { kind: 'emojis', argument: text.replace(/^\.emojis\s*/i, '') };
  const match = /^(\.loader|\.decomplier|\.luac|\.lbc|\.psu|\.ib2|\.77deobf|\.hec|\.irv|\.gofenv|\.gof14|\.gof|\.azt|\.phs|\.mnv2|\.mnv|\.eat|\.lurp|\.lph|\.xh|\.exfenv|\.exf|\.lus|\.77|\.25ms|\.detect|\.deobf|\.wrd|\.lob|\.rename|\.names|\.format|\.reconstruct|\.msc|\.ms3|\.ms2|\.clyd|\.obs|\.obsc|\.hook|\.dump|\.snv|\.rbx|\.wyn|\.flc|\.get)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return null;
  const command = match[1].toLowerCase();
  let remainder = (match[2] || '').trim();
  if (command === '.get') {
    // `--raw` keeps the exact one-request behavior; --key is passed only to
    // the Obscura Fetcher and is never included in the request URL or logs.
    let target=remainder,scriptKey='';
    const keyOption=/^--key(?:=|\s+)([^\s]+)(?:\s+|$)/i.exec(target);
    if(keyOption){scriptKey=keyOption[1];target=target.slice(keyOption[0].length).trim();}
    const raw = /(?:^|\s)--raw\s*$/i.test(target);
    if(raw)target=target.replace(/(?:^|\s)--raw\s*$/i,'').trim();
    const url=firstUrl(target)||(/^\d{6,25}$/.test(target)?`https://api.obscuravm.com/scripts/${target}`:null);
    return {kind:'get',command,raw,url,text:target,scriptKey,tool:{key:'get',label:'Roblox HTTP'}};
  }
  if (LABELS[command]) remainder = remainder.replace(LABELS[command], '').trim();
  let runtime, exploreEvents = false, trace = false, profile, scheduler, executor, explicitLegacy = false, rawGoofy = false, rawGoofyEnv = false, dumpCompat = false, snvClean = false, snvBehavior = false, wynReport = false, luraphStatic = false, flcDeep = false,
    flcAll = false, hookPlain = false;
  let eatSeed, eatLayout, eatProfile, eatSeedScan;
  if (command === '.eat') {
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token) return {kind:'invalid', message:'Invalid Eatfuscator option.'};
      const seedMatch = /^--seed=(0|[1-9][0-9]{0,9})$/.exec(token[1]);
      const layoutMatch = /^--layout=([0-3],[0-3],[0-3],[0-3])$/.exec(token[1]);
      const profileMatch = /^--profile=(0\.51\.1|legacy)$/.exec(token[1]);
      const scanMatch = /^--seed-scan=(0|[1-9][0-9]{0,8})$/.exec(token[1]);
      if (seedMatch && eatSeed === undefined && Number(seedMatch[1]) <= 0xffffffff) eatSeed = Number(seedMatch[1]);
      else if (layoutMatch && eatLayout === undefined && new Set(layoutMatch[1].split(',')).size === 4) eatLayout = layoutMatch[1];
      else if (profileMatch && eatProfile === undefined) eatProfile = profileMatch[1];
      else if (scanMatch && eatSeedScan === undefined && Number(scanMatch[1]) >= 65536 && Number(scanMatch[1]) <= 67108864) eatSeedScan = Number(scanMatch[1]);
      else return {kind:'invalid', message:'Invalid Eatfuscator option.'};
      remainder = remainder.slice(token[0].length).trim();
    }
    if (eatSeed === undefined && eatLayout !== undefined) return {kind:'invalid', message:'--layout requires --seed=N.'};
    if (eatSeed !== undefined && eatSeedScan !== undefined) return {kind:'invalid', message:'--seed-scan is for seedless files; drop --seed=N.'};
  }
  const exfFlags = [];
  let exfEnv = false, exfEnvCompat = false;
  if (command === '.exf' || command === '.deobf') {
    const names = new Set(['decoy', 'opaque', 'resolve', 'branches', 'unflatten', 'states', 'upvalues', 'loops', 'numeric-loops', 'linear', 'block-constants', 'deadcode', 'barrier', 'expressions', 'format', 'entry', 'close']);
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token || exfFlags.length >= 20) return {kind:'invalid', message:'Invalid ExFuscator option.'};
      const flag = token[1];
      if (flag === '--env' && command === '.exf' && !exfEnv) {
        exfEnv = true;
        remainder = remainder.slice(token[0].length).trim();
        continue;
      }
      const quarantined = flag.startsWith('--quarantine=') ? flag.slice(13).split(',') : null;
      if (!(flag === '--report' || (flag.startsWith('--no-') && names.has(flag.slice(5))) ||
            (quarantined && quarantined.every(name => names.has(name))))) {
        return {kind:'invalid', message:`Invalid ExFuscator option: ${flag}`};
      }
      exfFlags.push(flag);
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (['.gofenv', '.gof14'].includes(command) && /^--raw(?:\s|$)/i.test(remainder)) {
    rawGoofyEnv = true;
    remainder = remainder.replace(/^--raw(?:\s+|$)/i, '').trim();
  }
  if (command === '.gof' && /^--raw(?:\s|$)/i.test(remainder)) {
    rawGoofy = true;
    remainder = remainder.replace(/^--raw(?:\s+|$)/i, '').trim();
  }
  if (command === '.exfenv') {
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token) return {kind:'invalid', message:'Invalid ExFuscator Env option.'};
      if (token[1] === '--explore' && !exploreEvents) exploreEvents = true;
      else if (token[1] === '--compat' && !exfEnvCompat) exfEnvCompat = true;
      else return {kind:'invalid', message:'Invalid or repeated ExFuscator Env option.'};
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (command === '.hook') {
    // --plain hands back the readable logger block instead of the generated one.
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token || token[1] !== '--plain' || hookPlain) {
        return { kind: 'invalid', message: '.hook takes --plain (the readable logger block) or nothing: attach the file, or give its URL.' };
      }
      hookPlain = true;
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (command === '.lph') {
    // --static reads the wrapper instead of running a capture backend.
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token || luraphStatic || token[1] !== '--static') return { kind: 'invalid', message: 'Invalid or repeated Luraph option. Only --static is accepted.' };
      luraphStatic = true;
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (command === '.flc') {
    // --deep spends more time in the wrapper: a bigger loop budget and a longer
    // wall clock, for a file that needs more steps before its path settles.
    // --all appends the wrapper's whole dispatch table — every state block of
    // every fetch site — to the same file.
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      const flag = token && token[1];
      if (!token || (flag !== '--deep' && flag !== '--all')
        || (flag === '--deep' && flcDeep) || (flag === '--all' && flcAll)) {
        return { kind: 'invalid', message: 'Invalid or repeated Polsec option. Only --deep and --all are accepted.' };
      }
      if (flag === '--deep') flcDeep = true;
      else flcAll = true;
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (command === '.wyn') {
    // Default output is recovered data as Lua. --report asks for the annotated
    // prose form instead.
    while (remainder.startsWith('--')) {
      const token = /^(--[^\s]+)(?:\s+|$)/.exec(remainder);
      if (!token || wynReport || token[1] !== '--report') return { kind: 'invalid', message: 'Invalid or repeated wYnFuscate option. Only --report is accepted.' };
      wynReport = true;
      remainder = remainder.slice(token[0].length).trim();
    }
  }
  if (command === '.dump' || command === '.snv') {
    if (command === '.snv') runtime = 'luau';
    for (;;) {
      const mode = /^--(luau|legacy|explore|trace|profile|scheduler|compat|clean|behavior|executor)(?:=([^\s]+)|\s+|$)/i.exec(remainder);
      if (!mode) break;
      const flag = mode[1].toLowerCase();
      const inlineValue = mode[2];
      remainder = remainder.slice(mode[0].length).trim();
      if (flag === 'clean') { if (command !== '.snv' || inlineValue || snvClean) return {kind:'invalid', message:'Invalid or repeated --clean option'}; snvClean = true; }
      else if (flag === 'behavior') { if (command !== '.snv' || inlineValue || snvBehavior) return {kind:'invalid', message:'Invalid or repeated --behavior option'}; snvBehavior = true; }
      else if (flag === 'compat') { if (inlineValue || dumpCompat) return {kind:'invalid', message:'Invalid or repeated --compat option'}; dumpCompat = true; }
      else if (flag === 'explore') { if (inlineValue) return {kind:'invalid', message:'--explore does not take a value'}; exploreEvents = true; }
      else if (flag === 'trace') { if (inlineValue) return {kind:'invalid', message:'--trace does not take a value'}; trace = true; }
      else if (flag === 'luau' || flag === 'legacy') { if (inlineValue) return {kind:'invalid', message:`--${flag} does not take a value`}; runtime = flag; if (flag === 'legacy') explicitLegacy = true; }
      else {
        const value = inlineValue ? null : /^([^\s]+)(?:\s+|$)/.exec(remainder);
        if (!inlineValue && !value) return {kind: 'invalid', message: `--${flag} requires a value`};
        const selected = inlineValue || value[1];
        if (flag === 'profile') profile = selected;
        else if (flag === 'executor') {
          // A client name is echoed into a trace comment, so it is limited to what a
          // product name is made of; the environment validates it again on the way in.
          if (executor !== undefined) return {kind:'invalid', message:'--executor was given more than once'};
          if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(selected)) return {kind:'invalid', message:'An executor name uses letters, digits, spaces, dot, dash and underscore (24 characters at most)'};
          if (/^arena env$/i.test(selected)) return {kind:'invalid', message:'Arena Env is this simulator; name the client the file expects, for example --executor Delta'};
          executor = selected;
        }
        else scheduler = selected;
        if (value) remainder = remainder.slice(value[0].length).trim();
      }
    }
    if (command === '.snv' && exploreEvents) return {kind:'invalid', message:'Use .dump --explore for synthetic callback comments; .snv removes comments'};
    if (snvClean && trace) return {kind:'invalid', message:'--clean cannot be combined with --trace'};
    if (command === '.snv' && explicitLegacy) return {kind:'invalid', message:'.snv requires Luau; --legacy is not supported'};
    if (snvBehavior && trace) return {kind:'invalid', message:'--behavior cannot be combined with --trace'};
    if (command === '.snv' && dumpCompat && !snvBehavior && !trace) return {kind:'invalid', message:'--compat applies to --behavior runs; add --behavior, or use --trace for JSON'};
    if (command === '.snv' && snvClean && !snvBehavior) return {kind:'invalid', message:'--clean applies to --behavior runs; the default dump keeps its comments'};
    if (command === '.snv' && !snvBehavior && profile) return {kind:'invalid', message:'--profile applies to --behavior runs; add --behavior'};
    if (command === '.snv' && !snvBehavior && scheduler) return {kind:'invalid', message:'--scheduler applies to --behavior runs; add --behavior'};
    if (command === '.snv' && remainder.startsWith('--')) return {kind:'invalid', message:'Invalid SnowVeil Dumper option'};
    if ((trace || profile || scheduler || dumpCompat || executor) && explicitLegacy) return {kind: 'invalid', message: 'trace, profile, scheduler, compat and executor options require the Luau runtime; remove --legacy'};
    if (trace || profile || scheduler || dumpCompat || executor) runtime = 'luau';
  }
  return { kind: 'tool', command, tool: TOOLS[command], remainder, ...(luraphStatic ? {luraphStatic:true} : {}), ...(eatSeed !== undefined ? {eatSeed, eatLayout} : {}), ...(eatProfile ? {eatProfile} : {}), ...(eatSeedScan ? {eatSeedScan} : {}), ...(exfFlags.length ? {exfFlags} : {}), ...(exfEnv ? {exfEnv:true} : {}), ...(exfEnvCompat ? {exfEnvCompat:true} : {}), ...(dumpCompat ? {dumpCompat:true} : {}), ...(snvClean ? {snvClean:true} : {}), ...(snvBehavior ? {snvBehavior:true} : {}), ...(wynReport ? {wynReport:true} : {}), ...(flcDeep ? {flcDeep:true} : {}), ...(flcAll ? {flcAll:true} : {}), ...(hookPlain ? {hookPlain:true} : {}), ...(rawGoofy ? {rawGoofy: true} : {}), ...(rawGoofyEnv ? {rawGoofyEnv: true} : {}), ...(runtime ? { runtime } : {}), ...(exploreEvents ? { exploreEvents: true } : {}), ...(trace ? {trace: true} : {}), ...(profile ? {profile} : {}), ...(scheduler ? {scheduler} : {}), ...(executor ? {executor} : {}) };
}

function extractHttpsUrls(text) {
  return urlsIn(text);
}

function attachmentsOf(message) {
  return Array.from(message?.attachments?.values?.() || []);
}

function replySource(replyMessage) {
  const text = String(replyMessage?.content || '');
  if (!text.trim()) return null;
  if (/https?:\/\//i.test(text) && !extractHttpsUrls(text).length) {
    throw new Error('Only HTTPS links are accepted; this reply contains another kind of link.');
  }
  return sourceFromText(text);
}

function resolveInputChoice(message, parsed, repliedMessage = null) {
  const attachments = [...attachmentsOf(message), ...attachmentsOf(repliedMessage)];
  const fenced = parsed.command === ".loader" ? fencedCode(parsed.remainder) : null;
  const commandSource = fenced?.code ? {kind:"code", code:fenced.code, from:"code-block"} : sourceFromText(parsed.remainder);
  const repliedSource = replySource(repliedMessage);
  if (attachments.length > 1) throw new Error('Attach only one file per request.');
  if (attachments.length === 1) {
    if (commandSource || repliedSource) throw new Error('Attach one file or send one direct HTTPS URL, not both.');
    return { kind: 'attachment', attachment: attachments[0] };
  }
  const chosen = commandSource || repliedSource;
  if (chosen && chosen.kind === 'url-many') {
    throw new Error(`Send one HTTPS URL: that text contains ${chosen.count} links.`);
  }
  if (!chosen) {
    throw new Error('Attach one file, send one HTTPS URL, paste Lua in a code block, or reply to a message that has one of them.');
  }
  return chosen;
}

module.exports = { HELP, TOOLS, extractHttpsUrls, parseCommand, replySource, resolveInputChoice };
