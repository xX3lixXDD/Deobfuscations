# Hercules — primary static decoder

The production Hercules adapter now uses the implementation in [`deobfuscator/primary/`](deobfuscator/primary/), based on [`kuramaid/hercules-deobfuscator`](https://github.com/kuramaid/hercules-deobfuscator) at the pinned revision recorded in [`deobfuscator/primary/UPSTREAM.md`](deobfuscator/primary/UPSTREAM.md). The local syntax and useful-source fixes are retained because the upstream revision, run verbatim against the reported 1.6.2 sample, emits constants plus an invalid assignment. The older in-tree VM-reconstruction path is **not imported by the production adapter**.

## Bot integration

- `.hec` invokes the primary decoder directly.
- ZigZag `.deobf` routes a detected Hercules file to the same adapter.
- The adapter only accepts source-mode results; diagnostic/disassembly text is not attached as Lua.
- Reconstructed source is checked as Lua 5.1, Lua 5.3, Lua 5.4, or (when it uses Luau extensions) Luau before the repository's scope-aware Renamer runs. The Renamer can suggest readable replacements for temporary identifiers such as `vN` / `tN` and updates bound local-function call sites together. These names are inferred reading aids, not recovered original names.
- The Renamer is static and conservative. It leaves ambiguous bindings alone; unchanged names do not imply source recovery.

## Supported formats

The bundled package documents Hercules 1.6.x–2.0.1 VirtualMachine payloads and Lua 5.4 BytecodeEncoder payloads, including the nested VM-in-BytecodeEncoder route. Format recognition and syntax validation do not prove behavioral equivalence or original-source recovery. Unsupported or non-source results fail closed without a `.lua` attachment.

**No submitted or recovered Lua is executed.** The decoder parses and reconstructs bytecode as data. A successful output is still an unverified static reconstruction.

## Synthetic smoke test

The package includes a deterministic generator for a small synthetic Hercules VM payload. It is suitable for smoke tests and does not run Lua:

```sh
python3 Hercules/deobfuscator/primary/gen_hercules_sample.py /tmp/hercules-synthetic.lua --seed 7 --watermark v2.0.1
python3 Hercules/deobfuscator/bot_adapter.py /tmp/hercules-synthetic.lua /tmp/hercules-output.lua --candidate-or-constants /tmp/hercules-report.txt
```

The adapter prints `HERCULES_V1:MODE=decompiled` when it writes source. Docker's build smoke test uses this generated payload and checks its recovered literal without executing the output.

## Source and license

The bundled implementation and its Apache License 2.0 are in [`deobfuscator/primary/`](deobfuscator/primary/). The production adapter explicitly places that package first on `sys.path`; it does not import the former in-tree `deobfhercules` package. Existing research artifacts and tests outside `primary/` are not production dependencies.
