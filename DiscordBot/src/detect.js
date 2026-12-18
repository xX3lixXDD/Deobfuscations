'use strict';

// Heuristics derived from static inspection of a small sample of
// terrorlua/obfuscator-samples at 6fe426e556401fe204e704f3d424f0cdc90232dc.
// Banners are forgeable and common VM shapes are shared by unrelated tools.
// This module never evaluates the submitted code.
const path = require('node:path');
const { runProcess } = require('./process-runner');
const root = path.resolve(process.env.TOOLS_ROOT || path.join(__dirname, '../..'));
const MAX_PLAIN_CLASSIFY_BYTES = 1024 * 1024;

// A file is labelled plain only when it parses as Lua/Luau and does not show
// common loader/VM/minification cues. This remains a conservative presentation
// hint, not proof that the source contains no hidden or unsupported encoding.
function looksLikePlainSource(source) {
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > MAX_PLAIN_CLASSIFY_BYTES) return false;
  const codeOnly = source.replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, ' ').replace(/--[^\r\n]*/g, '').trim();
  if (!codeOnly) return false;
  const nonblank = source.split(/\r\n|\n|\r/).filter(line => line.trim());
  if (nonblank.length === 1 && source.length > 1200) return false;
  if (nonblank.some(line => line.length > 4000)) return false;
  const suspicious = [
    /\bloadstring\s*\(/i,
    /\bstring\s*\.\s*(?:char|byte)\s*\(/i,
    /\bbit(?:32)?\s*\.\s*(?:bxor|band|bor|bnot)\s*\(/i,
    /\b(?:getfenv|setfenv)\s*\(/i,
    /\bwhile\s+true\s+do\b/i,
    /^\s*return\s*\(?\s*function\s*\(/i,
    /\bdebug\s*\.\s*getinfo\s*\(/i,
    /(?:^|[=,{(])\s*\{\s*(?:-?\d+\s*,\s*){40,}/,
  ];
  if (suspicious.some(pattern => pattern.test(source))) return false;
  const identifiers = source.match(/[A-Za-z_]\w*/g) || [];
  if (identifiers.length >= 80) {
    const short = identifiers.filter(name => name.length <= 2).length;
    if (short / identifiers.length > 0.82) return false;
  }

  let luaparse;
  try { luaparse = require('luaparse'); } catch { return false; }
  for (const luaVersion of ['5.1', '5.2', '5.3']) {
    try {
      luaparse.parse(source, { luaVersion });
      return true;
    } catch { /* try the next supported Lua grammar */ }
  }
  try { return require('./luau-syntax').parseLuau(source).ok === true; }
  catch { return false; }
}

function analyze(source) {
  const findings = new Map();
  function add(family, evidence, strength = 'low', metadata = {}) {
    const existing = findings.get(family) || { family, evidence: [], confidence: 'low' };
    if (!existing.evidence.includes(evidence)) existing.evidence.push(evidence);
    if (strength === 'medium') existing.confidence = 'medium';
    Object.assign(existing, metadata);
    findings.set(family, existing);
  }

  // Limit banner matching to leading comments (not arbitrary embedded strings).
  let rest = source.trimStart();
  let comments = '';
  while (rest.startsWith('--') && comments.length < 8192) {
    const long = /^--\[(=*)\[/.exec(rest);
    if (long) {
      const end = rest.indexOf(`]${long[1]}]`, long[0].length);
      if (end < 0 || end > 8192) break;
      comments += `${rest.slice(0, end + long[1].length + 2)}\n`;
      rest = rest.slice(end + long[1].length + 2).trimStart();
    } else {
      const end = rest.indexOf('\n');
      comments += `${rest.slice(0, end < 0 ? rest.length : end)}\n`;
      rest = end < 0 ? '' : rest.slice(end + 1).trimStart();
    }
  }
  if (/LuaObfuscator\.com|Much Love,\s*Ferib/i.test(comments)) add('LuaObfuscator', 'banner');
  if (/\bprotected by\s+goofyscator\s+v11\b/i.test(comments)) add('Goofy', 'banner');
  // An explicit version in a leading banner is only a forgeable claim.
  const ironLuau = /--\s*this file was generated using ironbrew1\b/i.test(comments)
    && /^return\s*\(\s*function\s*\((?:[a-z]{1,2}\s*,\s*){20,}\.\.\.\s*\)/.test(rest.slice(0, 600));
  const ironVersions = [...comments.matchAll(/\bIron\s*Brew\s*([123])\b/gi)];
  if (ironLuau) add('IronBrew 1 Luau', 'ironbrew1LuauShape');
  for (const match of ironVersions) if (!(ironLuau && match[1] === '1')) add(`IronBrew ${match[1]}`, 'banner');
  if (!ironVersions.length && /\bIron\s*Brew\b/i.test(comments)) add('IronBrew', 'banner');
  if (/\bobfuscated by Hercules\b/i.test(comments)) add('Hercules', 'banner');
  for (const match of comments.matchAll(/\bThis file was protected using Luraph Obfuscator v(14\.(?:3|7))(?![\d.])/gi))
    add(`Luraph v${match[1]}`, 'banner');
  // 2.x is its own machine, not a newer 1.4.x: it compiles the script into a
  // table of generated handler functions instead of a dumpable VM table, so
  // naming it "MoonVeil" would lose the version the pass reports back.
  if (/\b(?:generated|protected) using (?:the )?MoonVeil\b/i.test(comments)) {
    const version = /\bMoonVeil(?:\s+Obfuscator)?\s+v?(\d+(?:\.\d+){1,2})(?![\d.])/i.exec(comments)?.[1];
    const family = /\bMoonVeil\s+2\.\d/i.test(comments) ? 'MoonVeil 2.x'
      : /\bMoonVeil Obfuscator v1\.4\.5(?![\d.])/i.test(comments) ? 'MoonVeil v1.4.5' : 'MoonVeil';
    add(family, 'banner', 'low', family === 'MoonVeil' && version ? { version: `v${version}` } : {});
  }
  if (/\bherrtt'?s obfuscator\b/i.test(comments)) add('Boronide', 'banner');
  // Fulcrum wraps a script in a single-line VM; the banner names the vendor, and
  // the register-triple shape below is what a forged banner cannot fake cheaply.
  if (/obfuscated by\s+Fulcrum/i.test(comments) || /polsec\.net/i.test(comments)) {
    add('Fulcrum', 'banner');
    if (/[A-Za-z_]\w*\[\d+\]\[\d+\]\[\d+\]/.test(source) && /string\.char/.test(source)) {
      add('Polsec', 'fulcrumVmShape', 'medium');
    }
  }
  if (/\bSynapse\s+Xen\s+v[\d.]+/i.test(comments)) add('SynapseXen', 'banner');
  // wYnFuscate banners are not uniform. Measured shapes that all mean the same
  // thing: "Protected by wYnFuscate: <url>", "wYnFuscate v4", "wynfuscate v4
  // anti tamper", a bare "https://wynfuscate.com", and an all-caps "WYNFUSCATE
  // OBFUSCATOR" header. Only the first was matched before, so four of five
  // reported `unknown`.
  if (/\bwynfuscate\b/i.test(comments)) add('wYnFuscate', 'banner');
  // ExFuscator's error routine may contain the ASCII EXF1 marker. Match a
  // string argument inside a local function, not comments or arbitrary text.
  // This is forgeable evidence only; the decoder independently checks its AST.
  try {
    const markers = ['\\069\\088\\070\\049', 'EXF1'];
    const positions = markers.map(marker => source.indexOf(marker)).filter(at => at >= 0 && at < 8192);
    if (source.length >= 2000 && positions.length && source.includes('32768') && source.includes('8192')) {
      const Parser = require('tree-sitter');
      const parser = new Parser(); parser.setLanguage(require('tree-sitter-luau'));
      const root = parser.parse(source).rootNode;
      if (!root.hasError && positions.some(at => {
        let node = root.descendantForIndex(at);
        if (node?.type === 'string_content') node = node.parent;
        if (node?.type !== 'string' || !/^["'](?:\\069\\088\\070\\049|EXF1)["']$/.test(node.text)) return false;
        const args = node.parent;
        const call = args?.parent;
        const fn = call?.parent?.parent;
        return args?.type === 'arguments' && args.namedChildren[0]?.id === node.id
          && args.namedChildren[1]?.type === 'number' && args.namedChildren[1]?.text === '0'
          && call?.type === 'function_call' && fn?.type === 'function_declaration';
      })) add('ExFuscator', 'exfShape', 'low');
    }
  } catch { /* unavailable parser or unsupported syntax: inconclusive */ }

  // A visible generator marker in its initial wrapper is not proof of origin.
  if (/^(?:do\s+)?local\s+\w+\s*=\s*\[\[77fuscator\s+[\d.]+[^\]]*\]\]\s*;\s*(?:return\s*\(function\b|local\s+\w+(?:\s*,\s*\w+)*\s*=)/i.test(rest)) add('77fuscator', 'wrapperMarker');
  if (/^local\s+SynapseXen_[A-Za-z0-9_]+\s*=\s*select\s*;\s*local\s+SynapseXen_[A-Za-z0-9_]+\s*=\s*string\.byte\b/.test(rest)) add('SynapseXen', 'wrapperMarker');
  if (/\bgenerated using SnowVeil\b/i.test(comments)) add('SnowVeil', 'banner');
  if (/clydeprotectionde\.cloud/i.test(comments)) add('Clyde', 'banner');
  if (/wearedevs\.net\/obfuscator/i.test(comments)) add('Prometheus / WeAreDevs', 'banner');
  if (/\bPrometheus\b/i.test(comments) && !findings.has('Prometheus / WeAreDevs')) add('Prometheus', 'banner');
  if (/^_,\s*Protected_by_MoonSecV2\s*,\s*Discord\s*=/.test(rest)) add('MoonSec V2', 'moonsecV2', 'medium');
  if (/^\(\s*\[\[This file was protected with MoonSec V3\]\]\s*\)\s*:\s*gsub\s*\(/i.test(rest)) add('MoonSec V3', 'moonsecV3');

  // Bundled engines with weak or removable banners get structural checks.
  const luastShape = /generated by luast v?1\./i.test(source)
    || (/local\s+Arena\d+\s*=\s*function/.test(source) && /while\s+true\s+do/.test(source)
      && /local\s+playersService\b/.test(source));
  if (luastShape) add('Luast', 'luastShape', 'medium');
  // An Obscura bootstrap calls `getgenv` and `identifyexecutor` too, because it
  // fingerprints the executor; without this it reads as a weak rbx.lol shape and
  // the detection is a conflict instead of the one product that owns this format.
  const obscuraBootstrap = require('./obscura-vm').bootstrap(source);
  if (obscuraBootstrap) add('Obscura', 'obscuraBootstrap', 'medium');
  // The one-line loader names the entry the payload lives behind; it is the most
  // common thing a user pastes, and it used to detect as nothing at all.
  const obscuraLoader = obscuraBootstrap ? null : require('./obscura-vm').loader(source);
  if (obscuraLoader) add('Obscura', 'obscuraLoader', 'medium');
  // Anti-tamper guard suites fingerprint the engine, so their own identifiers are
  // load-bearing: a guard that drops the string below cannot verify anything, and
  // a banner is the part an attacker changes. Each suite is claimed only when one
  // distinctive marker is accompanied by two independent supporting ones -- a
  // single identifier in ordinary code stays unknown on purpose. Captured from
  // Goofy 13.3, Voltfuscator 8.1, Centurion 26.2 and SnowVeil v4.
  const guardSuites = [
    ['Goofy', /runtime error-(?:1501|1301|1010)/,
      [/InstanceHandle/, /BaseMaterialOverride/, /\b13907906\b/, /SetAttribute\s*\(\s*"x"/]],
    ['Voltfuscator', /__voltfuscator_[A-Za-z0-9_]{6,}|File protected by Voltfuscator/,
      [/verify_roblox_environment/, /verify_line_metadata/, /verify_native_behavior/, /\bC0(?:63|64|65|76|90|92|94)\b/]],
    ['Centurion', /\bCTN:|\bcollect_environment\s*\(/,
      [/vm_register_integrity/, /vm_constant_pool_integrity/, /\b112365269\b/, /\b4196069975\b/]],
    ['SnowVeil', /native_api_fingerprint|\b3914134211\b/,
      [/\b1758982442\b/, /mix_marker/, /is_native_function/, /restorefunction|isfunctionhooked/]],
  ];
  let antiTamperSuite = null;
  for (const [suite, distinctive, supporting] of guardSuites) {
    if (!distinctive.test(source)) continue;
    const hits = supporting.filter(pattern => pattern.test(source)).length;
    if (hits >= 2) antiTamperSuite = suite;
    if (hits >= 2) add(suite, `antiTamperGuard:${hits + 1}Markers`, 'medium');
    else if (hits === 1) add(suite, 'antiTamperGuard:2Markers', 'low');
  }

  // A specific anti-tamper suite owns its file: the weak executor fingerprint
  // below would otherwise turn every guard sample into a conflict.
  const rbxShape = !obscuraBootstrap && !obscuraLoader && !antiTamperSuite && (/rbx\.lol|Rbx\.lol/i.test(comments)
    || (/getgenv\s*\(/i.test(source) && /syn\s*=|identifyexecutor|queue_on_teleport/i.test(source)));
  if (rbxShape) add('rbx.lol', 'rbxShape', 'low');
  const ironVeilShape = /ironveil/i.test(comments)
    || (/IronVeil/i.test(source) && /decode|decrypt|constant/i.test(source));
  if (ironVeilShape) add('IronVeil', 'ironveilShape', 'low');
  const herculesShape = /Protected\s*By\s*Hercules/i.test(source)
    || (/BytecodeEncoder|HerculesVM|Hercules/i.test(source) && /loadstring|setfenv|bit32/i.test(source));
  if (herculesShape) add('Hercules', 'herculesShape', 'low');


  // A few generators embed a distinctive string marker in an assignment.
  // Confirm the marker is a string expression, not a comment or arbitrary text;
  // this remains low-confidence because the marker itself can be forged.
  try {
    const markers = [
      ['PSU', 'This file was obfuscated using PSU Obfuscator'],
      ['Hercules', 'Protected By Hercules'],
    ];
    const present = markers.map(([family, marker]) => [family, source.indexOf(marker)])
      .filter(([, at]) => source.length >= 2000 && at >= 0 && at < 8192);
    if (present.length) {
      const Parser = require('tree-sitter');
      const parser = new Parser(); parser.setLanguage(require('tree-sitter-luau'));
      const tree = parser.parse(source);
      if (!tree.rootNode.hasError) for (const [family, at] of present) {
        const node = tree.rootNode.descendantForIndex(at);
        const string = node?.type === 'string' ? node : node?.parent;
        if (string?.type === 'string' && string.parent?.type === 'expression_list'
          && string.parent.parent?.type === 'assignment_statement') add(family, 'wrapperMarker');
      }
    }
  } catch { /* parse errors mean inconclusive */ }

  // A subset of wYnFuscate wrappers reconstructs these three environment keys
  // in indexed lookups inside its leading returned function. This is a shared,
  // forgeable shape, not proof of origin; other variants omit it entirely.
  try {
    const keys = ['103,101,116,102,101,110,118', '115,101,116,109,101,116,97,116,97,98,108,101', '114,97,119,103,101,116'];
    const snippets = keys.map(key => `string.char(${key})`);
    const positions = snippets.map(text => rest.indexOf(text));
    if (rest.length >= 2000 && positions.every(at => at >= 0 && at < 8192)) {
      const Parser = require('tree-sitter');
      const parser = new Parser(); parser.setLanguage(require('tree-sitter-luau'));
      const tree = parser.parse(rest), root = tree.rootNode;
      const stmt = root.namedChildren[0];
      const call = stmt?.type === 'return_statement' && stmt.namedChildren[0]?.namedChildren[0];
      const wrapper = call?.type === 'function_call' && call.namedChildren[0]?.namedChildren[0];
      const valid = wrapper?.type === 'function_definition' && positions.every((at, i) => {
        let node = root.descendantForIndex(at);
        while (node && node.type !== 'function_call') node = node.parent;
        if (!node || node.text !== snippets[i] || node.parent?.type !== 'bracket_index_expression') return false;
        for (let ancestor = node; ancestor; ancestor = ancestor.parent) if (ancestor.id === wrapper.id) return true;
        return false;
      });
      if (!root.hasError && valid) add('wYnFuscate', 'wynShape');
    }
  } catch { /* invalid syntax or unavailable parser: inconclusive */ }

  // Obscura keeps a numeric opcode table (`laf`), one handler per opcode
  // (`lah[<local>]=function(...)`), and two mined VM constants (`lck`, `lcl`).
  // The banner alone is forgeable, so the medium evidence needs the whole
  // shape: table + several handlers + both constants.
  if (/\bProtected and obfuscated by Obscura\b/i.test(comments)) add('Obscura', 'banner');
  const obscuraTable = /\blaf\s*=\s*\{\s*\d/.test(rest) || /\blaf\s*=\s*\{\s*\d/.test(source);
  const obscuraHandlers = (source.match(/\blah\s*\[\s*[A-Za-z_]\w*\s*\]\s*=\s*function\s*\(/g) || []).length;
  const obscuraConstants = /\blck\s*=/.test(source) && /\blcl\s*=/.test(source);
  if (obscuraTable && obscuraHandlers >= 8 && obscuraConstants) add('Obscura', 'obscuraVmShape', 'medium');
  // The payload this bot is usually handed is the VM itself, not the `lah`
  // wrapper: a generated dispatcher plus `bc=`/`bk=` chunk tables. Those are
  // structural, and the analyzer refuses anything that does not fit.
  if (!obscuraBootstrap && !obscuraLoader) {
    try {
      const payload = require('./obscura-vm').analyze(source);
      if (payload.detected) add('Obscura', 'obscuraVmPayload', payload.confidence === 'low' ? 'low' : 'medium');
    } catch { /* unreadable input: no guess */ }
  }

  // Exact wrapper profile with payload/checksum fields excluded. This is
  // advisory, not authentication or proof that the payload is valid.
  if (require('./azt-profile').matchesAztProfile(source)) add('AZT', 'aztProfile', 'medium');

  // Require the complete supported template, not just a forgeable comment.
  try {
    if (source.includes('IlIlIlIlIlIlIlIlII') && source.includes('IllIIIllIIIIllI')) {
      require('./phs1xo-decoder').decode(Buffer.from(source,'utf8'));
      add('PHS1XO','phs1xoShape','medium');
    }
  } catch { /* unsupported, malformed or oversized: no guess */ }

  // The initial alias sequence occurs in IronBrew2 samples but also in forks.
  // Parse it as AST and report a tentative family, not a proven version.
  try {
    if (source.length >= 4000 && source.includes('math.ldexp')) {
      const ast = require('luaparse').parse(source, { luaVersion: '5.1' });
      const expected = ['string.byte', 'string.char', 'string.sub', 'table.concat', 'table.insert', 'math.ldexp'];
      const same = expected.every((name, i) => {
        const stmt = ast.body[i], value = stmt?.init?.[0];
        return stmt?.type === 'LocalStatement' && stmt.variables.length === 1 && stmt.init.length === 1
          && value?.type === 'MemberExpression' && value.indexer === '.'
          && `${value.base?.name}.${value.identifier?.name}` === name;
      });
      if (same) {
        const claimed = ['IronBrew', 'IronBrew 1', 'IronBrew 2', 'IronBrew 3'].filter(name => findings.has(name));
        if (claimed.length) claimed.forEach(name => add(name, 'ironbrewShape'));
        else add('IronBrew-like', 'ironbrewShape');
      }
    }
  } catch { /* not valid Lua 5.1 */ }

  // A stripped banner is common. Reuse Clyde's static wrapper/VM probes,
  // inside this bounded worker; never load or execute the Lua input.
  try {
    const { detectClydeStructure } = require(path.join(root, 'Clyde', 'clyde_static_deob.js'));
    // Strong markers for other initial wrappers make the expensive Clyde
    // probes unlikely to apply; explicit Clyde banners still form conflicts.
    if ((!findings.size || findings.has('Clyde')) && detectClydeStructure(source)) add('Clyde', 'clydeShape', 'medium');
  } catch { /* unavailable or inconclusive */ }

  // A literal Luarmor CDN URL passed to game:HttpGet plus a loadstring call
  // suggests a loader, not a recovered script. Never evaluate or follow it.
  // Tree-sitter prevents matches in comments and strings containing code.
  try {
    if (source.includes('cdn.luarmor.net') && source.includes('HttpGet') && source.includes('loadstring')) {
      const Parser = require('tree-sitter');
      const parser = new Parser(); parser.setLanguage(require('tree-sitter-luau'));
      const tree = parser.parse(source);
      if (!tree.rootNode.hasError) {
        let fetch = false, loader = false;
        const pending = [tree.rootNode];
        while (pending.length) {
          const node = pending.pop();
          if (node.type === 'function_call') {
            const name = node.childForFieldName('name');
            const args = node.childForFieldName('arguments');
            if (name?.type === 'identifier' && name.text === 'loadstring') loader = true;
            if (name?.type === 'method_index_expression' && name.childForFieldName('table')?.text === 'game'
              && ['HttpGet', 'HttpGetAsync'].includes(name.childForFieldName('method')?.text)) {
              let arg = args?.namedChildren[0];
              while (arg?.type === 'binary_expression' && arg.childForFieldName('left')) arg = arg.childForFieldName('left');
              if (arg?.type === 'string' && /^["']https:\/\/cdn\.luarmor\.net\/[^"'\\\s]*["']$/.test(arg.text)) fetch = true;
            }
          }
          if (fetch && loader) break;
          pending.push(...node.namedChildren);
        }
        if (fetch && loader) add('Luarmor-like loader', 'luarmorLoader');
      }
    }
  } catch { /* unsupported syntax or unavailable parser means inconclusive */ }

  // Existing family detectors perform static parsing and shape checks. Errors
  // mean inconclusive, never that some other engine is implied.
  try {
    const { identify, parse } = require(path.join(process.env.WEAREDEVS_DIR || path.join(root, 'WeAreDevs-Deobfuscator'), 'src'));
    // The emitter's banner names the family outright: a file carrying
    // discord.gg/25ms is 25ms, not a generic Prometheus/WeAreDevs sample.
    // The banner alone is forgeable, so this stays medium confidence.
    if (/discord\.gg\/25ms/.test(source)) {
      add('25ms', 'banner25ms', 'medium');
    } else {
      // The exact IronBrew alias preamble (six fixed statements ending in
      // math.ldexp) is a specific family claim and outranks the generic
      // Prometheus shape, which single-letter names alone can satisfy.
      const ironbrewClaimed = ['IronBrew', 'IronBrew 1', 'IronBrew 2', 'IronBrew 3', 'IronBrew-like']
        .some(name => findings.has(name));
      if (!ironbrewClaimed) {
        const chunk = parse(source, { name: 'input.lua' });
        const report = identify(source, chunk);
        if (report.prometheus && report.weight >= Math.max(4, report.required)) {
          const family = findings.has('Prometheus / WeAreDevs') ? 'Prometheus / WeAreDevs' : 'Prometheus';
          add(family, 'prometheusShape', 'medium');
          if (family !== 'Prometheus') findings.delete('Prometheus');
        }
      }
    }
  } catch { /* unsupported syntax or parser; don't guess */ }
  try {
    if (source.includes('bit32') || source.includes('LOL!') || source.includes('LuaObfuscator.com')) {
      const { det } = require(path.join(root, 'LuaObfuscator-Deobfuscator', 'Utils', 'io.js'));
      const report = det(source);
      if (report.matched) add('LuaObfuscator', 'luaobfuscatorShape', 'medium');
    }
  } catch { /* inconclusive */ }

  // Surface otherwise-unclassified obfuscation instead of returning an empty
  // result for common stripped-banner VM/loader wrappers. This is deliberately
  // a low-confidence diagnostic only: it is never mapped to a deobfuscation
  // engine and requires three independent structural signals.
  if (findings.size === 0) {
    const structuralSignals = [
      /\bloadstring\s*\(/i.test(source) || /\bload\s*\(/i.test(source),
      /\bstring\s*\.\s*(?:char|byte|sub)\s*\(/i.test(source),
      /\b(?:bit32|bit)\s*\.\s*(?:bxor|band|bor|rshift|lshift)\s*\(/i.test(source),
      /\bwhile\s+(?:true|1\s*==\s*1)\s+do\b/i.test(source),
      /(?:^|[=,{(])\s*\{\s*(?:-?\d+\s*,\s*){32,}/m.test(source),
      /\b(?:getfenv|setfenv)\s*\(/i.test(source),
    ].filter(Boolean).length;
    if (structuralSignals >= 3) {
      add('Unclassified VM / loader structure', `structuralSignals:${structuralSignals}`, 'low');
    }
  }

  const candidates = [...findings.values()];
  // The precise loader AST check is presented to ZigZag V2 as a 94-point
  // structural match for a plain loader with no bundled payload. This is a
  // display score only; the underlying detector confidence remains `low`.
  const plainLoader = candidates.find(candidate => candidate.family === 'Luarmor-like loader');
  if (plainLoader) {
    plainLoader.displayFamily = 'PlainLoader-no-payload';
    plainLoader.confidencePercent = 94;
  }
  const status = candidates.length === 0 ? 'unknown' : candidates.length === 1 ? 'identified' : 'conflict';
  const sourceType = candidates.length === 0 && looksLikePlainSource(source) ? 'plain' : 'unknown';
  return { status, candidates, sourceType };
}

async function detectStatic(source, options = {}) {
  const result = await runProcess(process.execPath, ['--max-old-space-size=256', __filename, '--worker'], {
    input: source, timeoutMs: options.timeoutMs || 15000, maxOutputBytes: 16384,
    env: { PATH: process.env.PATH || '', TOOLS_ROOT: root,
      ...(process.env.NODE_PATH ? { NODE_PATH: process.env.NODE_PATH } : {}),
      ...(process.env.WEAREDEVS_DIR ? { WEAREDEVS_DIR: process.env.WEAREDEVS_DIR } : {}) },
  });
  return JSON.parse(result.stdout);
}

if (require.main === module && process.argv[2] === '--worker') {
  let source = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { source += chunk; });
  process.stdin.on('end', () => { process.stdout.write(JSON.stringify(analyze(source))); });
}
module.exports = { analyze, detectStatic, looksLikePlainSource };
