# Upstream provenance

- Repository: https://github.com/kuramaid/hercules-deobfuscator
- Pinned revision inspected: `42329610e53ba915ee0bb79ea8448cda3f12431d`
- Vendored package path: `hercules/deobfhercules_fixed/`
- Upstream license: Apache-2.0 (`LICENSE`)

The primary engine in this directory is based on that package. The vendored
copy retains a small set of local, syntax-checked fixes rather than replacing
them with the upstream files verbatim: the register decompiler tracks stable
local write targets, the expanded fallback emits useful source when the v2
pass collapses to a stub, and the source adapter omits the constants inventory
from Lua attachments. These changes are covered by the regression fixture at
`DiscordBot/test/fixtures/hercules-0348a2b633398b80.lua`.

The pinned upstream checkout was also run against that fixture. Its default
VM output contained only the constants inventory and an invalid call-expression
assignment. The local fixes are therefore intentionally retained: copying the
upstream revision over the patched files would reintroduce the reported
constants-only/syntax failure for this sample.
