# Arena Cleaner — Arena Devs

A static analysis and conservative post-processing workspace for Lua
decompiler output. **Not a deobfuscator, complete source reconstruction, or
semantic-equivalence verifier.** No Lua source is executed, loaded as code, or
sent to URLs contained in it. The HTTP service accepts source sent by its user;
run it in a trusted environment and do not expose it publicly without adding
authentication, TLS, rate limits and operating-system isolation.

## Run

Requires Node.js 20+. From this directory:

```sh
npm ci
npm start
```

Open the listed port. `PORT` selects the port; the server listens on all
interfaces. No external assets are used. The editor, clean, copy, download, line comparison, progress indicator, AST,
variable mapping, unresolved, flow, transformation and JSON report viewers all
operate on the actual API response. Viewer output is capped; report download
retains the complete (bounded) response. Reports
are held in memory in the browser and downloaded only on request; the server
does not persist source files.

```js
import {clean} from './src/cleaner.js';
const result = clean('local v1 = game:GetService("Players")\nreturn v1', {dialect:'lua51'});
// result.ok, result.code, result.report
```

Use `{strict: true}` (or the UI Strict checkbox) to reject any candidate that
requires a transformation not formally verified. This returns
`UNVERIFIED_TRANSFORMATION` without output. An unchanged input can pass, but
its result remains `UNVERIFIED` or `PARTIAL`; strict mode does not prove the
original source is safe. The default remains the earlier, explicitly
unverified reading-candidate behavior. Discord currently uses this default.

`clean` is synchronous and meant for trusted embedding. The UI uses a worker
with a 15-second deadline, 1 MiB input limit, AST limits, and a V8 old-heap
limit (not a hard total-memory limit). The worker is not a security sandbox.

## Current behavior

- Lua 5.1/5.2/5.3 use luaparse for parsing and AST-based scoped analysis.
  This is not a complete compiler or full conformance guarantee. Inputs and
  output are reparsed and checked when transformations are applied.
- Luau has an experimental tree-sitter CST parser. Lua-compatible input can
  use the scoped AST passes; Luau-specific syntax uses CST analysis and a
  formatting-only path. Lua 5.4 has an experimental subset path: StyLua's
  Lua 5.4 syntax checker and the Luau CST must both accept the input, so valid
  constructs such as `goto` can be rejected. Scope/data-flow/CFG analyses for
  the CST paths are unavailable, not silently represented as successful. This
  is **not full Lua 5.4 or Luau support**.
- Luau output is pretty-printed with StyLua by default (`{format:false}` opts
  out). The formatter result must reparse, and its tree-sitter CST must match
  the input except for semicolon separators and empty-statement nodes StyLua
  removes. This produces readable indentation and line breaks, but is not proof
  of runtime behavior. Unsupported syntax or a changed CST is rejected.
- If a Hercules-branded decompiler result contains writes such as
  `{}["Title"] = ...`, ArenaCleaner rejects it as
  `INCOMPLETE_DECOMPILATION` and reports the invalid assignments and unresolved
  placeholder counts. Formatting cannot restore missing VM register/callback
  bindings, and the cleaner does not invent them.
- Lexical scope analysis records declarations, reads, writes, captures and
  upvalues, including `repeat` condition scope, for-loop iterators, initializers,
  closures and implicit method `self`. Renaming requires a supported explicit
  hint and a binding cross-check. Distinct shadowed bindings can be renamed
  independently, with globally collision-free labels. It also recognizes a
  consecutive `game` property-lookup register chain and a reused register whose
  final explicit result is `CreateWindow`: labels describe the final role but
  the register retains its intermediate values. An unknown `WaitForChild`
  argument is never guessed. Tables and explicit window calls can get generic
  `values`, `options`, or `window` labels; repeatedly assigned function or
  option-table registers can be labeled `callbackRegister` or `optionsRegister`.
  A direct `Instance.new("Class")` binding can use the class role, and one
  unique literal assignment to that same binding's `.Name` can refine it
  (for example `TextLabel` + `Name = "Title"` → `titleLabel`, or `TextButton`
  + `"CheckKeyBtn"` → `checkKeyButton`). Changed/ambiguous names, reassigned
  bindings and unknown classes fall back conservatively. Generated locals with
  no reads can be pruned when uninitialized or initialized only by primitive
  literals; effectful or multi-result initializers, writes, captures, comments
  and parameters are preserved. Reused registers without supported evidence
  remain unchanged. Inferred labels are reading aids, not recovered originals.
  Lua debug/introspection may observe renaming or local removal.
- Roblox GUI analysis now follows AST bindings across unique `Instance.new`
  definitions, literal `.Name` assignments, constructor `Parent` arguments,
  and a unique `.Parent` assignment. It reports class/name roles, local
  hierarchy links, `Connect` event names, callback form, and captured locals.
  A local function passed exactly once to a named event's `Connect` can receive
  an event-derived label (for example `onActivated`) only when its binding has
  one function definition and no reuse, reassignment, or capture. Ambiguous
  instance values, multiple/dynamic names, dynamic parents, and reused handlers
  are recorded as rejected candidates; the analyzer does not inline callbacks,
  reorder event setup, invent missing code, or remove captured values.
- Every successful and failed `clean` response includes a Quality Report.
  It counts remaining generated identifiers (including unbound global register
  names), explicitly SAFE transformations, AST-validated but unverified
  transformations, rejected GUI reconstruction candidates, AST parse/validation
  errors, stale Hercules capture annotations, and reconstruction failures.
  Unbound generated globals are reported but never pruned because they may be
  observable global writes.
  `safeTransformations` remains zero unless a rule is explicitly proven safe;
  AST validation and passing tests are not behavioral-equivalence proof.
  Each report says `v2GuiFixture.status: UNAVAILABLE`. The checked-in
  `DiscordBot/test/fixtures/hercules-0348a2b633398b80.lua` is labeled and tested
  only as a Hercules V1.6.2 GUI compatibility sample; it is not represented as
  a Hercules V2 sample. Hercules V2 calculator tests and synthetic GUI unit
  tests likewise do not establish Hercules V2 GUI support.
- AST edits preserve source comments and formatting outside edited spans by
  default. Callers may explicitly request `stripDecompilerComments`; only
  parsed comments with exact known Hercules/Renamer diagnostic prefixes are
  removed, and ordinary source-authored comments are kept.
- A narrowly bounded initial-chunk pass compacts a table with positive integer
  literal keys whose values are all proven nil in the **supplied source**,
  with no preceding calls or effects; comments and unresolved markers prevent
  compaction. A further pass can eliminate a fresh non-escaping empty table
  when all reads are its length or a side-effect-free local/literal index. It can process up to 16 independent top-level empty tables per request, including simple `local values = {}` declarations:
  `#values` becomes `0` and `values[index]` becomes `nil`. Mutation, escaping,
  captures, unknown/side-effecting indices, comments and goto prevent removal.
  This describes the supplied reconstruction only: it does not mean that an
  incomplete decompiler recovered the original table values.
- An adjacent unluac-style receiver/alias/method/result-call sequence can be
  reconstructed as a colon method call if both temporaries are uncaptured and
  the alias has no other uses. Argument text and multi-return parentheses are
  preserved. A second scope-checked naming pass can then derive a name from an
  explicit call such as `game:GetService("Players")`; this name is inferred,
  not recovered from the original source. Incomplete or reused receiver aliases
  and extra arguments are retained.
- Adjacent generated-register setup and field lookup or callable invocation
  can be combined only within one block when the register is not captured,
  comments are preserved, and the call does not use that register as an
  argument or elsewhere in the rewritten expression. Up to four validated
  rounds can combine a longer chain, including explicit method calls such as
  `:WaitForChild(unresolved_7)`. Lookups, calls and argument lists are retained.
  Uninitialized generated locals in a multi-name declaration can also be removed
  when they have no lexical reads, writes or captures. A declaration can be
  removed in full only if every binding is unused and eligible; comments,
  initialized declarations and unknown markers are preserved. Debug
  hooks or local-variable introspection can observe removed assignments/locals,
  and allocation-sensitive behavior can observe table compaction.
  There is no general-purpose indentation formatter, dead-code remover,
  control-flow rewriting, VM devirtualizer, inference of absent constants,
  or rewrite to/from `GetService`. Guards, calls, multiple returns and varargs
  are untouched. Strict mode refuses these unverified edits.
- Reports include bounded lexical scopes, captures, AST node types and original
  spans, syntactic PSU-style indicators, table literal types, simple numeric
  sequence/period analysis and lexical table references. Arbitrary repeated
  expressions are not assumed equal or removed. Syntactic table bindings do not
  prove which object a later reference observes.
- Explicit unresolved markers are bound to their lexical definitions where
  possible. The graph records syntactic possible assignment dependencies and
  call/return/control-flow impacts and associated function IDs. It does **not**
  model general reaching definitions, runtime taint,
  parameters, heap mutation or interprocedural flow; missing edges are not proof
  of safety. Candidates are empty rather than invented. Marker counts are lower
  bounds and are occurrence counts, not distinct unknown values.
- A separate data-flow pass reports conditional same-block literal and copy
  facts from explicitly present tokens only, excluding captured locals and
  stopping at calls and control-flow barriers. It makes no substitutions and
  is not general interprocedural or heap analysis. Literal inventories are
  bounded and do not decode string tables or evaluate expressions. A separate
  register-origin view lists bounded syntactic definitions, reads and explicit
  dependencies for registers such as `v12`, with binding and function IDs;
  it does not calculate reaching definitions or recover the original values.
  A separate conservative inert-prefix diagnostic flags a numeric-for bound
  that is nil in the supplied candidate if the loop is reached. It records
  the source of the nil but does not infer or repair the missing original value.
- A bounded intraprocedural structured CFG represents branches, loops, breaks
  and returns. Only literal truth is used to prune edges. Goto/labels cause
  reachability to be reported as unknown; exceptional exits and interprocedural
  calls are not modeled. The separate dead-code report identifies structurally
  unreachable statements but classifies the rest as unknown; it never removes
  anything. CFG, AST, table, scope and unresolved details have explicit caps.
- Reports include input/output SHA-256, stats, per-rename source spans (UTF-16
  code-unit offsets, end exclusive) and line/column, all applied transformations,
  removed register-setup statements, preserved statement count, unresolved
  marker locations, per-edit evidence, limitations and warnings. Register-fold
  locations use the relevant intermediate source (`after-first-pass` or
  `after-fold-N`), and are labeled accordingly; late renames and subsequent
  table edits have their own indicated intermediate coordinate spaces. Removed local register names are reported separately. Reparse and structural
  comparisons confirm the intended edits, not runtime equivalence. `PARTIAL` means explicit unresolved markers were detected;
  otherwise confidence is `UNVERIFIED`. Neither is proof of equivalence.
  `VERIFIED` and `HIGH` are intentionally not emitted.

The long PSU example supplied by the user contains missing arguments and
uninitialized registers; its original URL, original hook, and exact calls
cannot be derived from those lines alone. This tool will not invent a
`Humanoid` argument or replace direct property access with a service call. A
real obfuscated input and raw unluac output are needed to trace whether the PSU
VM decoder omitted information.

The PSU bot now runs this cleaner on the candidate *after* the existing PSU
cleanup/formatter. It sends one source file and a Discord result component with
Arena Cleaner change and rename counts, unresolved marker occurrences and confidence.
The reported name and change counts cover only Arena Cleaner, not the older cleanup. If this stage fails or is missing,
the validated previous candidate is retained and the component says the analysis
was unavailable. It does not execute the input. Packaging was updated but a
Docker image build and real PSU end-to-end run have not been verified here.

## Tests

```sh
npm test
```

Tests cover AST/CST parsing by dialect, closures, shadowing, comments, varargs,
large repeated tables, explicit literals, dependency graph, conservative CFG,
invalid syntax, strict-mode refusal, the real HTTP/PSU worker paths, and DOM UI integration. Tests
use synthetic input as inert data. A user-provided external PSU sample can be
checked statically by setting `ARENA_REAL_SAMPLE=/path/to/sample.lua` before
`npm test`; the external repository declares no license and the sample is not
vendored. The raw obfuscated sample is not devirtualized by this tool.
There is no streaming/incremental parser or result cache yet (avoiding a shared
cache of potentially sensitive source). Identical input/output avoids the
second parse. Inputs remain capped at
1 MiB (512 KiB in PSU), the AST/CST at 100,000 nodes/30,000 statements, and analysis
has explicit report caps; limits are not an OS sandbox. Changed output is parsed separately to verify edits, so parsing is not incremental.
The server logs only fixed outcome codes and duration, not source text.
