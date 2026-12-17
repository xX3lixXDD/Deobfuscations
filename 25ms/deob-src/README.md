# 25ms deobfuscator

    python3 -I deob.py sample1.txt sample2.txt -o out

Python 3.8+, standard library only. The input is parsed and decoded, never executed.

## Outputs
- String-table variant: `.deob.lua` (readable code), `.strings.txt` (decrypted strings, one per call site), `.table.txt` (string table).
- Packed variant: `.loader.lua` (unpacked, formatted VM loader), `.payload.bin` (still-encrypted VM payload).

## Limits
- Virtual machines are not devirtualized, so the original source is not reconstructed.
- The packed variant's payload stays encrypted.
- Written against two samples; other builds of the obfuscator may need changes.
- The parser covers the Luau syntax these samples use (no interpolated strings or complex type annotations).
