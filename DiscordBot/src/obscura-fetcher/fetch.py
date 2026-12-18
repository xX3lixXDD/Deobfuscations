"""Fetch and statically unpack an Obscura script using a fresh HTTP session."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import http.cookiejar
import ipaddress
import json
from pathlib import Path
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

try:
    from clean import decode_string, tokenize
    from unpack import unpack
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent / "deobf"))
    from clean import decode_string, tokenize
    from unpack import unpack


class FetchError(RuntimeError):
    pass


ALLOWED_HOSTS = ("obscuravm.com", "obscuralua.com", "obscura.lol")
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def validate_remote_shape(value: str) -> urllib.parse.SplitResult:
    parsed = urllib.parse.urlsplit(value)
    host = (parsed.hostname or "").lower().rstrip(".")
    if parsed.scheme != "https" or not host or parsed.username or parsed.password or parsed.port not in (None, 443):
        raise FetchError("Only public HTTPS Obscura endpoints are supported")
    if not any(host == domain or host.endswith("." + domain) for domain in ALLOWED_HOSTS):
        raise FetchError("The loader points outside the Obscura service domains")
    return parsed


def validate_remote_url(value: str) -> str:
    parsed = validate_remote_shape(value)
    host=parsed.hostname or ""
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)}
    except OSError as error:
        raise FetchError("The Obscura host could not be resolved") from error
    if not addresses or any(not ipaddress.ip_address(address).is_global for address in addresses):
        raise FetchError("The Obscura host resolved to a non-public address")
    return urllib.parse.urlunsplit(("https", parsed.netloc, parsed.path or "/", parsed.query, ""))


class ObscuraRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        validate_remote_url(new_url)
        return super().redirect_request(request, response, code, message, headers, new_url)


def is_standalone_vm(payload: bytes) -> bool:
    """Identify the self-contained transport independently of reader support.

    Require the static key/history layout and a complete prototype/interpreter
    invocation. A missing session-key string by itself is not sufficient.
    """
    try:
        source = payload.decode("utf-8-sig")
    except UnicodeError:
        return False
    if re.search(r"\b(?:_SKRAW|_spl)\b", source):
        return False
    if not re.search(
        r"local \w+=16777213 local \w+=\d+ local \w+=\d+ local _NST=", source
    ):
        return False
    if "local _HC={}" not in source or not re.search(
        r"local function \w+\(c,ip,f\)", source
    ):
        return False
    interpreters = list(re.finditer(
        r"local function (\w+)\(\w+,\w+,\.\.\.\)", source
    ))
    if not interpreters:
        return False
    invocation = re.search(
        r"return\s+\w+\((\w+),\{\}\)\(\.\.\.\)end\)\(\.\.\.\)\s*$", source
    )
    tree_name = invocation[1] if invocation else None
    if tree_name is None:
        invocation = re.search(
            r"local (\w+)=\{\};\1\[(\d+)\]=" + re.escape(interpreters[-1][1])
            + r";return \1\[\2\]\((\w+),\{\},\.\.\.\)end\)\(\.\.\.\)\s*$", source
        )
        tree_name = invocation[3] if invocation else None
    return bool(tree_name and re.search(
        r"local\s+" + re.escape(tree_name) + r"=\{", source
    ))


@dataclass
class Profile:
    uid: str = "0"
    place_id: str = "0"
    player: str = ""
    executor: str = ""
    hwid: str = ""


DEFAULT_RUNTIME_CONFIG = Path(__file__).resolve().with_name("runtime_config.json")


def load_runtime_config(path: Path | None = None) -> dict:
    config_path = DEFAULT_RUNTIME_CONFIG if path is None else Path(path)
    try:
        config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError as error:
        raise FetchError(f"Runtime config not found: {config_path}") from error
    except json.JSONDecodeError as error:
        raise FetchError(f"Invalid runtime config JSON: {config_path}") from error
    if not isinstance(config, dict) or config.get("version") != 1:
        raise FetchError("Unsupported runtime config version")
    profile = config.get("profile")
    page_context = config.get("page_context")
    if not isinstance(profile, dict) or not isinstance(page_context, dict):
        raise FetchError("Runtime config must contain profile and page_context objects")
    for key in ("uid", "place_id", "player", "executor", "hwid"):
        if not isinstance(profile.get(key, ""), str):
            raise FetchError(f"Invalid runtime profile field: {key}")
    for key in ("origin", "job", "failure_suffix"):
        if not isinstance(page_context.get(key), str):
            raise FetchError(f"Invalid runtime page-context field: {key}")
    parsed_origin = urllib.parse.urlsplit(page_context["origin"])
    if parsed_origin.scheme != "https" or not parsed_origin.netloc:
        raise FetchError("Runtime page-context origin must be an HTTPS URL")
    validate_remote_shape(config["page_context"]["origin"])
    if not page_context["job"] or not page_context["failure_suffix"]:
        raise FetchError("Runtime page context is incomplete; refresh the config")
    return config


def _is_runtime_config(path: Path) -> bool:
    return path.is_file() and path.suffix.lower() == ".json"


def captured_profile(directory: Path | None = None) -> Profile:
    """Read environment values, keeping nonce and token generation live."""
    directory = DEFAULT_RUNTIME_CONFIG if directory is None else Path(directory)
    if _is_runtime_config(directory):
        values = load_runtime_config(directory)["profile"]
        return Profile(**{key: values.get(key, "") for key in asdict(Profile())})
    if not directory.is_dir():
        raise FetchError(f"Capture directory not found: {directory}")
    profile = Profile()
    for path in sorted(directory.glob("cap_req_*.txt")):
        capture = path.read_text(encoding="utf-8-sig")
        match = re.search(r"^URL: (\S+)", capture, re.M)
        if match:
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(match[1]).query)
            for parameter, attribute in (
                ("uid", "uid"),
                ("place", "place_id"),
                ("pid", "place_id"),
                ("hwid", "hwid"),
                ("exec", "executor"),
                ("plr", "player"),
            ):
                if query.get(parameter):
                    setattr(profile, attribute, query[parameter][0])
        body = re.search(r"^BODY: (\{[^\n]*\})", capture, re.M)
        if body:
            try:
                metadata = json.loads(body[1])
            except json.JSONDecodeError:
                continue
            for parameter, attribute in (
                ("uid", "uid"),
                ("place", "place_id"),
                ("name", "player"),
                ("exec", "executor"),
            ):
                if parameter in metadata:
                    setattr(profile, attribute, str(metadata[parameter]))
    return profile


def captured_page_context(directory: Path | None = None) -> dict:
    directory = DEFAULT_RUNTIME_CONFIG if directory is None else Path(directory)
    if _is_runtime_config(directory):
        return load_runtime_config(directory)["page_context"].copy()
    if not directory.is_dir():
        raise FetchError(f"Capture directory not found: {directory}")
    for path in sorted(directory.glob("cap_req_*.txt")):
        match = re.search(r"^URL: (\S+)", path.read_text(encoding="utf-8-sig"), re.M)
        if match is None:
            continue
        parsed = urllib.parse.urlsplit(match[1])
        query = urllib.parse.parse_qs(parsed.query)
        if query.get("pg") != ["1"] or not query.get("nonce"):
            continue
        nonce = query["nonce"][0]
        failure = query.get("fe", [""])[0]
        if not failure.startswith(nonce):
            continue
        return {
            "origin": urllib.parse.urlunsplit(
                (parsed.scheme, parsed.netloc, "", "", "")
            ),
            "job": query.get("job", [""])[0],
            "failure_suffix": failure[len(nonce) :],
        }
    raise FetchError(
        "No page-request environment in captures; use --payload-only or supply captures"
    )


def loader_url(value: str) -> str:
    value = re.sub(r"\\+([:/])", r"\1", value).strip()
    markdown_link = re.search(r"\[[^\]]*\]\((https://[^)\s]+)\)", value)
    if markdown_link:
        value = markdown_link[1]
    if value.isdecimal():
        return "https://api.obscuravm.com/scripts/" + value
    match = re.search(r'https://[^\s"\x27)]+', value)
    if match is None:
        raise FetchError("Pass a script ID, HTTPS URL, or loadstring expression")
    url = match[0]
    return validate_remote_url(url)


def redact_request_url(url: str) -> str:
    """Keep request diagnostics useful without persisting credentials."""
    parsed = urllib.parse.urlsplit(url)
    sensitive = {"key", "hwid", "nonce", "n", "drt", "fe"}
    query = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    safe_query = urllib.parse.urlencode(
        [(name, "<redacted>" if name.lower() in sensitive else value)
         for name, value in query]
    )
    return urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path, safe_query, parsed.fragment)
    )


def decode_bootstrap(source: str) -> str:
    """Decode the small subtractive LCG wrapper without evaluating Lua."""
    # v5.3.2 can put the anti-dumper banner on a real nonce challenge.  The
    # declaration and handshake, rather than that comment, identify a loader.
    if (
        re.search(r"\blocal\s+B,PT,DL(?:,DLs)?\s*=", source)
        and re.search(r"\blocal\s+KK,SD\s*=", source)
        and "hsnonce" in source
    ):
        return source
    if re.search(r"detected and blocked by Obscura", source, re.IGNORECASE):
        raise FetchError(
            "The service returned an anti-dumper block response instead of a bootstrap"
        )
    if re.fullmatch(r"\s*return\s*;?\s*", source):
        raise FetchError(
            "The script endpoint returned only 'return', not a bootstrap body; "
            "the script may be retired, unavailable, or access-gated"
        )
    seed = re.search(r"\blocal\s+\w+\s*=\s*(\d+)\s+local\s+function", source)
    recurrence = re.search(
        r"=\s*\(\s*\w+\s*\*\s*(\d+)\s*\+\s*(\d+)\s*\)\s*%\s*256", source
    )
    if seed is None or recurrence is None:
        raise FetchError("Unsupported bootstrap wrapper")
    strings = [
        decode_string(token.text)
        for token in tokenize(source)
        if token.kind == "string"
    ]
    if not strings:
        raise FetchError("The bootstrap contains no encoded loader")
    state = int(seed[1])
    multiplier, increment = map(int, recurrence.groups())
    output = bytearray()
    for value in max(strings, key=len):
        state = (state * multiplier + increment) % 256
        output.append((value - state) % 256)
    try:
        result = output.decode("utf-8")
    except UnicodeDecodeError as error:
        raise FetchError("The bootstrap decoded to invalid text") from error
    if not re.search(r"\blocal\s+B,PT,DL(?:,DLs)?\s*=", result):
        raise FetchError("The bootstrap decoded to an unknown loader")
    return decode_bootstrap(result)


def bootstrap_parameters(source: str) -> dict:
    endpoints = re.search(
        r'local\s+B,PT,DL(?:,DLs)?\s*=\s*"([^"]+)","([^"]+)","([^"]+)"', source
    )
    challenge = re.search(r'local\s+KK,SD\s*=\s*"([^"]+)","([^"]+)"', source)
    if endpoints is None or challenge is None:
        raise FetchError("Missing loader endpoints or handshake challenge")
    base, token, download = endpoints.groups()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", token):
        raise FetchError("The bootstrap carried an invalid project token")
    for url in (base, download):
        validate_remote_url(url)
    key, seed = challenge.groups()
    digest = 0
    for byte in (key + seed).encode("utf-8"):
        digest = (digest * 31 + byte) % 16777213
    return {
        "base": base,
        "token": token,
        "download": download,
        "challenge": seed,
        "response": f"{digest:06x}",
    }


def nonce_only_bootstrap(source: str) -> bool:
    """Recognize the extra script-endpoint challenge seen in v5.3.2 captures."""
    return bool(
        re.search(
            r'\blocal\s+B,PT,DL,DLs\s*=\s*"[^"]+","[^"]+","[^"]+","[?&]"',
            source,
        )
        and "rt=1" not in source
    )


def handshake_nonce(session, parameters: dict, profile: Profile | None) -> str:
    query = {
        "rx": "1",
        "op": "hsnonce",
        "c": parameters["challenge"],
        "r": parameters["response"],
    }
    if profile is not None:
        query.update(uid=profile.uid, pid=profile.place_id)
    nonce_body = session.get(
        parameters["base"] + "/k/" + parameters["token"], query
    )
    try:
        nonce = json.loads(nonce_body)["nonce"]
    except (json.JSONDecodeError, KeyError, TypeError, UnicodeDecodeError) as error:
        raise FetchError("The server did not issue a handshake nonce") from error
    if not isinstance(nonce, str) or not re.fullmatch(r"[0-9a-fA-F]{16,128}", nonce):
        raise FetchError("Invalid handshake nonce")
    return nonce


def unpack_download(wrapper: bytes) -> list[bytes]:
    """Accept a Base85 envelope or a VM returned directly by a nonce gate."""
    try:
        source = wrapper.decode("utf-8-sig")
        return unpack(source)
    except UnicodeDecodeError as error:
        raise FetchError("The download returned invalid Lua text") from error
    except ValueError as error:
        if is_standalone_vm(wrapper):
            return [wrapper]
        raise FetchError("The download returned no supported payload wrapper") from error


class HttpSession:
    def __init__(self, timeout: float = 30, user_agent: str = "Roblox/WinInet", max_response_bytes: int = MAX_RESPONSE_BYTES):
        jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            ObscuraRedirectHandler(), urllib.request.HTTPCookieProcessor(jar)
        )
        self.timeout = timeout
        self.user_agent = user_agent
        self.max_response_bytes = min(MAX_RESPONSE_BYTES, max(1024, int(max_response_bytes)))
        self.max_total_bytes = min(32 * 1024 * 1024, self.max_response_bytes * 4)
        self.total_bytes = 0
        self.game_id = ""
        self.history = []

    def get(self, url: str, parameters: dict | None = None) -> bytes:
        if len(self.history) >= 20:
            raise FetchError("Fetcher exceeded its request-count limit")
        url = validate_remote_url(url)
        if parameters:
            delimiter = "&" if "?" in url else "?"
            url += delimiter + urllib.parse.urlencode(parameters)
        headers = {"User-Agent": self.user_agent, "Accept": "*/*"}
        if self.game_id:
            headers["Roblox-Game-Id"] = self.game_id
            headers["Roblox-Session-Id"] = json.dumps(
                {"GameId": self.game_id}, separators=(",", ":")
            )
        request = urllib.request.Request(url, headers=headers)
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                data = response.read(self.max_response_bytes + 1)
                if len(data) > self.max_response_bytes:
                    raise FetchError("HTTP response exceeds the configured size limit")
                self.total_bytes += len(data)
                if self.total_bytes > self.max_total_bytes:
                    raise FetchError("Fetcher exceeded its total download budget")
                self.history.append(
                    {
                        "url": redact_request_url(response.url),
                        "status": response.status,
                        "bytes": len(data),
                    }
                )
                return data
        except urllib.error.HTTPError as error:
            raise FetchError(
                f"HTTP {error.code} at {urllib.parse.urlsplit(url).path}"
            ) from error
        except urllib.error.URLError as error:
            raise FetchError(f"HTTP request failed: {error.reason}") from error


def fetch(
    url: str,
    output: Path,
    profile: Profile,
    session: HttpSession | None = None,
    *,
    page_context: dict | None = None,
    script_key: str = "",
) -> dict:
    session = session or HttpSession()
    if isinstance(session, HttpSession) and page_context is not None:
        session.game_id = page_context["job"]
    url = loader_url(url)
    entry = session.get(url)
    bootstrap_files = {"entry.lua": entry}
    direct_wrapper = entry if is_standalone_vm(entry) else None
    try:
        bootstrap = "" if direct_wrapper is not None else decode_bootstrap(entry.decode("utf-8-sig"))
        for stage in range(4):
            if not nonce_only_bootstrap(bootstrap):
                break
            parameters = bootstrap_parameters(bootstrap)
            nonce = handshake_nonce(session, parameters, None)
            bootstrap_files[f"bootstrap_gate_{stage:02d}.lua"] = bootstrap.encode("utf-8")
            following = session.get(parameters["download"], {"n": nonce})
            bootstrap_files[f"gate_response_{stage:02d}.lua"] = following
            try:
                following_bootstrap = decode_bootstrap(following.decode("utf-8-sig"))
            except FetchError:
                unpack_download(following)
                direct_wrapper = following
                break
            bootstrap = following_bootstrap
        else:
            raise FetchError("Too many nested bootstrap challenges")
    except (FetchError, UnicodeDecodeError) as error:


        output = output.resolve()
        if output.exists() and (not output.is_dir() or any(output.iterdir())):
            raise FetchError(
                f"{error}; raw response was not saved because the output directory "
                "already contains files"
            ) from error
        output.mkdir(parents=True, exist_ok=True)
        raw_entry = output / "entry.lua"
        for name, data in bootstrap_files.items():
            (output / name).write_bytes(data)
        raise FetchError(f"{error}; raw response saved to {raw_entry}") from error
    parameters = bootstrap_parameters(bootstrap) if bootstrap else None
    runtime_token = ""
    if direct_wrapper is None:
        nonce = handshake_nonce(session, parameters, profile)
        runtime_token = (
            session.get(parameters["download"], {"rt": "1", "n": nonce})
            .decode("ascii")
            .strip()
        )
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,79}", runtime_token):
            raise FetchError(
                "The server did not issue a runtime token; check --uid and --place-id"
            )
        download_query = {"n": nonce, "drt": runtime_token, "pid": profile.place_id}
        if profile.uid != "0":
            download_query["uid"] = profile.uid
        if profile.player:
            download_query["plr"] = profile.player
        if profile.executor:
            download_query["exec"] = re.sub(r"[^A-Za-z0-9]", "", profile.executor)
        if profile.hwid:
            download_query["hwid"] = re.sub(r"[^A-Za-z0-9_-]", "", profile.hwid)
        wrapper = session.get(parameters["download"], download_query)
    else:
        wrapper = direct_wrapper
    chunks = unpack_download(wrapper)
    payload = max(chunks, key=len)
    if len(payload) < 1000 or b"function" not in payload:
        raise FetchError("The extracted payload is empty or invalid")
    files = {
        **bootstrap_files,
        "vm.lua": wrapper,
        "payload.lua": payload,
    }
    if bootstrap:
        files["bootstrap.lua"] = bootstrap.encode("utf-8")
    for index, chunk in enumerate(chunks):
        files[f"chunk_{index:02d}.lua"] = chunk
    transport = None
    if page_context is not None and not is_standalone_vm(payload):
        from response import decode_response

        key_endpoint = page_context["origin"] + "/k/" + parameters["token"]
        nonce_query = {"lk": "1", "n": "1"}
        if runtime_token:
            nonce_query["drt"] = runtime_token
        page_nonce = (
            session.get(key_endpoint, nonce_query)
            .decode("ascii")
            .strip()
        )
        if not re.fullmatch(r"[0-9a-fA-F]{32}", page_nonce):
            raise FetchError("The server did not issue a page nonce")
        page_reply = session.get(
            key_endpoint,
            {
                "lk": "1",
                "pg": "1",
                "nonce": page_nonce,
                "key": script_key,
                "hwid": profile.hwid,
                "uid": profile.uid,
                "place": profile.place_id,
                "job": page_context["job"],
                "exec": profile.executor,
                "fe": page_nonce + page_context["failure_suffix"],
            },
        )
        files["pages_response.txt"] = page_reply
        try:
            bundle = decode_response(
                page_reply, nonce=page_nonce, source=payload.decode("utf-8-sig")
            )
        except ValueError as error:
            # Keep the acquired VM and rejected transport for diagnosis.  In
            # particular, a nonce gate can return an older, self-contained VM.
            output = output.resolve()
            if output.exists() and (not output.is_dir() or any(output.iterdir())):
                raise FetchError(
                    f"Invalid key/page response: {error}; raw responses were not "
                    "saved because the output directory already contains files"
                ) from error
            output.mkdir(parents=True, exist_ok=True)
            for name, data in files.items():
                (output / name).write_bytes(data)
            (output / "fetch_failure.json").write_text(
                json.dumps(
                    {"status": "transport_failed", "error": str(error),
                     "requests": session.history, "payload": "payload.lua"},
                    indent=2,
                ) + "\n", encoding="utf-8",
            )
            raise FetchError(
                f"Invalid key/page response: {error}; payload and raw response saved to {output}"
            ) from error
        files["session_key.txt"] = (bundle.session_key + "\n").encode("ascii")
        files["split.bin"] = bundle.split_blob
        files["cap_newglobal_25.txt"] = (
            "NAME: session_key\nVALUE: str:48:" + bundle.session_key
        ).encode("ascii")
        files["cap_newglobal_26.txt"] = (
            f"NAME: split_blob\nVALUE: str:{len(bundle.split_blob)}:"
            + "".join(f"\\{byte:03}" for byte in bundle.split_blob)
        ).encode("ascii")
        transport = {
            "page_count": bundle.page_count,
            "split_bytes": len(bundle.split_blob),
            "session_key_file": "session_key.txt",
            "split_file": "split.bin",
        }

    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any((output / name).exists() for name in (*files, "manifest.json")):
        raise FetchError(
            "Output already contains a fetch result; choose a fresh directory"
        )
    manifest = {
        "loader_url": url,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "profile": asdict(profile),
        "runtime_token": runtime_token,
        "requests": session.history,
        "files": {
            name: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            for name, data in files.items()
        },
        "payload": "payload.lua",
        "transport": transport,
    }
    for name, data in files.items():
        (output / name).write_bytes(data)
    (output / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return manifest


def main() -> None:
    project = Path(__file__).resolve().parent
    if project.name == "deobf":
        project = project.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "loader",
        nargs="?",
        help="Script ID, URL, or loadstring expression; prompts when omitted",
    )
    parser.add_argument("-o", "--output", type=Path)
    parser.add_argument(
        "--captures",
        type=Path,
        help="Optional captured-environment directory; defaults to bundled runtime config",
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_RUNTIME_CONFIG,
        help="Bundled or custom runtime configuration JSON",
    )
    parser.add_argument("--uid")
    parser.add_argument("--place-id")
    parser.add_argument("--player")
    parser.add_argument("--executor")
    parser.add_argument("--hwid")
    parser.add_argument("--origin")
    parser.add_argument("--job")
    parser.add_argument("--failure-suffix")
    parser.add_argument("--timeout", type=float, default=30)
    parser.add_argument("--max-response-bytes", type=int, default=MAX_RESPONSE_BYTES)
    parser.add_argument("--user-agent", default="Roblox/WinInet")
    parser.add_argument(
        "--payload-only",
        action="store_true",
        help="Skip the session key and split instruction pages",
    )
    parser.add_argument(
        "--script-key", default="", help="Script license key, if required"
    )
    args = parser.parse_args()
    try:
        if args.loader is None:
            args.loader = input("Paste a loadstring expression or URL: ").strip()
        args.loader = loader_url(args.loader)
    except EOFError:
        parser.exit(
            1, "No loader provided. Paste loadstring(...) or pass it as an argument.\n"
        )
    except KeyboardInterrupt:
        parser.exit(130, "\nCancelled.\n")
    except FetchError as error:
        parser.exit(1, f"Fetch failed: {error}\n")
    environment = args.captures or args.config
    profile = captured_profile(environment)
    for attribute in asdict(profile):
        value = getattr(args, attribute)
        if value is not None:
            setattr(profile, attribute, value)
    output = args.output or project / "fetched" / datetime.now(timezone.utc).strftime(
        "%Y%m%dT%H%M%S%fZ"
    )
    try:
        page_context = None if args.payload_only else captured_page_context(environment)
        if page_context is not None:
            for attribute in ("origin", "job", "failure_suffix"):
                override = getattr(args, attribute.replace("-", "_"), None)
                if override is not None:
                    page_context[attribute] = override
        manifest = fetch(
            args.loader,
            output,
            profile,
            HttpSession(args.timeout, args.user_agent, args.max_response_bytes),
            page_context=page_context,
            script_key=args.script_key,
        )
    except (FetchError, OSError, UnicodeError) as error:
        parser.exit(1, f"Fetch failed: {error}\n")
    print(f"Fetched {manifest['files']['payload.lua']['bytes']} payload bytes")
    print(f"Payload: {(output / 'payload.lua').resolve()}")
    print(f"Capture manifest: {(output / 'manifest.json').resolve()}")
    if manifest["transport"]:
        print(
            f"Decoded {manifest['transport']['page_count']} split instruction pages and the session key"
        )

if __name__ == "__main__":
    main()
