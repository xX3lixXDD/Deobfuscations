# Arena Deobfuscation — WeAreDevs

WeAreDevs/Prometheus deobfuscator — supports the WeAreDevs fork + latest version · MIT

This engine incorporates and adapts the static Prometheus deobfuscator from
[`prostone4/Prometheus-Deobfuscator`](https://github.com/prostone4/Prometheus-Deobfuscator)
(upstream revision `dbcc0a2a27b5a6bdd0385d8966b74f55eaf4f313`). The upstream
implementation is already integrated here; this checkout also contains local
compatibility, safety, and VM-lifting changes. Do not replace this directory
with a raw upstream copy. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
for attribution and license terms.

---

```bash
node bin/pdeobf.js script.lua
node bin/pdeobf.js script.lua -o out.lua
```

> requires node 16+

