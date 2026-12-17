# 25ms static tools

The canonical 25ms path is `Prometheus25/adapter.js`: it accepts only inputs
with a 25ms banner, applies the conservative operator-macro normalizer when
supported, and passes the resulting text to the repository's static
WeAreDevs/Prometheus engine. It never runs Lua. It writes the exact engine
output, separately reports lift counts and syntax status, and does not rename,
format, strip labels, remove AntiTamper code, or otherwise edit the result.

The stand-alone `Prometheus25/renamer.js` is a separate optional utility. It
uses the repository's scope-aware semantic Renamer and writes only to a new
output path. ZigZag's `.rename` action uses this Renamer. It is not invoked by
the 25ms deobfuscation path, so `.25ms` continues to deliver raw engine output.

```sh
node 25ms/Prometheus25/adapter.js input.lua output.raw.lua report.json
node 25ms/Prometheus25/renamer.js input.lua renamed-copy.lua report.json
node --test 25ms/normalize-macros.test.js 25ms/Prometheus25/renamer.test.js
```

The old ZigZag-linked 25ms runtime tracer, mixed macro-repair/devirtualizer
wrapper, and legacy Python `deob-src` path have been removed. No protected
sample or output is executed. A parseable
output or positive VM-lift count does not establish complete source recovery or
behavioral equivalence. Keep raw Prometheus outputs distinct from any optional
renamed copy.
