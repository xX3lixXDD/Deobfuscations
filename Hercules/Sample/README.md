# Hercules sample set: raw corpus outputs

## Six corpus samples (two per strength)

The three strength labels and source files are from the user's requested [terrorlua/obfuscator-samples/Hercules corpus](https://github.com/terrorlua/obfuscator-samples/tree/main/Hercules). The files under `Maximum/`, `Medium/`, and `Minimum/` are **raw output artifacts**: each `.deobfuscated.raw.lua` is exactly the source text written by `Hercules/deobfuscator/bot_adapter.py`. No ArenaCleaner pass, comment removal, formatting, or other post-edit was run on those six outputs. Original encrypted files were copied byte-for-byte.

| Strength | Corpus id | Encrypted input | Raw deobfuscated output | Input / output bytes | Syntax |
|---|---|---|---|---:|---|
| Maximum | `e81803348385f1e2` | [encrypted](Maximum/e81803348385f1e2.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Maximum/e81803348385f1e2.lua) | [raw output](Maximum/e81803348385f1e2.deobfuscated.raw.lua) | 135,316 / 1,279 | Lua 5.1 valid |
| Maximum | `e358b1be4b7667a9` | [encrypted](Maximum/e358b1be4b7667a9.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Maximum/e358b1be4b7667a9.lua) | [raw output](Maximum/e358b1be4b7667a9.deobfuscated.raw.lua) | 135,636 / 655 | Lua 5.1 valid |
| Medium | `b42c025d1c3ba395` | [encrypted](Medium/b42c025d1c3ba395.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Medium/b42c025d1c3ba395.lua) | [raw output](Medium/b42c025d1c3ba395.deobfuscated.raw.lua) | 137,163 / 612 | Lua 5.1 valid |
| Medium | `4eb5c7efb6f3ce5b` | [encrypted](Medium/4eb5c7efb6f3ce5b.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Medium/4eb5c7efb6f3ce5b.lua) | [raw output](Medium/4eb5c7efb6f3ce5b.deobfuscated.raw.lua) | 137,439 / 704 | Lua 5.1 valid |
| Minimum | `487a91c7a0a3b7ed` | [encrypted](Minimum/487a91c7a0a3b7ed.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Minimum/487a91c7a0a3b7ed.lua) | [raw output](Minimum/487a91c7a0a3b7ed.deobfuscated.raw.lua) | 133,116 / 658 | Lua 5.1 valid |
| Minimum | `91ea454d7439af66` | [encrypted](Minimum/91ea454d7439af66.encrypted.lua) · [upstream](https://github.com/terrorlua/obfuscator-samples/blob/main/Hercules/Minimum/91ea454d7439af66.lua) | [raw output](Minimum/91ea454d7439af66.deobfuscated.raw.lua) | 134,480 / 650 | Lua 5.1 valid |

All six adapter runs returned `MODE=decompiled`; a Lua 5.1 parser accepted every raw output. The adapter's own automatic renamer is part of that invocation; the saved raw files are not edited afterward. Syntax validity alone does not establish full payload recovery or behavioral equivalence.

## Important limitation of these six examples

Static inspection shows these recovered bodies are loader-shaped (including `HttpGet`/`loadstring` patterns and/or proto stubs). **No remote payload was fetched, and no Lua was executed.** These tests establish the tool accepts these samples and emits parseable source, not that remote payloads were recovered or that the output is safe to run.

## Earlier cleaned demonstration (kept separate)

The root-level `b42c025d1c3ba395.deobfuscated.lua` is the earlier cleaned demonstration from the previous request, not one of the six raw outputs. It has comments removed by AST/CST comment nodes. The raw, untouched Hercules output is now separately available at `Medium/b42c025d1c3ba395.deobfuscated.raw.lua`.
