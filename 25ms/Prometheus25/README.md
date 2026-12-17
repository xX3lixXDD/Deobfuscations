# Prometheus25 — 25ms-specific static adapter

This is a 25ms-focused driver for the repository's existing Prometheus static
lifter. It is deliberately kept separate from `WeAreDevs-Deobfuscator`: it
handles the 25ms banner and emitted operator macros first, then runs the
Prometheus pipeline with family detection disabled only after the banner check.
It never executes the input.

## Run

```sh
node 25ms/Prometheus25/adapter.js input.txt output.raw.lua report.json
```

The output is written with exclusive-create semantics. The input is never
modified and an existing output is never overwritten. The `.raw.lua` file is
the exact source emitted by the Prometheus pipeline; this adapter does not
beautify it, rename identifiers, repair labels, or otherwise edit it afterward.
The JSON report records input/output hashes, lift counts, and independent Lua
syntax status. `recoveryClaim` intentionally remains `not-established`: a
parseable lift and a zero missing-entry count are not proof that original source
or behavior has been fully recovered.

The pass is static-only. If the 25ms macro normalizer cannot safely parse a
variant, the adapter marks the macro pass as skipped and lets the Prometheus
parser try the original text. Inputs that do not meet the 25ms banner gate are
rejected. Lua output that fails syntax/scope validation is still retained as
raw engine output with `syntax.valid: false`, so its real result can be
inspected without disguising it as successful source recovery.

## Optional semantic Renamer (separate copy only)

```sh
node 25ms/Prometheus25/renamer.js input.lua renamed-copy.lua report.json
```

This is not called by the Prometheus adapter. It uses the repository's
scope-aware semantic-renaming stage, with a 25ms-specific mode for compact
`uN`/`tN`/`vN` registers and `pN` parameters. It uses evidence-based role names
when supported by the binding's writes and references, and collision-free
`TemporaryN` names when evidence is ambiguous; local function declarations
and their resolved call sites are renamed together. The JSON report includes a static call-site map, inferred/temporary name source, and call-site counts; these are AST observations, not runtime hooks or captured behavior. It targets bound identifier references;
not globals, property/table keys, strings, comments, expressions, or control
flow. Names are best-effort labels inferred from observable usage, never claims
about the original source names. The renamer creates a *new* output file using
exclusive-create semantics and refuses input/output path collisions or existing
outputs. It does not rewrite the raw Prometheus result unless someone explicitly
runs it with that file as input and a different destination. The historical
`*.prometheus25.raw.lua` artifacts are intentionally not passed through it.
