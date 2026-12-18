# Obscura Fetcher used by `.get`

This is the Fetcher/Loader portion of the supplied package, wired into the existing `.get` command. It does not register a command of its own and does not run or deobfuscate the fetched Lua. The static reader modules are included only for authenticated NMC transport-parameter extraction used by this Fetcher; the separate Obscura deobfuscation pipeline is not installed.

Install the Python runtime dependency in the bot environment:

```sh
python3 -m pip install -r DiscordBot/src/obscura-fetcher/requirements.txt
```

The `.get <Obscura URL or script ID>` workflow uses payload-only capture by default. For the optional authenticated split-page exchange, configure these environment variables in the bot deployment:

- `OBSCURA_JOB_ID`
- `OBSCURA_FAILURE_SUFFIX`
- Optional runtime profile: `OBSCURA_UID`, `OBSCURA_PLACE_ID`, `OBSCURA_PLAYER`, `OBSCURA_EXECUTOR`, `OBSCURA_HWID`
- Optional origin override: `OBSCURA_PAGE_ORIGIN` (defaults to `https://obscuravm.com`)

A license key may be passed privately as `.get --key <key> <URL-or-ID>`; it is not echoed in the bot reply or placed in a URL. `.get --raw` deliberately skips the Fetcher and returns exactly the single HTTP response. If Fetcher recovery fails, `.get` falls back to the existing guarded Obscura request ladder and labels that result accordingly.

The Fetcher accepts only HTTPS Obscura service domains, checks DNS results for non-public addresses, constrains redirects to the same domain allowlist, limits responses, and writes intermediate capture files only into a private temporary directory removed after the reply is sent.
