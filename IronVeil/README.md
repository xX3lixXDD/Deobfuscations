# Arena Deobfuscations — IronVeil V1 Deobfuscator

**Copyright © 2026 Arena Deobfuscations.**

Developed and maintained by Arena Deobfuscations. This project statically deobfuscates supported IronVeil V1 Lua scripts and beautifies the recovered source. It does not execute the submitted or recovered script.

## How it works

1. Reads the input to locate encrypted strings and payload keys.
2. Decrypts and decompresses the bytecode payload.
3. Reconstructs Lua source from IronVeil's custom bytecode.
4. Beautifies the recovered source for readability.

## Requirements

- Node.js

## Run

From this directory:

```bash
node deobfuscator/index.js input.lua output.lua
```

## Bot commands

- `.irv` runs the IronVeil V1 deobfuscator directly.
- `.deobf` includes IronVeil in automatic engine detection.

The bot runs the deobfuscator in a time-limited subprocess and validates its output as Lua 5.1. Submitted and recovered Lua code is not executed.

## IronVeil format reference

The original IronVeil obfuscator project is available at <https://github.com/memcpython/ironveil>.

## Copyright and license

Copyright © 2026 Arena Deobfuscations. Distributed under the MIT License; see [LICENSE](LICENSE).
