# Luraph 14.3 / 14.7 research and bot behavior

The bot's `.lph` command and `.deobf` Luraph button deliver **only `.lua` or `.luau`**, never ZIP or a VM-data report. The one text result is `.lph --static`, which returns a static anatomy report described below; it runs no engine and executes nothing. They first attempt the corresponding user-provided 14.3 or 14.7 engine as described below. Both are experimental and neither guarantees recovery. On failure or an unusable result, for a recognized 14.3 or 14.7 banner the bot attempts static Luau formatting with StyLua's `--verify` for inputs up to 512 KiB and checks that visible URL spellings and LPH long-string payloads are preserved. If StyLua is skipped or fails, a second static pass inserts newlines only after semicolons outside strings and comments, then checks syntax with tree-sitter. This second pass supports inputs up to 4 MiB, refuses interpolated strings and malformed literals, and sends the unchanged input on failure. Both outcomes are clearly identified in the bot message: **formatted or unchanged protected wrapper, not deobfuscated source**. Input and output behavior are not verified; never execute untrusted code.

The `.detect` / `.deobf` router recognizes the two banner versions separately and routes either to `.lph`; banner claims are forgeable. The v14.3 archive's bundled sample was tested through its backend and produced a formatted wrapper, not decoded application code.

The v14.3 backend first uses the uploaded Apache-2.0 research scripts without executing Lua. The adapter only attempts their fixed-format decoder and a single-prototype structured candidate, rejecting missing evidence, multiple prototypes, excessive size, known unresolved branches, errors, or invalid Luau syntax. Its opcode mapping and control flow are hypotheses, not proof of behavior. The archive's own sample failed its deserializer; this is not general support for 14.3.

For v14.3 inputs up to 256 KiB, when the static adapter fails, the bot may try the v14.7 capture harness without an OS sandbox. **This fallback executes the input in a simulated environment** and returns only a clearly labelled, nonempty behavior trace if the harness reports a completed run; it is not a source decompilation, may omit branches, and is not behaviorally equivalent. If the run fails, the normal formatting/unchanged fallback remains. The user-linked sample `00d9961f61426877.lua` yields one observed statement, `print("Hello luraph!")`; its original source is unavailable and completeness is unverified.

The v14.7 backend and v14.3 trace fallback use the user's `fullsrc.zip` capture/lifter and Linux Luau binaries from `deob_Luraph_v14Full.zip`. **They execute uploaded Lua in an instrumented interpreter, without an OS sandbox in the current bot path.** A private work directory, restricted environment, resource limits and process-group cleanup are not filesystem or network isolation. Use `SAFE_MODE=on` to disable executing commands if untrusted inputs cannot be isolated externally. The supplied binaries are Linux x86-64; other platforms fall back. The bridge rejects unfinished or empty traces, oversized or non-UTF-8 results, symlinks and syntax errors; accepted candidates remain unverified.

For v14.7, if the normal lift times out and enough time remains, the bot retries with a fixed 0.25-second per-walk limit. Any accepted result is explicitly labelled **bounded VM analysis**, not recovered application source, and may contain VM implementation code, unresolved blocks or synthetic errors. No completeness or equivalence is claimed. This retry executes the submitted input again using the same unconfined backend; it is not a security boundary. If it fails or produces invalid syntax the existing formatted/unchanged fallback remains.

A user-provided `SYDproject.luraph.formatted_wrapper.txt` (SHA-256 `0f905e6c4479fb1537ef02bd1ee256a73bcc8f21a30da62ec071d60746c7c743`) is itself a formatted protected wrapper, not original application source. In a separate network-isolated bubblewrap test the normal lift did not finish within the configured limit. The bounded retry yielded a syntax-checked VM analysis containing numerous `devirt` errors; it did not recover the protected application. The file itself is not redistributed.

Formatting uses the native formatter in a bounded process with a restricted environment; it does not execute Lua or Luau. StyLua's AST verification is not a proof of runtime equivalence or a guarantee that an unchanged file is syntactically valid. No code, links, unknown instructions or library calls are intentionally removed. Formatting falls back instead of emitting an unverified or failed formatter result.

## Static research (not bot output)

`inline_vm_147.py` is an experimental **VM-layer inliner** for selected two-stream LZMA and Zstandard loader shapes: it replaces the matched runtime VM decompression call with the exact statically decompressed VM text in a Lua long literal, leaving the original encoded streams and all other bytes in place. It does not decode or lift the protected application's bytecode, remove the VM, or prove equivalent behavior. The resulting file is still a protected wrapper and is **not** used as bot output. The match is lexical, not a full control-flow proof, and the CLI does not check syntax; do not execute untrusted inputs or outputs. Use `python3 Luraph/inline_vm_147.py input.lua new-output.luau`; unsupported shapes fail rather than being rewritten, and existing output files are not overwritten.

On the pinned sets it recognized 21 of 56 real samples (four small and 17 large). Twenty resulting files and their inputs parsed as Luau; the remaining sample already has a stray `end` and both input and output fail syntax checking. All 21 retained byte-for-byte recoverable original VM and data streams. Parsing and stream identity do not prove runtime equivalence. To repeat this test, set `LURAPH_SAMPLE_DIR` to the pinned 32-sample directory and `LURAPH_REAL_SAMPLE_DIR` to the downloaded 24-sample directory, then run `python3 -m unittest discover -s Luraph -p 'test_*.py'`. The optional syntax check requires Node and DiscordBot dependencies. No Lua is executed.

`DiscordBot/src/luraph-dispatch-static.js` is a separate experimental VM research stage. Given extracted VM text, it uses a Luau syntax tree to specialize a candidate opcode decision tree for values 0–255, retaining unknown conditions and the original tree as a fallback. It stops specializing before statements that could mutate the opcode. The result is **VM implementation code**, not application code; syntax validation, identifying a dispatch candidate and static branch selection are not proofs of runtime equivalence. It cannot parse the protected program's prototype data and must not be used to run untrusted programs.

`.lph --static` now reads it as evidence, through `DiscordBot/src/luraph-static.js`: the command parses the wrapper as Luau, counts LPH payload blocks (size range, distinct characters, truncation), counts functions and `while true`/`repeat until false` loops, lists which of `loadstring`, `getfenv`, `setfenv`, `pcall`, `newproxy`, `getgenv` and `require` appear, locates the opcode dispatcher by the same two-value test, and reports the inferred prototype layout and how many of the 256 opcode branches resolve statically. It answers on every platform because nothing is executed and no vendored engine is required. The output is a `.txt` report that carries no payload bytes, no decoded data and no invented program, and it is labelled as anatomy in the bot message rather than as a candidate. This is the only bot path for Luraph that never runs input.

`read_071.py` is a deliberately hash-locked static reader for the VM and data extracted from the pinned real sample `071ece4a4f154e4a.lua`. Following its observed byte reader and tag branches, it decodes a candidate 1,238-entry constant pool and 173 prototypes containing 15,496 instruction records, with 172 prototype references and a candidate root of 149. Tags cover direct values, relative values, constant-pool references and bounded deferred prototype references. Signed instruction words are rejected; 5,329 bytes after the root index remain uninterpreted. It does not fully reconstruct control flow or the application.

`lift_071.py input.lua output.luau --prototype 1` connects the hash-locked reader to a bounded batch of the lexical lifter. It writes a **comment-only, non-executable candidate instruction listing**, never a recovered application: it leaves unsupported instructions unresolved, preserves PC labels without inferring reachability, and cannot resolve VM state or closure semantics. Prototype 1 currently yields 11 fragments of 51 instructions; candidate root 149 yields 31 of 684. The tool requires Node and DiscordBot dependencies, rejects other VM/data hashes, and refuses to overwrite the output. Its sample listing is [candidate-prototype-1.luau](attachments/candidate-prototype-1.luau). These numbers are not recovery coverage or proof of correctness. No Lua is executed.

A regression links the first opcode 175 to the specialized VM branch `o=(F[o])`: its inferred field 4 is 50. An earlier revision incorrectly reported 1 by using the wrong tagged operand; it has been corrected. Another regression takes actual candidate cells from instruction 9 and emits the VM-register fragment `P[15]=P[15]-P[45]` rather than using synthetic operand values. In the candidate root, following only that unconditional-jump opcode gives PCs `1 → 474 → 217`, where specialization emits `P[23]=F`; other control-flow cases are not handled. These are static, sample-local interpretations under ordinary initialization assumptions, not execution-verified results. Runtime reachability is unknown, the code may be bootstrap or anti-tamper code, and these fragments are not recovered application source. All other VM/data hashes are rejected.

The same module exposes `liftKnownInstruction(source, opcode, cells)` as a next-stage prototype. It substitutes explicitly supplied operand values into a selected sample-local VM handler using syntax-tree nodes, rejects unresolved program-counter accesses and certain writes/shadowing, and returns a Luau fragment. `inferPrototypeLayout` additionally records candidate physical prototype-field bindings from the enclosing factory; `liftKnownInstructionByFields` uses those inferred bindings to map caller-supplied fields into a handler. This is lexical evidence only: reassignment, control flow and indirect aliases are not fully modeled, so layouts and lifted fragments are not verified. Neither API obtains operands from protected bytecode, resolves remaining VM state, or reconstructs a complete application. Operand values are caller-supplied; do not treat them as recovered unless independently decoded. For a pinned real VM (`071ece4a4f154e4a.lua`), the inferred opcode field is 10, and the regression exercises opcode 20 with **synthetic** fields 7=9, 5=7, 8=3, obtaining `P[9] = P[7] - 3`; this tests handler specialization, not a recovered instruction from that application. No behavior equivalence is asserted.

The earlier claim of 9 recognized dispatchers was unreliable: some selected loops were actually small-tag reader loops, rather than the opcode dispatcher. The current heuristic rejects such low-range tests and supports both `repeat ... until false` and `while true` layouts, including parenthesized array reads. It selects a candidate in 20 of 23 extracted two-stream VMs in the pinned sets; identification is heuristic, not a proof. All 20 outputs parse, and the hash-pinned regression can be run with `LURAPH_SAMPLE_DIR=/tmp/lph-corpus LURAPH_REAL_SAMPLE_DIR=/tmp/lph-real node --test DiscordBot/test/luraph-dispatch-static.test.js`. Each sample runs in a separate Node process to release parser memory. The other three are rejected, not devirtualized.

The Python `unpack_147.py` module is retained for offline analysis and tests. It extracts observed single- and two-stream envelopes without running input and produces an inspection report, **not a decompiled application**. Its `partial_vm` mode identifies one recognizable VM text in two decompressed streams; `partial_embedded_vm` refers to a single Zstandard stream with VM data *inferred* from the loader layout; `partial_source_blob` is a single decompressed stream that resembles VM source; `partial_encoded_blob` is only a decoded base85 layer whose contents remain unknown. The latter may include up to three bytes of padding. These labels are heuristics, not proof of origin or completeness. A version banner can be forged.

`corpus-manifest.json` records hashes and modes for 32 reproducibly selected files smaller than 400,000 bytes from [terrorlua v14.7 samples](https://github.com/terrorlua/obfuscator-samples/tree/6fe426e556401fe204e704f3d424f0cdc90232dc/Luraph/v14.7): 4 two-stream VM extractions, 12 presumed single-stream data extractions, 13 outer layers, and 3 unchanged. One sample previously classified as a source-like single stream, `2d67b51f9df64260.lua`, is truncated in its second LPH literal. It is now correctly marked unchanged; the first decoded stream alone is not a complete envelope or recovered application. Four two-stream VM texts and 14 compatible decoded streams matched the [binxgtl/luau-vmp-deobf](https://github.com/binxgtl/luau-vmp-deobf/tree/2ef18387b69e94ce71e42d2b2c2456329f208f99) static loader byte-for-byte. That project's full devirtualizer executes a bootstrap in a lexical sandbox; it is not used here.

On the same 32 files, a layout-only experiment with StyLua disabled yielded 31 syntax-checked, whitespace-only wrappers and one unchanged fallback. **None is a source recovery**; input behavior is not verified. The sample set is small and size-selected, not representative of all 1,123 files. Public corpus samples are normally linked rather than copied because their license is not established. One [user-requested example](preview/README.md) and its formatted output are included for inspection; permission to redistribute them has not been established. The [before/after sample pairs](Samples/README.md) are synthetic envelopes generated by us, not produced by official Luraph; the decoded test data is directly compressed source, not virtualized application code.

A second, independently selected set of **24 real labelled v14.7 samples** (524,288–3,000,000 bytes) is pinned by Git blob and SHA-256 in `real-large-corpus.json`. The bot's layout-only pass formatted 22 and returned 2 unchanged; none is recovered application source. Separately, static envelope analysis identified 19 two-stream VM candidates, one presumed single-stream data block, three outer layers and one over-limit fallback. These classifications are unverified and do not devirtualize the program.

Fetch and hash-check this set with `python3 Luraph/fetch_real_samples.py /tmp/lph-real`, then run `LURAPH_REAL_SAMPLE_DIR=/tmp/lph-real node --test DiscordBot/test/luraph-real-corpus.test.js`. This downloads the public files into the specified directory and does not execute them. Their repository has no declared license; obtain permission before redistributing. The optional regression verifies exact original bytes except inserted line breaks and accepts unchanged fallback if syntax checking fails. Real examples include [28510f8fae914853.lua](https://github.com/terrorlua/obfuscator-samples/blob/6fe426e556401fe204e704f3d424f0cdc90232dc/Luraph/v14.7/28510f8fae914853.lua) and [033c04faccea08b2.lua](https://github.com/terrorlua/obfuscator-samples/blob/6fe426e556401fe204e704f3d424f0cdc90232dc/Luraph/v14.7/033c04faccea08b2.lua).

Run `python3 -m unittest discover -s Luraph -p 'test_*.py'` for synthetic tests, or `python3 Luraph/check_corpus.py /path/to/v14.7` against the earlier pinned corpus files. Input is limited to 4 MiB, each decoded research block to 4 MiB, and output to 8 MiB. Process limits are not a network/filesystem sandbox.

## User-linked v14.7 sample 17becc31689282a5

The [real sample](https://github.com/terrorlua/obfuscator-samples/blob/de98ebf54106019f18ad1fa7c741b96792c09976/Luraph/v14.7/17becc31689282a5.lua) is 596,434 bytes (SHA-256 `7a1755024887f64d8c6e6bd7165c91e598b6bf6374cac9dcd909eff6d9923c91`). On the current bot the source is returned **unchanged**, not recovered. Both tree-sitter-luau and the archive's Luau AST parser reject the bare quoted-string method call ending in `':find(E,1,true)` at line 3, column 593869 (one-based). The layout checker receives source on stdin; parsing an empty stdin is not a test of a file supplied as an argument.

An offline experiment added parentheses around that one string literal, making the modified wrapper parse; this is an unverified change and not a recovered application. In a separate isolated run with a Python Zstandard module installed in the private job, the engine reached 23 candidate functions but timed out at 100 seconds during devirtualization without yielding output. No runtime equivalence or source recovery was established. Optional regression for the exact file: `LURAPH_17BE_SAMPLE=/path/to/17becc31689282a5.lua node --test DiscordBot/test/luraph-17be.test.js`. The real sample is not redistributed here because its repository does not declare a license.

## Newly uploaded v14.3 archive

The user's new branch upload `Luraph-v14.3-deobfuscator-main (1).zip` at commit `4f482a0` has SHA-256 `9ceeef07b31004456f9c99965a05d04b202c7b43fc5d0ae3f0e20fb239debf66`. It contains Python research scripts and an Apache-2.0 LICENSE. `translate_proto.py` renders a listing of VM mnemonics rather than runnable Lua, and its deserializer and opcode table contain fixed sample-specific assumptions. The archive README does not document an end-to-end workflow.

A bounded static experiment on its bundled `sunjingwoo.lua` and our real v14.7 sample decoded a first block but feeding that block directly to the archive's LZMA script yielded zero-filled output until the 4 MiB limit (reported incomplete) for both. This is not proof that the bundled v14.3 sample is unsupported: the archive does not explain the needed stream or offsets. Separately, supplying the already extracted v14.7 data stream from sample `071ece4a4f154e4a` to `translate_proto.py` failed at its constant-pool check (`implausible constant count -21689`). The v14.7 stream's format may require different handling, so this does not establish the archive's capabilities on other data. No Lua was run in these two tests. The bot now attempts a conservative 14.3 adapter, but it rejects this incomplete analysis rather than sending a mnemonic listing as Lua. This experiment does not establish end-to-end recovery.

## Earlier v14.7 archive experiment

The archives added at GitHub commit `b0f85feb0b7547b92dc1f9f3d162e3f23478dcbd` are `deob_Luraph_v14Full.zip` (SHA-256 `19104bbd4842aaeefcff815af8a99b196412a5db946c2e207a1400caaa9dc654`) and `fullsrc.zip` (SHA-256 `5632106bf4f212153ece803fd170e724fef3baa742a46076a8e3ab146bb222bb`). The former documents v14.2 and explicitly says its devirtualization has unresolved limitations. The latter contains a 14.7 plugin: its standalone static unpacker returned byte-for-byte identical VM and data streams to our reader for `071ece4a4f154e4a.lua`. This establishes envelope decoding for that sample only, not devirtualization.

A separate one-off Linux test ran the latter archive's deobfuscator with the former archive's `luau` and `luau-ast` binaries (the latter archive did not include Linux executables in that engine directory). The protected input was executed in instrumented form in a disposable user/mount/network/PID namespace with chroot, capabilities dropped, no network, bounded time/address space/file size and an isolated writable work directory; `/usr` and libraries were mounted read-only. This experiment is not a production security boundary or deployment configuration. It reported two functions and one unlifted block; the [syntax-valid output](attachments/archive-partial-recovery.luau) terminates with an explicit symbolic-table-key devirtualization error. It is incomplete and behavior equivalence is not established. The bot subsequently connected the archive backend, but its current capture path runs without an OS sandbox; production isolation and recovery completeness remain unverified. A third-party MIT notice in the archive applies to identified upstream portions; it does not establish licensing for every archive component.

The initial independent decoder was informed by the user-provided `deob_Luraph_v14Full` / `fullsrc` material. The v14.7 plugin's own license is unclear and its implementation was not incorporated. Little-endian base85 groups and raw LZMA/Zstandard framing are format observations, not a claim of general version support. No support for v14.2 or other versions is claimed.

## Bounded v14.7 analysis after timeout

The bot may retry a timed-out v14.7 lift using a limited per-walk budget. The
result is partial VM analysis, not recovered source. Capture statuses that are
missing, ambiguous, or indicate an error are marked partial. The bounded
output includes sanitized status and diagnostic counts when available; these
are not a measure of coverage. The bot capture backend executes uploaded Lua
without OS isolation; use an independently configured boundary for untrusted
inputs.

## General v14.7 adapter regressions

The archive adapter validates complete ASCII85 word groups rather than silently
discarding trailing digits. Its `repeat ... until false` normalization locates
the `until` keyword while skipping comments and preserves comments and existing
semicolons; nested loops and grouped conditions are covered. Synthetic tests
compare the before/after behavior of trusted fixture programs in the bundled
Luau runtime. The parser and normalizer also processed six independently pinned
public v14.7 wrappers in an isolated, network-disabled environment without
executing them; all six parsed before and after, four required loop changes.
These are adapter correctness checks, not evidence of general devirtualization.
Run `python3 -m unittest discover -s Luraph -p 'test_*.py'`.

The archive adapter also accepts either order for a two-stream VM/data
envelope only when exactly one decoded stream looks like a VM. Ambiguous
streams are rejected, not guessed. Zstandard decoding uses bounded output and
validates the complete frame and its zero word-padding, including frames with
unknown content size. It caches both padded and exact frame bytes without a
second decompression. Synthetic tests cover malformed frames, both stream
orders, ambiguous streams and size limits. Two of the six public wrappers
contained two-stream envelopes; their extracted VM and data matched the
independent static reader byte-for-byte. This verifies envelope handling only,
not application recovery or behavior.

The v14.7 archive's control-flow reconstruction now reserves existing local,
global, upvalue and already-rendered nested-function names when generating its
state-machine and multi-exit variables. Otherwise a generated `state` or
`exitTo` could shadow a program value and change behavior. Synthetic CFG tests
exercise both name conflicts and a loop/branch state-machine fallback in Luau.
These tests do not imply that every irreducible flow shape is supported.

In isolated bounded end-to-end experiments on two distinct pinned public v14.7
wrappers, one produced syntax-valid partial devirtualization with one unlifted
block and the other exceeded a 22-second limit during constant requests. These
results do not establish full recovery, general compatibility or equivalence.

During a bounded retry, the engine attempts an atomic checkpoint after five
seconds of constant discovery, then continues toward a final lift. If the
worker times out, the bot may return that checkpoint only after checking the
worker markers, output screening, file type, size, UTF-8 and Luau syntax. The
checkpoint is always labelled partial and may miss later constants. A normal
finished result takes priority. This does not change the normal non-bounded
lift. A checkpoint is not guaranteed: an individual discovery, replay or lift
can overrun the overall timeout before the checkpoint is ready.

The VM walker refuses to process a queued state if its identity has changed
since it was queued and refuses to propagate a state that changed while being
stepped. It marks those paths incomplete instead of reusing a stale state.
These are conservative guards, not isolation of mutable VM tables across all
paths or a fix for every `unexplored successor`. Traversal-budget and
unexplored-successor errors remain explicit: do not remove them or treat them
as recovered behavior.

Two pinned public wrappers were exercised through the bot archive adapter in
an independently network-isolated, resource-limited sandbox with a 16-second
worker timeout. Both returned syntax-checked partial checkpoints after timeout
(2 and 25 functions, with 2 and 18 unlifted blocks respectively). They do not
establish general coverage or behavioral equivalence.

Constant-request replays now reject malformed JSON or missing top-level capture
maps before replacing the previous prototype snapshot. This is a shallow shape
check, not validation of every nested value. A failed replay, malformed replay,
or a round limit reached while requests or buffer patches remain outstanding
marks the output partial even if the last lift reported no unlifted blocks.
Synthetic regressions cover replay failures and newer valid snapshots.

For timed-out checkpoint results, the adapter screens both captured stdout and
stderr, rejects ambiguous capture-status markers, and opens candidates without
following symlinks or blocking on FIFOs. These checks do not isolate the
unconfined capture engine or establish that a checkpoint is complete.

The VM lifter now reaches its existing register-array store handler before
normalizing symbolic keys, and conservatively clears inferred instruction facts
on such a write. This supports the already-recognized `base + index` form;
other dynamic register indices remain unsupported. Synthetic tests cover both
addition orders, unknown-index rejection, fact invalidation, and an emitted
store/read fixture run in Luau. Infinite numeric table keys no longer trigger
Python integer conversion errors; NaN keys remain unsupported rather than
being interpreted using Python's different table semantics.

After this change, two pinned public wrappers were run through the bounded bot
adapter under independent network and resource isolation. Both produced
syntax-checked partial checkpoints (2 functions/2 unlifted and 25 functions/
18 unlifted, respectively), with no demonstrated decrease in unlifted blocks.
These tests do not establish application-level equivalence or complete support
for symbolic table keys or dynamic register access.

### Experimental persistent constant-fetch research

When using the long-lived harness, its table IDs can
differ from those in the initial capture even if the trace looks similar. The
lifter now replaces the prototype snapshot with the same session's capture
before enabling live requests, or falls back to ordinary reruns if the trace or
snapshot is unsuitable. Prototype snapshots are published atomically and a
failed publication retains the prior file. The trace comparison and shallow
JSON check do not prove behavioral equivalence.

The bot now attempts this live path only for the bounded v14.7 retry; the
normal lift remains unchanged. In isolated research on two pinned public wrappers,
one finished with one unlifted block while the other timed out after decoding
thousands of constants and produced a syntax-valid partial checkpoint with 13
unlifted blocks. The latter's walk observed more functions than the checkpoint
lift, which did not use live fetch. These observations do not show complete or
correct recovery; production enablement needs additional testing and safeguards.

Request-discovery walks now retain already-discovered requests and children
when a later step aborts. Walks with error nodes, exhausted restart budgets, or
unfinished graph traversal are not cached as complete. This prevents later
rounds from reusing an incomplete walk and losing opportunities to request
constants, but may require more work per round. Synthetic tests exercise these
cases and a real walker with an expired budget. Two 16-second isolated bounded
bot runs still returned partial checkpoints with 2 and 18 unlifted blocks,
respectively; no reduction in these errors was demonstrated by those runs.

The lifter also recognizes a restricted symbolic numeric-loop form that copies
an entire suffix of packed arguments into VM registers. It checks the loop
shape, counter, source, offset and bounds before modeling the copy as a
variable-length span; unmatched forms remain unsupported. Trusted synthetic
Luau fixtures compare the modeled result with the original loop for multiple
argument counts, offsets and nil values. The form was observed in an
independently isolated public-wrapper experiment with the experimental live
harness. A 22-second run produced a syntax-valid partial checkpoint without
that particular numeric-for error, but other errors remained; timings and
coverage varied, so this does not establish full recovery. Two 16-second bot
bounded runs without the experimental harness still had 2 and 18 unlifted
blocks respectively.

The VM graph walker now tracks current handler failures when re-specializing
nodes, rather than counting failures that were later resolved. This prevents a
resolved historical error from prematurely stopping constant discovery, while
newly failing specializations still count against the safety limit. If an
iteration limit interrupts a currently popped node, it is explicitly marked
unlifted even when the pending queue is empty. Synthetic graph tests cover both
cases. The two public-wrapper bounded runs remained partial (2 and 18
unlifted blocks); these changes have not demonstrated a reduction there.

Unsupported VM-root and closure lifts now emit explicit `devirt` error stubs
and increment the unlifted count instead of discarding other roots or silently
turning recursive closures into no-ops. Previously discovered constant requests
survive a later failed graph walk, and diagnostics in generated stubs are
escaped as Lua strings. Synthetic tests cover independent roots, recursive and
failed closures, syntax, request retention and recursion-state cleanup. These
stubs describe missing behavior; they do not recover it. Repeating the two
public-wrapper bounded tests still produced partial checkpoints with 2 and 18
unlifted blocks respectively.

The experimental persistent harness now bounds each reply to 32 MiB, uses a
monotonic watchdog, cleans up child-process pipes and temporary files, and falls
back to separate runs when startup or the initial handshake fails. If enabled
in bounded mode, each live handshake or request uses at most 2.5 seconds (the
outer job timeout remains authoritative). Tests use a trusted Luau fixture to
exercise repeated requests, timeout, oversized output, and cleanup. These are
resource limits and reliability measures, not a security sandbox. The bounded
v14.7 retry attempts this path and remains explicitly marked partial.

In independently isolated experiments with the live path enabled and a
22-second external limit, the two public wrappers respectively finished with
one unlifted block and timed out after a syntax-valid checkpoint with 13
unlifted blocks. The default bot path remained partial with 2 and 18 unlifted
blocks in separate 16-second runs. Results and counts vary with capture and
budgets and do not establish equivalent or complete application recovery.

With the live path enabled through the bot adapter itself in independent
16-second isolated runs, the first pinned wrapper finished with one unlifted
block; the second timed out and returned a syntax-checked checkpoint with 20
functions and 13 unlifted blocks. Earlier non-live checkpoints recorded 25
functions and 18 unlifted blocks on the second input, so the counts are not
directly comparable and neither result demonstrates full recovery.

### Experimental Luraph v14.7 constants-style export

`dump_147_constants.py` exports unique string, number, and boolean literals
visible in a Luraph devirtualizer result. Its Lua file follows the
wYnFuscate-style sequential table shape: `local VTlua_Constant = { ... }`
followed by `return VTlua_Constant`. It uses no numeric keys or per-entry type
comments; only two short header comments describe the output and its limits.
Synthetic `devirt:` diagnostics and `nil` are omitted. This is a view of the
lifted candidate, not the original pool order or indices; unvisited/lazy values
and values from unsupported or unlifted instructions may be absent. A
syntax-valid table is not proof of a complete or behaviorally equivalent
recovery.

Two offline modes are available:

```sh
python3 Luraph/dump_147_constants.py --lifted result.devirt.luau -o constants.lua
python3 Luraph/dump_147_constants.py \
  --vm-source input.v147-normalized.lua --protos input.protos.json \
  --chunk input.chunk_123_456.luau -o constants.lua
```

The capture mode statically lifts the supplied normalized VM plus its matching
`CHAIN.dumpProtos` snapshot; repeat `--chunk` for each captured VM chunk. It
never runs the protected script. `luau-ast` is required (the bundled archive
runtime is used by default; `LUAU_AST_BIN` can override its path). If using the
archive harness to create the snapshot/result first, remember that the harness
executes uploaded Lua without an OS sandbox in the current archive path. Only
run untrusted wrappers inside an independently configured OS sandbox; a fake
Roblox environment, timeout, or parser is not a security boundary.

The export was exercised on two independent v14.7 captures with different VM
layouts (`071ece4a4f154e4a` and `28510f8fae914853`). Both produced parseable Lua
tables; both lifts remained partial. This establishes only those two captured
layouts and the export path. `partial_encoded_blob`, `partial_embedded_vm`,
unsupported envelopes, v14.3/v14.8, v15, snapshots without matching normalized
VM source, and arbitrary new v14.7 VM layouts are not claimed as supported by
this constants exporter. When given only a lifted result, its completeness
status is unknown and is reported that way in the CLI summary, not embedded
in the Lua table.

### v14.8 static reconnaissance (not support)

Twelve public v14.8 wrappers were parsed as data. Three (`39d4c56b436a3489`,
`bb669ced64cec853`, and `cd666dfb20c03439`) match the archive's v14.7-style
two-stream envelope: offline decoding reproduced their staged `-vm.lua` and
`-data.bin` files byte-for-byte, and each VM source parses as Luau. The other
nine have a different direct `return({ ... })` layout with one LPH long-string
candidate; the v14.7 two-stream/raw-LZMA decoder does not decode that candidate.
This difference is not evidence that the payload is invalid or that the
remaining nine are unsupported by Luraph generally.

The shared v15 static analyzer recognizes one VM model in the decoded
`39d4...` VM and none in `bb669...` or `cd666...`; these recognizer results do
not validate a lift. No matching `CHAIN.dumpProtos` snapshots are present
in the v14.8 sample directory (its `.ast.json` files are syntax ASTs, not proto
snapshots), so no v14.8 proto lift or constants dump has been verified. The
constants exporter therefore still claims only the two tested v14.7 captures
above—not v14.8.
