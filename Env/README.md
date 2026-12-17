# Arena Env — environment logger

Arena Env runs input in a simulated environment and emits a partial behavioral trace as Luau. **It is not a decompiler and does not recover the original source.** Mock Roblox objects and scheduler behavior are not Roblox, and no Roblox Studio test is claimed.

The Luau recorder distinguishes source passed directly to `loadstring` from
simulated remote `HttpGet`/`HttpGetAsync` responses passed to it. The latter
are recorded as remote-load attempts, **not fetched payloads**. The file and
diagnostics report `dynamicSourceCaptures`, `remoteLoadAttempts`, and
`truncatedDynamicSources`; a dynamic-source excerpt is limited to 32 KiB.
An observed source excerpt is not necessarily the complete program or original
source. `captures` remains the combined historical count for compatibility.
Structured traces label these events `dynamic_capture` and `remote_load`; the
latter is a synthetic placeholder, not downloaded content. Automatic executor
retries prefer an observed dynamic source over a remote-only trace, preserve the
first equally useful run, and retain an earlier trace if a later retry fails.
Executor attempts and identity remain simulated. No URL in an observation is
fetched by the logger.

## Usage

Install the dependencies in `DiscordBot/` with `npm ci`, then run from the repository root:

```sh
node Env/run.js input.lua
node Env/run.js input.lua output.luau
node Env/run.js input.luau --luau
node Env/run.js input.luau --explore
node Env/run.js input.luau --compat
node Env/run.js input.lua --explore-callbacks
node Env/run.js input.luau --trace --profile multiplayer
node Env/run.js input.luau --scheduler deterministic --profile scheduled
```

`.snv` automatically removes **all Luau comments** from its Luau output and
runs a verified StyLua formatting pass. This also removes diagnostic,
observation and callback-source comments: warnings remain in the Discord
message, but that removed evidence is unavailable in the file. String literals
are not comments and are retained. Whole comment-only lines are removed without
leaving empty gaps. A previously emitted Arena Env Luau trace
is formatted directly without executing it; otherwise the input is run in the
simulator. If cleaning fails or no code remains, no file is attached.
For traces up to 512 KiB, the cleaner also uses scope-aware descriptive names
inferred from calls such as `Instance.new("Frame")` and selected used method
results (such as `curveLength` or `curvePosition`), and turns certain unused
method-result locals into calls while retaining the calls themselves. It
simplifies only the recognized two-point acyclic Path2D graph shape; unknown
graphs remain unchanged. Descriptive names are guesses, not original variable
names, and removing a wrapper or renaming may change introspection or stack
observations. Larger traces skip optional naming and unused-local cleanup.
`--clean` is an optional backwards-compatible alias; `--trace` returns JSON
with the original event data and is not comment-free Luau, and `--explore` is
available via `.dump` instead. Output is syntax-checked presentation of partial
simulated observations, not recovered original source or guaranteed replayable
Roblox code. Discord's default input cap is 4 MiB (configurable to 8 MiB);
the output limit and processing deadline also apply. For actual standard Lua
bytecode use `.luac`, which uses unluac; unluac does not decompile this Luau
source trace or the SnowVeil virtual machine.

In Discord, `.snv <attachment|HTTPS URL>` runs the SnowVeil dumper first: wrapper anatomy, the payload slices the file's own alphabet decodes (either a seed recovered by re-checking the decoder's invariants, or the 85-character literal v4.x vendors), and one bounded sandbox observation of the buffers its decoder builds, including the text its decoder rebuilds: the buffers are joined into one stream (hex layers peeled, repeats folded) and, when large enough, that stream is attached as a separate `.snowveil.decoded.txt` file. `--behavior` falls back to the Luau simulation described here and accepts `--compat`, `--profile`, and `--scheduler`; `--trace` returns JSON. Neither mode recovers original source or proves a bypass.

In Discord, use `.dump`, `.dump --luau`, `.dump --legacy`, or `.dump --explore` with a file. Add `--trace` for a `.json` file containing a versioned event list, timestamps, per-event `shape` summaries, `trace.counts` (events, callbacks, instances, loop-guard calls), loop diagnostics (`loopCut`, `loopUsed`, `cutoffReason`), stats, per-event-type coverage counts, and the rendered trace. `partial: true` always describes the artifact (it is observation, never the original program); the separate `observationComplete` flag plus `cutoffReason` say whether the run itself finished or was bounded. Coverage counts report only observed event categories; they are not a claim that all script behavior was covered. Event arguments/values are rendered Luau expressions, not lossless typed snapshots. Trace output is explicitly partial and not replay-safe. `--trace`, `--profile`, and `--scheduler` select the Luau backend and cannot be combined with `--legacy`.

For [one narrowly recognized tamper VM](examples/larp-tamper/README.md), Discord `.dump` can offer a labelled conditional static candidate after a runtime timeout. This is not an observed trace or bypass. The static parser checks the specific VM token signature and only supports one four-instruction, two-string-constant image shape. A structurally similar sample that does not match the reviewed signature now produces a bounded, clearly labelled **shape report** instead of nothing (numeric/string table sizes, `string.char` calls, decoder arithmetic); that report contains no decoded output and is never executed. It may add up to 1.5 seconds after the runtime deadline. `--trace`, `--explore`, `.snv`, and the standalone CLI do not substitute a static candidate.

`--profile default|empty|multiplayer|scheduled` selects a checked-in preset from `profiles.json`. Presets only alter synthetic player-list data and scheduler defaults; they never connect to Roblox. `--scheduler deterministic` is an opt-in virtual clock: `tick()`, `time()`, and `os.clock()` advance only through simulated `task.wait`; `task.spawn` runs at enqueue time, `task.defer` runs at the next scheduler drain, and `task.delay` runs when virtual time reaches its due time. Due time and enqueue sequence determine ordering. A 64-task drain cap bounds callback churn. This is a deterministic scenario aid, not a Roblox scheduler.

The default checks Lua 5.4 syntax and uses the legacy logger if accepted; otherwise it falls back to Luau. If the legacy run hits the specific table-iteration runtime incompatibility, it retries in Luau with compatibility metadata, within the same deadline; the previous trace is retained as inert comments. If the retry fails, the legacy result is retained. Use `--luau` to force Luau for shared syntax. `--legacy` prevents fallback. The production Luau backend is `luau-web`, a WASM fork of Luau, not the official binary.

### Delta identity: additional simulated calls

`--executor Delta` adds bounded, in-memory `readinternal`/`writeinternal` and a
fixed **synthetic** `gethwid`; nothing is persisted or read from the host. It
records `setfpscap`, `keypress`, `keyrelease`, `keyclick`, `mouse1press`,
`mouse1release`, `mouse1click`, `mouse2press`, `mouse2release`, `mouse2click`,
`mousemoverel`, `mousemoveabs`, and `mousescroll` without sending real input or
changing FPS. `decompile` always returns an explicit unavailable comment; it does
not use a network service or recover bytecode. `gethui` returns a synthetic,
run-local folder-like instance, not a real Roblox UI. Arguments, errors, persistence and behavior are
simulations and are not asserted to match Delta. Calls are recorded as bounded
`executor_call` events; internal storage is reset for each run.

The names were observed in the user-supplied archive's Gloop public-source lead
(`env-additions.lua` SHA-256 `d2513f48e0c59c6ed75ad07dc404e23c997b98c2a15279976b956ad87e0ffc3d`,
`Delta.lua` SHA-256 `5afd72bce87daea28beb0821a0584263f72492469649f04d5196ea752d8a5dc2`).
The archive report links the source to a mutable external runtime; it is not proof
that all names or signatures match the APK or current Delta releases. No key
validation, device identity, real input, online service, or bypass is implemented.

### Runtime Luau Names Logger (`.names`)

The Discord `.names` command executes Luau only through the PSU Logger's mandatory
bubblewrap boundary. The interpreter remains the existing `luau-web` runtime with
a simulated Roblox surface, no network, a fresh temporary filesystem, bounded
input/output and a hard timeout. If bubblewrap is absent or cannot start, the
command fails closed; it does not retry on the bot host. `SAFE_MODE=1` disables
`.names` before the input is read.

The logger uses the Luau AST to insert a small entry callback at function bodies
in the input and in source passed to the logger's `loadstring`. It records the
inferred identifier (or a line-based temporary label), whether the code came
from the input or a dynamic load, observed calls to the modeled environment,
and source captured by `loadstring`. These are runtime observations on paths that
actually ran, not recovered original names or complete source. Unsupported ASTs,
hook-name collisions, unexecuted branches, VM-internal dispatch, or dynamic code
that bypasses `loadstring` can be missed. Dynamic source is only available when
the submitted code decodes and loads it during the simulated run; URLs are never
fetched. Credentials are scrubbed from the report, and an exact configured host
secret blocks delivery.

The instrumenter is bounded and conservative: a parse failure leaves source
unchanged, up to 5,000 function bodies per source chunk are instrumented, and the
runtime event/output caps still apply. It runs the submitted code in the same
sandbox; it does not alter `.rename`, or turn a behavior trace into source.

### Luau process isolation

The Luau worker and WASM limits alone are **not** an OS sandbox. Linux operators
can opt in to fail-closed isolation with `ARENA_ENV_OS_SANDBOX=required` and a
working bubblewrap installation. Set `SANDBOX_BWRAP` to its absolute path if it
is not at `/usr/bin/bwrap` or `/usr/local/bin/bwrap`. The Luau child gets a fresh
network namespace, temporary filesystem, process namespace, cleared environment,
and read-only runtime/module mounts. If it cannot start, execution fails rather
than falling back; this setting also rejects explicit `.dump --legacy` and routes
ordinary dumps to Luau. Bubblewrap requires user namespaces permitted by the host;
verify on the actual deployment. This setting does not sandbox other engines or
scripts the user runs outside the bot. `SAFE_MODE=on` disables executing tools.

The common simulated surface has bounded virtual clipboard state per run, UNC
base64 aliases under `base64` and `crypt`, and a synthetic `gethui` container
that can parent tracked mock instances. `listfiles` returns immediate simulated
file/folder names only, sorted; it does not access host paths. Clipboard metadata
records byte counts rather than its content, though scripts can explicitly print
values into the trace. Requests still fail locally without network access. These
features have been exercised under the Delta, Solara, Xeno, Hydrogen, and
Opiumware identities; the tests verify this simulator only, not real clients.

The executor surface records simulated calls as structured `executor_call` events
(with a readable comment), caps the in-memory filesystem at 256 files, 2 MiB per
file and 4 MiB total, and limits folders. Hooks are recorded but do not install real
hooks; requests return failure and the virtual files never touch the host filesystem.
The generic names and aliases are informed by the archived
[UNC naming standard](https://github.com/unified-naming-convention/NamingStandard),
not proof of compatibility with Delta or any specific executor version.

### Discord identity picker

An ordinary `.dump` prompts for an Arena Env simulated identity before running. The
picker keeps the original input and options for up to ten minutes and is restricted
to the requesting user and selection message. Arena Env selects identity `off`;
Delta, Solara, Xeno, and Hydrogen select simulated identities; Delta also has
additional documented stubs, while Automatic tries existing identity candidates. This picker uses Luau. For non-interactive use,
provide `--executor Name` (or `--executor off`); `--legacy` keeps its existing
non-interactive legacy behavior. These names do not establish executor-specific API
coverage, prove compatibility with any executor version, or connect to an executor.

## Executor surface (automatic, `--executor Name` to pin)

A protected wrapper often asks which client it is running in — `identifyexecutor()`,
`getexecutorname()`, `getrawmetatable`, `request`, `base64_decode` — and stops, or errors,
before it decodes anything. With no answer, the run ends early and the file looks like it
is still encoded.

**This is automatic; no flag is needed.** When the input mentions a client check, the
simulated environment answers as the client the file itself asks for: the literal it
compares against (`identifyexecutor() == "…"`, `:find("…")`, `:lower() == "…"`, also when
the answer is stored first) is tried first, then `Delta`, `Solara`, `Hydrogen`, `Opiumware`, `Xeno`
in that order, subject to the attempt and time limits. Each attempt is a separate run, and attempts stop at the first one that
captured source; if none does, the first observation is kept and every attempt is listed.
A file that never *compares* the identity is run once and is not impersonated — printing
`identifyexecutor()` or listing the environment's keys is not a gate, and answering those
as a client would only make the environment advertise itself. The
candidates, the attempt count and `trace.executor` are in the diagnostics
(`executorAttempts`), so an answer that changed along the way is always visible.

`--executor Name` pins one identity (one run), `--executor auto` asks for the automatic
search explicitly, and `--executor off` disables the surface completely. A direct call to
`Env/luau-dumper.js` with no option gets no surface at all: the decision belongs to the
layer that read the file. `.dump --executor Name` / `.snv --executor Name` do the same from Discord.

- The names and signatures follow the published UNC/sUNC list that executors are measured
  against: identity, closures and hooks, metatables, a virtual filesystem, clipboard,
  `request`, base64, reflection (`getgc`, `getrenv`, `getinstances`, `getconnections`, …),
  `Drawing`, `cache`, `WebSocket`.
- Answers are simulated: a `hookfunction` call returns the original and records the ask,
  `getscriptbytecode` returns `nil` with a reason, `request` returns
  `{Success = false, StatusMessage = "Arena Env: no network"}` after recording the URL.
  Base64 is real arithmetic, so an encoded layer that decodes here reaches `loadstring`
  and is captured.
- The version is `1.0.0` unless one is supplied; it is synthetic, not a claim about the
  named product.
- Nothing reaches Roblox, the named client, or a host, and no request leaves the process.
  The trace's first line and `trace.executor` say the profile is simulated, so the
  artifact can never be read as output from that client.
- The name is used exactly as typed, and it must be a plausible product name (letters,
  digits, spaces, dot, dash, underscore; 24 characters). `Arena Env` is refused, because
  that is the simulator itself.
- The legacy Lua 5.4 environment does not implement this surface, so `--executor` selects
  the Luau backend.

## Introspection compatibility (Luau)

`.dump --compat` (or `node Env/run.js input.lua --compat`) explicitly selects the Luau backend and changes `debug.info` metadata for the logger's simulated `getfenv`, `getgenv`, `loadstring`, and the `debug.info` facade itself. The exposed `setfenv` rejects environment changes to these native-like Lua facades, while adjusting positive stack levels for the wrapper. This remains an approximation. It also reports the mock `game`, `workspace`, and `Vector3` values as `userdata` through the exposed `type` function; they remain tables internally. It does not change the real debug library, and it does not bypass every closure, proxy, or tamper check. Missing executor APIs are not added by `--compat`; the opt-in executor surface below is the only thing that answers as a client. The result and bot message explicitly warn that introspection was altered; behavior may differ from a real execution. Normal explicit `--luau` is unchanged. `--compat` cannot be combined with `--legacy`; it also applies to isolated callback replays and structured trace diagnostics.

The default `.dump` automatically retries the exact legacy table-iteration runtime failure with this Luau compatibility mode as described above. This lets the supplied [anti-logger sample](examples/anti-logger/input.lua) reach `print("Clean execution!")` in our test; [the recorded result](examples/anti-logger/trace.luau) includes both the previous error and the changed-introspection warning. This is a simulated, partial trace, **not** recovered source or a general anti-tamper guarantee. Arbitrary infinite loops still time out, and other guards may still stop execution.

## Engine facts an anti-tamper guard tests

Four guard suites were reviewed (Goofy 13.3, Voltfuscator 8.1, Centurion 26.2,
SnowVeil v4). They do not check the script; they check the runtime it is running
in, and the simulator used to answer several of those questions wrongly. It now
reproduces the engine's answer instead:

* `debug.info(fn, "s")` reports `[C]` and `debug.info(fn, "n")` reports the name
  for functions the surface publishes as built-ins (`type`, `pcall`, `error`,
  `tostring`, `tonumber`, `rawequal`, `rawget`, `getmetatable`, `xpcall`,
  `select`, `math.floor`, library members). `setfenv` refuses exactly those,
  because a C function has no environment.
* `table.freeze` freezes: writing a frozen key raises, `table.isfrozen` agrees,
  and iteration, `#` and reads still work. `utf8.nfcnormalize`/`nfdnormalize`
  return the engine's normal forms for Latin-1 and Latin Extended-A text.
* `InstanceHandle.new` returns one equal handle per instance (`typeof` is
  `InstanceHandle`), `MaterialService:SetBaseMaterialOverride`/
  `GetBaseMaterialOverride` round-trip, `vector.create` returns a `Vector3`, and
  `debug.profilebegin`/`profileend`/`setmemorycategory`/`getmemorycategory`/
  `resetmemorycategory` exist.
* `TextService:GetTextSize` models metrics instead of returning a constant: an
  advance table, greedy wrapping inside the frame width, clamping to its height,
  and a baseline. It tracks relative measurements; it does not reproduce the
  engine's rasteriser, so an absolute pixel value pinned by a guard still fails,
  and it fails by name (`runtime error-1301`) rather than silently.

The guard files themselves are third-party code and are not stored here. See
`DiscordBot/test/fixtures/anti-tamper/README.md` for the fingerprints, the
expected behaviour of each suite and the hashes used to run them.

## Bounded loop guard

A non-yielding target (the usual anti-tamper guard is a `while true` that prints
or retries) used to be stopped only by the wall clock, which discarded the whole
trace. Before execution, `Env/loop-guard.js` inserts one `__arena_guard()` call at
the start of each loop body it can prove safe (tree-sitter, falling back to
`luaparse`), up to 256 loops. The simulated runtime then stops the target at a
loop budget (500,000 iterations), an output budget (about 35% of the 6 MB cap) or
80% of the time limit, and reports `status: "loop_budget"` plus
`diagnostics.loopGuard` (`instrumented`, `loops`, `skipped`, `reason`) with the
observations collected so far. Points that are not instrumented stay unbounded:
an empty body (`while true do end`), syntax neither parser accepts, or a target
where `--loop-guard`/`loopGuard: false` was requested. Those still rely on the
worker wall-clock timeout. The rewrite changes only statement positions and is
reported, not hidden. This is a bounded, best-effort aid, **not** a sandbox and
not proof that every loop terminates.

## Typed core properties, Enum values and EncodingService (Luau)

`game.PlaceId`, `GameId`, `JobId`, `PlaceVersion`, `CreatorId` and
`PrivateServerId` answer with the type Roblox gives them (numbers and strings),
and so do `Workspace.Gravity` (196.2), `FilteringEnabled`, `StreamingEnabled`,
`DistributedGameTime` and `Players.MaxPlayers`/`RespawnTime`. They are fixed
values, not engine state, and arithmetic and concatenation on them behaves like
the real types instead of failing on a proxy.

`Enum.<Type>.<Item>` answers `.Value` and `.Name` from the Roblox API metadata
this repository already ships
(`Luraph/archive147/engine/roblox_api.luau`): `KeyCode`, `Material`,
`SurfaceType`, `EasingStyle`, `EasingDirection`, `UserInputType`,
`RaycastFilterType`, `CompressionAlgorithm`, `CreatorType`, `Font`, `NormalId`.
An item whose value is not in that metadata answers `nil` and is counted as
invented; nothing is guessed.

`EncodingService` is modelled: `Base64Encode` and `Base64Decode` compute real
Base64. `CompressBuffer`, `DecompressBuffer`, `GetDecompressedBufferSize`,
`ComputeStringHash` and `ComputeBufferHash` raise
`Arena Env: EncodingService:<method> is not simulated; this environment has no
Zstd or Roblox hash` — this VM has neither, and a proxy return would be a made-up
answer.

`Vector3.zero/one/xAxis/yAxis/zAxis`, `Vector2.zero/one`, `TweenInfo.new`,
`collectgarbage` and `task.cancel`/`synchronize`/`desynchronize` exist. A
cancelled task that is still queued is skipped (the trace says so); code that is
already running is not preempted, and there is no parallel thread for
`synchronize` to switch to.

### Invented answers are counted

Because unknown services, classes and members stay permissive, the diagnostics
now carry `fabricated: {services, classes, members}`. `classes` counts
`Instance.new` with a name absent from the shipped API dump; `services` counts
`GetService` names outside the modelled set; `members` counts member reads
inside a target run that created a value the mock does not model. Counting
happens only while the submitted script runs, so the recorder's own reads are not
included.

## Member lookups on simulated instances (Luau)

Reading a member of a simulated instance is no longer a free auto-create in every
case: a name starting with `_` (or containing `__`) is rejected as an invalid
member, and a property modelled for one class family (BasePart, Humanoid, Player
or GUI) read on the wrong class is rejected too. Everything else stays
permissive, because the mock does not model the whole Roblox API, and simulated
services remain fully permissive. Common `Part` defaults (`Anchored`,
`CanCollide`, `Size`, ...) are reported until the target writes its own value.
This way a guard that probes for a leftover executor property fails where it
would fail in a real client, without pretending unknown names are real members.

## CFrame values

`CFrame` now carries a position and a 3x3 rotation in both backends. `CFrame.new`, `Angles`,
`fromEulerAnglesXYZ/YXZ`, `fromOrientation`, `fromAxisAngle`, `fromMatrix` and
`lookAt` are simulated; multiplication of CFrame with CFrame and Vector3,
`Inverse`, `ToObjectSpace`/`ToWorldSpace`, `PointTo*`/`VectorTo*`, `Lerp`,
`GetComponents`, `ToEulerAnglesXYZ`, `LookVector`/`RightVector`/`UpVector`/
`Position`/`X`/`Y`/`Z` are derived from that model. These methods answer from the
receiver frame (a regression where they fell back to an opaque placeholder is
covered by a test in both backends), and `RightVector`/`UpVector`/`LookVector`
accessed as methods raise instead of inventing a call result. Writing `Position` on a part
also sets its `CFrame` (and the reverse) so the two views agree. Arithmetic uses
Lua numbers: there is no orthonormalisation and no Roblox float32 rounding, so
results are simulation observations.

## Callbacks and simulated state

By default, subscribing through `Connect`, `Once`, `ConnectParallel`, or a generic proxy callback does not call that callback. The executable output uses a placeholder and marks its body as not captured, including for Heartbeat. When a structural Luau parse and runtime source/line uniquely identify the same function, its exact input text is included separately in an inert, labelled comment; captures and surrounding scope may be missing. Ambiguous lines, parser failures, changed legacy input, dynamic chunks and large bodies are omitted rather than guessed. Script-invoked functions and simulated tasks can still run.

`--explore` (or API `exploreEvents: true`) opts into synthetic exploration on the Luau backend (`.dump --explore`): first record the baseline, then re-run the input in a fresh worker for each of up to four matching callback registrations. Recognized events receive synthetic arguments (PlayerAdded/Removing: a mock Player; CharacterAdded/Removing: a mock Model; Heartbeat/RenderStepped: delta time; Stepped: time and delta; Touched/TouchEnded: mock Part; InputBegan/Ended/Changed: mock InputObject and a boolean). Unknown callback types receive zero arguments. Scenario effects and errors appear only in separately labelled comments and, for JSON, a separate `scenarios` array. A changed registration is skipped, and non-cooperative callbacks are terminated by the time limit. This is not evidence that an event fired, and replay may differ for nondeterministic input. Each Luau scenario runs in a disposable process with its own VM; these processes are not an OS filesystem or network security sandbox. `--explore` cannot be combined with `--legacy`. The legacy CLI flag `--explore-callbacks` or API option `exploreCallbacks: true` selects the same synthetic exploration; on the Luau backend it is accepted and mapped to isolated exploration, and the diagnostics record `exploreCallbacks: "aliased-to-exploreEvents"`. **Exploration is not isolated**: it can mutate tables and upvalues, call callbacks with missing arguments, produce synthetic errors and change later results. It is not evidence that an event fired.

The default legacy logger now reuses known simulated children when
`WaitForChild` is called, including the seeded `LocalPlayer.PlayerGui`. Direct
property access and `FindFirstChild` use that same simulated PlayerGui and
produce declared paths in the trace. The Luau backend likewise shares the mock
`game.Players` / `GetService("Players")` service and the known mock
LocalPlayer's PlayerGui across direct access and named lookup. The
[small black GUI example](examples/basic-gui/input.lua) and its
[recorded trace](examples/basic-gui/trace.luau) exercise the default `.dump`.
These are modeled identities, not live Roblox objects or evidence that real
`WaitForChild` waited; arbitrary legacy missing-child lookups still use
placeholders, and the Luau mock does not implement all Roblox properties.

`GetPlayers`, `LocalPlayer`, `Character`, and `FindFirstChildOfClass("Humanoid")` have declared paths in the tested legacy mock cases, but their values are simulated. The Luau multiplayer mock caches synthetic player identities and a synthetic character Humanoid for known lookups; arbitrary object hierarchies remain approximate. Do not infer full Roblox API coverage. `task.spawn`, `defer`, `delay`, and `wait` are simulated rather than a real scheduler. Legacy `spawn` and `wait` use the same bounded simulation; `wait` returns simulated elapsed time and simulated clock time, not real Roblox timing.

### Constructed instance tree (Luau backend)

With `--luau`, objects explicitly created with `Instance.new` maintain a small in-memory parent/child tree, including parent assignment, renaming, recursive or direct searches, snapshots from `GetChildren`/`GetDescendants`, `IsDescendantOf`, and a bounded `Destroy`. `cloneref` aliases share that state. `GetAttribute`, `SetAttribute`, and `GetAttributes` support nil, strings, numbers, and booleans; `GetAttributes` returns a copy. These are synthetic values, not Roblox instances. A missing tracked child lookup returns nil; `WaitForChild` returns immediately and never waits. Destroy and parent changes do not fire events. Direct unknown property lookups still produce generic proxies, and the tree does not enumerate arbitrary Roblox services or include every synthetic child. `IsA` and `FindFirstChildWhichIsA` implement only a short explicit class hierarchy; unsupported class hierarchies raise an error instead of claiming a false result.

Each run permits at most 1,024 constructed instances, 128 attributes per instance, attribute names up to 1,024 bytes and string attribute values up to 4,096 bytes. Reparenting cycles and invalid parents are rejected. `diagnostics.instanceLimit` and `trace.complete = false` record limit hits even if the target catches the error. These limits are separate from the logger's general event and time limits. The legacy backend is unchanged.

### Experimental Path2D geometry (Luau)

The Luau logger models one bounded case: two `Path2DControlPoint` values with
finite offset-only UDim2 coordinates (absolute offsets at most one million).
`SetControlPoints` snapshots the points; positions and tangents use cubic
Bezier interpolation, bounds include interior extrema, and length is a
128-segment approximation, labeled in the trace. Successful position, tangent,
bounds, length and mock point-limit calls record their computed mock result
as a comment linked to the call; JSON traces also include an `observation`
event with the same name and rendered value. Failed calls have no result event.
These values are observations of the model, not Roblox engine measurements.
This is not a Roblox layout
engine: scale values, paths with other point counts, and unsupported forms are
rejected instead of silently approximated. `GetMaxControlPoints` reports the
mock's limit of two, not the real engine's limit.

A separate synthetic harness around the user-provided Snowveil module exercised
its two-point geometry routine at width 120 and height 80 and observed midpoint
(60, 60). This checks that routine under the mock, not a complete protected
script or equivalence to Roblox.

Two additional user-supplied SnowVeil v3.9 files (`output2.snowveil.txt` and
`output3.snowveil.txt`) each reached `print("v3.9 passed lmao")` in the
simulated Luau logger, both normally and in compatibility mode. The default
bot path also produced that observation. The original inputs are not included
in the repository; optional hash-checked regressions use `TAMPER_SAMPLE_DIR`.
This observation does not recover the original source or establish equivalence
to Roblox or a general bypass.

## Simulated UI and HTTP calls

Both backends record `cloneref` aliases as declared references and maintain
shared simulated properties for common proxy cases. `HttpGet` does **not** fetch
anything: it returns a synthetic string tied to that call. A subsequent
`loadstring` of that exact string is recorded separately from each invocation,
which returns a simulated proxy so calls such as `library:Window(...)` can be
traced. This is a placeholder, not the remote library or its real behavior;
string operations on the placeholder are not evidence about the response.
Do not execute a generated trace expecting it to be safe: replaying recorded
`HttpGet` or `loadstring` calls in a real environment can perform network access
and run code. Use inert mocks for tests.

The Luau backend simulates bounded `Vector3` magnitude, unit, dot and cross calculations with Lua numbers; they are not Roblox float32 values. The default `type` still identifies these mocks as tables. A narrow rotation-only `CFrame.fromEulerAnglesXYZ` / `CFrame.Angles` mock supplies `UpVector` and multiplication by a simulated Vector3. It uses Lua-number precision and does not model translation, CFrame composition, other constructors, or all Roblox behavior. The Luau backend also simulates `getgenv`, `cloneref`, `compareinstances`, and
common UI value constructors `Color3.new/fromRGB`, `Vector2.new`, `UDim.new`,
`UDim2.new/fromScale/fromOffset`, with basic component fields and `typeof`.
These mocks do not implement all Roblox value operations or APIs. Luau also
simulates a local player list and connection state; those are not live Roblox
values. For local source, Luau `loadstring` compiles in the same simulated
environment (one MiB limit, binary source rejected to avoid lossy conversion); a
bounded source snippet is recorded as an inert comment. The code runs only if the input calls the returned function. The legacy
backend captures bounded snippets when there is already a trace and retains its
existing empty-trace layer-recovery fallback. No network source is fetched.

## Entry call for a loader that returns a function

A file that ends in `return function(...) ... end` does nothing until something
calls it, which is exactly what an executor does. When the top level returns a
function, the Luau backend runs one extra isolated process that calls it **with no
arguments** and reports what happened in a labelled synthetic comment:

```
--[=[ Arena Env: synthetic entry call of the function this file returned; fresh isolated process; no arguments; not an observed event
print("entry ran")
-- Arena Env: synthetic entry returned 7
]=]
```

It is not part of the observed baseline: `diagnostics.returnsFunction` and
`diagnostics.entryCall` (`completed`, `error`, `timeout`, `skipped` with a reason)
carry the outcome, an entry error is reported as `synthetic entry error: …`, and
the block is skipped when the time budget is spent. The call does not depend on
the static source being attributable — a file whose functions all sit on one
generated line still gets its entry body observed, while its stub stays
`function body not captured`. `entryCall: false` turns the extra run off.

## Runtime error diagnosis

`Env/error-diagnosis.js` classifies the error a run reported, next to the
untouched message: `diagnostics.diagnosis` on the Luau backend, `stats.diagnosis`
on the legacy one. The record is
`{backend, kind, subject, cause, inferred, explanation, original}`, where
`backend` is `luau` or `lua54` (Lua 5.4 names the value in the message, Luau does
not), `kind` is the shape (`nil-call`, `index-nil`, `arithmetic`, `concatenate`,
`syntax`, `budget`, `timeout`, `reported-error`), and `subject` is the named
local, global or field when the backend provides one. `cause` is what the shape
supports — `unassigned-local`, `missing-global`, `missing-member`,
`not-modelled`, `type-mismatch-with-table` — and `inferred` says whether the
reading is a conclusion or a located guess. Nothing is rewritten: `original`
keeps the exact message.

## Capture and limits

The Luau backend records typed call and property-set observations before rendering the Luau trace, alongside `print`/`warn`, proxy interactions, top-level errors and returns. Closures, upvalues and coroutines run in Luau, but only values reaching observation points are captured. Graph snapshots preserve cycles and shared references within one observation, subject to limits; metatables and unobserved function behavior are not restored. Identity across separate observations is not guaranteed.

Input is bounded to 4 MiB. Luau output is limited (20,000 events, output bytes, 150 table entries, depth 15 and 1,024 graph nodes). JSON `diagnostics` reports runtime errors and output/snapshot/callback/scheduler/exploration limits; `trace.complete` refers only to recording completeness, not source recovery or behavior coverage. A deadline terminates each disposable process; both Luau and legacy bot/CLI paths use a Node JS heap limit and V8 WASM linear memory cap of 4,096 pages (256 MiB per WASM memory), plus separate worker limits for Luau. These are defense in depth, not a total process memory limit, OS filesystem/network sandbox, or protection against runtime vulnerabilities. On forced termination there is no complete trace. The legacy backend has different recording limits. When the legacy logger emits nothing, the bot may attempt separate runtime-load recovery; a captured loader layer is not necessarily readable original source. `compat.lua` provides Lua 5.4 compatibility for the legacy backend; it is not a Luau VM.

`ArenaEnv.lua` is the legacy logger; `Kolenv.lua` is its compatibility link. `luau-runtime.luau`, `luau-dumper.js`, `luau-child.js` and `luau-worker.js` implement the Luau path; `run.js` is the CLI. The deterministic scheduler caps a drain to 64 callbacks, its queue to 256 tasks, and each run to 4,096 queued tasks; limits are reported. Immediate `task.delay` passes the callback arguments without the delay value. Task failures, yielded tasks that cannot be resumed, pending delayed tasks, and omitted callback registrations are reported in JSON diagnostics and mark the recording incomplete; these remain a simulated scheduler, not Roblox.

## Tests

```sh
node --test DiscordBot/test/arena-env-luau.test.js DiscordBot/test/env-precision.test.js DiscordBot/test/arena-env-player-regression.test.js DiscordBot/test/arena-env-ui-regression.test.js DiscordBot/test/arena-env-advanced.test.js DiscordBot/test/arena-env-instance-tree.test.js DiscordBot/test/dumper.test.js
```

The synthetic corpus cases are in `Env/corpus/` and run with `node --test DiscordBot/test/arena-env-corpus.test.js`.

Set `LUAU_EXECUTABLE` and `LUAU_COMPILE_EXECUTABLE` to include the optional official Luau checks. See [VERIFICATION_AR.md](VERIFICATION_AR.md) for recorded test scope and limitations.

## Supplied anti-tamper fragments (local evaluation)

Three user-provided fragments were tested without committing or silently altering them. The Wyn fragment stops because `noiseModulus` and other surrounding state are absent. The Mercury fragment does not compile: it uses `...` in a non-vararg `entry` function at line 307. The Snowveil fragment returns a table of functions and completes, but returning functions does not exercise its checks. With a separate synthetic caller, the Snowveil `compute_environment_checksum` function completes for one test vector only in `--compat` mode and returns 3904; a second harness exercises the fragment’s rotating-vector decryption helper on synthetic bytes over four rotation blocks. Neither test uses an original protected loader or proves tamper bypass.

Optional tests, using the original files and verifying their hashes:

```sh
TAMPER_SAMPLE_DIR=/path/to/uploads node --test DiscordBot/test/arena-env-tamper-samples.test.js
```
