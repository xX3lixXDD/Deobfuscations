# Selected v14.7 components from larpcorrupt

- Upstream: https://github.com/larpcorrupt/luraph-v15-v14.x-deobfuscator
- Commit: `a577e5f8f4cd031978f8ec935b9785b5495374ac`
- The user has relayed the author's permission to use this project. The upstream repo did not publish a license at the time of import.

Only the upstream v14.7 frontend/lifter and the shared modules it imports are retained under `Deobfuscator/deobf`. Its v14.8, v14.9, v15, IronBrew, research, sample, output, archive, cache, documentation, and Windows binary payloads are not bundled. The small `obfuscators/__init__.py` is a local minimal registry shim so the upstream CLI can load only its v14.7 engine.

The bot stages these files per job and invokes them through the strict Linux Landlock/seccomp launcher; it does not use an unconfined fallback. Results remain experimental and are never represented as exact source recovery.
