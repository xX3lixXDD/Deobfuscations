# Hercules two-sample ArenaCleaner audit

Generated from static parsing and AST reports. No sample was executed.

## Classification and stage artifacts

### Minimum — `12dbea6cf1f40c81.lua`

- Hercules generation route: **V2 candidate** (not a GUI compatibility fixture). Output-body AST parsing fails at line 27, so completeness is not established; this classification is content-derived, not copied from the candidate's comments.
- Full source chain: `minimum.input.lua` → `minimum.hercules-candidate.txt` → `minimum.zigzag-inspection.txt`.
- Candidate size: 81,445 bytes, 960 physical lines (959 newline characters). Lua 5.1 parsing fails at line 27 (`71 = 57`); lexical inspection finds 16 numeric-literal assignment targets and 4 `nil` member/method receivers.
- ZigZag marks it `syntax-invalid-candidate`, attaches it as `.txt`, and skips both ArenaCleaner and the source cleaner. **There is no After file**, because there is no valid AST to transform.
- Raw lexical counts are 716 `reg_` token occurrences and 1,014 broad synthetic-pattern matches. They are not AST variable counts and may include non-variable tokens; `report.json` records that limitation.

### Medium — `0348a2b633398b80.lua`

- Hercules generation route: **V1 fallback** (compatibility-only; not evidence of Hercules V2 GUI support). Deobfuscation assessment: **complete**, per the user's correction and AST/content review; the stale warning header is excluded. Code cleanup is reported separately below.
- Full source chain: `medium.input.lua` → `medium.hercules-v1.lua` → `medium.arena-cleaner-after.lua`; the actual integrated result is `medium.zigzag-after.lua`.
- Hercules Before: 5,096 bytes, 138 physical lines; valid Lua 5.1 AST. Direct ArenaCleaner After: 4,823 bytes, 138 physical lines; valid Lua 5.1 AST. ZigZag integrated output: 4,711 bytes, 130 physical lines; valid Lua 5.1 AST. The integrated output is formatted and retains the AST-cleaned forms; string-index syntax does not return.

## Required counters (Medium)

| Metric | Before | After | Explanation |
|---|---:|---:|---|
| `reg_` unique names / AST occurrences | 1 / 24 | 1 / 24 | `reg_15` remains a global-like binding; global writes may be observable, so it is not deleted. |
| Detected synthetic unique identifiers | 10 | 1 | Generated `var_*` names are renamed; the remaining identifier is `reg_15`. |
| Generated local bindings | 11 | 0 | AST binding analysis; the renamed locals use semantic role names. |
| Identifier-string `IndexExpression` nodes | 151 | 0 | 150 dot-property rewrites plus one read-only `game:GetService("Players")` rewrite. |
| UDim2 constructor calls simplified | 26 | 0 | All are `UDim2.new/3`, not the exact four-argument form; no argument was invented. |
| Vector2 constructor calls simplified | 2 | 0 | Both are `Vector2.new/1`; the expected second argument is absent. |
| Color3 constructor calls simplified | 20 | 0 | All are `Color3.fromRGB/2`; the expected third argument is absent. |
| Terminal bare returns | 4 | 1 | Three callback-path bare returns removed; the top-level result-table return remains. |
| GUI Instances / local hierarchy links | 8 / 7 | 8 / 7 | Instance/property order is retained. |
| Connect callbacks recognized | 3 | 3 | They are already inline; callback identity/shape is not rewritten. |

All 48 constructor candidates are represented by 18 grouped AST rejection records in `report.json`; each record includes an `occurrences` count and its arity-based reason. GUI parent analysis also records that `playerGui` is not a locally reconstructed Instance, so the root hierarchy depth remains unknown.

## Root-cause repair and limits

- Identifier-like string indexing now normalizes to dot properties in both reads and assignment targets. The special global `game["Service"]` **read** still becomes `GetService`; assignment targets never become method calls. Dynamic and non-identifier keys remain untouched.
- Exact AST-only Roblox datatype simplifications were added for proven UDim2 zero-component layouts, Vector2 constants, and Color3 RGB values made solely from 0/255 channels. The sample's malformed/incomplete call shapes are deliberately rejected; **zero sample constructor calls are changed**.
- Bare zero-value returns are removed only at terminal function paths. Valued and nonterminal returns remain.
- GUI property/Parent assignments are not regrouped or reordered: assignment order can fire Roblox events or change observable state. No safe restructuring was proven for this sample.
- `reg_15` is retained because it is written as an unresolved global; the analyzer cannot prove those writes have no environment side effect. No VM semantics or missing values are guessed.
- Direct and integrated outputs differ in blank lines, indentation, and formatting. The actual pipeline was reparsed; no later stage restored the old bracket-index form.
- Syntax parsing is not runtime validation. No output is certified as behaviorally equivalent or safe to run.

## Validation

- `ArenaCleaner npm test`: **202 passed, 1 skipped, 0 failed**.
- `ZigZagV2 npm test`: **88 passed, 0 skipped, 0 failed**.
- `DiscordBot npm test`: **1,954 passed, 224 skipped, 15 failed** in the full repository suite; the relevant `test/hercules.test.js` + `test/tools.test.js` subset passes **66 passed, 1 skipped, 0 failed**. The full-suite failures require separate triage; they are not represented as passing.
- Complete Before/After sources, stage outputs, and transformation/rejection details are included here; `report.json` is the machine-readable audit.
- No output script was executed. No commit was made.

## Status-field correction

`report.json` schema v2 has separate `deobfuscation`, `codeCleanup`, and `semanticEquivalence` fields for each sample. The stale Medium warning banner no longer drives any quality classification. Medium is recorded as deobfuscation-complete while cleanup remains independently measured; equivalence remains unverified. Minimum remains a content-derived syntax-invalid candidate. AST validity is evidence about parseability, not proof of completeness or semantic equivalence.

## Before / After snapshot (Medium)

- Before: 5,096 bytes; 151 bracket string-index expressions; 10 generated identifier names and 11 local generated bindings; 3 event callbacks; syntax-valid Lua 5.1.
- After ArenaCleaner: 4,823 bytes; 0 bracket string-index expressions; 1 generated identifier (`reg_15`, 24 writes) and 0 generated local bindings; callbacks/constructor-call arities preserved; syntax-valid Lua 5.1.
- Transformations: 173 reported in the audit (11 local renames, 3 terminal bare-return removals, 8 recognized decompiler comments removed when requested, 150 dot-property conversions, 1 service lookup). No constructor arguments were synthesized and no output was executed.
