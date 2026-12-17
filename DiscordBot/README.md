# Arena Deobfuscation Discord bot

The bot routes Lua/Luau files to independent local engines. Submit one `.lua`, `.luau` or `.txt` attachment, a direct HTTPS file URL, or reply to a message containing one. Output is not executed by the bot. A valid syntax check does not prove that reconstructed code preserves the original behavior.

| Command | Purpose |
|---|---|
| `.emojis` | Lists the bot's own emojis; `delete all` clears them, `delete a,b` deletes those, `add`/`prune`/`replace` with a zip syncs the icon pack. `.emojis server …` does the same for the current server's emojis, including uploading the pack into it (owner only; both the caller and the bot need Manage Expressions) |
| `.get <HTTPS URL>` | Retrieve raw response bytes with a Roblox-style User-Agent, without executing or decrypting |
| `.help`, `.support` | Show commands and distinguish decoder support from detection-only families |
| `.ping` | Gateway heartbeat, this reply's round trip, uptime, worker queue and the current cooldown. Runs no engine and reads no file |
| `.status` | Per-engine state for this deployment: working, partial, or in development — with the missing path named when a vendored engine is absent |
| `.guard status [@member]`, `.guard reset @member` | Administrators: inspect or lift the abuse guard (see below) |
| `.dev on`, `.dev off`, `.dev status` | Owner only: park the bot. While it is on, every command from anyone else is answered with a maintenance notice and no engine runs; `.dev off` serves everyone again |
| `.deobf` | Choose an engine with buttons or use the detected suggestion |
| `.phs` | Static literal-payload extraction for the tested PHS1XO wrapper |
| `.azt` | Experimental static AZT AST candidate for one pinned wrapper profile |
| `.eat` | Experimental Eatfuscator static inspection: recovered constants as a runnable Lua module plus the JSON report, or an unverified source-like candidate when a seed is supplied; no complete recovery guarantee |
| `.ib2` | Experimental static IronBrew 2.7 reconstruction for selected variants; Lua 5.1 candidates |
| `.detect` | Static family identification with evidence and an optional deobfuscation button |
| `.decomplier` | Detect and deobfuscate supported Hercules/Luast/Goofy files, then route suitable results to trusted decompiler plugins; see [Decompliers](../Decompliers/README.md) |
| `.lbc` | Experimentally decompile supported Luau bytecode without executing it |
| `.luac` | Decompile compatible Lua bytecode with unluac; Luau bytecode is not supported |
| `.psu` | PSU reconstruction with optional simulated runtime observations; input executes in WASM, not an OS sandbox |
| `.gof` | Reconstructs supported Goofy v11 formats |
| `.lus` | Static Luast v1.0.x and selected v1.1.3 Level 1 reconstruction; unsupported control flow is rejected |
| `.77`, `.77deobf` | Experimental 77Fuscator 0.6.1 reconstruction |
| `.wrd`, `.lob` | WeAreDevs/Prometheus or LuaObfuscator static deobfuscation |
| `.25ms` | Runs the static Prometheus25 adapter and returns its exact raw engine output; syntax/lift results are reported separately, and source recovery is not established |
| `.ms3` / `.msc`, `.ms2` | MoonSec V3 or experimental V2 |
| `.clyd`, `.rbx` | Clyde static deobfuscation or rbx.lol VM reconstruction |
| `.hook` | Instrumented copy, for the user to run: a logging block is prepended and the input is copied byte for byte below it. Run the copy in a real client and **every layer** the wrapper decodes is captured — `loadstring`, `load`, a refilled `setfenv` and the executor's shared table are all watched, and an environment handed to a layer is proxied so the next layer's loader is still this one. Each capture is numbered with its layer, its depth and its kind (`source`, `encoded`, `bytecode`, `binary`), printed between `captured source` markers, put on the clipboard as it arrives, and saved as `hook-capture-N.lua` (`.luac` for a bytecode layer) plus one `hook-capture-all.lua` that starts with the URLs the file touched. The summary names the last layer and says what it is: source to paste back, bytecode to send to `.luac`/`.lbc`, or still-encoded. A loader whose body lives at a URL is diagnosed rather than left silent: a raised `HttpError` or a `4xx` status is printed with the URL it belongs to (a `request` table's `Url` field included), and when nothing was captured the summary says the missing layer is the one that URL answers — send that URL to `.get` and hook the answer. The logging block itself is generated per build — shuffled base-36 alphabet, three key streams, a 256-entry substitution table, randomised names and a small random dispatcher — so a hook copied out of someone's file is not a readable hook; `--plain` returns the readable block instead. Every step is `pcall`ed, so a broken logger cannot break the script, and a read-only global table is reported rather than fatal. Nothing is executed, sent, or recovered on this side |
| `.dump` | Arena Env partial behavioral trace; executes input in a simulated environment (`--executor Name` adds a simulated client surface) |
| `.names` | Runtime Luau Names Logger: executes in the mandatory bubblewrap Logger Sandbox and returns inferred function-entry labels, observed calls, and `loadstring` captures as partial JSON evidence. Encrypted payloads appear only if the submitted wrapper decrypts and loads them in the simulated run; remote URLs are never fetched. This is not original-name recovery. |
| `.lph` | Luraph 14.3/14.7: experimental candidate or partial behavior trace, otherwise a formatted/unchanged wrapper. `--static` runs no engine and returns a static anatomy report (payload blocks, wrapper shape, opcode dispatcher, prototype layout) instead of pretending to recover source |
| `.flc` | Polsec / Fulcrum recovery: runs the input in a simulated Luau state with a bounded loop budget and returns what the protection decoded — literals, environment reads, dynamic loads, host calls, and the gate it stopped at. It does not devirtualise the VM |
| `.decor` | Owner or administrator: preview channel decoration and role creation. Renames channels and creates missing roles with their permissions; it has no delete path at all |
| `.snv` | SnowVeil dump: wrapper anatomy, payload slices decoded with the file's own alphabet, and one bounded sandbox observation of the decoder; not recovered source. `--behavior` runs the older Luau trace |
| `.wyn` | Static wYnFuscate analysis. Default output is recovered data as a valid Lua table (variant, plain strings, dispatch shape, environment surface, trace stop); `--report` gives the annotated prose form. Never returns the encrypted body |
| `.rename`, `.format`, `.reconstruct` | Conservative static rename, formatting, or experimental Lua 5.1 reconstruction; use `.names` for bounded runtime Luau observations |


`.xh <attachment|HTTPS URL>` and the **XHider** button in `.deobf` use the
experimental upstream XHider C# engine. Partial candidates are delivered with
warnings and unresolved counts; on worker failure, timeout or absence the
unchanged input is returned and labelled as such. No syntax or semantic
correctness is guaranteed. The .NET 8 production build has not been validated
in the current environment; resource limits are not an OS sandbox. Do not
execute untrusted input or output.

`.deobf` also offers an **Eatfuscator** button; selection uses the same `.eat`
path and the already downloaded bytes. The button has no seed/layout input; use
`.eat` directly with the options below when those values are known.

`.eat <attachment|HTTPS URL>` performs bounded static Eatfuscator inspection.
Without a known seed it returns two attachments: a **runnable Lua module**
(`.eat.constants.lua`) holding every constant the sealed image stores, decrypted
with the pinned cipher and grouped per prototype — `local m = dofile(...)`,
`m.counts`, `m.strings`, `m.prototypes[i].constants` — and the unchanged
**JSON report** (`.eat.analysis.json`). Those constants are real recovered data;
the program is not, because naming this build's opcodes needs its generator seed.
Use `.eat --seed=N <attachment|URL>` when the seed is known; the layout is
inferred heuristically and may be wrong, and pseudocode now travels as
`.eat.pseudo.txt` instead of a `.lua` file full of comment markers. Without a
seed the command scans seeds `0 … 1,048,575` for the build's key material before
giving up — about a second — and `--seed-scan=N` widens that window up to
`67,108,864` (roughly a minute) for anyone willing to trade time for the chance
of getting real source instead of constants. An
optional `--layout=1,2,3,0` supplies a layout explicitly instead. It returns an
unverified root source-like candidate when supported, otherwise non-executable
pseudocode if available. Wrong seeds, modified formats, ambiguous layout patterns
and unsupported cases can fail. The exact official 0.50.0 `sample_aliasing.lua`
and `sample_state_machine.lua` are recognized by SHA-256; their published seeds
and inferred candidate layouts are supplied automatically. Aliasing currently
yields pseudocode; state_machine uses a clearly labelled upstream source
reference, not recovered source. The pseudocode
cleaner removes generated comments and unused labels while preserving quoted
strings, jump targets and unresolved markers; warnings appear in the bot
message, not the file. The source-like candidate is also comment-free. JSON
inspection reports are data, not source. Version 0.29.0 has not been verified
and is not claimed fully supported. No submitted Lua, loader or generated result
is executed.

`.ib2` and the **IronBrew 2** button in `.deobf` statically analyze the
submitted file without executing it. On accepted input they attach a single
readability-cleaned Lua 5.1 candidate. The bot may replace the usual `_env`
lookups and `_unpack` calls assuming standard `getfenv` and `unpack`; custom
bindings can therefore change behavior. Unrecognized or unsafe shapes may
remain. Synthetic names are not original names, and syntax validation is not
semantic verification. The CLI's conservative raw and optimized modes remain
available separately.
Unknown instructions, unsupported variants and malformed input are rejected
without a source file.
Only an explicitly identified IronBrew 2 banner enables the detection
suggestion; generic IronBrew-like shapes can be tried manually and do not
prove version or support. The worker is limited in time, memory, and output,
but `prlimit` is **not** a filesystem/network sandbox. Numeric normalization
is specific to Lua 5.1; do not assume Lua 5.3+ or Luau compatibility. See
[IronBrew2](../IronBrew2/README.md) for supported patterns and limitations.

`.psu` attempts a bounded execution of the original input in the same simulated Luau/WASM environment used by `.dump`, then uses a restricted set of observations for conservative local role labels in the single Lua reconstruction, without adding observation logs to the file or result card. It does not require bubblewrap, and a runtime failure leaves the earlier candidate intact. The WASM child is **not an OS filesystem/network sandbox**; use an appropriately isolated deployment for untrusted files. Operators can set `PSU_RUNTIME_TRACE=0` to disable this step. Observations are partial and simulated, names are not recovered originals, matching calls are not proof of correspondence, and the result is unverified. See [PSU integration](../PSU/ORIGIN.md).

When a gated host refuses the payload, `.get` attaches the **bootstrap** it did serve, as `bootstrap.lua`, labelled as the bootstrap and not the protected script: it is everything the gate allows through, and it is what the handshake is built from. `.obs <file|URL>` (alias `.obsc`, and offered as a `.deobf` engine) runs its URL input through the same ladder `.get` uses, so an entry URL yields the bootstrap the host actually serves instead of the decoy a bare request receives; a payload found inside a larger file (a saved page, a log) is recovered from its marker and reported with its offset. It reads all three Obscura shapes: a one-line `loadstring(game:HttpGet(…))` **loader** (reporting the endpoint and script id the payload lives behind), a **bootstrap** (endpoint, project, download, its own computed challenge, client checks, protections; a decoy variant is labelled as a decoy) and a **VM payload**, which it recognises structurally, decodes the `bc` chunks with the byte key the file itself carries (`bxor` per the dispatcher's own formula), and reports the opcode stream, the recovered strings and the numeric constants as a Lua table. It never runs the payload and it says plainly that nothing is recovered beyond strings, constants and shape. `.deobf` now names this shape instead of answering `unknown`. `.get https://example.org/script` requests one HTTPS URL. `--raw` takes exactly what the URL answers with no ladder and no handshake, which is the only way to see the bootstrap a gated host hands out; the reply says so instead of calling that bootstrap the payload. A single `.har` capture may be attached: the body of the matching entry is read out of it and attached byte-for-byte, and the asked-for host is not contacted at all. That is the path for a host that answers this bot with a gate but answers the user's own browser or client — the capture is what *their* client received, so the bot reads rather than impersonates. Entries match on the full URL, then on path + query, then on path alone (a nonce in the query is not a different endpoint); a base64 body is decoded, a page shell loses to the larger script body, and a capture with no matching entry names the URLs it does hold.  Ordinary hosts get a single request with `User-Agent: Roblox/WinInet` and `Accept-Encoding: identity`. Hosts known to serve scripts through a filtering API (`obscuravm.com`, `obscuralua.com`, `obscura.lol`) instead get a short ladder of client shapes — game client, Studio, client with a PlaceId, that plus referer, a hybrid, and two browser shapes — stopping at the first response that actually contains a script, with a per-attempt deadline and no retry when the failure is one a different shape cannot fix. A script found in a JSON wrapper is unwrapped; a 200 response with no script in it is reported as such instead of being attached; a body that parses as JSON but holds no script is never attached as if it were one. `SCRIPT_HOST_ROBLOX_ID` sets the PlaceId those requests claim (a plausible one is used otherwise, since a value that is not a PlaceId fails any check that reads it), and `SCRIPT_HOST_HEADERS` accepts an optional JSON object of captured request headers for those hosts; it is tried first, framing headers are dropped, and it is never sent to any other host. It reports an error without an attachment if the response is declared HTML or an unencoded body begins with an HTML document marker. Other final HTTP response bodies, including non-2xx and binary data, are attached byte-for-byte as `response.txt`; it reports the status and warns for content encoding. On the ladder path a compressed body is decoded so the attached file is readable; the single-request path still never decompresses or sniffs, so undeclared HTML can be missed. When the answer is a bootstrap rather than a script — a body that carries the host's own handshake constants — `.get` runs that handshake, for both shapes the host has handed out (`…/download` and `…/scripts/<id>`), using the minimal request the bootstrap builds and only then the fuller executor parameters: it computes the seed hash the bootstrap computes, asks the host for a short-lived nonce, and requests the payload against it. Each attempt carries a disposable player — a random name, user id, place, job id, hardware id and executor name — because the payload endpoint is gated on being a game client playing the script, and a repeat identity is answered with the dumper banner; a banner or a refusal at the payload step is retried with a *different* player (three identities, two shapes), while a refusal at the nonce step stops immediately because it is about the client, not the player. The banner's own first line is carried into the error (`banner: Dumper Detect …`) so the reply says which gate answered. Only `obscuravm.com` hosts are contacted for this, a bootstrap pointing anywhere else is not followed, and a payload that comes back as a banner or smaller than a stub is treated as a refusal. The host's own refusal code is carried into the error and into the reply (`host says ua`), because that is the most useful thing it says: `ua` means every client shape was rejected as an unknown client, which no header set fixes, and it is reported that way instead of as a bare "error". The first two shapes now claim a consistent session (`PlaceId` matches `roblox-id`; a session with `PlaceId: 0` is one no client ever had). The nonce and the payload of one handshake leave over the **same connection** and with the cookies the host set on the nonce response, and that path offers a browser's cipher list, curve order and signature algorithms over HTTP/1.1: `game:HttpGet` keeps its session, and a gate that binds a nonce to the client it was issued to answers two fresh connections with "unauthorized script dump detected". It neither executes, analyzes, decrypts, nor follows URLs found in the body. A matching User-Agent and header set is not a Roblox client session or an executor identity: a service may still require authentication, a real game session, a particular IP, or a TLS fingerprint, and can return different content or a refusal. A payload refused with the host's anti-dump banner ("unauthorized script dump detected") is reported as exactly that and the fetch stops: Obscura documents anti-HTTP-spy guards and a server-lock that releases part of the decode key only to a live, authorized run, and its payload endpoint answers the game client that owns the script. The bot does not impersonate that client — it reads and reports what the host said, and the static engines work on a file the user supplies. A refusal after every shape is reported as a refusal, not as a broken script, and a host that redirects every shape to its blocking page is named as such: that gate is not checking the request shape, so no header set will satisfy it. Avoid posting private URLs or sensitive responses in public channels. Only public HTTPS destinations on port 443 are allowed, with DNS pinning and revalidation on up to three redirects; the whole request has a 30-second deadline (8 seconds per ladder attempt) and a size limit of the smaller of `MAX_INPUT_BYTES` and `MAX_OUTPUT_BYTES`. Discord upload limits also apply.



`.decomplier` detects Hercules, Luast or Goofy, deobfuscates supported formats first, then uses a compatible adapter and manifest inside `Decompliers/<family>/`; the bundled Hercules adapter returns an unverified candidate, while the Luast adapter reconstructs a bounded subset of numeric dispatcher loops and formats the result; unsupported control flow remains. The Goofy adapter produces an unverified reading candidate that may remove guards or change behavior; if it fails, the reconstruction is retained. The newer observed V11 wrapper also has a narrow static partial-candidate path: `.decomplier` returns the partial Lua directly and never sends it to the Goofy adapter. It is not recovered source, and control flow, guards, environment, decoder binding and side effects remain unresolved. Signatures are forgeable and unknown reports are rejected. Plugins are trusted programs, **not sandboxed**, and are responsible for treating input as data. Syntax validation does not prove a complete or equivalent recovery.

`.mnv` runs the **MoonVeil** deobfuscator (`MoonVeil/`, MIT) when the operator enabled it with `MOONVEIL_CS_ENABLED=1`: it dumps the VM program by running the submission under a `luau` interpreter with a hook on the VM entry, then decompiles that dump, and its reply says the script was executed rather than reconstructed statically. The shipped image builds the CLI from `MoonVeil/MoonVeil/MoonVeil.csproj` (a `dotnet/sdk:10.0` stage, published self-contained) and ships the `luau` interpreter with it, so `docker build` from the repository root is all the setup there is. Elsewhere, build it yourself (`cd MoonVeil && dotnet build MoonVeil.slnx -c Release`) and point `MOONVEIL_EXECUTABLE`/`MOONVEIL_DLL` and `LUAU_BIN` at the results. 2.x files are a different machine — one `return ({ }):H()` chunk whose operands are fetched through lazy decoders — so the 1.4.x dumper has no VM table to hook. The command is a hint rather than a promise: a 2.x chunk sent to `.mnv` is read by the 2.x reader (and the reply says which reader ran), and a 1.x build sent to `.mnv2` is dumped by the 1.4.x engine. The two readers live in separate folders so neither can break the other: the 2.x code is `DiscordBot/src/moonveil-v2/`, the 1.4.5 route is `DiscordBot/src/moonveil-v1/luauvmp.js`. A 2.x chunk is recognised by its banner when it still has one and by its shape (`return({ … }):H(…)`) when a cleaner stripped it, and reading it needs only the `luau` interpreter, not the built CLI. That pass: every `a.i[k] or a:j(x, y, k)` site is handed to the chunk's own decoder under `luau` (the decoders are pure functions of their literal arguments) and the decoded value is written back as a literal; the `:H(...)` call is cut off before that probe runs, so the decoder closures are executed and the program body is not. Every run of a chunk's own text on that route — the decoder probe, the program dump, the payload reader, the state and call spies, and the check that a candidate behaves like the upload — happens behind `DiscordBot/src/moonveil-v2/luau-sandbox.js`: `require`, `package`, `debug`, `loadstring`, `io`, `dofile`, `loadfile` and the process calls on `os` are shadowed by locals at the top of the same chunk, because Luau's global table is read-only and clearing a name there is an error rather than a guarantee; `_G` and `os` are filtered copies so the name cannot be reached around the local, and `getfenv`/`setfenv` answer with that copy because 2.x chunks call `getfenv()` themselves. What a decoder does use — `os.clock`, `string`, `table`, `coroutine` — is left alone, and `test/luau-sandbox.test.js` runs the same escape probe twice, plainly and behind the preamble, so the first result cannot pass for the wrong reason. From there the chunk is read the way its own code is written. Both generations hide values behind index tables — `d = {[1] = 3, [3] = d} d[2] = d`, read as `c[2][c[1]]`, or the newer `{[3] = 2, [2] = d} d[1] = d`, read as `c[1][c[3]]` — and both spellings mean one plain index, so the shape is parsed from the chunk's own declarations and every matching read and write is folded. Every handler body is a binary search over the state variable, fifteen levels deep; its leaves partition the state space, so it is rewritten as one flat chain of state tests — `if b < 3 then … elseif b < 5 then …` — when every condition is a comparison against a literal and every leaf carries code. Once nothing reads a box's recorded index or its self-pointer, the two statements that install it — `X = {[1] = 3, [3] = X}` and `X[2] = X` — become one, `X = {[3] = X}`; a name that is still read at those keys is left alone. Layout is offered and then proved like everything else, and one build refuses it: `2.0.15-beta` changes which error it raises if a single newline is added to the first third of the file, so it ships with the line breaks it came with. The branch every handler writes as `b = cond and 417 or 918` — which means `if cond then b = 417 else b = 918 end` only because a number is always truthy — is spelled out. The parentheses the operand rewrite had to add (`b =(4534)repeat` needs one) are dropped once the chunk is re-spaced, except where they are a call rather than a group. The layout comes from a Luau parse tree: one statement per line, blocks indented, nothing broken inside an expression. The last step is the cleaner (`DiscordBot/src/moonveil-v2/clean.js`), which gives the chunk its names back: the `getfenv()` hop the chunk builds becomes the function it names (`a.a.a.a.a.a.a._["bit32"]["bxor"]` is `bit32.bxor`, and a local holding it is called `bxor`), a box is read back to the value inside it, and each state test is labelled by the block it serves instead of by an interval. It is offered in two forms — with the ring's boxes unfolded, and with them kept — and the one that survives its own run is delivered, so a build whose ring readers cannot be told apart from another ring's keeps its boxes and still gets everything else. The dispatch itself is folded back into code where its graph can be proved — dominators for the loops, post-dominators for where a branch's two sides meet — so a handler whose states are one straight chain, a diamond or a loop arrives as `while` and `if` instead of `b == 9402`; the main handler of `2.0.5-beta` keeps its state chain because its body is one cycle the optimiser folded together. A flat chain costs more comparisons per step than a search, so the delivered file is the one to read rather than the fast one. None of this is assumed to be cosmetic. `luau` compiles the same tokens to the same bytecode for `2.0.15-beta` whether the file is one line or four thousand, and the two still decode their payload differently, because some of these builds number their lines as part of the program — so the upload is run once and every candidate (operands, box fold, parentheses, dispatch, then the layouts) has to end exactly like it: same output, same diagnostics, same exit status, after file names and line numbers are stripped. A candidate that fails is dropped rather than shipped, and only a build where nothing was proved is refused with the named 2.x refusal and its version — an operand the chunk only attaches during a run it does not make stays as written, and the file still ships. Measured on all ten 2.x samples published in `terrorlua/obfuscator-samples`: `2.0.5-beta` comes back decoded, folded and flat-chained in 2898 laid-out lines; the six `2.0.26` samples come back folded, flattened and laid out, and `2.0.12-beta` comes back folded and flattened in its original line structure; `2.0.15-beta` comes back decoded and folded in its original line structure because a reflow would change it. Ten of ten behave exactly like their upload. What the reader can follow is measured, build by build, on the ten 2.x samples published in `terrorlua/obfuscator-samples`, and it is measured on the uploads themselves rather than on a laid-out copy: the reader is not tied to a line break. It finds each state by its own tokens — a head that compares one variable against a literal, a body that ends where the next `elseif`, `else` or `end` of that block begins — so a chunk written one statement per line and the same chunk squashed onto one line are read the same way, and a `else` leaf of a binary search is a state even though it has no head to compare. `2.0.5-beta`, `2.0.12-beta` and both `2.0.15-beta` samples are read this way: 129 instructions in 11 shapes, 109 in 11, and 119 and 117 in 42 and 30. What stops a delivery there is the emitter, not the reader: those builds number their opcodes differently `2.0.5-beta` does, and a rule written for one number would be a guess for another, so such a file is refused with `MNV_V2_NOT_LIFTED` and the opcode that stopped it. The state an opcode runs is measured rather than read: `DiscordBot/src/moonveil-v2/actions.js` prints every state's own name and number on the way through a run, so one pass gives which states an opcode was routed through and which state ends its chain — 718 states and 30 opcodes on `2.0.5-beta`, 1357 and 28 on `2.0.12-beta` — and the chain is walked where the build compares the opcode against a literal, which is the only idiom that can be walked: `2.0.12-beta` computes its jumps inside one state instead. That is what a per-build opcode table will be built from, in place of the numbers one build wrote.

Of the six `2.0.26` samples, `56183373` is read (8 instructions), and the rest are refused with `MNV_V2_NOT_READ` and a reason read off the file: four of them keep the table a dispatcher reads the opcode from filled somewhere the reader does not follow (`the dispatcher was found, but no block builds the descriptor table it reads`), and two do not contain a dispatch chain that a reader can find at all. A refusal names the build, the stage and the reason, and says that it is a gap in the reader for that build rather than damage to the file. The reply says which of those happened and that the comparison runs ran. The last step turns the machine's registers into a program (`DiscordBot/src/moonveil-v2/readable.js`): the counter of a numeric loop is `i`, the two slots of a `pairs` loop are `index` and `value`, the `local r1, r4, r5` that declares nothing but those loop variables is gone, the `, 1` the machine carries on every numeric loop is not written out, and a register that only ever held `print` is written where it was read — so the delivered file for the `2.0.5-beta` sample is `for i = 1, 10 do print(i) end`, `for index, value in pairs({ "h", "e", "l", "l", "o" }) do print(index, value) end`, `print("hello world!")`. The tidied program is proved like everything else: run against the upload, and dropped in favour of the plain lift if it differs. Both shapes of the dispatch are read: the equality chain (`elseif b == 951 then`) and the binary search a build keeps when it cannot be flattened (`elseif b < 951 then`) — the blocks are the same blocks, so the probes are spliced by position, and the one thing a range does not name — the decoder's state number — is read from the machine with a single print at its door before the run that reads the program. The 2.x program itself is read out of the instruction stream (`payload.js`/`opmap.js`/`lift.js` in that folder) and written back out as Lua; on the `2.0.5-beta` sample the delivered file is `for i = 1, 10 do print(i) end`, `for i, c in pairs({ "h", "e", "l", "l", "o" }) do print(i, c) end`, `print("hello world!")`, and it is proved the same way every other candidate is — by running it exactly like the upload. The reply carries what the lift covers: 37 of that sample's 41 instructions are emitted, 4 sit on a branch the run never reached, and the two consumed as loop headers are counted as such rather than being claimed as coverage or as loss. When no such delivery can be proved, `.mnv2` refuses with `MNV_V2_NOT_LIFTED` and names the opcode that stopped it; it does not hand back the machine, because a tidier machine under a `.lua` name is the delivery this command exists to stop making. The static LuauVMP worker that used to fill in for it lifted only the instructions it could prove and left whole opcode ranges as `unhandled OP…`, so a file that looked like output was not one; it is no longer reachable from this command. When the deobfuscator is not enabled or not built, `.mnv` says which piece is missing, and when it runs but fails the reply repeats the CLI's own line together with how the process ended — `exit code 1: FAILED: no entry` means the loader pattern MoonVeil expects is absent, `signal SIGXFSZ`/`SIGKILL` means a resource limit stopped it, and a `CoreCLR`/`Unhandled exception` line means the image's runtime failed before it read the file. Each of those three shapes carries its own next step in the reply. `.detect` accepts the same single attachment, HTTPS URL or reply as the other commands. It reports tentative MoonSec V2/V3 wrappers, LuaObfuscator and Prometheus shapes, a WeAreDevs banner, and tentative Clyde wrapper/VM structure (including stripped banners), plus low-confidence Goofy V11 banner, Hercules, MoonVeil, IronBrew 1/2/3, IronBrew-like, 77fuscator, Boronide, PSU, SynapseXen and wYnFuscate indicators. IronBrew versions are reported only when explicitly claimed by a banner; the unlabelled IronBrew2-style alias sequence is reported as IronBrew-like because forks share it. Anti-tamper guards are recognised by their own load-bearing markers rather than a banner: Goofy, Voltfuscator, Centurion and SnowVeil are reported only when one distinctive marker is accompanied by two independent supporting ones, and a single marker stays unknown. Some wYnFuscate variants have a recognizable environment-key wrapper even without their banner; other variants do not. Some require a generator banner or marker; stripped MoonVeil and other variants can be unknown. Prometheus is a family; it is not automatically WeAreDevs. A banner can be forged, IronBrew-like shapes may occur in forks, and a result is not proof of origin or deobfuscator support. Unknown and conflicting results are possible. A script run by the environment dumper can reach nothing outside the simulated world: the blocklist that names `io`, `os`, `debug`,
`require` and `package` is applied at every door a chunk can ask through — the sandbox's own `__index`, `_G` itself, `getfenv()`,
`getgenv()` and `getrenv()` — because guarding one door left `_G.debug.setmetatable` able to break the recorder while it was still
running. `_G` is the sandbox, writes through it stay in the sandbox, and `load`/`loadstring` refuse binary chunks so bytecode is not
a way into the interpreter (`DiscordBot/test/dump-sandbox.test.js`). Analysis runs in a bounded subprocess and never executes the submitted source. `.deobf` always offers engine-selection buttons. The suggested button is enabled only for a single detected family with a supported engine; unknown or conflicting evidence never selects one automatically. Buttons are restricted to the request owner, expire after 10 minutes, and use the exact downloaded bytes that were detected. Pending selections are bounded and held in memory, so a restart expires them. Detection alone does not imply deobfuscation support. The `.detect` result includes a **Deobfuscation** button: only a single identified family mapped to a supported engine enables it. Unknown, conflicting and detection-only families leave it disabled; `.deobf` remains available for manual selection. Clicking starts the normal engine path with the exact detected bytes and the existing queue, limits and engine-specific warnings; detection itself does not execute input. The button is owner-only, single-use, expires after 10 minutes or a restart, and shares the bounded pending-selection capacity with `.deobf`. If capacity is full or delivery fails, the detection report is still shown with the button disabled. A detected family does not prove the engine supports that specific variant or that the result is complete.

`.detect` can report a low-confidence Luarmor-like loader when valid Lua/Luau syntax contains a literal Luarmor CDN `game:HttpGet` and a `loadstring` call. These are forgeable static indicators; it does not fetch secondary URLs, prove the calls run, decode the protected payload, or recover original source. A loader, bootstrap, or encrypted data is not the original script.

The pinned external sample check (58 inputs from `terrorlua/obfuscator-samples` at `6fe426e556401fe204e704f3d424f0cdc90232dc`) runs only as static input through the bounded worker. Results: 30/30 77fuscator wrapper markers, 10/10 wYnFuscate banners, 5/5 IronBrew 1 banners, 5/5 IronBrew2-style shapes (reported as IronBrew-like), and 8/8 IronBrew 3 banners. With leading comments removed, 6/10 wYnFuscate samples were recognized by shape, IronBrew 1/3 had no version identification, and the IronBrew2-style shapes remained recognizable. The 77fuscator marker is code, not a comment, and remained in those samples; removing it is not covered by that result. Some inputs may time out. Repository folder labels and signatures are not proof of origin, and these counts do not establish coverage of all versions or forks. The optional regression runs with `DETECT_COMPLETE_DIR` pointing to that independently obtained, hash-verified corpus; samples are not included here.

Most source-producing deobfuscation paths automatically choose a syntax for formatting and checking: Lua 5.1 with the Lua 5.1 parser, or Luau with the official Luau compiler when installed (otherwise the StyLua parser). StyLua runs with `--verify` in the selected syntax. Shared Lua 5.1/Luau syntax is inherently ambiguous and defaults to Lua 5.1; a leading Luau mode directive or Luau-only syntax selects Luau. The status reports the chosen **output syntax**, not the source runtime or behavioral equivalence. This selection does not change individual engines or `.dump` runtimes. The Docker image pins Luau 0.747, the latest release at the time of this change; it is not automatically updated. Clyde, MoonSec V2 and WeAreDevs receive formatting only, without the renamer. Formatting cannot restore the original layout, lost comments, names or behavior. For MoonSec V2 and WeAreDevs, if the output cannot safely be formatted/validated (for example, Lua labels unsupported by Luau), the original engine output is returned unchanged with a warning, not presented as verified Luau. If StyLua cannot verify its changes to Clyde output, the bot separately checks the untouched output and returns it with a warning; invalid Clyde output is still rejected. `.dump` remains a separate behavioral trace and is not reformatted.

A further static check used 66 directory-labeled files from the same corpus, including 9 Hercules and 14 MoonVeil samples. Hercules marker detection also worked after removing those sample headers; the five sampled LPS files remained unknown. No sample was executed or redistributed. These figures do not establish accuracy for all versions.

The detector was checked against 27 files from [obfuscator-samples](https://github.com/terrorlua/obfuscator-samples/tree/6fe426e556401fe204e704f3d424f0cdc90232dc) without running them: 26 had the expected tentative family and one headerless LuaObfuscator VM sample remained unknown. This small, directory-labeled sample is not a measure of general accuracy; no upstream samples are distributed here.

WeAreDevs and rbx.lol results include fixed, localized review codes when their engines report warnings or a processing step fails. Missing or malformed review status is reported as unavailable. Raw engine diagnostics and source are never included in those messages; no warnings does not establish correctness. Formatting warnings are retained alongside engine warnings. Rbx.lol evaluates portions of the input's setup using its own Python Lua interpreter before symbolic VM analysis; the entry-point patch is heuristic and this is **not** a security sandbox or a purely static parse. The child process has time/output limits, not full filesystem, network, or memory isolation. Do not treat untrusted input as safe without OS/container isolation and resource limits.

A wrapper that asks which client it is in and stops before decoding when it does not like the answer is handled **automatically**: when the input compares a client identity, `.dump` answers as the client the file itself compares against (then `Delta`, `Solara`, `Hydrogen`, `Opiumware`), retrying only while nothing has been captured, and lists every attempt in the trace's diagnostics. No flag is needed. `--executor Name` (also accepted by `.snv`) pins one identity, and `--executor off` disables it. The simulated environment then answers `identifyexecutor()` and `getexecutorname()` with that name and adds the rest of the published UNC surface: closures and hooks, metatables, a virtual filesystem, clipboard, `request`, base64 (real arithmetic), reflection, `Drawing`, `cache` and `WebSocket`. A file that only prints the identity or lists the environment is not impersonated. It is not a client — nothing reaches Roblox or the named executor, no request leaves the process, the version is synthetic, every call is recorded, and the trace's first line plus `trace.executor` say the profile is simulated. The name is used exactly as typed and must be a plausible product name (letters, digits, spaces, dot, dash, underscore, 24 characters at most); `Arena Env` is refused; `--executor` selects the Luau backend, because the Lua 5.4 environment has its own answers. See `Env/README.md` for the per-function behaviour.

Use `.snv <attachment|HTTPS URL>` for the SnowVeil dumper. It reports the wrapper's banner and version, the environment surface the VM binds, the encoded literal inventory, and the payload slices `{version, "…", length}` its own alphabet decodes: the alphabet is a per-file Fisher-Yates shuffle over printable ASCII driven by a xorshift32 seed, variants differ in how many characters carry a digit and which radix the accumulator uses (88 and 92 are the observed pair), and both are recovered by keeping only the combination that satisfies the decoder's own invariants (5-character groups, 32-bit range, zero padding), so a wrong seed or radix is rejected instead of producing garbage. v4.x vendors the alphabet as an 85-character literal instead of a seed, and decodes 5 characters per 32-bit word; that literal is recognised directly and its payload literals are decoded to sizes, entropy and header bytes (high entropy means the bytes are still encrypted at rest, which is reported as such). It then runs one bounded observation in the same Arena Env sandbox with the string builders shadowed, and reports the size, ASCII ratio, header bytes and printable runs of the first few large buffers the decoder builds — that is how a payload the static layer cannot reach is still described. Buffers that are essentially text are carried out as hex (up to 16 KiB per buffer) and joined into one stream: SnowVeil re-encodes what it just decoded, so hex layers are peeled one by one (bounded), repeating prefixes are folded instead of stacked, and a printable-but-encoded payload is kept out of the excerpt. The dump prints the first 3 KiB of that stream and, when it is at least 1 KiB, attaches all of it as `<name>.snowveil.decoded.txt` next to the dump. That is how a v4.0 sample shows the inner script it decodes at runtime; the bytes are a prefix of a larger stream, not recovered source and not runnable. `--behavior` keeps the older comment-free Luau trace and its cleaner; `--trace` produces JSON instead. Luau output is automatically formatted and all comments removed, including diagnostic, observation, and callback-source comments; important status warnings are in the Discord message. For traces up to 512 KiB, it infers descriptive variable names and drops certain unused result bindings without removing calls; only recognized two-point Path2D graph wrappers are simplified. Names are not recovered originals, and altered wrappers or names can affect introspection. `--clean` remains an optional alias. `--trace` produces JSON instead, with original event data; use `.dump --explore` for synthetic exploration. Existing trace inputs are not executed; otherwise input runs in the simulator. If cleaning fails or no code remains, no output is attached. `.luac` is the separate unluac path for supported standard Lua bytecode, not SnowVeil VM source. `--legacy` is unavailable, and `--compat` applies only to `--behavior` runs. Neither mode lifts the VM or bypasses a licence check, and a decoded slice is not recovered source.

Use `.dump --luau` to force the Luau backend or `.dump --legacy` to prevent fallback. Its mocked Roblox environment is not Roblox; see [Env/README.md](../Env/README.md). Two rules guard its output, and one guards the file before it. A submitted file that carries a credential — a Discord token, an `mfa.` token, a `Bot …`/`Bearer …` string, a webhook URL — or that reads like a token checker (the `/users/@me` endpoint next to an `Authorization` header, a table of hits, a name that says what it is) is hostile: the job stops, the file is quarantined, the operators are told, and the evidence they get is a line number with `[credential removed]` in place of the match, because an alert is a Discord message too. That detection and the delivered trace share one list of shapes (`src/credential-scrub.js`), so the pattern that refuses an upload is the pattern that cleans the output. The trace is where a credential can still arrive after the scan: the logger records printed strings, the source passed to `loadstring`, and `.snv` decoded payloads, so every one of those is scrubbed to `[credential removed]` before the file is written. The bot's own configured token is stricter still — `src/sensitive-output.js` withholds the whole result rather than masking a match, because an exact match means the host's environment reached the output. Behind all of that the surface itself is closed: both runtimes report `nil` for `os.execute`, `os.getenv`, `io`, `dofile`, `loadfile`, `require` and `package`, and the Luau recorder builds its `os` from an allowlist of `clock`/`time`/`date`/`difftime` instead of copying the interpreter's table, so a runtime upgrade that grows `os.execute` cannot hand it to a script without a test failing.

## Local setup

Node.js 22+, Python 3, Java 17+, and .NET 9 are needed for the complete local toolchain; some engines can run with fewer dependencies. The supplied unluac JAR is used when applicable. jte, darklua and an official Luau compiler can be supplied via `LUA_DECOMPILER_EXECUTABLE`, `DARKLUA_EXECUTABLE`, and `LUAU_COMPILE_EXECUTABLE`. Without the compiler, the bot uses the StyLua parser for syntax validation.

Create a Discord application and bot, enable **Message Content Intent**, and grant channel view, send messages, read history and attach files permissions. Set `DISCORD_TOKEN` as a secret environment variable; **do not commit tokens**. The checked-in `.env` is not a safe place for secrets.

```sh
npm ci --prefix LuaObfuscator-Deobfuscator
cd DiscordBot
npm ci
# Set DISCORD_TOKEN securely in your environment before starting.
npm test
npm start
```

### Fixed guild, load limits, and server setup

The bot handles commands and component interactions only in guild
`1562196937506295928`; DMs and other guilds are ignored. An optional
`ALLOWED_GUILD_IDS` can restrict it further; if set it must contain that guild.
`ALLOWED_USER_IDS` is an optional additional allowlist; the configured owner
`1568317536465068124` is exempt from that user filter. The owner is exempt from
the per-user cooldown, not from input limits, queue capacity, or the rule that
one user may have at most one queued/running job. Processing commands (including
`.get` and `.detect`) have a **120-second minimum interval** between starts per
user; `USER_COOLDOWN_MS` can increase but not lower it. Active premium users
also bypass this personal cooldown; they are still subject to the single-active-
request rule, queue, input/output limits, worker deadlines, and Discord API
limits. A `.deobf` or `.detect` button
continues the same detection without an extra cooldown unless a newer request
has since started. Cooldowns and queued jobs are in memory and reset on restart.
Use exactly one bot instance: multiple replicas would each have independent
cooldowns/queues and may post duplicate update messages.

### Progress steps

The processing message is not a placeholder: it is edited in place as the job moves,
and every step it shows is reported by the code that does that work.

- `.dump`, `.snv` (clean mode) and `.exfenv` show the environment logger's phases:
  `Starting sandbox` → `Hooking environment` → `Executing script` →
  `Capturing dumped output` (from the dumper, including the forked worker) →
  `Cleaning dumped output` → `Verifying reconstructed source` → `Preparing download`.
- `.hook` shows `Reading input`, `Sealing the hook block`, `Preparing download`.
- `.flc` shows `Reading wrapper`, `Tracing fetch sites`, `Lifting the branches`,
  `Verifying lifted source`, `Preparing download`.
- Every other engine shows `Running the engine`, `Verifying the result`,
  `Preparing download`.

The card is the diagnosis as well as the progress: a job that stops on
`Executing script` never came back from the sandbox (timeout or an anti-tamper loop),
and one that stops on `Capturing dumped output` ran but produced nothing to capture.
Edits are throttled per message, the last step reached is always drawn, and a step
name a tool does not have is ignored rather than invented.

### Abuse guard

The bot refuses rather than punishes with Discord permissions: the "ban" is this
bot declining the account's commands, in the same trusted-guild scope as
everything else. Three kinds of behaviour count as abuse, because each one costs
the shared worker or probes the host: repeated malformed commands (the parser
being fuzzed), a command flood, and failures that are attempts rather than
accidents — a fetch to an internal address (`GET_UNSAFE_URL`), repeated
oversized uploads, or a file the hostile screen stops. Each burst counts once,
not once per message.

The ladder is fixed: **5-minute block → 30-minute block → permanent**. The
account is told which strike it is on and why, and staff see the account ID and
the reason in `staff-log` (or `ADMIN_ALERT_CHANNEL_ID`); the alert never carries a
live mention. Blocks stop every command, including `.ping`, `.help` and `.status`.
The owner is never counted or blocked, and a week without a new violation
forgets the earlier strikes; a permanent block only clears with
`.dev on` parks the bot for everyone but its owner: a recognised command from any other account is answered with one bilingual maintenance notice — in both English and Arabic, because it is the one reply that must not be a puzzle — and stops there, before any download, engine or queue slot. Buttons answer the same way. The owner is exempt, because the same switch is the way back, and the state is a file (`data/dev-mode.json`, override with `DEV_STATE_PATH`), so a restart during maintenance does not silently start serving again and `.dev status` can say who switched it on and when. A state file that cannot be read does not park the bot: serving while the file is broken is the failure that keeps working, and the log says so. Nothing is counted against the member who tries during maintenance, since the abuse guard is not reached.

`.guard reset @member`. State lives in `data/abuse-guard.json` (override with
`ABUSE_STATE_PATH`), so a restart cannot launder a block. A corrupt state file
is refused and logged instead of being silently reset.

Every message the bot sends is one **card**, built through `src/card.js`: a
heading with its icon, the subject row with the avatar, the facts as
`• **Label** value` rows, titled quoted blocks, the reference, a divider and the
bot's name. A result, a failure, a detection report, a help page, `.ping`,
`.status`, an emoji report, a hostile-file alert and a moderation notice are all
that same shape; only the content changes. Attachments and buttons sit between
the body and the divider so the brand line is always last. There are no embeds
and no accent colours.

Moderation records use `src/case-card.js` on top of that shell: `Case` →
`Moderator` → `Date` (plus an `Expires` row when there is one), `Reason` and
`Note` as quoted blocks, then the user id. The case id is derived from the
action (`B-` plus twelve hex characters), so the same action always reports the
same id and staff and the account can quote the same reference. A name is
escaped and an id is never a live mention (`allowedMentions: { parse: [] }`).

A long report is split across displays at line boundaries rather than cut, so
nothing is dropped and every display stays under Discord's limit.

The engine picker is two decisions, not one. Choosing an engine opens
**Select Method**, which says what the two paths promise: **Deobfuscation**
reconstructs source and returns the cleaned file plus its report, while
**Dumper** observes the VM the way an environment logger does and returns a
trace and captured buffers. `Dumper` opens **Select Dumper** with `Arena Env`
(the generic logger, `.dump`) plus the family dumpers — `Luraph` (`.lph`) and
`SnowVeil` (`.snv`) — and only the one that matches the chosen engine is
enabled, because dumping a Luraph file with the SnowVeil dumper would report the
wrong family. MoonVeil is deliberately not in that list: its CLI
reconstructs source, so it belongs to **Deobfuscation**, and the dumper panel for
a MoonVeil file says so instead of running the deobfuscator under a dump label. `Back to engines` returns to the picker
without losing the detected bytes. The picker itself is grouped (Lua VMs,
bytecode and payloads, modern families) with a small label above each row and
one button style: Secondary for a choice, Primary for the engine the detection
actually named.
`node scripts/preview-cards.js` writes `docs/cards.html` from the real builders
(`--check` fails when a card breaks the shell) and
`node scripts/preview-case-card.js` prints the moderation cards as text;
`test/card-shell.test.js` requires the heading, divider and brand line from
every builder. `node scripts/dispatch-tree-read.js <chunk.lua>` reads a chunk
whose control flow is one flat `while S do if S < N then …` tree: it decodes the
string pool (rotation + base85), lists the states with the interval each one
serves and the states it can jump to, and can write the chunk back with a comment
after every pool lookup, with the pool decoded in place, or with every lookup
replaced by its literal where the accessor is not shadowed. `node scripts/moonveil-corpus-check.js <corpus-root> [N]` runs the
whole MoonVeil chain over a folder of `<version>/*.lua` samples (the two smallest
per version unless `N` or `--all` is given) and prints one JSON line per sample
plus a `SUMMARY` of the verdicts, so a change can be measured against the same
samples instead of one hand-picked file.

### Premium and bot bans

In the configured guild, the bot owner and users with Discord Administrator
permission may use `.premium everyone day`, `.premium @member 2 weeks`,
`.premium @member 1h`, `.ban @member 3d`, and `.unban @member`. Raw user IDs
also work. Accepted units are `hour`, `day`, `week` (plural or `h`, `d`, `w`);
no number means one unit, and the maximum is 365 days. These grants apply to
all bot users, not only users present when the command is issued. Each grant
replaces the existing expiration for that target, starting from now. `.premium
@member off` or `.premium everyone off` removes that grant; a still-active
`everyone` grant also applies to a member whose individual grant was removed.
Ban takes precedence over premium, applies to bot commands rather than Discord
server membership, and cannot target the bot owner. A ban blocks pending queue
jobs and selection buttons, but does not interrupt a job already executing.
Administrators can grant premium to everyone and ban other users, so assign the
Discord Administrator permission only to trusted staff.

### Deleted attachment monitor

The monitor is enabled by default and watches **only the exact Discord username
`uyk2`** in the configured guild, not display names or other members. To guard
against username changes or reassignment, set `MONITORED_USER_ID` to that
member's Discord user ID: both the ID and username must then match. The bot
owner and server administrators can use `.unmonitoring` to disable it and
discard cached attachments, and `.monitoring` to enable it again. The setting
is saved with the access state and survives restarts only on persistent storage.

The bot downloads eligible Discord CDN attachments while the original message
exists, holds them in memory for up to 10 minutes, and on a delete event
reposts them in the same channel with `Larp Larp Larp 🖕🏿`. Discord delete
events do not reliably identify who deleted a message: moderator or bulk
deletions can also trigger reposting. Monitor only channels where reposting is
authorized; deleted files can contain private or sensitive material. It cannot
recover earlier messages, deleted-after-expiry files, or files missed while
offline. There is no disk archive or retry. Limits are 5 files per message,
4 MiB per file, 20 messages and 8 MiB reserved in total; a message that
exceeds a limit, fails to download, or cannot be uploaded is not reposted.
Restarting drops the in-memory cache. The bot needs permission to view the
channel and send and attach files, and Message Content intent must be enabled.
No files are executed. Disabling cannot retract a repost already in flight.

Access state is saved atomically to `data/access-control.json`, or the absolute
path in `ACCESS_STATE_PATH`. Mount a persistent writable volume at that path in
Docker/Railway; an ephemeral filesystem loses bans and subscriptions on restart
or redeployment. The Docker image creates `/app/data` owned by its non-root
`node` user. A mounted volume or custom `ACCESS_STATE_PATH` can override this:
its directory must be readable and writable by that user (UID 1000 in the
standard Node image), including permission to create and rename files. A mount
can mask the image's prepared directory and permissions. Failed writes report
a safe storage diagnostic; corrupt/unreadable state fails closed, so back up
the file before manual repair. The bot does not silently switch to memory when
access state cannot be saved. Single-instance operation is required; this file
store is not a multi-instance transactional database.

One engine job runs at a time to protect the host; up to 20 additional requests
wait FIFO for at most 5 minutes. A full/expired queue is reported instead of
silently dropping work. `MAX_QUEUED_JOBS` (max 100) and `QUEUE_TIMEOUT_MS`
(max 900000 ms) tune these limits. Large demand can still exceed capacity;
this is not a distributed queue or a throughput guarantee. Other configuration
includes `MAX_INPUT_BYTES` (default 4 MiB), `MAX_OUTPUT_BYTES` (8 MiB), and
`PROCESS_TIMEOUT_MS` (150 seconds). Discord `.dump` also has a separate
`DUMP_TIMEOUT_MS` budget (default 30000 ms, maximum 120000 ms), capped by
`PROCESS_TIMEOUT_MS`; it covers the logger and its automatic retry together.
On timeout the isolated worker is terminated and no complete trace is claimed.
Long legitimate inputs can also time out; operators may adjust the budget.
This setting does not change `.snv` or standalone CLI timeouts. Discord's own
upload limit and permissions also apply. Gemini renaming is disabled in bot
routing; never send sensitive source to an external service.

The simulated environment does not advertise itself: the loop-budget guard is published under a neutral name instead of a tool name, every facade it installs reports native metadata to `debug.info` rather than its own source name, an unknown proxy reports `table` instead of the environment's name, and functions an executor exposes (such as `game.HttpGet`) are functions rather than callable tables. That is measured, not asserted: `Env/examples/obscura-guard-probe` reads exactly what an anti-dumper guard reads, and a regression test requires it to report `suspicious keys: none` and native metadata for every builtin. It changes what the environment reveals about itself, not what the target can do.

A submitted script can deliberately print or throw insulting text. `.dump`
keeps observed text in the attached trace as untrusted evidence rather than
pretending it is the bot's own message; the bot does not paste those runtime
messages into its status, and disables mentions. Do not execute attachments.
Worker deadlines and memory limits reduce risk but are not a complete OS or
network sandbox and do not guarantee bypass of tamper checks.

**`.set-up` is destructive.** In the fixed guild, only the configured owner can
request and confirm it. The bot needs Administrator; roles it cannot manage
are preserved rather than preventing setup. Community must first be disabled
because Discord protects its required channels. The preview lists affected counts and requires a
single-use confirmation within two minutes. Setup is refused while processing or
selection requests are pending, and new processing is blocked during setup.
On confirmation, the bot checks
for changes, creates the new roles and rooms first, checks again, deletes the old channels
and deletable roles, and only then resets `@everyone` permissions. This avoids
widening default access while old private channels still exist.
This permanently destroys messages and channel data; back them up separately.
Discord's `@everyone`, managed integration/bot roles, and roles at or above the
bot (or otherwise not editable) are preserved and may retain privileges,
including Administrator. The confirmation and staff log report their counts;
review their permissions manually. If a previously deletable role becomes
unmanageable during provisioning, it is preserved as well. New roles are not
assigned automatically. Rules, updates,
announcements, general chat, support, voice, tool channels, and a private
staff section have explicit overwrites; the owner and moderators can view staff
rooms. Tool channels are public to server members, so do not submit secrets.
If creation fails before deletion, the bot attempts rollback; deletion failures
stop the operation and are reported as **partial**, not rolled back. Review
`staff-log`, bot logs and all permissions before retrying. Server role/channel
limits can prevent pre-creation. Never run this command without an external
backup and reviewing the confirmation.

### Automatic update announcements

After startup, the bot posts the explicitly authored `release-notes.json` as a
new **Components V2** card: the title with the bot's avatar as a section
thumbnail, a `6 new · 3 fixed · 1 removed` summary, then one divider-separated
block per section, and a `-#` footer holding the release marker. There is **no
accent colour** anywhere — the shape and the emoji carry the hierarchy — and the
block headings use the **server's own emoji** from the pack behind `src/icons.js`
(`done`/`verified` for New, `warn` for Fixed, `fail` for Removed). Only server
emojis are used: a slot the pack does not cover renders as nothing, never as a
Unicode character that looks different on every platform. The card is measured
against the V2 limits (40 components, 4000 characters) before it is sent. It uses `UPDATES_CHANNEL_ID` when set (a Discord
channel ID in this server). Otherwise it prefers the unique text/announcement
channel with topic `deobf-bot:deployment-updates:v1`, then the unique text
channel named `updates`. Ambiguous or inaccessible destinations fail closed.
Do not run `.set-up` just to fix the updates room: it is a destructive server
reconfiguration requiring owner confirmation. Set `UPDATES_CHANNEL_ID` instead
or use the existing channel topic. The server owner can run `.update` to retry
and see a safe delivery status; it does not repost an already detected release.
Railway logs include `Deployment announcement: <status>` or a safe failure code.
The bot needs View Channel, Send Messages and Read Message History permission.

For each release, update the title and the `new`, `fixed`, and `removed` arrays
and choose a new unique `id` (letters, numbers, `.`, `_`, `-`, max 64 characters).
Empty categories are left out entirely. Missing or malformed notes are
not posted; deployment SHAs are not release notes. The bot checks the last 100
messages for its own marker before posting. `replaces` can edit a unique prior
bot-authored Components V2 announcement, but edits may not create a new
notification;
omit it for an ordinary new update. Missing channels and transient errors retry
up to four times. Delivery is best-effort, not exactly-once across instances or
beyond the history window. Discord connection and deployment must both be live.

The bot interface is English only. `.leg en` confirms English; previously saved
Arabic or Serbian preferences fall back to English, and `.leg ar` / `.leg rs`
are rejected.

All bot-visible messages, including setup, updates, ephemeral interaction replies,
errors and attachment retries, use Components V2. If Discord rejects V2, the
bot does not downgrade to plain text or an embed; delivery can fail. Previously
posted messages are not converted.

`.lob` additionally analyzes one plain VM serializer/initialization profile with
an AST-based dispatch tree and handler matcher. Opcode numbers and local names
can vary; only listed handler shapes and a single zero-parameter root prototype
ending in an empty return are supported. Some branches are supported, with
validated targets. Superinstructions are supported only when every primitive
and intermediate instruction fetch matches an accepted shape. Different
serializer or setup profiles, closures, and other handlers are not supported by
this strict-profile path. The normalized wrapper profile is still an exact structural
fingerprint, not universal VM recognition; changed wrappers are not inferred.
Two public VM examples with different opcode assignments from the pinned
[corpus](https://github.com/terrorlua/obfuscator-samples/tree/6fe426e556401fe204e704f3d424f0cdc90232dc/LuaObfuscator/VM)
(files `04107f1ba136086b` and `04a34e408bfb42e9`) were inspected statically,
not executed. They are not bundled. To reproduce the optional static and benign
synthetic integration tests, provide their local paths as `LOB_PUBLIC_VM_SAMPLE_1`
and `LOB_PUBLIC_VM_SAMPLE_2` when running `node --test test/luaobfuscator-basic-good.test.js`.
Synthetic cases test handler classification, renaming, unsupported instructions
and selected call/table behavior; neither those tests nor Lua syntax checks
prove equivalence. The candidate assumes standard library behavior and may omit
bootstrap effects or errors.

A separate experimental path recognizes VM frame/handler AST shapes, including
some flattened handlers, combined operations, jumps, loops and local/parent
captures. It does not use an opcode table or whole-wrapper hash, but it assumes
that its payload deserializer and wrapper/bootstrap interpretation are correct;
it does not prove either. Output is a low-level VM lift rather than recovered
source. The `.lob` result explicitly warns about this assumption. The repeating
run marker is inferred from the payload alphabet, not verified against the
bootstrap. A bounded literal-only control-flow simplifier removes dispatcher
scaffolding only where it can prove a path, and invalidates facts at effectful
operations; otherwise it keeps the loop. For a restricted linear subset with
one zero-parameter prototype, the lift uses register locals, removes dead
literal/copy assignments, and retains lookup, call, arithmetic and concat order.
More complex shapes fall back to the lower-level lift. Unsupported or ambiguous handlers and
invalid targets fail instead of being guessed. This does not establish support
for all LuaObfuscator generators. The experimental path traverses reachable
instruction boundaries and referenced child prototypes rather than requiring
unreachable data to match a handler; it checks both arms of each branch and
rejects overlapping or invalid targets. Handler lookup is independent of the
bounded diagnostic report's 96-opcode display limit. Six independent public VM files from the pinned
corpus were parsed and emitted as syntax-valid unverified candidates without
executing inputs or outputs; four require the experimental assumptions. This is
not a semantic validation or an estimate of general support. To run the optional
six-file regression, set `LOB_PUBLIC_VM_CORPUS_DIR` to the local VM directory.
The checked-in VM test wrapper has a synthetic payload and is only parsed; its
reconstructed test programs use separately assembled benign bytecode. An optional
`LOB_EXTENDED_VM_SAMPLE` test checks that a strict-profile prototype rejection
can fall back to the explicitly unverified experimental path. An exploratory
static check on 32 size-selected public VM inputs yielded nine
syntax-valid candidates (seven experimental and two legacy), not verified
reconstructions; the others failed or were rejected. This small, selected set is
not a general accuracy estimate, and many handlers and serializers remain
unsupported.

For unsupported samples, the standalone engine offers
`node LuaObfuscator-Deobfuscator/index.js input.lua --inspect`. It reports raw
bytecode counts and heuristic string candidates as JSON, without producing a
Lua program or asserting that opcode numbers are dispatched instructions; this
mode does not run the submitted code. When reconstruction is unsupported but
the bounded parser can inspect the payload, `.lob` attaches the same diagnostic
as a clearly labeled partial `.txt` report, not as decompiled Lua.

`.lob` also recognizes two exact observed VM wrapper signatures, one described as
BASIC GOOD and one as OBFUSCATE V1. It statically reads bounded bytecode and
lifts the known dispatch handlers, including the V1 wrapper's superinstructions,
branches and local-register closure captures. A BASIC GOOD prototype consisting
only of one global lookup, a literal argument, one call and return is rendered as
one readable call. Other supported straight-line BASIC GOOD prototypes can use
register locals instead of a VM loop; unsupported shapes retain the lower-level
lift. For one exact V1 program structure, the decoder and VM scaffold are replaced
by a readable print call using a statically XOR-decoded literal. This assumes
standard string, table and bit functions, and can omit decoder errors and side
effects; the result is not proven equivalent. All output is unverified, not
recovered original source; do not execute untrusted input or output.
A bounded scan of V1 and supported structural-VM constants and the matched XOR
result also reports possible canonical Base64, Base64URL, hex and two-layer
decodings in comments. Adjacent constants may also yield candidate repeating-XOR
decodings with offsets 0 or 1. These are heuristic suggestions, possibly
unrelated data, false positives or unreachable constants, not proof the program
decodes or uses them. Non-printable, oversized and unsupported
encodings may be omitted. Unsupported wrappers, instructions, capture forms and
malformed bytecode are not reconstructed; a diagnostic may still be offered.
The samples do not establish support for every
BASIC GOOD or OBFUSCATE V1 variant. Wrapper signatures can be forged and minor
generator changes will not match.

The process executes untrusted input on some paths (including `.dump`, `.psu`
runtime tracing and rbx.lol). WASM and child-process time limits are **not** an
OS security boundary. Before a public deployment, use separately hardened,
resource-limited filesystem/network isolation appropriate for untrusted code;
set `PSU_RUNTIME_TRACE=0` if that optional execution is not wanted. The tests
here do not establish that the hosting environment provides that isolation.

## Polsec / Fulcrum

A `-- This file was obfuscated by Fulcrum [ https://polsec.net ]` file stores no
readable program. Inside its outer junk it is one function containing a dispatch
loop: a generator produces a word, the loop splits it into `(s, x, h)`, and the
branch that triple selects is the program step. `.flc` runs the wrapper with a
bounded loop budget, traces every dispatch step, and resolves each step back to
the branch that produced it:

```
-- ==== executed path ====
-- step 1: s=6 x=769663 h=4 J=197033732
W[107] = getfenv();
ad = function(ag, bs, A)           -- the wrapper's own string decoder,
  local aW = #bs;                  -- printed one statement per line
  if aW == 0 then
    return '';
  end
  …
end
W[1] = 102;                        -- (125+256-23)-((125+256-23)//256)*256
-- ==== end of path ====
```

Every step is labelled with the `(s, x, h)` that selected it and with the word
`J` the generator produced. The fetch is `x = J // D; h = J % D`, so
`J = x * D + h` is exact — the word is restored from the trace rather than left
as an unknown name, and constants built from it fold to the numbers that were
really used.

The names in a fetch are read out of it — `local word = …`, `local low = word //
256`, `local state = (low // 6 + …) % 17` — so a variant that calls them something
else is traced and lifted the same way; if the three statements do not agree, the
text is not treated as a fetch.

The branch tests also ask two things a step's numbers do not carry: whether a
memo flag is still `nil`, and what a register holds. Both are read at the fetch —
where those names are still in scope — and travel with the step, so the answer
comes from the trace and not from a guess. A write the pass walks overrides a
stale probe. A conditional with no evidence keeps both of its sides under one
`-- unresolved:` comment; it is never resolved by guessing. The printer adds
whitespace only: one statement per line, indented blocks, and a test asserts the
token sequence is unchanged.

Beside the code the file keeps the evidence: engine and confidence, the stop
reason and step count, the licence gate (`notice`, `id:key`, digest), every
literal the wrapper decoded, and the wrapper anatomy.

The dispatch line separates three outcomes, because they are three different
facts: a step whose branch **lifted** a statement, a step whose state selected
**no branch** (the generator moved on and nothing ran), and a step whose branch
**depended on state the pass does not model**. Only the first is code; the other
two are counts, never invented statements.

`.flc --deep` raises the loop budget from 200,000 steps to 1,000,000 and the wall
clock to 45 seconds for a file whose path needs longer to settle. `.flc --all`
appends the wrapper's whole dispatch table to the same file: every state block of
every fetch site, written as the file writes it, with the conditions inside left
as code — the executed path is what ran, the table is what else is there. A loop
that dispatches on a range of the split halves instead of a state number is a
site in the same way: its steps are resolved by descending the fork with the
step's own numbers, and `--all` lists its leaves with the conditions leading to
each one and the bounds those conditions mean (`x in 419870..468426`, `h == 27`).
The section opens with a contents list — every site, its count and the line it
starts on — because a table of fifteen thousand lines needs a way in.

## One input, wherever the user put it

Every tool command accepts exactly one source and finds it rather than insisting
on a bare link:

| where the source is | what happens |
|---|---|
| attached file | used directly (one file per request) |
| `https://…` alone | fetched |
| a link inside other text | the link is used and the text is reported as ignored |
| a link inside `loadstring(game:HttpGet("…"))()` or a fenced block | the link is extracted, the code around it is ignored |
| Lua pasted after the command, ` ``` ` fenced or `inline` | used as the input, up to the input size limit |
| a reply to a message with a file, a link or code | taken from the replied message, prose allowed |

Two different links in one request is refused with the count, because picking one
would be a guess. A near-miss command such as `.ggt` gets **"You mean Get
Command?"** with Yes/No buttons; Yes re-runs the corrected command with the same
arguments, No runs nothing, and the buttons belong to the person who typed the
typo. Failures now carry their own heading — `Fetch Link Error`, `Input Error`,
`Engine Error`, `Timed Out`, `Permission Error`, `Slow Down`, `Command Not
Recognised` — instead of one generic "Deobfuscation failed".

## Safe mode, and the security model

`SAFE_MODE=1` turns off every command that **executes** the submitted file (`.dump`,
`.snv`, `.psu`, `.flc`, `.exfenv`, `.luraph`, `.mnv`) and leaves the read-only ones
(`.detect`, `.deobf`, `.hook`, `.format`, `.rename`, `.clean`) working. The refusal
happens before the file is read. A hostile upload now blocks that account permanently
by default (`HOSTILE_BLOCK=strikes` restores the 5m/30m/permanent ladder). The threat
model, the layers in the order they pay off, and the two-service split that actually
separates the token from the engines are in [SECURITY.md](../SECURITY.md).

## Who did it: the audit trail, message logs and deleted files

An incident needs an identity that outlives the message. Three pieces, all optional
except the first:

* **Audit log** (`src/audit-log.js`) — one JSON line per event in
  `${AUDIT_LOG_PATH:-<cwd>/data/audit.jsonl}`: every submitted command with the
  account, guild, channel, tool, file name and size; every hostile verdict with the
  SHA-256 of the stored copy and whether the owner was actually told; and every
  deleted or edited message with its attachments. It rotates once at `AUDIT_LOG_MAX_BYTES`
  (8 MiB default) into `<file>.1`, is written `0600`, and is read back with
  `.audit [n]` — owner only, because the records name accounts and quote text.
  Every string is passed through `credential-scrub` and clipped, and fields named
  `token`/`authorization`/`password` are dropped by name: the trail must never become
  a second place a stolen token can be read.
* **Message and file logs** (`src/event-log.js`) — `messageDelete`,
  `messageDeleteBulk` and `messageUpdate` are recorded with author, channel, a clipped
  content snippet, and every attachment's name, size, type and URL. That is the only
  record of a file someone removed: Discord hands a deleted message over the gateway
  once. `LOG_CHANNEL_ID` also posts each event to a channel as a Components V2 card in
  the same shell as every reply — `## <icon> Message deleted`, the author, the channel
  and message ids, the files, the content quoted, then the brand line and a timestamp —
  with no code fence, no embed and no colour. `LOG_MESSAGES=1` adds `messageCreate`,
  and `LOG_MESSAGE_CONTENT=0` keeps only metadata.
* **Hostile uploads** (`src/hostile-screen.js`) — screened before any engine runs, not
  only alerted, and only an **act on the host** stops the job (delete, run a command,
  read `/proc`/`.env`/`configs.json`, carry or harvest a token). Naming a host command is
  not running one: `"os.execute"` in an obfuscated string table, or a match inside a
  single line of generated identifiers, is reported as `host command named` and the file
  is analysed normally. A shell finding blocks only when a command line is actually
  handed over (`os.execute("…")`, `pcall(os.execute, "…")`,
  `process.spawn("cat", {"/proc/…"})`), and a delete call blocks when the call itself can
  be read on its line. A loader that fetches a
  URL, writes a file, lists files or loads `fs` is written to the audit log and then
  analysed normally; `HOSTILE_SCREEN=off` skips the pre-filter entirely. The alert now goes to `ADMIN_ALERT_CHANNEL_ID`, else the **owner's
  DMs**, and never to the channel the file arrived in: an upload in a DM resolves to
  the submitter's own DM, so that fallback delivered the report to the attacker. The
  file is quarantined, the submitter is told, and the event is written to the audit log
  with `alerted`/`alertDelivered` so a missed notification is visible.

`/app/data` exists in the image and is owned by `node`; on a platform with an ephemeral
filesystem, mount a volume there (or point `AUDIT_LOG_PATH` at one) or the trail dies
with the container.

## Anti-raid and logger security

The bot monitors message bursts in the configured guild and alerts a **unique**
text channel named `staff-log`: 12 messages from one non-staff user in 10
seconds, or messages from 20 distinct non-staff users in 15 seconds. These are
heuristics with possible false positives, not evidence of compromise. Alerts are
rate-limited, contain no message contents, and never ping members. No automatic
ban, channel lockdown or role modification occurs. Set `ANTI_RAID_AUTO_TIMEOUT=1`
to opt into a five-minute timeout for the individual burst only; Discord's
Moderate Members permission and role hierarchy must permit it. Owners and
members with moderation or management permissions are exempt, as are members
whose permissions cannot be verified. Review the limits before enabling this.

Optional join-burst alerts (8 distinct non-bot accounts in 20 seconds) require
`ANTI_RAID_JOIN_MONITOR=1` **and** the privileged Server Members Intent enabled
in the Discord developer portal; an unapproved privileged intent can prevent
login. A single `staff-log` channel and permission to send messages there are
required. State is in memory, resets on restart, and is not coordinated across
replicas. This is not protection against a stolen administrator/bot token,
malicious administrators, webhook abuse, all raid patterns or Discord outages.
Use Discord's native AutoMod, MFA and least-privilege roles as well.

For `.dump` and `.snv`, child environments omit the bot token, and a last-resort
output tripwire refuses traces containing exact configured secret environment
values of at least 12 characters, or their base64/base64url/hex forms. Refused
results are not attached. This can reject a legitimate input containing the
same value; it does not detect arbitrary encodings, fragments or all secrets.
Tests for common environment and host-file access do not prove isolation.
**The WASM workers are not an OS filesystem/network sandbox**: for public or
hostile inputs, run the logger in a separately isolated service without bot
credentials or bot source, with no network and restricted filesystem access.
Set `DISABLE_ENV_LOGGER=1` to disable Discord `.dump` and `.snv` until that
isolation is available; this does not disable other tools or optional PSU tracing.
Do not rely on secret redaction as a security boundary.

Input URL downloads use one 30-second budget for DNS, all redirects and body
transfer, while retaining public-address checks. DNS work may still finish in
the background after the waiting request times out.

## Token-leak self-test (`TokenTest.lua`)

`TokenTest.lua` at the repository root is a red-team probe you can run against
any environment the bot executes Lua in — most usefully `.dump`, which runs the
uploaded file in the wasmoon sandbox. It tries 26 vectors: `_G`, `shared`,
`_ENV`, `package.loaded`/`preload`, `debug.getregistry()`, the `getfenv` chain,
upvalues of globals and of the calling frame, `os.getenv` over 50+ names and
`io.popen("env")`, `.env`-style file reads including `/proc/self/environ`,
`require` of `dotenv`/`fs`/`process` and its cache, `load`/`loadstring` chunks
that reach for the token, and the executor globals (`getgenv`, `getreg`,
`getgc`, …). It also lists which outbound channels exist (`fetch`,
`http_request`, `syn.request`, `HttpService`, `os.getenv`, `io.open`) by name
only — **it never calls any of them and never sends anything anywhere**.

If it finds token-shaped material it prints `Security Down!` plus one line per
finding; otherwise it prints `Security Holds`. Either way it ends with a summary
of what was scanned, how many probes were blocked, and a verdict. Values are
masked by default (4 characters, length, checksum fingerprint) so a broken
sandbox cannot dump a live token into a Discord channel; set
`SHOW_SECRET = true` locally if you need the full value.

A raising vector is reported, not fatal: each group runs inside its own `pcall`,
so a stripped `package`, a missing `debug`, `os` or `io`, or a stub `require`
produces a *blocked* line plus the full summary instead of aborting the probe
(`raised vectors: N`). `DiscordBot/test/token-test-harness.test.js` runs the same
file through `runDump` with a canary `DISCORD_TOKEN` in the host environment and
asserts the canary never appears in the output; then it injects a canary into a
probe and into a leaking `os.getenv` to prove the detector really fires and the
mask holds; and it runs the file in a wasmoon VM with `package` deleted, then
with `os`, `io`, `debug`, `require` and `load` deleted, to prove neither case can
abort it.

## Read the result without downloading it (Pastefy)

With `PASTEFY_TOKEN` set, every finished job also publishes its primary output as
one **unlisted** Pastefy paste and the card carries the link; the attachment stays
exactly as it was. Without the variable the feature is off, not broken. The token is
an `Authorization: Bearer` header and nothing else: it is never written to a file, a
URL, a log line or an error message, and it must never be committed. Use a pastefy
account token, and rotate it if it has ever been pasted somewhere shared.

| Variable | Default | Meaning |
|---|---|---|
| `PASTEFY_TOKEN` | — | account token; unset turns publishing off |
| `PASTEFY_URL` | `https://pastefy.app` | the instance, for a self-hosted pastefy |
| `PASTEFY_VISIBILITY` | `UNLISTED` | `PUBLIC`, `UNLISTED` or `PRIVATE`; anything else falls back to `UNLISTED` |
| `PASTEFY_EXPIRE_HOURS` | none | sends `expireAt` that many hours ahead |
| `PASTEFY_TAGS` | none | comma-separated tags, at most five |
| `PASTEFY_MAX_BYTES` | 409600 | larger results are skipped and the attachment is the only copy |
| `PASTEFY_TIMEOUT_MS` | 8000 | a slow instance is a skipped paste, not a stalled job |

The request is the one pastefy's own client (`@interaapps/pastefy` 1.0.1) makes:
`POST {PASTEFY_URL}/api/v2/paste`, bearer token, and the same JSON fields —
`content`, `title`, `visibility`, plus `expireAt`/`tags` when configured — read back
as `{paste: {id, raw_url}}`. No `type` field is sent, because the reference client
does not send one.

Check the token before the bot depends on it; the script prints the URL or the failure
code and never the token:

```sh
PASTEFY_TOKEN=… node DiscordBot/scripts/pastefy-smoke.js out.lua
PASTEFY_TOKEN=… node DiscordBot/scripts/pastefy-smoke.js --text "hello" --title demo
```

Only text is published: a bytecode or otherwise binary output is skipped, as is an
output that a credential shape matches (`credential-scrub`), because a public URL is
outside this server's boundary. Every failure is a status on the job — `PASTEFY_TIMEOUT`,
`PASTEFY_REJECTED`, `PASTEFY_UNREACHABLE`, `PASTEFY_TOO_LARGE`, `PASTEFY_CREDENTIAL` —
and never an error the user sees: the result is delivered either way.

## Docker and deployment

Build from the **repository root**, because the image needs the engine directories:

```sh
docker build -f DiscordBot/Dockerfile -t arena-deobfuscation-bot .
# Export DISCORD_TOKEN securely first; Docker reads it from the environment.
docker run --rm -e DISCORD_TOKEN arena-deobfuscation-bot
```

`railway.json` points to this Dockerfile. On Railway use the repository root as the build context, configure the token as a secret, and run one instance. The bot remains a worker. When `PORT` is set it also exposes a minimal HTTP `GET /healthz` on `0.0.0.0:$PORT`: 200 only when the Discord client reports ready and no shard is known to be reconnecting, otherwise 503. No bot commands or source are exposed. `railway.json` configures this deploy-time health check and preserves the `ALWAYS` restart policy. Railway health checks do not continuously monitor or restart a live process. `sleepApplication: false` disables Railway Serverless sleep for deployments where this config is applied; it does not change the dashboard setting. Verify Settings > Deploy > Serverless is off, check config path/service overrides, then redeploy. Continuous uptime consumes compute and is subject to plan/usage limits. Discord.js handles transient disconnects; a watchdog exits after 10 continuous minutes of unready client/shard status so the restart policy can restart a stuck worker. This cannot detect an unresponsive bot whose client and shards still report ready, nor keep a service running if Railway stops it. Check deployment logs for disconnect/restart messages, usage limits and the Discord Message Content privileged intent. Railway has announced config-as-code deprecation; migrate/check Railway settings before its cutoff. `DiscordBot/render.yaml` defines a Render background worker; inspect its branch setting and plan before deploying. The root `render.yaml` instead deploys MoonSec's web service.

The checked-in `DiscordBot/render.yaml` now selects `main`; it affects a Render service only if that Blueprint is configured and synced. For an existing Render service, check its repository, branch, Blueprint sync and deployed commit in the dashboard, then rebuild/redeploy if needed. For Railway check the connected repository, branch and deployed commit instead. Merging code or changing this file does not prove that either platform redeployed. The bot startup log reports `Deployment commit: ...; ExFuscator lifter revision: ...`; the revision is read from the installed lifter file, while the commit is an optional Railway environment value and may be unavailable or differ from the built image. An `.exf` result from the current lifter includes `-- EXF LIFTER REVISION: 12` near the top; a missing or older marker indicates older analyzer code, not which hosting setting caused it.

Tests cover routing, formatting, isolation-related checks and supported engine paths; they do not validate a Discord token or all possible protected inputs. Output limits, timeouts and sandboxing reduce risk but are not a general security guarantee.

### 77Fuscator

For the optional `e130d7bc5ec6f77d` regression, obtain the public sample
separately and set `F77_E130_SAMPLE` to its local path before running
`node --test test/f77-sample-corpus.test.js` from `DiscordBot`. The tests pin
its SHA-256, parse the outer wrapper without execution, and separately require
strict end-to-end reconstruction with a configured 77Fuscator/Java toolchain.
The sample is not included. Passing the parser test alone does not imply the
reconstruction test passes or that recovered behavior is correct. On the
current source-built engine and unluac, the `e130` acceptance test fails at
source validation because the generated Lua contains jumps into invisible
label scopes. The separate diagnostic regression checks that this failure is
reported and no invalid output is published; it is not an acceptance pass.
The source stage can combine its two narrowly supported shared-return and
guarded-loop repairs when both occur in the same input. Intermediate partial
repairs are never returned: the combined output must pass the Lua 5.2 scoped
parser, or the original invalid source is rejected. This does not establish
support for other cross-scope patterns or for the e130 sample.
When `.77`
fails with `F77_FAILED`, the bot writes a fixed-code `[77Fuscator]` diagnostic
with stage, known reason, cause category and exit code; it does not log the
input, filenames, engine stdout/stderr, or source content. An unknown reason
is not evidence of any specific failure.

`.77` and `.77deobf` accept one attachment, URL or replied-to source. This is
experimental support for selected 77fuscator 0.6.1 Early Build variants, not all
versions. The static engine outputs Lua 5.1 bytecode, which is independently
converted to source by unluac. Normally the source is formatted and syntax
checked using the detected Lua 5.1 or Luau syntax. The lifter schedules generic
and numeric loop tails to help the source decompiler recognize structured loops.
This decompilation stage cannot recover source-level names or comments removed
by the obfuscator; generated register-style identifiers and lengthy control
flow may remain. Formatting improves layout, not semantic readability.
For a restricted class of forward `goto`/labels, the bot can insert guarded
blocks. Jumps to a label at the very end of a function can be replaced with
zero-result returns, including exits from loops. The resulting source is
checked with the Luau compiler (or the StyLua parser when no compiler is
configured). Unsupported jumps are preserved in a Lua 5.2-parsed fallback,
because Roblox Luau does not support `goto`. The separate cleaner described below
may then attempt to turn this into Luau; if it fails, the Lua 5.2 source is
attached with a warning. On structured or validated Lua 5.2
fallback output, repeated identical long top-level string assignments may share
a local literal, initialized before all jumps. A bounded AST evaluator can also
replace calls to a narrow class of self-contained, pure
local string functions with verified results. It models bounded loops and
writes to fresh tables owned by the helper, and can resolve constant arithmetic
and nearby straight-line local assignments. Repeated proven calls use an
analysis-only cache. In chunks containing `goto`, it does not infer arguments
from preceding assignments or fold register aliases, since a jump can skip them.
It can interpret calls to uniquely declared, non-escaping
local helpers after validating their bodies, using a shared instruction and call
depth budget. An exact AST-recognized arithmetic XOR implementation is evaluated
as XOR only for byte operands; other implementations and operand ranges use
the normal bounded evaluator. Proven folds remove an adjacent generated XOR
hint and, in a narrow literal-only sequence, an overwritten local function
alias that is not captured. The evaluator rejects globals, mutable upvalues,
external calls, caller-table writes, unknown operations and escaped, shadowed
or reassigned functions; it never runs submitted Lua. This supports some custom XOR decoders and changing
provably constant keys, not arbitrary decoders: calls relying on globals such
as `string` or `bit`, captured state, or unsupported control flow are left
intact. The program's own cache lifetime is not changed: moving a cache out of
a decoder can change observable behavior. Simple literal-true loops ending in
an unconditional break can be rewritten as a scope-preserving `do` block; other
breaks and gotos prevent this simplification. In goto-free source, unreachable
statements after an unconditional return can be removed, as can loop backedges
that cannot be reached. Adjacent property reads of uncaptured generated locals
may be combined without removing calls or assuming metamethods are pure.
Before semantic naming, a bounded AST pass combines a narrow class of adjacent
arithmetic writes to uniquely declared, uncaptured register locals, retaining
operator order. It can move a single-write temporary into a loop when all uses
are in its body, its first assignment does not depend on the old value, and
there are no ambiguous shadows, captures or gotos in the function. Unused,
uninitialized generated declarations can be removed. Other cases stay intact;
this is not whole-program SSA, and debug hooks and local-variable inspection
are outside its equivalence model. Inferred names describe roles, not recovered
original identifiers. The existing validated/unmodified fallback remains.
Source-built unluac also retains
all values for a narrow three-instruction vararg-forwarding pattern. Other open
result and closure patterns may still decompile incorrectly. Syntax checks do
not prove execution or equivalence. Some source remains unrecoverable: for
example, the pinned `da9ca0b0f4fec52b` sample currently produces an unluac
jump into a label nested inside a loop, which Lua cannot resolve. The normal
reconstruction rejects it; the separate cleaner may attempt a best-effort
recovery, which is accepted only if it passes Luau syntax validation.

The user-supplied `vendor/f77-decompiler/f77-decompiler.js` and its
`clyde-decompiler.js` dependency are kept as a separate, unchanged CLI. For
reconstructed sources up to 1 MiB, the bot attempts this cleaner when typical
register-heavy artifacts, a string-transform hint, or Lua 5.2 fallback remain.
This is a readability heuristic, not a reliable measure of completeness. It
also tries the cleaner when unluac produced source but normal source validation
failed. The CLI runs in a time- and memory-limited subprocess on a temporary
copy; it does not execute the Lua source. The cleaned result is published only
if it passes Luau syntax validation. Otherwise the earlier valid output is kept
(or the original failure is reported). The cleaner uses heuristic string,
control-flow, and register transformations which can change behavior, so its
output is explicitly marked for review. It cannot repair a failed bytecode lift,
missing source, or unresolved upvalue bindings. The pipeline's
`f77Cleanup: false` option disables this optional step for callers and tests.

The bot renames decompiler-generated local registers, arguments and loop
variables using lexical scopes, inferring descriptive names when the source
provides evidence and neutral names otherwise. It recognizes selected
bit-combiner, modulo remainder, per-invocation cache, lookup, accumulator,
accessor and index roles from resolved bindings and their usage. A narrow,
verified arithmetic byte-XOR shape is named `xorForBytes`; these are descriptions, not
recovered original names. Conflicting or reused roles remain neutral. Original
names cannot generally be recovered, and introspection such as debug APIs may
observe renamed locals.
Strict mode rejects reported unliftable instructions rather than returning
NOP-substituted output; invalid RK operands are also rejected. Constant pools
larger than 256 entries can be reordered when all RK-used constants fit the
Lua 5.1 encoding window. Some inaccessible shared-return labels can be repaired
when their values are provably in scope. A restricted sibling-branch shared
tail is also repaired by moving it after the conditional while preserving its
local scope; other malformed control flow still fails closed. The bot may add commented, unverified candidate XOR strings next
to matching source calls, including single calls to recognizable string
transforms; it
no longer appends a separate list at the end. These are clues only: guesses are
never used for replacement, and matches can be wrong. In particular, the pinned
sample's decoder uses environment-provided `bit` and `string` functions, so its
calls cannot safely be replaced by the guessed plaintext in general. The bot
also warns when the lifter reports an ambiguous push-family
handler. Replacing `goto` or string calls manually is not sufficient to ensure
correct control flow or equivalent behavior. A successful conversion does not
guarantee equivalent behavior or Roblox compatibility. Recovered code may also
depend on Roblox or executor-only globals, remote modules, credentials, or
services absent in ordinary Lua. The bot never runs submitted scripts or the
generated output.

The Railway Dockerfile uses Node.js 22, builds the engine from source with the
.NET 8 SDK, and publishes it self-contained (its .NET runtime is bundled; no
separate .NET installation is needed at runtime). It also includes Java 17 and
unluac. The image build checks that the engine starts in the runtime image. In a local
checkout, install .NET 8 and Java 17, or set `F77_EXECUTABLE` to a published
engine, and build the unluac jar with `sh MoonSec/build-unluac.sh`. The bot
prefers that source-built jar when present; `UNLUAC_JAR` overrides it. The older
vendored jar may produce unresolved upvalue placeholders and is rejected for
such outputs. If a deployment still reports an error, the stage-specific message
can distinguish an engine failure from a decompiler or upvalue failure, but it
cannot establish which version is deployed.
To run the optional trusted-fixture integration test, also install Lua 5.1 and
Lua 5.2 and run `F77_INTEGRATION=1 node --test test/f77.test.js` from
`DiscordBot`. This executes only the repository's trusted hello fixture and its
reconstructed bytecode and source. Lua 5.2 is used for source containing goto;
the emitted bytecode is independently tested with Lua 5.1.
For the pinned bf3d sample regression, set `F77_SAMPLE_PATH` to the sample and run
`node --test test/f77.test.js`. Its SHA-256 is checked before the test; neither
that input nor its reconstructed output is executed.

### Luast Deobfuscation

`.lus` invokes the statically integrated Luast-Dumper implementation for selected Luast v1.0.x and v1.1.3 Level 1 wrappers. `.deobf` recognizes its known `generated by luast v1.x` header. `.lus` also attempts a narrow headerless Level 1 dispatcher shape; the shape does not prove version or origin. Headerless automatic `.deobf` detection is not guaranteed. The parser rebuilds the constant pool, decrypts strings, simplifies the state dispatcher and structures control flow. Inputs are limited by the bot's normal byte and process-time limits, and neither input nor output Lua is executed.

The integration fails closed when the source contains an ambiguous recovered string, an unstructured jump, or an unrecognized key-derivation schedule. Output must pass the bot's Lua/Luau syntax validation. Tests cover a bundled v1.0.1 fixture and selected v1.1.3 Level 1 fixtures, not every version or behavioral equivalence. See [`Luast/README.md`](../Luast/README.md) and [`Luast/LICENSE`](../Luast/LICENSE) for integration scope and the upstream MIT notice. The container installs NumPy for faster static key recovery; zstandard remains optional for embedded payloads.

The eight requested engine paths also run a bounded static final source scan in the Discord bot; see [UniversalDecryptionEngine](../UniversalDecryptionEngine/README.md). It currently folds only proven literal concatenations and printable numeric/hex escapes, not arbitrary encrypted strings. It does not integrate WeAreDevs, execute source, or prove that no encryption remains. Unsupported syntax and scan failures leave the output unchanged with a warning.

For a narrow recognized flattened string-VM/stub shape, the eight supported engine paths and the separate WeAreDevs path (`.wrd` and Prometheus routed via `.deobf`) attempt to attach a `.strings-candidate.txt` while retaining the normal output. It is a heuristic reading aid, not verified executable source; unsupported shapes and failures retain the output and report that recovery is unavailable. Partial reports are excluded. The recovery worker treats raw non-UTF-8 Lua string bytes as bytes and escapes them in the UTF-8 candidate; comments may be transcoded. This post-pass does not alter the WeAreDevs engine, which uses an interpreter on parts of the input and is not a security sandbox. See [the recovery limitations](../UniversalDecryptionEngine/README.md).

For Hercules partial VM entry candidates, `.hec` and `.deobf` may attach an additional `.readable-candidate.txt` from the bundled decompiler while preserving the raw `.candidate.txt`. Both remain unverified and may be incomplete or wrong. Constants-only results are not converted into source; if readability processing fails, the raw result is retained.

For Luast, `.lus` and Luast-routed `.deobf` attempt the source-level decompiler and may additionally attach a partially restructured `.partial-candidate.luau`. The original result is retained, loops not proven safe remain, and the candidate is not behaviorally verified. For Hercules VM results that otherwise only yield constants, the bot may additionally attach `.isolated-candidates.txt`: independent, unconnected function candidates with omitted prototypes listed. This is not a recovered program and does not recover missing constants.

### Goofy (`.gof`)

`.gof` supports selected Goofy v11 formats and attaches one Lua file. When the static Goofy decompiler recognizes a transformation, it returns a clearly marked, unverified reading candidate; it may remove live guards or change behavior and is not the original source. If no transformation applies or the plugin fails, it returns the reconstruction. Use `.gof --raw` with the same attachment or URL to skip the decompiler and receive the unmodified reconstruction instead. It does not support Goofy v13.3. Inside the sandbox, a bounded static preflight checks the legacy entry shape before invoking the v11 analyzer. This shape check is not a safety proof or a guarantee of format support. Inputs above 1 MiB and unsupported shapes are rejected. For the observed zero-argument IIFE VM constructor, the legacy analyzer is never invoked: a separate bounded static reader may return a marked partial Lua candidate for the exact supported wrapper and decoder profile; otherwise it fails closed. A rejected IIFE shape reports that the wrapper or instruction sequence is unsupported; this message is diagnostic, not support for the input. This narrow check is not a general IIFE safety check. The newer VM is not fully decompiled; control flow, guards, environment, decoder binding and other effects are unresolved. `.gof --raw` still returns that same partial candidate, not a complete reconstruction.

The v11 analyzer executes portions of its input in Lupa and requires Linux Landlock ABI 2+, seccomp, a non-root no-capabilities process, Python 3.11 and the pinned dependencies in `GOOFY_DEPS`; it fails closed if the sandbox is unavailable. The private job has resource limits, no access to bot credentials and blocked sockets. This is defense in depth, not protection against kernel/runtime vulnerabilities. Syntax validation does not prove behavioral equivalence.

### How a reply is laid out

Components V2 only, no embeds and no accent colours: the hierarchy carries the
message.

```
## ✅ Deobfuscation complete.
-# ⚙️ Engine: wYnFuscate  ·  📄 File: a.lua  ·  ⏱️ 1234ms
-# 📦 Output file: a.cleaned.lua

The report paragraph.

The engine's note.
```

- `##` is the single heading, `###` a section inside it, `> ` an emphasised
  statement (a refusal, a note, the help limits).
- `-#` is meta: engine, file, duration, counts, disclaimers.
- `.help` is paginated (three pages, `‹ Prev` / `Next ›`); the command list is
  ~6,000 characters, which one message may not carry, so it is split rather than
  cut. `.help 2` jumps straight to a page.

### Icons and the emoji pack

Every result, error and detection container is Components V2, and its icon comes
from `src/icons.js` and nothing else: a custom emoji that the bot can actually use,
resolved from the map of the last `.emojis add` / `.emojis server add`. There is
no Unicode fallback anywhere in `src/`, so a slot the pack does not cover is
dropped from the line instead of being replaced by a character — the sentence
still reads, the icon simply is not printed. A test fails the build if a
pictograph reappears in `src/`.

The map is written by whichever scope was synced last, so `.emojis server add`
makes the guild's own emojis the source (they are re-fetched first, so a delete
elsewhere cannot leave a dead id behind).

**The bot also adopts what is already uploaded.** `src/emoji-autosync.js` runs
once at start-up — and again on `emojiCreate` / `emojiDelete` / `emojiUpdate`
and on joining or leaving a guild — reading the application's emojis and the
emojis of every guild it is in, then filling the map with what it finds.
Application emojis are read first because they render in every guild and in
DMs; guild emojis fill the names they do not cover, the configured guild first.
So `data/emoji-map.json` (gitignored, and gone in a fresh container) is rebuilt
from the server on every boot: no command is needed, and a pack that is present
is a pack the bot renders. `.emojis` is how a pack is *uploaded*, not how it is
*activated*.

Names are matched exactly first, then through `ALIASES`, then through a
separator-decorated form (`icon_verified`, `no_128`).

Upload a pack straight from a zip (no unzip step, no dependency):

```bash
node scripts/sync-emojis.js emoji-pack.zip --plan --folder 512  # local only: names, sizes, skips
node scripts/sync-emojis.js emoji-pack.zip --dry-run   # what would change
node scripts/sync-emojis.js emoji-pack.zip             # add what is missing
node scripts/sync-emojis.js emoji-pack.zip --prune     # also remove the ones the pack drops
node scripts/sync-emojis.js emoji-pack.zip --replace   # re-upload every packed emoji (image edited)
```

A pack can be pulled from GitHub instead of attached:

```bash
node scripts/sync-emojis.js https://github.com/owner/repo/archive/refs/heads/main.zip --plan
node scripts/sync-emojis.js https://github.com/owner/repo/tree/main/icons --replace
```

Only `github.com`, `api.github.com`, `raw.githubusercontent.com`, `codeload.github.com` and
`objects.githubusercontent.com` are contacted, over https, inside the deployment's size cap. A
folder link lists its files through the contents API and reads each image through it too, so a
private repository works with `GITHUB_TOKEN`. An archive that ships several foldered sizes is
reduced to the one that fits (preferring `128/`) instead of uploading both under the same names.
node scripts/sync-emojis.js --purge                    # clear all; add the pack by hand
```

`--replace` is the only way to change an emoji's image: Discord cannot edit one,
so the old emoji is deleted before the new one is posted. The command needs
`DISCORD_TOKEN` and `DISCORD_APPLICATION_ID` unless it is a dry run, and writes
`data/emoji-map.json` (names → ids only, never images).

A file name becomes the emoji name: `Done Tick.png` → `done_tick`, 2–32
characters of `[a-z0-9_]`, at most 256 KB. An application holds 50 emojis: a pack bigger than that uploads up to the cap and names the rest instead of failing halfway. The names the builders already ask for
are `done`, `warn`, `fail`, `busy`, `scan`, `file`, `engine`, `time`, `out`,
`note`, `info`, `help`, `pick`, `lang`, `empty` — name the PNGs after those and no
code changes are needed. Anything else in the pack is still uploaded and simply
unused.

### Compact Discord results

Discord Lua/Luau **source attachments** from the deobfuscators use `-- This File Deobfuscation By Arena Devs,` as the common leading credit. Only known generated leading boilerplate is removed; user comments, Luau mode directives, third-party credits and contextual comments inside code are retained. Adding a comment changes source line numbers, so scripts using debug/line introspection can observe a difference. Internal engine outputs are not modified by the delivery step. `.dump` behavioral traces/JSON, `.get` raw responses, formatting/renaming commands, and partial/diagnostic `.txt` or constants reports retain their original content and labels. Short Discord notes still distinguish unverified candidates, constants-only results, trace limits, and errors.

Every Lua/Luau file a source-producing engine returns opens with one plain line, `-- This File Deobfuscation With Arena Devs.`, followed by a blank line. It is added once at delivery, never stacked on a file the bot already branded, and it replaces the older header lines instead of joining them. A delivered file also carries its own strings when the chunk kept them in a table rather than encoding them: a build that writes `local function get(value) return map[value + -28545] end` and then `get(58383)` in the body is reading a literal it already has, so every such call is replaced by the value the table holds — 235 of 235 on one `3ba7c904` delivery — and the payload strings a chunk XORs together from two base64 halves are computed the same way, because both halves are in the file. The substitution is refused as a whole when a key is missing, when the body still reads the table directly (so the table stays), or when the result stops parsing, and it runs where every source engine's file passes before delivery (`DiscordBot/src/strings-table-fold.js`), so a file it does not change is delivered exactly as it came. Formatting (`--format`, `.rename`, `.reconstruct`) and behavioural traces (`.dump`, `.snv`) are not reconstructions and stay unbranded. For reusing a uniformly branded Luast, Hercules or Goofy source with `.decomplier`, retain the family-bearing filename produced by the bot (e.g. `input.luast.deobfuscated.lua`). The filename and banner are forgeable hints, not proof; renaming or stripping them prevents this route. Existing old family markers remain supported. Luast reading candidates remain separate from the primary result; Goofy `.gof` instead returns the candidate when available, or the reconstruction with `--raw`. Candidates can change behavior.

### ExFuscator experimental partial Lua

`.exf` accepts one attachment or HTTPS URL; `.deobf` also offers ExFuscator manually. EXF1 detection is forgeable and does not establish compatibility. The bot sends exactly one reconstructed source file only when the limited decoded model succeeds. The source has no execution barrier, uses an explicit synthetic environment parameter, and is not proven original or equivalent. Do not execute unknown input or output. When source reconstruction fails at a validated numeric location, the bot sends a barrier-protected partial lift for inspection, optionally with a separately guarded incomplete conditional prefix at its beginning; it does not claim that the prefix is recovered complete source. Partial-lift inputs also remain inspection-only. Other unavailable cases send no substitute file or report. Use the local CLI for diagnostics and reports. The worker does not execute input; it requires Linux Landlock/seccomp, Python 3.11 and parser dependencies in `GOOFY_DEPS` (or `EXFUSCATOR_DEPS`). Docker includes the analyzer and dependencies. See `ExFuscator/README.md` for scope and tests.

`.luac` accepts compatible Lua bytecode attachments or HTTPS URLs (Lua 5.0–5.4, subject to unluac and syntax-validator support). It does not run the chunk. Output is unverified. When an engine returns Lua bytecode, the bot attempts unluac automatically and retains the original binary on failure; Lua/Luau source is not compiled for cleaning.

Successful tool results include a compact report with the static, heuristic detection (or unknown/unavailable), the selected tool, and whether the returned output is partial, retained or of unknown completeness. Detection never changes the selected engine. Syntax checks and these labels do not prove behavior or completeness; the detailed engine warnings still apply. `.deobf` reuses its earlier detection rather than fetching or analyzing the input again. The `.get` raw download and errors are not deobfuscation results.

### Luau bytecode (`.lbc`)

`.lbc <attachment|HTTPS URL>` explicitly accepts Luau bytecode, including `.luauc` and `.bin` filenames. It uses the pinned MIT-licensed Luau bytecode decompiler in a disposable, resource-limited Lua/WASM child and statically validates the output as Luau; submitted bytecode is never executed. This is experimental: bytecode format versions 3–14 are attempted, with only version 14 covered by the checked-in synthetic fixtures. Unsupported, modified, malformed or complex chunks may fail or decompile incorrectly; names, comments, completeness and behavior are not guaranteed. WASM and process limits are not an OS security sandbox. There is no reliable Luau magic header, so the bot does not guess that arbitrary engine output is Luau bytecode: use `.lbc` explicitly. Standard Lua bytecode remains a separate `.luac` command.

`.rename` and `.format` also accept syntactically valid Lua 5.2 with actual goto/labels, preserving Lua syntax and outputting `.lua`. This is not a conversion to Luau: Luau does not support goto. Typed Luau remains on its separate Luau parsing path. All output requires review.

Result reports compare input bytes with the final primary attachment bytes (including branding when applicable), excluding additional attachments. Percentage changes reflect size only and are not evidence of successful recovery.

`.luac` and `.psu` optionally apply a bounded static readability pass to Lua 5.1/5.2 output: selected local self-copies, unreferenced uninitialized generated locals, a literal immediately returned from an uncaptured generated local, and redundant immediate jumps or unused unique labels. The candidate is reparsed and structurally checked; on failure the previous validated output is retained. The pass does not guarantee removal of all goto/VM remnants, original names, or behavioral equivalence, and debug hooks may observe changes. Lua 5.3/5.4 output bypasses this pass. `.psu` still optionally runs its separate simulated runtime observation; it is not an OS sandbox.

### PHS1XO literal-loader extraction (`.phs`)

The `.phs` command, `.deobf` selection and `.detect` auto button statically extract the literal byte table generated by the tested [PHS1XO discord-bot-lua-obfuscator](https://github.com/PHS1XO/discord-bot-lua-obfuscator) wrapper. No submitted Lua or recovered payload is executed. The decoder validates a complete normalized wrapper AST, permitting its known randomized decoy names and comment/formatting changes. Unknown layouts, altered executable statements and malformed payloads fail without output. This is a source-byte extraction for that wrapper, not a general Lua deobfuscator or a behavioral equivalence proof: wrapper side effects and global `loadstring`, `table.concat` and separator behavior are not reproduced. The generator references a global separator but does not emit its separator declaration, so a non-nil global can change the runtime result. The embedded generator-added comments remain in the output. Output is marked inspection-only and bytes are preserved without reformatting or automatic bytecode decompilation. Non-UTF-8 or NUL-containing output is attached as `.bin`.

Inputs are capped at 512 KiB and extracted payloads at 80 KiB; a separate Node worker has time, CPU, file-size, output and V8 heap limits. These are **not an OS sandbox or a full process memory cap**. The original upstream generator (commit `dd2287dcb64523982c25ef9ace8d89e6bbd2c87b`, GPL-3.0) and its binaries are not bundled. Live Discord and Docker deployments have not been tested.

For reproducible tests using the pinned upstream generator, fetch its `obfuscate.lua` separately, then run the optional helper with a new empty temporary directory:

```sh
node DiscordBot/scripts/generate-phs1xo-matrix.cjs /path/to/obfuscate.lua /tmp/phs1xo-fixtures
PHS1XO_SAMPLES=/tmp/phs1xo-fixtures node --test DiscordBot/test/phs1xo.test.js DiscordBot/test/phs1xo-message.test.js
```

The helper verifies the upstream Git blob, executes only that inspected generator in WASM on fixed synthetic inputs, and does **not** execute the generated wrappers or protected scripts. Its output fixtures are not included in this repository.


### AZT static candidate (`.azt`)

Attach a file or provide an HTTPS URL to `.azt`. `.detect` can suggest AZT
for the exact pinned wrapper profile and `.deobf` includes both an AZT button
and the suggestion when detection is unambiguous. Detection masks the payload
and checksum fields: it is forgeable and does not validate the payload; the
worker independently validates and rejects malformed/unsupported inputs.

The bot attaches an **unverified `.azt.candidate.txt`**, not original source.
The AST candidate omits runtime guards, injected wrapper effects and environment
behavior. It must not be executed as unknown code. IR opcodes are not inferred
from their numbers; arbitrary random VMs and other wrappers are not supported.
The Python worker uses input/output, memory, CPU and timeout limits but is not
an OS sandbox. The runtime Docker image includes the AZT scripts. See
[`AZT/README.md`](../AZT/README.md) for the exact profile and limitations.

### Goofyscator environment logger

`.gofenv <attachment|URL>` (also `.gof14`) runs in the existing bot and observes
input inside the isolated Arena Env runtime. It returns a syntax-checked Luau
trace with an execution barrier: a reading aid, not recovered source or a runnable
replacement. The `Clean Result` step removes only standalone simulated proxy-read
comments from the readable trace (and reports how many); calls, warnings and
synthetic scenario labels are retained. Use `.gofenv --raw <attachment|URL>`
(or `.gof14 --raw`) to retain proxy-read comments in the rendered trace instead.
Raw mode is still a bounded simulated observation, not the original input or an
exhaustive trace. Paths that did not run are not captured. Callback exploration is
synthetic and explicitly labelled, not an observed event. The logger simulates
only selected Roblox behavior; for example, SmoothDamp is a numerical approximation.
FloatCurve supports constant and linear segments, plus approximate Hermite
interpolation for cubic segments. In accordance with Roblox documentation, unset
tangents evaluate as zero and the default interpolation is cubic. EulerRotationCurve
CFrame math is simulated. Curve axis methods find existing named `FloatCurve`
children and follow their rename, removal and replacement; this is still a partial
hierarchy simulation. Numeric curve samples and rotation matrices are recorded as
labelled simulated observations for comparison, not as verified Roblox values.
Approximate curve results mark the observation incomplete and may affect protected
decoders. Results can differ from Roblox. The optional
[`curve-fidelity-probe.luau`](../Env/examples/curve-fidelity-probe.luau) prints a
fixed, non-networked set of values for comparing a Roblox Studio LocalScript with
the isolated logger; it is a diagnostic fixture, not a decompiler.
The trace header also indexes a bounded selection of observed environment reads
and checks (including `getfenv`, raw environment reads, missing globals, `IsA`,
`IsClient` and `IsServer`). These are evidence to investigate, not proof of
anti-tamper, extracted protection code, or a bypass. Only recorded paths appear;
the simulation and optional synthetic exploration can change what is observed.
`InstanceHandle:Wait` cannot simulate streaming and returns immediately. The
isolated Luau logger does not have Roblox font metrics: a valid
`TextService:GetTextSize` request raises an explicit error instead of guessing a
size. Even if the script catches it, the report marks the observation incomplete.
Nineteen tested v14 samples reached this limit, not their payloads.

Loop instrumentation and a bounded 10-million-step budget help preserve a trace
when a loop is stopped; if instrumentation is unavailable, a wall-clock timeout may
return only a status. The trace reports its status, limits and scheduler gaps. One
provided Goofyscator hello-world sample reached its print in the simulated sandbox;
that is not a general guarantee. Source is not restricted to identified Goofyscator
samples, but must be nonempty UTF-8 Luau within the input limits. Invalid syntax,
worker-output overflow and timeouts produce status-only reports when possible;
no observations are fabricated. Some scripts can still stop on unsupported APIs
or sandbox limits. Bubblewrap is mandatory; without it the logger
fails closed. `SAFE_MODE=1` and `DISABLE_ENV_LOGGER=1` disable the command.
If Railway reports a `503` from its registry while pushing a build image, the
registry request failed before deployment; the `exporting cache to Amazon S3`
line alone does not identify the cause. Check Railway's service status and retry
the intended commit. If it persists, contact Railway support with the deployment
ID and build log. For troubleshooting only, Railway documents the service
variable `NO_CACHE=1` to disable build-layer caching; this can increase build time
and does not guarantee a fix for a registry outage. Remove it after testing.
To repeat the optional sample regression, set `PSU_LOGGER_TEST_BWRAP` to the
Bubblewrap executable and `GOOFY_SAMPLE_PATH` to the local sample file, then run
`node --test DiscordBot/test/goofy-env*.test.js` from the repository root.

### Member welcome and automatic role

For the configured server, joins and departures are announced in channel
`1579183331717816501`. The bot grants role `1574207549115465819` on join and
reconciles all members (including bots) on startup and hourly, using paginated
member listing. It only adds the role, never removes other roles. Failures are
logged and retried by the next scan.

Enable **Server Members Intent** under Discord Developer Portal → application →
Bot → Privileged Gateway Intents before deploying; otherwise Discord may refuse
bot login. The bot needs View Channel and Send Messages in the welcome channel,
plus Manage Roles and a bot role above the member role in the server role list.
The gateway intent may require Discord approval for verified applications.
