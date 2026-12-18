# Build the user-supplied MIT XHider source; no protected input is executed.
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS xhider-build
WORKDIR /src
COPY XHider/engine/ ./
RUN dotnet publish XHiderDeobfuscator.csproj -c Release -r linux-x64 --self-contained true \
    -p:PublishSingleFile=true -o /out

# Build the 77Fuscator engine from its source, not the checked-in binaries.
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS f77-build
WORKDIR /src
COPY 77Fuscator/deobfuscator.csproj 77Fuscator/NuGet.config ./
COPY 77Fuscator/src/ ./src/
RUN dotnet publish deobfuscator.csproj -c Release -r linux-x64 --self-contained true \
    -p:PublishSingleFile=true -o /out

# Build the user's original IronBrew2 package, including its matching library
# and bundled unluac; the runtime image only needs Java.
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS ironbrew-build
WORKDIR /src
COPY IronBrew2/Editon/IronBrew2/ ./IronBrew2/
COPY IronBrew2/Editon/IronBrew2Deobfuscator/ ./IronBrew2Deobfuscator/
RUN dotnet publish IronBrew2Deobfuscator/IronBrew2Deobfuscator.csproj -c Release -r linux-x64 --self-contained true \
    -p:PublishSingleFile=true -o /out \
    && test -s /out/tools/unluac.jar

# Build MoonSec as a self-contained Linux binary so the runtime image does not need .NET.
FROM mcr.microsoft.com/dotnet/sdk:9.0 AS moonsec-build
WORKDIR /src
COPY MoonSec/MoonsecDeobfuscator.csproj MoonSec/
COPY MoonSec/src/ MoonSec/src/
RUN dotnet publish MoonSec/MoonsecDeobfuscator.csproj \
    -c Release -r linux-x64 --self-contained true \
    -p:PublishSingleFile=true -o /out
RUN /out/MoonsecDeobfuscator --self-test-keys \
    && /out/MoonsecDeobfuscator --self-test-stack-bytecode /tmp/stack.luac \
    && /out/MoonsecDeobfuscator --self-test-open-bytecode /tmp/open.luac \
    && /out/MoonsecDeobfuscator --self-test-return-bytecode /tmp/returns.luac \
    && rm -f /tmp/stack.luac /tmp/open.luac /tmp/returns.luac

# Build the MoonVeil 1.4.5 deobfuscator (MIT). This is the family's real
# deobfuscator: it dumps the VM program by running the submission under a `luau`
# interpreter with a hook on the VM entry, then decompiles that dump. It is
# published self-contained so the runtime image needs no .NET.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS moonveil-build
WORKDIR /src
COPY MoonVeil/MoonVeil/MoonVeil.csproj ./MoonVeil/
COPY MoonVeil/MoonVeil/ ./MoonVeil/
# The project lists dump_prelude.luau and mock.luau explicitly, so the implicit
# None glob is turned off rather than left to duplicate those two items.
RUN dotnet publish MoonVeil/MoonVeil.csproj \
    -c Release -r linux-x64 --self-contained true \
    -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true \
    -p:EnableDefaultNoneItems=false \
    -o /out \
    && test -s /out/MoonVeil \
    && test -s /out/dump_prelude.luau \
    && test -s /out/mock.luau

# No arguments must be the usage exit (2), and must not execute anything.
RUN set -eu; \
    code=0; /out/MoonVeil >/tmp/moonveil-usage.txt 2>&1 || code=$?; \
    test "$code" -eq 2; \
    rm -f /tmp/moonveil-usage.txt

FROM eclipse-temurin:17-jdk-jammy AS unluac-build
WORKDIR /src/MoonSec
COPY MoonSec/deps/unluac/source/ ./deps/unluac/source/
COPY MoonSec/build-unluac.sh ./build-unluac.sh
RUN sh ./build-unluac.sh

# Offline MoonSec AST cleanup and bytecode decompilation tools (pinned, checksum-verified releases).
FROM debian:bookworm-slim AS deobfuscation-tools
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tar unzip \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /out/licenses /tmp/darklua /tmp/jte
RUN set -eux; \
    curl -fsSL https://github.com/seaofvoices/darklua/releases/download/v0.19.0/darklua-linux-x86_64.zip -o /tmp/darklua.zip; \
    echo '353b7a7772cec97994fd991fb3c143b39654ff154bd6dabfd7abf9fbe9ab7ea8  /tmp/darklua.zip' | sha256sum -c -; \
    unzip -q /tmp/darklua.zip -d /tmp/darklua; \
    cp /tmp/darklua/darklua /out/darklua; \
    curl -fsSL https://raw.githubusercontent.com/seaofvoices/darklua/v0.19.0/LICENSE.txt -o /out/licenses/DarkLua-LICENSE.txt; \
    curl -fsSL https://github.com/jte/lua-decompiler/releases/download/v0.6.0/lua-decompiler-v0.6.0-linux-x64.tar.gz -o /tmp/jte.tar.gz; \
    echo '493f854e38f972e8431ce83c1e12371dfa8477be0bde20f78285e8d76c22d82c  /tmp/jte.tar.gz' | sha256sum -c -; \
    tar -xzf /tmp/jte.tar.gz -C /tmp/jte; \
    cp /tmp/jte/lua-decompiler-v0.6.0-linux-x64/lua-decompiler /out/lua-decompiler; \
    cp /tmp/jte/lua-decompiler-v0.6.0-linux-x64/LICENSE-APACHE /out/licenses/LuaDecompiler-LICENSE-APACHE; \
    cp /tmp/jte/lua-decompiler-v0.6.0-linux-x64/LICENSE-MIT /out/licenses/LuaDecompiler-LICENSE-MIT; \
    chmod 755 /out/darklua /out/lua-decompiler

# Pin the official Luau compiler tools used for non-executing syntax validation.
FROM debian:bookworm-slim AS luau-tools
ARG LUAU_VERSION=0.747
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /out
RUN set -eux; \
    curl -fsSL "https://github.com/luau-lang/luau/releases/download/${LUAU_VERSION}/luau-ubuntu.zip" -o /tmp/luau.zip; \
    echo '6a740240248e872815865a2cb03b0c327f24939478f1d0081a0540cdfd77fdaa  /tmp/luau.zip' | sha256sum -c -; \
    unzip -q /tmp/luau.zip -d /out; \
    for bin in luau luau-analyze luau-compile luau-ast luau-reduce; do \
      if [ -f "/out/$bin" ]; then chmod 755 "/out/$bin"; fi; \
    done; \
    test -s /out/luau-compile; test -s /out/luau-ast

# MoonVeil shells out to the `luau` REPL, not to the compiler tools. Building it
# from the pinned tag means the image never depends on which binaries a release
# archive happened to package.
FROM debian:bookworm-slim AS luau-repl
ARG LUAU_VERSION=0.747
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl cmake g++ make \
    && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    curl -fsSL "https://codeload.github.com/luau-lang/luau/tar.gz/refs/tags/${LUAU_VERSION}" -o /tmp/luau.tar.gz; \
    mkdir -p /src; \
    tar -xzf /tmp/luau.tar.gz -C /src --strip-components=1; \
    cd /src; \
    cmake -B build -DCMAKE_BUILD_TYPE=Release -DLUAU_BUILD_CLI=ON -DLUAU_BUILD_TESTS=OFF; \
    cmake --build build --target Luau.Repl.CLI -j"$(nproc)"; \
    install -m 0755 "$(find build -maxdepth 3 -type f -name luau -perm -u+x | head -n 1)" /out-luau; \
    test -s /out-luau; \
    printf 'print(2+2)\n' | /out-luau | grep -qx 4

# Isolated Goofy Python dependencies; versions match the tested runtime.
FROM python:3.11-slim-bookworm AS goofy-deps
RUN pip install --no-cache-dir --target /out lupa==2.8 luaparser==4.2.0 antlr4-python3-runtime==4.13.2 multimethod==2.1

# The vendored axom pipeline parses Luau with tree-sitter. Exactly the versions
# its own requirements.txt pins, in their own directory: the bot reaches them
# through MOONVEIL_AXOM_PYTHONPATH, so no other Python tool inherits this path.
FROM python:3.11-slim-bookworm AS moonveil-ext-deps
RUN pip install --no-cache-dir --target /out \
    luaparser==4.2.0 tree-sitter==0.27.0 tree-sitter-luau==1.2.0

# Build native npm addons outside the runtime image. The Luau grammar's
# deprecated transitive Lua package invokes node-gyp and needs a compiler.
FROM node:22-bookworm-slim AS node-deps
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY DiscordBot/package.json DiscordBot/package-lock.json ./
RUN npm ci --omit=dev \
    && node -e "const Parser = require('tree-sitter'); const Luau = require('tree-sitter-luau'); const parser = new Parser(); parser.setLanguage(Luau); if (parser.parse('local value: number = 1').rootNode.hasError) process.exit(1)"
COPY ZigZagV2/package.json ZigZagV2/package-lock.json ./ZigZagV2/
RUN npm ci --prefix ./ZigZagV2 --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    TOOLS_ROOT=/app/tools \
    MOONSEC_EXECUTABLE=/app/tools/moonsec/MoonsecDeobfuscator \
    F77_EXECUTABLE=/app/tools/77Fuscator/deobfuscator \
    IB2_EXECUTABLE=/app/tools/IronBrew2/bin/IronBrew2Deobfuscator \
    UNLUAC_JAR=/app/vendor/unluac-source.jar \
    LUA_DECOMPILER_EXECUTABLE=/usr/local/bin/lua-decompiler \
    DARKLUA_EXECUTABLE=/usr/local/bin/darklua \
    LUAU_COMPILE_EXECUTABLE=/usr/local/bin/luau-compile \
    MOONVEIL_EXECUTABLE=/app/tools/moonveil/MoonVeil \
    MOONVEIL_CS_ENABLED=1 \
    MOONVEIL_EXTERNAL_ANALYSIS=1 \
    MOONVEIL_AXOM_PYTHONPATH=/app/moonveil-ext-deps \
    LUAU_BIN=/usr/local/bin/luau \
    HERCULES_PYTHON=/usr/bin/python3 \
    LUAST_PYTHON=/usr/bin/python3 \
    GOOFY_DEPS=/app/goofy-deps \
    LUA54C_EXECUTABLE=/usr/bin/luac5.4 \
    RBX_LOL_DIR=/app/tools/rbx.lol

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       python3 lua5.4 python3-numpy python3-zstandard util-linux mount bubblewrap openjdk-17-jre-headless ca-certificates libgcc-s1 libgssapi-krb5-2 libicu72 libssl3 libstdc++6 libzstd1 tzdata zlib1g \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=node-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=node-deps --chown=node:node /app/ZigZagV2/node_modules ./ZigZagV2/node_modules
COPY --chown=node:node ZigZagV2/package.json ZigZagV2/package-lock.json ./ZigZagV2/
COPY --chown=node:node ZigZagV2/src/ ./ZigZagV2/src/
COPY --chown=node:node ZigZagV2/vendor/ ./ZigZagV2/vendor/
COPY --chown=node:node ZigZagV2/assets/ ./ZigZagV2/assets/
COPY --chown=node:node DiscordBot/package.json DiscordBot/package-lock.json ./
COPY --from=deobfuscation-tools --chown=node:node /out/darklua /usr/local/bin/darklua
COPY --from=deobfuscation-tools --chown=node:node /out/lua-decompiler /usr/local/bin/lua-decompiler
COPY --from=luau-tools --chown=node:node /out/luau-compile /usr/local/bin/luau-compile
COPY --from=luau-tools --chown=node:node /out/luau-ast /usr/local/bin/luau-ast
COPY --from=luau-repl --chmod=0755 /out-luau /usr/local/bin/luau
# The bot redirects the CLI's dump scratch space to a per-run directory
# (MOONVEIL_WORKDIR); this tree and its `work` directory are for the default the
# CLI falls back to, so an operator can run it by hand as `node`.
COPY --from=moonveil-build --chown=node:node /out/ /app/tools/moonveil/
RUN mkdir -p /app/tools/moonveil/work && chown -R node:node /app/tools/moonveil
COPY --from=deobfuscation-tools --chown=node:node /out/licenses/ /app/licenses/
COPY --chown=node:node DiscordBot/release-notes.json ./release-notes.json
COPY --chown=node:node DiscordBot/src ./src
COPY --chown=node:node DiscordBot/config ./config
COPY --chown=node:node DiscordBot/vendor ./vendor
COPY --chown=node:node DiscordBot/test/fixtures/luau-bytecode/basic.luauc /tmp/arena-luau-smoke.luauc
# Input is parsed as data by the XHider engine, never executed.
COPY --chown=node:node XHider/tests/fixtures/fibo.lua /tmp/arena-xhider-smoke.lua
COPY --chown=node:node XHider/tests/fixtures/direct_basic_1.lua /tmp/arena-xhider-partial-smoke.lua
COPY --chown=node:node XHider/tests/fixtures/direct_basic_b1.lua /tmp/arena-xhider-nested-smoke.lua
COPY --chown=node:node XHider/tests/fixtures/other_variant.lua /tmp/arena-xhider-quoted-smoke.lua
COPY --chown=node:node PSU/ /app/tools/PSU/
COPY --chown=node:node lua-readable/ /app/tools/lua-readable/
COPY --chown=node:node 25ms/ /app/tools/25ms/
COPY --chown=node:node Renamer/ /app/tools/Renamer/
COPY --chown=node:node ArenaCleaner/ /app/tools/ArenaCleaner/
COPY --chown=node:node IronVeil/ /app/tools/IronVeil/
COPY --chown=node:node Hercules/ /app/tools/Hercules/
COPY --chown=node:node AZT/inspect_azt.py AZT/candidate.py /app/tools/AZT/
COPY --chown=node:node Luast/ /app/tools/Luast/
COPY --chown=node:node IronBrew2/ /app/tools/IronBrew2/
COPY --chown=node:node GoofyScrator/ /app/tools/GoofyScrator/
COPY --chown=node:node ExFuscator/ /app/tools/ExFuscator/
COPY --from=goofy-deps --chown=node:node /out/ /app/goofy-deps/
COPY --from=moonveil-ext-deps --chown=node:node /out/ /app/moonveil-ext-deps/
# Two third-party MoonVeil projects, verbatim (MIT, credited in the archive's
# README). They are the fallback reader: static, no Lua VM, and their results are
# labelled as theirs wherever they are delivered.
COPY --chown=node:node MoonVeil/external/ /app/tools/MoonVeil/external/
COPY --chown=node:node LuauVMP/ /app/tools/LuauVMP/
COPY --chown=node:node Eatfuscator/ /app/tools/Eatfuscator/
COPY --chown=node:node Decompliers/ /app/tools/Decompliers/
COPY --chown=node:node UniversalDecryptionEngine/ /app/tools/UniversalDecryptionEngine/
COPY --from=unluac-build --chown=node:node /src/MoonSec/deps/unluac/build/unluac.jar /app/vendor/unluac-source.jar
COPY --chown=node:node rbx.lol/ /app/tools/rbx.lol/
COPY --chown=node:node LuaObfuscator-Deobfuscator/ /app/tools/LuaObfuscator-Deobfuscator/
COPY --chown=node:node WeAreDevs-Deobfuscator/ /app/tools/WeAreDevs-Deobfuscator/
COPY --chown=node:node MoonSec/V2/ /app/tools/MoonSec/V2/
COPY --chown=node:node Clyde/ /app/tools/Clyde/
COPY --chown=node:node Env/ /app/tools/Env/
COPY --chown=node:node ExFuscatorEnv/ /app/tools/ExFuscatorEnv/
COPY --from=moonsec-build --chown=node:node /out/ /app/tools/moonsec/
COPY --from=f77-build --chown=node:node /out/ /app/tools/77Fuscator/
COPY --from=ironbrew-build --chown=node:node /out/ /app/tools/IronBrew2/bin/
COPY --from=xhider-build --chown=node:node /out/ /app/tools/XHider/bin/
COPY --chown=node:node Luraph/ /app/tools/Luraph/
COPY --chown=node:node XHider/LICENSE-MEMCPYTHON.txt /app/licenses/XHider-LICENSE
COPY --chown=node:node IronBrew2/Editon/LICENSE-Deobfuscator.txt /app/licenses/IronBrew2Deobfuscator-LICENSE
COPY --chown=node:node IronBrew2/Editon/IronBrew2/LICENSE-MIT.txt /app/licenses/IronBrew2-LICENSE
COPY --chown=node:node 77Fuscator/LICENSE /app/licenses/77Fuscator-LICENSE
COPY --chown=node:node MoonSec/LICENSE /app/licenses/MoonSec-LICENSE
COPY --chown=node:node MoonSec/deps/unluac/LICENSE /app/licenses/unluac-LICENSE
COPY --chown=node:node start-bot.js ./start-bot.js

# /app is root-owned and data/ is not copied into the image. Create the
# runtime state directory before dropping privileges; otherwise the node user
# cannot create it and premium/ban writes fail with EACCES.
RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data

USER node
# Verify the actual default access-state path as the runtime user during build.
# This does not verify the permissions of a volume mounted at deployment.
RUN node -e "const fs=require('fs');const p='/app/data/access-control.json';const s=require('/app/src/access-control').createAccessStore();s.apply({action:'premium',target:'everyone',duration:60000});if(!s.status('123456789012345678').premiumUntil)process.exit(1);s.setMonitorEnabled(false);if(s.isMonitorEnabled())process.exit(1);fs.unlinkSync(p)"
# Smoke-test the built runtimes and the shared Arena/ZigZag wiring inside the
# final Node.js image; this catches missing tools or mismatched /app paths early.
RUN set -eu; \
    test -s /app/start-bot.js; \
    test -s /app/ZigZagV2/src/index.js; \
    test -s /app/ZigZagV2/vendor/wYnFuscate_Constant_Dumper/core.py; \
    python3 -B -s -E /app/ZigZagV2/src/wynfuscate-constant-dumper.py --help >/dev/null; \
    test -s /app/ZigZagV2/assets/syncrypt-success.webp; \
    test -s /app/ZigZagV2/assets/syncrypt-loading.webp; \
    test -s /app/tools/25ms/normalize-macros.js; \
    test -s /app/tools/25ms/Prometheus25/adapter.js; \
    test -s /app/tools/25ms/Prometheus25/renamer.js; \
    test -s /app/tools/Renamer/Renamer.py; \
    test -s /app/tools/LuaObfuscator-Deobfuscator/Utils/io.js; \
    test -s /app/tools/WeAreDevs-Deobfuscator/bot-adapter.js; \
    test -s /app/tools/Env/ArenaEnv.lua; \
    test -s /app/tools/Luraph/v15/deob.js; \
    test -x /app/tools/Luraph/v15/bin/luau; \
    test -x /app/tools/Luraph/v15/bin/luau-ast; \
    test -s /app/src/luraph-v15.js; \
    test -s /app/src/luraph-v15-sandbox.py; \
    test -s /app/src/goofy-sandbox.py; \
    test -x /usr/bin/python3.11; \
    ZIGZAG_DISCORD_BOT_SRC=/app/src ZIGZAG_DISCORD_BOT_NODE_MODULES=/app/node_modules node -e "const c=require('/app/ZigZagV2/src/config');if(c.toolsRoot!=='/app/tools'||c.discordBotSrc!=='/app/src'||c.safeMode!==true)process.exit(1);if(typeof require('/app/ZigZagV2/src/index').createBot!=='function')process.exit(1);const s=require('/app/start-bot').getLaunchConfig({'BOT-TYPE':'zigzag',ZIGZAG_DISCORD_TOKEN:'test'});if(s.entrypoint!=='/app/ZigZagV2/src/index.js'||s.env.SAFE_MODE!=='1'||s.env.MOONVEIL_CS_ENABLED!=='0')process.exit(1)"; \
    code=0; output="$("$F77_EXECUTABLE" 2>&1)" || code=$?; \
    test "$code" -eq 2; \
    printf '%s\n' "$output" | grep -F 'usage: deobfuscator'; \
    code=0; output="$("$IB2_EXECUTABLE" 2>&1)" || code=$?; \
    test "$code" -eq 1; printf '%s\n' "$output" | grep -F 'Usage: IronBrew2Deobfuscator'; \
    test -s /app/tools/IronBrew2/bin/tools/unluac.jar; \
    node -e "require('/app/src/ironbrew2-edition').runIronBrew2('/app/tools/IronBrew2/tests/fixtures/descriptor/trusted.obfuscated.lua','/tmp/ib2-package-smoke.lua',{tmpDir:'/tmp'}).catch(e=>{console.error(e);process.exitCode=1})"; \
    test -s /tmp/ib2-package-smoke.lua; rm -f /tmp/ib2-package-smoke.lua; \
    node -e "require('/app/src/xhider').runXHider('/tmp/arena-xhider-smoke.lua','/tmp/arena-xhider-output.txt',{tmpDir:'/tmp'}).then(r=>{const fs=require('fs');if(r.xhiderMode!=='candidate'||!fs.readFileSync(r.outputPath,'utf8').includes('print('))process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1})"; \
    node -e "require('/app/src/xhider').runXHider('/tmp/arena-xhider-partial-smoke.lua','/tmp/arena-xhider-partial-output.txt',{tmpDir:'/tmp'}).then(r=>{const fs=require('fs');if(r.xhiderMode!=='candidate'||r.xhiderMissing!==2||!fs.readFileSync(r.outputPath,'utf8').includes('pcall(function'))process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1})"; \
    node -e "require('/app/src/xhider').runXHider('/tmp/arena-xhider-nested-smoke.lua','/tmp/arena-xhider-nested-output.txt',{tmpDir:'/tmp'}).then(r=>{const fs=require('fs');const s=fs.readFileSync(r.outputPath,'utf8');if(r.xhiderMode!=='candidate'||r.xhiderMissing!==1||!s.includes('while (v2)')||s.includes('unresolved pc='))process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1})"; \
    node -e "require('/app/src/xhider').runXHider('/tmp/arena-xhider-quoted-smoke.lua','/tmp/arena-xhider-quoted-output.txt',{tmpDir:'/tmp'}).then(r=>{const fs=require('fs');const s=fs.readFileSync(r.outputPath,'utf8');if(r.xhiderMode!=='candidate'||r.xhiderMissing!==1||!s.includes('print(')||s.includes('-- unresolved pc=')||s.includes('base64='))process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1})"; \
    rm -f /tmp/arena-xhider-smoke.lua /tmp/arena-xhider-output.txt /tmp/arena-xhider-partial-smoke.lua /tmp/arena-xhider-partial-output.txt /tmp/arena-xhider-nested-smoke.lua /tmp/arena-xhider-nested-output.txt /tmp/arena-xhider-quoted-smoke.lua /tmp/arena-xhider-quoted-output.txt; \
    node -e "require('/app/src/phs1xo-decoder.js')"; \
    node -e "require('discord.js'); require('luaparse'); const {safeArithmetic}=require('/app/tools/IronVeil/deobfuscator/utils/parse.js'); if(safeArithmetic('6*7')!==42) process.exit(1); require('/app/tools/LuaObfuscator-Deobfuscator/deobf.js'); require('/app/tools/LuaObfuscator-Deobfuscator/inspect.js')"; \
    node --input-type=module -e "const {forDiscord}=await import('file:///app/tools/lua-readable/src/bot-adapter.js'); const result=await forDiscord('return 1'); if(!result.ok || result.file.name!=='readable.lua') process.exit(1)"; \
    node --input-type=module -e "const {clean}=await import('file:///app/tools/ArenaCleaner/src/cleaner.js'); if(!clean('return 1').ok || !clean('local x: number = 1;return x',{dialect:'luau'}).ok || !clean('local x <const> = 1;return x',{dialect:'lua54'}).ok) process.exit(1)"; \
    PYTHONPATH=/app/goofy-deps python3 -c "import lupa.lua52, lupa.lua54, luaparser"; \
    PYTHONPATH=/app/goofy-deps python3 -B /app/src/obscura-fetcher/fetch.py --help >/dev/null; \
    PYTHONPATH=/app/tools/LuauVMP python3 -m luauvmp --help >/dev/null; \
    test -x /usr/local/bin/luau; test -s "$MOONVEIL_EXECUTABLE"; \
    printf 'print(2+2)\n' | luau | grep -qx 4; \
    code=0; mo_out="$("$MOONVEIL_EXECUTABLE" 2>&1)" || code=$?; \
    test "$code" -eq 2; \
    node -e "const a=require('/app/src/moonveil-engine').availability(); if(!a.available) { console.error('MoonVeil unavailable: '+a.reason); process.exit(1); }"; \
    node -e "require('/app/src/moonveil-v2/external-analysis').availability(process.env).then(s=>{const bad=Object.entries(s).filter(([,v])=>!v.available); if(bad.length){console.error('vendored MoonVeil analysis unavailable: '+JSON.stringify(s)); process.exit(1);}}).catch(e=>{console.error(e);process.exit(1)})"; \
    python3 -B -s -E /app/tools/Eatfuscator/inner_image.py --help >/dev/null; \
    test -s /app/tools/ExFuscator/decompile.py; \
    test -s /app/src/exfuscator-sandbox.py; \
    test -s /app/tools/GoofyScrator/bot_v11.py; \
    test -s /app/tools/GoofyScrator/lua_parse.py; \
    test -s /app/tools/GoofyScrator/deobf.py; \
    test -s /app/tools/GoofyScrator/lua-source-cleaner/decompiler.py; \
    python3 /app/tools/GoofyScrator/lua-source-cleaner/decompiler.py /app/tools/GoofyScrator/lua-source-cleaner/examples/goofy_candidate.lua --output /tmp/goofy-cleaner-smoke.lua --report /tmp/goofy-cleaner-report.json --calls /tmp/goofy-cleaner-calls.txt --apply-names --strip-tool-notes --force; \
    grep -F 'Cleaned candidate; original behavior is not verified.' /tmp/goofy-cleaner-smoke.lua; \
    rm -f /tmp/goofy-cleaner-smoke.lua /tmp/goofy-cleaner-report.json /tmp/goofy-cleaner-calls.txt; \
    test -s /app/tools/AZT/candidate.py; test -s /app/tools/AZT/inspect_azt.py; \
    python3 -B -s -E /app/tools/AZT/candidate.py --help >/dev/null; \
    test -s /app/tools/Hercules/deobfuscator/bot_adapter.py; \
    python3 -c "import sys; sys.path.insert(0, '/app/tools/Hercules/deobfuscator/primary'); import deobfhercules; from deobfhercules.renamer import rename_synthetic; assert callable(deobfhercules.deobfuscate) and callable(rename_synthetic)"; \
    python3 -B -s -E /app/tools/Hercules/deobfuscator/primary/gen_hercules_sample.py /tmp/hercules-synthetic.lua --seed 7 --watermark v2.0.1 >/dev/null; \
    python3 -B -s -E /app/tools/Hercules/deobfuscator/bot_adapter.py /tmp/hercules-synthetic.lua /tmp/hercules-synthetic-output.lua --candidate-or-constants /tmp/hercules-synthetic-report.txt > /tmp/hercules-synthetic.log; \
    grep -F 'HERCULES_V1:MODE=decompiled' /tmp/hercules-synthetic.log; \
    grep -F 'HERCULES_V1:RENAMER=automatic' /tmp/hercules-synthetic.log; \
    grep -F 'Automatic Renamer: synthetic identifiers normalized' /tmp/hercules-synthetic-output.lua; \
    grep -F 'Hercules VM path, v2 primary' /tmp/hercules-synthetic-output.lua; \
    grep -F 'Hello from Hercules!' /tmp/hercules-synthetic-output.lua; \
    rm -f /tmp/hercules-synthetic.lua /tmp/hercules-synthetic-output.lua /tmp/hercules-synthetic-report.txt /tmp/hercules-synthetic.log; \
    python3 -B -s -E /app/tools/IronBrew2/bot_adapter.py /app/tools/IronBrew2/tests/fixtures/descriptor/trusted.obfuscated.lua > /tmp/ib2-smoke.lua; \
    grep -F 'print(' /tmp/ib2-smoke.lua; \
    ! grep -E '_unpack|_env' /tmp/ib2-smoke.lua; \
    rm -f /tmp/ib2-smoke.lua; \
    test -s /app/tools/Luast/deobfuscator/bot_adapter.py; \
    python3 /app/tools/Luast/deobfuscator/bot_adapter.py /app/tools/Luast/deobfuscator/samples/hello.obf.lua /tmp/luast-smoke.lua | grep -F 'LUAST_V1:MODE=source'; \
    grep -F 'Hello from luast' /tmp/luast-smoke.lua; \
    python3 /app/tools/Luast/decompiler/tool.py /tmp/luast-smoke.lua -o /tmp/luast-smoke-candidate.lua --report /tmp/luast-smoke-report.txt --factor-joins; \
    grep -F 'Hello from luast' /tmp/luast-smoke-candidate.lua; \
    rm -f /tmp/luast-smoke.lua /tmp/luast-smoke-candidate.lua /tmp/luast-smoke-report.txt; \
    /usr/bin/luac5.4 -v >/dev/null; \
    java -version; \
    node -e "require('/app/src/luau-bytecode').decompileLuauBytecode('/tmp/arena-luau-smoke.luauc','/tmp/arena-luau-smoke.luau',{tmpDir:'/tmp'}).then(()=>{if(!require('fs').readFileSync('/tmp/arena-luau-smoke.luau','utf8').includes('print'))process.exitCode=1}).catch(()=>process.exitCode=1)"; \
    rm -f /tmp/arena-luau-smoke.luauc /tmp/arena-luau-smoke.luau
# Start exactly one Discord bot; the Railway BOT-TYPE variable selects it.
CMD ["node", "/app/start-bot.js"]
