# ZigZag v2

ZigZag v2 is the alternative Discord-bot interface for the existing Lua/Luau engines in this repository. For Railway, ZigZag and the current `DiscordBot` (Arena) are shipped in **one Docker image**. A small root launcher starts exactly one of them according to Railway Variables; it never logs both bots in from one service.

## Select the bot on Railway

Keep Railway's **Root Directory** at the repository root and use the root `railway.json`. It builds `DiscordBot/Dockerfile`, which installs both Node dependency sets and copies the existing engines into `/app/tools` for either bot. There is no separate ZigZag Railway service or config: choose the bot with Variables on this root service.

Set these variables in the Railway service:

| Variable | Value / behavior |
| --- | --- |
| `BOT-TYPE` | `arena` or `zigzag`. Defaults to `arena` for backward compatibility. The underscore alias `BOT_TYPE` is also accepted for platforms that restrict hyphens in variable names. |
| `ZIGZAG_DISCORD_TOKEN` | Recommended token when `BOT-TYPE=zigzag`. |
| `ARENA_DISCORD_TOKEN` | Recommended token when `BOT-TYPE=arena`. |
| `DISCORD_TOKEN` | Fallback token if the selected bot's token variable above is absent. Use the token for the selected bot only. |
| `ZIGZAG_SAFE_MODE` | Optional override for ZigZag's `SAFE_MODE`; defaults to the generic `SAFE_MODE`, or `1` when neither is set. |
| `MOONVEIL_EXTERNAL_ANALYSIS` | Enables the vendored, non-executing MoonVeil analyzer. ZigZag defaults it to `1` (the combined Docker image and `.env.example` set it too), so a checkout works with safe mode on without extra setup; set `0` to opt out of the static path. |
| `ZIGZAG_MOONVEIL_CS_ENABLED` | Defaults to `0` for ZigZag even though the shared Arena image enables MoonVeil's interpreter-backed runtime for Arena. Set to `1` only as an explicit opt-in. |
| `ZIGZAG_ALLOWED_GUILD_IDS` / `ZIGZAG_BOT_PREFIX` | Optional ZigZag-only overrides; otherwise the generic `ALLOWED_GUILD_IDS` / `BOT_PREFIX` values are used. |

Example for ZigZag:

```text
BOT-TYPE=zigzag
ZIGZAG_DISCORD_TOKEN=<token for the ZigZag Discord application>
ZIGZAG_SAFE_MODE=1
MOONVEIL_EXTERNAL_ANALYSIS=1
ZIGZAG_MOONVEIL_CS_ENABLED=0
```

Example for the existing Arena bot:

```text
BOT-TYPE=arena
ARENA_DISCORD_TOKEN=<token for the Arena Discord application>
```

The launcher runs `/app/ZigZagV2/src/index.js` for `zigzag` and `/app/src/index.js` for `arena`. Unknown values fail fast. Railway's existing `/healthz` check is shared: ZigZag starts the same readiness endpoint and returns healthy only after its Discord client is ready. Railway provides `PORT`; do not set a separate health-check path or manually run a second process.

Enable **Message Content Intent** for whichever Discord application you select. Never put bot tokens in Git or in this repository's ZIP.

## Commands

- `.help` — command overview.
- `.deobf` — attach one `.lua`, `.luau`, or `.txt` file, paste Lua/Luau, reply to a message containing a sample, or provide one HTTPS URL. The picker always shows all seven engines in the two-row layout, with Hercules V2 first as the primary engine; a single supported family match enables its engine regardless of whether its heuristic score is low or medium. Unknown, plain, conflicting, and unsupported inputs keep all buttons visible but disabled. An unversioned IronBrew-like match can try the static IronBrew 2 reader; explicit IronBrew v1/v3 claims remain disabled. ChaoticGood is enabled only after its exact static family check. 25ms routes to the single Prometheus25 static adapter: banner-gated macro normalization when supported, then the local Prometheus engine. It returns raw engine output plus validation/lift metadata; it never executes a sample, invokes the Renamer, strips AntiTamper, or repairs output afterward. Syntax validity and a zero missing-entry count do not prove source recovery. The separate `.rename` command uses the new scope-aware semantic Renamer and creates its own output copy. MoonVeil 2.x routes to the existing MoonVeil reader. With `SAFE_MODE=1` and `MOONVEIL_EXTERNAL_ANALYSIS=1`, its vendored analyzer may return an unproven candidate or static report without executing the upload; the interpreter-backed path requires both `SAFE_MODE=0` and `ZIGZAG_MOONVEIL_CS_ENABLED=1`.
- `.detect` — statically classify a sample using the bounded family detector plus ZigZag-local checks for ChaoticGood and 25ms. Scores are heuristic, not calibrated probabilities or proof of origin/support. ZigZag keeps these route-specific checks in its own code and does not modify the shared Arena detector.
- `.dump` — show a manual constants-dumper / Logger picker (`Luraph` / `wYnFuscate` / `Logger`); it never auto-detects. By default neither choice executes the sample. The Luraph option captures v14.7 VM constants (`protos` + `wrapper_values`, zero-based indices, duplicate counts) inside the fail-closed archive147 sandbox when `SAFE_MODE=0`; with safe mode on it uses a non-executing wrapper-literal inventory. v14.8 capture is unsupported. The wYnFuscate choice runs the vendored static constant-pool dumper for matching layouts.
- `.rename` — conservative local rename/format on an uploaded file, pasted source, reply, or one HTTPS source URL.
- `.get <url>` — fetch one public HTTPS Lua/Luau text file unchanged, attach it with a five-line preview and source URL, and run static Detect on the fetched text. Referenced URLs are not followed and the downloaded code is not executed.
- `.fetch <url>` — alias for `.get`.
- `.engines` — list the selectable deobfuscators.

The `.help` response uses the ZigZag V2 Components V2 layout: the five supported commands, `Start`, `Deobfuscation`, `Dump`, and `Tools` buttons, and the sample-submission guidance. Detection cards show an explicit support status and offer a one-click deobfuscation button only for supported families. `.engines` lists Hercules V2 (primary), Prometheus, MoonSec Engine, ChaoticGood, IronBrew 2, MoonVeil, and 25ms; source-producing deobfuscation routes pass through ZigZag’s shared, bounded post-deobfuscation AST cleanup when the output is supported Lua/Luau source; analysis reports and partial candidates are left untouched, and 25ms remains raw by design. ArenaCleaner reparses and validates AST transformations, followed by syntax-verified StyLua formatting; unsupported Luau syntax safely stays unchanged. Hercules runs VM Decompiler v2 and synthetic-name normalization before this shared stage. Validated source is delivered as `.lua`; if syntax validation fails but Hercules produced a marked candidate, ZigZag attaches it as `.txt` with an inspection-only warning rather than claiming it is valid Lua. With `SAFE_MODE=0`, ZigZag may collect a partial Name Logger observation internally; it covers only paths observed in the sandbox and is never attached. Deobfuscation replies attach only the primary result file. The Logger Sandbox executes the original upload only when safe mode is explicitly off; with the default `SAFE_MODE=1`, it is skipped and the static output is still delivered. The `.deobf` picker preserves every option while enabling only the matching supported engine and leaves all buttons visible but disabled for unsupported inputs. Prometheus uses the repository's static Prometheus reconstruction; ChaoticGood is gated to the existing LuaObfuscator Chaotic Good detector result. Cards use the ZigZag V2 brand and show the creator username `mrd.dev` in the footer. The supplied WebP images are kept in `assets/`, while the bot uses the uploaded Discord emoji IDs inline only—never as thumbnails or standalone attachments. Progress cards report the actual Prometheus adapter stages, MoonSec bytecode-lifting/decompilation/cleanup stages, 25ms's static Prometheus validation phases, `.dump`'s static-analysis/output-verification phases, and the selected wYnFuscate dumper's parsing, key-search, and constant-decoding phases; step markers use only the bot's custom emojis. Success cards preview the first five output lines and show the generated-file duration without the Veltrix sponsor line.

## Safety and configuration

- ZigZag's safe mode is **on by default** (`SAFE_MODE=1`). It blocks execution-backed runtimes before their input is written to a job workspace. MoonVeil's vendored static inspection path remains available while its runtime is disabled when `MOONVEIL_EXTERNAL_ANALYSIS=1`. `.dump` is static-only by default and does not require safe mode to be disabled; the Luraph constants capture runs only when `SAFE_MODE=0` and executes the protected loader inside the fail-closed Landlock/seccomp archive147 sandbox with `DEOB_NO_SERVE=1` and the sandbox's resource limits.
- MoonSec Engine uses the existing MoonSec V3 static bytecode-lifting and decompilation path. It does not run the submitted script and remains available with safe mode on; it still parses and transforms untrusted source.
- MoonVeil 2.x is selectable. `MOONVEIL_EXTERNAL_ANALYSIS=1` enables its vendored, non-executing inspection path while safe mode is on (ZigZag defaults it to `1`; the combined Docker image sets it too). Its separate interpreter-backed runtime is still opt-in: set `ZIGZAG_MOONVEIL_CS_ENABLED=1` and `SAFE_MODE=0` only on an isolated deployment, because that path runs submitted code. Do not enable it on a host that should never run user input. Every MoonVeil delivery answers with the Arena bot's own wording and file naming — the same `v2Note` decision and i18n strings its `.mnv`/`.mnv2` commands use (static candidate as `.lua`, analysis bundle and the 2.x machine artifact as `.txt`, runtime dumps as `.luau`, with the same routing prefixes when the command and the file disagree), so the two bots cannot drift apart. Timing matches Arena too: the static analyzers keep their 90-second budget while the runtime stays off, but once the runtime is opted in they get a short 15-second first chance (`externalTimeoutMs`) so a slow analyzer cannot stall the run for minutes before the interpreter-backed dump answers, and the process budget default (150 s) is the Arena bot's.
- `.dump` does not call Arena Env or the legacy Dumper Env logger. It presents the Luraph constants dumper, wYnFuscate constants dumper, and Logger as separate choices. With SAFE_MODE=1, the Luraph option never runs the sample and returns only wrapper-visible literals, not the protected VM/application constant pool, while the wYnFuscate dumper parses the wrapper as data, searches and validates a constant-pool key, and decodes strings into a Lua table without evaluating the submitted Lua/Luau (bounded to 8 MiB input, 16 MiB expanded pool data, 100,000 records, and the configured output/process limits; unsupported layouts or unvalidated keys fail rather than falling back to execution). With `SAFE_MODE=0`, the Luraph choice runs the protected loader in the fail-closed Landlock/seccomp archive147 sandbox and renders the capture-based `protos`/`wrapper_values` constants table: zero-based indices, `-- xN` duplicate counts, `parent`/`closures` from the captured proto graph, `imports` from captured pool references, and `wrapper_values` from wrapper table constructors (payload-envelope strings excluded). That capture executes the submitted loader under the sandbox's resource limits and `DEOB_NO_SERVE=1`; a failed capture falls back to the static inventory with a `capture` marker in the JSON report, and a timeout can be raised with `PROCESS_TIMEOUT_MS`. The rendered file states its capture-based, unverified provenance and is not recovered source. `.lurp` exposes the versioned Luraph deobfuscator plus a separate Run Logger action; Logger records behavior and does not replace deobfuscation. None of these paths is complete program recovery.
- URL input uses the repository's existing downloader: HTTPS only, public-address validation on each redirect, bounded redirects/timeouts, extension checks, and byte limits. ZigZag does not forward cookies or execute fetched content.
- Temporary inputs and outputs are created in mode-restricted per-job directories and removed after the response. Jobs and pending selections are bounded; picker buttons are single-use, expire after five minutes, and only work for the user who created them.
- Set `ALLOWED_GUILD_IDS` to a comma-separated allowlist if this bot should respond only in selected servers. Set `MAX_INPUT_BYTES`, `MAX_OUTPUT_BYTES`, `PROCESS_TIMEOUT_MS`, `MAX_CONCURRENT_JOBS`, and `MAX_QUEUED_JOBS` to adjust operational limits. `ZIGZAG_WYNFUSCATE_WORKERS` optionally caps the static key search to one or two workers.

## Local development

Requirements: Node.js 22+, Python 3 with its standard library for the wYnFuscate dumper, a Discord bot token, and the runtime tools used by whichever existing engine is selected.

For MoonVeil's vendored static inspection, the 2.1.0 analyzer runs with plain Python 3, but the axom analyzer (MoonVeil `v1.x` and `2.x`) needs its pinned packages: `pip install -r MoonVeil/external/axom-moonveil-deobfuscator/moonveil-deobfuscator/requirements.txt`, or point `MOONVEIL_AXOM_PYTHONPATH` at an interpreter that already has them (the combined Docker image does this at `/app/moonveil-ext-deps`). Without them a MoonVeil upload fails with the named missing dependency instead of a result — never with a silent fallback to executing the input.

```sh
npm ci --prefix DiscordBot
npm ci --prefix ZigZagV2
cp ZigZagV2/.env.example ZigZagV2/.env
# Add the selected bot's token to ZigZagV2/.env and enable Message Content Intent.
cd ZigZagV2
npm start
npm test
```

This local command starts ZigZag directly. The unified Railway image uses the root `start-bot.js` launcher and is the recommended production deployment. Configure existing engines using their own installation instructions.

## Termux / GitHub upload

The accompanying ZIP is a source bundle of the full repository snapshot plus this integration: it includes the existing engine folders, the combined Docker setup, and ZigZag source, but omits `.git`, `node_modules`, and secrets. Apply it at the root of a clean clone so the root Dockerfile and Railway config are together. Follow the Arabic, copy/paste Termux guide in [`TERMUX-UPLOAD.md`](./TERMUX-UPLOAD.md); it stages only the integration changes.

## Tests

```sh
cd ZigZagV2
npm test
```
