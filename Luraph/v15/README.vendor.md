# Vendored Luraph v15/v15.1 analysis engine

This source is vendored from [ServerDeadd/Luraph-v15.1-Deobfuscator](https://github.com/ServerDeadd/Luraph-v15.1-Deobfuscator), upstream commit `337d9563202559c092a7a9618c4ac284aceae385`, under its MIT license (`LICENSE`). The upstream Linux Luau binaries are not used because they require a newer GLIBC than the bot runtime. `bin/luau` and `bin/luau-ast` are the repository's existing statically linked Luau runtime copies.

The Discord `.lph` route runs this engine only through `DiscordBot/src/luraph-v15-sandbox.py`. That launcher fails closed unless it can apply the shared Linux isolation policy (unprivileged execution, resource limits, Landlock filesystem confinement, and seccomp network/syscall restrictions). It stages a private per-job copy and deletes the job after completion. There is no unconfined fallback. The upstream `deob.js` command is not exposed directly to user uploads.

This is experimental reverse-engineering output. A sandboxed run is not proof that the generated candidate is complete, equivalent, or safe to execute. Unsupported layouts, game-locked scripts, timeouts, and sandbox failures may prevent a candidate from being produced.
