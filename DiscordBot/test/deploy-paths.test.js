'use strict';

/**
 * Regression guard for the Railway crash:
 *
 *   Error: Cannot find module '../../Env/luau-chain.js'
 *
 * A relative require in dumper.js pointed outside DiscordBot/. In the Docker
 * image the bot code lives at /app/src while the tools live at /app/tools/Env,
 * so the require threw at startup and took the entire bot down — every command,
 * not only `.dump` — in a restart loop.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SRC_DIR = path.resolve(__dirname, '..', 'src');

function readSources() {
  return fs.readdirSync(SRC_DIR)
    .filter((name) => name.endsWith('.js'))
    .map((name) => ({ name, body: fs.readFileSync(path.join(SRC_DIR, name), 'utf8') }));
}

/** Strips comments so prose about a bad require is not mistaken for one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n');
}

test('no source file requires anything above the DiscordBot package root', () => {
  const offenders = [];
  for (const { name, body } of readSources()) {
    const code = stripComments(body);
    for (const match of code.matchAll(/require\(\s*['"](\.\.\/[^'"]+)['"]\s*\)/g)) {
      const specifier = match[1];
      // resolve from src/ and confirm it stays inside DiscordBot/
      const resolved = path.resolve(SRC_DIR, specifier);
      const botRoot = path.resolve(SRC_DIR, '..');
      if (!resolved.startsWith(botRoot + path.sep)) {
        offenders.push(`${name}: ${specifier}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `requires escape the package root:\n${offenders.join('\n')}`);
});

test('a compile-time require failure cannot crash the bot: chain loading is lazy', () => {
  const dumper = fs.readFileSync(path.join(SRC_DIR, 'dumper.js'), 'utf8');
  // The chain must be reached through the resolver, never a top-level require.
  assert.ok(/function loadChainModule\(/.test(dumper), 'expected a lazy loadChainModule()');
  assert.ok(!/^const .*require\((['"])[^'"]*luau-chain/m.test(dumper), 'luau-chain must not be required at the top level');
});

test('the bot boots with no Env directory anywhere', () => {
  const { spawnSync } = require('node:child_process');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'no-env-'));
  try {
    const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(SRC_DIR, 'dumper.js'))}); console.log('ok')`], {
      env: { ...process.env, TOOLS_ROOT: empty, NODE_ENV: 'production' },
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(result.status, 0, `dumper.js failed to load:\n${result.stderr}`);
    assert.match(result.stdout, /ok/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the Render bot blueprint tracks main rather than an obsolete feature branch', () => {
  const blueprint = fs.readFileSync(path.join(__dirname, '..', 'render.yaml'), 'utf8');
  assert.match(blueprint, /^\s+branch:\s*main\s*$/m);
  assert.match(blueprint, /dockerfilePath:\s*\.\/DiscordBot\/Dockerfile/);
});

test('the Docker runtime image bundles IronVeil inside TOOLS_ROOT', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY --chown=node:node IronVeil\/ \/app\/tools\/IronVeil\//);
  assert.match(dockerfile, /IronVeil\/deobfuscator\/utils\/parse\.js/);
});

test('the Docker runtime image bundles Hercules and its Lua 5.4 syntax checker', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY --chown=node:node Hercules\/ \/app\/tools\/Hercules\//);
  assert.match(dockerfile, /python3 lua5\.4/);
  assert.match(dockerfile, /LUA54C_EXECUTABLE=\/usr\/bin\/luac5\.4/);
  assert.match(dockerfile, /deobfuscator\/primary/);
  assert.match(dockerfile, /gen_hercules_sample\.py/);
  assert.match(dockerfile, /HERCULES_V1:MODE=decompiled/);
  assert.match(dockerfile, /luac5\.4 -v/);
});

test('the Docker runtime image bundles the Goofy v11 preflight and parser', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY --chown=node:node GoofyScrator\/ \/app\/tools\/GoofyScrator\//);
  assert.match(dockerfile, /test -s \/app\/tools\/GoofyScrator\/bot_v11\.py/);
  assert.match(dockerfile, /test -s \/app\/tools\/GoofyScrator\/lua_parse\.py/);
  assert.match(dockerfile, /test -s \/app\/tools\/GoofyScrator\/deobf\.py/);
});

test('the Docker runtime image builds MoonVeil and ships the luau interpreter it needs', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  // The deobfuscator is built, not assumed: a .NET 10 stage publishes it, the
  // luau REPL comes from the same release archive as the compiler tools, and the
  // runtime stage wires both up before any smoke test runs.
  assert.match(dockerfile, /FROM mcr\.microsoft\.com\/dotnet\/sdk:10\.0 AS moonveil-build/);
  assert.match(dockerfile, /COPY MoonVeil\/MoonVeil\/MoonVeil\.csproj/);
  assert.match(dockerfile, /dotnet publish MoonVeil\/MoonVeil\.csproj[\s\S]*?-p:PublishSingleFile=true/);
  assert.match(dockerfile, /test -s \/out\/MoonVeil/);
  assert.match(dockerfile, /test -s \/out\/dump_prelude\.luau/);
  assert.match(dockerfile, /test -s \/out\/mock\.luau/);
  // ...and it must not require the release archive to contain the REPL.
  assert.doesNotMatch(dockerfile, /test -s \/out\/luau\n/);
  assert.match(dockerfile, /COPY --from=moonveil-build --chown=node:node \/out\/ \/app\/tools\/moonveil\//);
  assert.match(dockerfile, /mkdir -p \/app\/tools\/moonveil\/work/);
  // The REPL comes from a source build of the pinned tag, because the release
  // archive is not guaranteed to carry the `luau` binary the deobfuscator needs.
  assert.match(dockerfile, /FROM debian:bookworm-slim AS luau-repl/);
  assert.match(dockerfile, /codeload\.github\.com\/luau-lang\/luau\/tar\.gz\/refs\/tags\/\$\{LUAU_VERSION\}/);
  assert.match(dockerfile, /--target Luau\.Repl\.CLI/);
  assert.match(dockerfile, /COPY --from=luau-repl --chmod=0755 \/out-luau \/usr\/local\/bin\/luau/);
  assert.match(dockerfile, /printf 'print\(2\+2\)\\n' \| luau \| grep -qx 4/);
  assert.match(dockerfile, /MOONVEIL_EXECUTABLE=\/app\/tools\/moonveil\/MoonVeil/);
  assert.match(dockerfile, /MOONVEIL_CS_ENABLED=1/);
  assert.match(dockerfile, /LUAU_BIN=\/usr\/local\/bin\/luau/);
  // A broken MoonVeil must fail the build, not ship as a silent downgrade.
  assert.match(dockerfile, /require\('\/app\/src\/moonveil-engine'\)\.availability\(\)/);
  const publish = dockerfile.indexOf('dotnet publish MoonVeil/MoonVeil.csproj');
  const copy = dockerfile.indexOf('COPY --from=moonveil-build');
  const env = dockerfile.indexOf('MOONVEIL_CS_ENABLED=1');
  const smoke = dockerfile.indexOf("require('/app/src/moonveil-engine').availability()");
  assert.ok(publish > 0 && env > publish && copy > env && smoke > copy, 'build → enable → copy → verify');
});

test('Docker creates a node-owned access state directory before dropping privileges and smoke-tests it', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  const setup = dockerfile.indexOf('RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data');
  const user = dockerfile.indexOf('USER node');
  const smoke = dockerfile.indexOf("require('/app/src/access-control').createAccessStore()", user);
  assert.ok(setup > 0 && user > setup && smoke > user);
  assert.match(dockerfile, /fs\.unlinkSync\(p\)/);
});
