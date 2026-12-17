#!/usr/bin/env python3
"""Export recovered Luraph literals in a clean, wYnFuscate-style Lua table.

This tool is a post-processor, not a static decoder for every Luraph wrapper.
It accepts either an existing devirtualized Luau result or the normalized VM
source and proto snapshot produced by archive147. It never runs the protected
payload. A capture/proto snapshot may, however, have been produced earlier by
a runtime harness; see Luraph/README.md for that security caveat.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "archive147" / "engine"
ARCHIVE_RUNTIME = HERE / "archive147" / "runtime"
MAX_VM_SOURCE_BYTES = 16 * 1024 * 1024
MAX_PROTO_BYTES = 64 * 1024 * 1024
MAX_CHUNK_BYTES = 16 * 1024 * 1024
MAX_LIFTED_BYTES = 32 * 1024 * 1024
MAX_AST_BYTES = 96 * 1024 * 1024
MAX_OUTPUT_BYTES = 16 * 1024 * 1024
MAX_CONSTANTS = 250_000
MAX_AST_SECONDS = 60
MAX_TOTAL_SECONDS = 180
MAX_WALK_SECONDS = 30.0


class DumpError(Exception):
    """A clear, user-facing validation or tool error."""


def _lua_ast_executable() -> Path:
    exe_name = "luau-ast.exe" if os.name == "nt" else "luau-ast"
    configured = os.environ.get("LUAU_AST_BIN")
    candidates = ([Path(configured)] if configured else []) + [
        ENGINE / "bin" / exe_name,
        ARCHIVE_RUNTIME / exe_name,
    ]
    on_path = shutil.which(exe_name)
    if on_path:
        candidates.append(Path(on_path))
    for candidate in candidates:
        if candidate.is_file() and (os.name == "nt" or os.access(candidate, os.X_OK)):
            return candidate.resolve()
    raise DumpError(
        "luau-ast was not found; set LUAU_AST_BIN or install the archive's Luau parser"
    )


def _parse_ast_file(path: Path, ast_exe: Path) -> dict[str, Any]:
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise DumpError(f"cannot read Luau input: {exc}") from exc
    if size > MAX_LIFTED_BYTES:
        raise DumpError("lifted Luau input exceeds the 32 MiB limit")
    try:
        result = subprocess.run(
            [str(ast_exe), str(path.resolve())],
            capture_output=True,
            timeout=MAX_AST_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise DumpError("luau-ast exceeded its 60-second parse limit") from exc
    except OSError as exc:
        raise DumpError(f"could not start luau-ast: {exc}") from exc
    if len(result.stdout) > MAX_AST_BYTES:
        raise DumpError("luau-ast output exceeds the 96 MiB limit")
    detail = result.stderr.decode("latin-1", "replace").strip().splitlines()
    if result.returncode != 0 or (detail and detail[0].startswith("Parse errors")):
        suffix = detail[-1][:240] if detail else f"exit status {result.returncode}"
        raise DumpError(f"Luau parse failed: {suffix}")
    try:
        # The archive parser writes byte-valued strings as Latin-1 characters
        # inside JSON. Keep that convention so each value can be re-emitted
        # byte-for-byte using Lua decimal escapes.
        root = json.loads(result.stdout.decode("latin-1"))
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise DumpError("luau-ast returned malformed JSON") from exc
    if not isinstance(root, dict) or not isinstance(root.get("root"), dict):
        raise DumpError("luau-ast returned an unexpected AST shape")
    return root["root"]


def _parse_ast_text(text: str, ast_exe: Path) -> dict[str, Any]:
    try:
        encoded = text.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise DumpError("lifted code contains invalid Unicode") from exc
    if len(encoded) > MAX_LIFTED_BYTES:
        raise DumpError("lifted Luau output exceeds the 32 MiB limit")
    try:
        with tempfile.NamedTemporaryFile(suffix=".luau", delete=False) as file:
            temp_path = Path(file.name)
            file.write(encoded)
    except OSError as exc:
        raise DumpError(f"could not create a temporary parser input: {exc}") from exc
    try:
        return _parse_ast_file(temp_path, ast_exe)
    finally:
        try:
            temp_path.unlink()
        except OSError:
            pass


@dataclass(frozen=True)
class Literal:
    kind: str
    value: bytes | int | float | bool

    def key(self) -> tuple[str, Any]:
        if self.kind == "number":
            number = self.value
            assert isinstance(number, (int, float)) and not isinstance(number, bool)
            number = _lua_number_value(number)
            if isinstance(number, float):
                if math.isnan(number):
                    return self.kind, "nan"
                if number == 0.0:
                    return self.kind, "-0" if math.copysign(1.0, number) < 0 else "+0"
            return self.kind, number
        return self.kind, self.value


def _number_value(node: Any) -> int | float | None:
    """Evaluate a numeric literal or unary sign, never arbitrary code."""
    if not isinstance(node, dict):
        return None
    kind = node.get("type")
    if kind == "AstExprConstantNumber":
        value = node.get("value")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        return _lua_number_value(value)
    if kind == "AstExprUnary" and node.get("op") in ("Minus", "Plus"):
        value = _number_value(node.get("expr"))
        if value is None:
            return None
        return _lua_number_value(-value if node["op"] == "Minus" else value)
    return None


def _literal_from_node(node: dict[str, Any]) -> Literal | None:
    kind = node.get("type")
    if kind == "AstExprConstantString":
        value = node.get("value")
        if not isinstance(value, str):
            return None
        try:
            raw = value.encode("latin-1")
        except UnicodeEncodeError as exc:
            raise DumpError("AST string value is not byte-preserving Latin-1") from exc
        return Literal("string", raw)
    if kind == "AstExprConstantBool":
        value = node.get("value")
        return Literal("boolean", value) if isinstance(value, bool) else None
    if kind == "AstExprConstantNumber":
        value = _number_value(node)
        return Literal("number", value) if value is not None else None
    return None


def extract_literals(root: dict[str, Any]) -> tuple[list[Literal], dict[str, int]]:
    """Return unique scalar literals in first AST/source order and omission counts.

    Nil is counted but omitted because assigning nil to a Lua array slot
    removes that slot. Synthetic devirt error strings are not sample literals.
    """
    values: list[Literal] = []
    seen: set[tuple[str, Any]] = set()
    counts = {"literal_occurrences": 0, "duplicates": 0, "nil": 0, "diagnostics": 0}

    def add(literal: Literal) -> None:
        counts["literal_occurrences"] += 1
        key = literal.key()
        if key in seen:
            counts["duplicates"] += 1
        else:
            seen.add(key)
            values.append(literal)
        if len(values) > MAX_CONSTANTS:
            raise DumpError("more than 250,000 distinct constants were recovered")

    stack: list[Any] = [root]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            kind = node.get("type")
            if kind == "AstExprConstantNil":
                counts["nil"] += 1
                continue
            if kind == "AstExprUnary" and node.get("op") in ("Minus", "Plus"):
                number = _number_value(node)
                if number is not None:
                    add(Literal("number", number))
                    continue
            if kind == "AstExprBinary" and node.get("op") == "Div":
                left = _number_value(node.get("left"))
                right = _number_value(node.get("right"))
                if left is not None and right == 0:
                    if left == 0:
                        number = float("nan")
                    else:
                        sign = math.copysign(1.0, float(left)) * math.copysign(1.0, float(right))
                        number = math.copysign(float("inf"), sign)
                    add(Literal("number", number))
                    continue
            if kind in ("AstExprConstantString", "AstExprConstantBool", "AstExprConstantNumber"):
                if kind == "AstExprConstantString" and isinstance(node.get("value"), str):
                    try:
                        if node["value"].encode("latin-1").startswith(b"devirt: "):
                            counts["diagnostics"] += 1
                            continue
                    except UnicodeEncodeError as exc:
                        raise DumpError("AST string value is not byte-preserving Latin-1") from exc
                literal = _literal_from_node(node)
                if literal is not None:
                    add(literal)
                    continue
            children = [child for child in node.values() if isinstance(child, (dict, list))]
            stack.extend(reversed(children))
        elif isinstance(node, list):
            stack.extend(reversed(node))
    return values, counts


def _lua_number_value(value: int | float) -> int | float:
    if isinstance(value, int) and abs(value) > 2**53:
        try:
            return float(value)
        except OverflowError as exc:
            raise DumpError("numeric constant is outside Luau's finite number range") from exc
    return value


def _quote_lua_bytes(value: bytes) -> str:
    out = ['"']
    for byte in value:
        if byte == 0x22:
            out.append('\\"')
        elif byte == 0x5C:
            out.append('\\\\')
        elif byte == 0x0A:
            out.append('\\n')
        elif byte == 0x0D:
            out.append('\\r')
        elif byte == 0x09:
            out.append('\\t')
        elif byte < 0x20 or byte >= 0x7F:
            out.append("\\%03d" % byte)
        else:
            out.append(chr(byte))
    out.append('"')
    return "".join(out)


def _lua_number(value: int | float) -> str:
    value = _lua_number_value(value)
    if isinstance(value, float):
        if math.isnan(value):
            return "(0/0)"
        if math.isinf(value):
            return "-math.huge" if value < 0 else "math.huge"
        if value == 0.0 and math.copysign(1.0, value) < 0:
            return "-0.0"
        return repr(value)
    return str(value)


def _lua_literal(literal: Literal) -> str:
    if literal.kind == "string":
        assert isinstance(literal.value, bytes)
        return _quote_lua_bytes(literal.value)
    if literal.kind == "boolean":
        return "true" if literal.value is True else "false"
    if literal.kind == "number":
        assert isinstance(literal.value, (int, float)) and not isinstance(literal.value, bool)
        return _lua_number(literal.value)
    raise DumpError(f"unsupported literal kind: {literal.kind}")


def render_table(literals: Iterable[Literal]) -> str:
    """Render a sequential, unkeyed table without per-entry annotations."""
    values = list(literals)
    lines = [
        "-- Static Luraph constants table.",
        "-- Unique scalar literals visible in lifted code; original pool order is unverified.",
        "",
        "local VTlua_Constant = {",
    ]
    for index, literal in enumerate(values):
        comma = "," if index + 1 < len(values) else ""
        lines.append("    %s%s" % (_lua_literal(literal), comma))
    lines += ["}", "", "return VTlua_Constant", ""]
    result = "\n".join(lines)
    if len(result.encode("utf-8")) > MAX_OUTPUT_BYTES:
        raise DumpError("Lua constants table exceeds the 16 MiB output limit")
    return result


def _read_regular_file(path: Path, max_bytes: int, description: str) -> bytes:
    try:
        if not path.is_file():
            raise DumpError(f"{description} is not a regular file: {path}")
        size = path.stat().st_size
        if size > max_bytes:
            raise DumpError(f"{description} exceeds its {max_bytes // (1024 * 1024)} MiB limit")
        return path.read_bytes()
    except OSError as exc:
        raise DumpError(f"cannot read {description}: {exc}") from exc


def _read_lifted(path: Path) -> str:
    data = _read_regular_file(path, MAX_LIFTED_BYTES, "lifted Luau")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DumpError("lifted Luau must be UTF-8") from exc


@contextmanager
def _wall_clock_limit(seconds: int):
    """Interrupt the offline lift on POSIX; per-function budgets remain active everywhere."""
    if not hasattr(signal, "setitimer") or threading.current_thread() is not threading.main_thread():
        yield
        return

    previous_handler = signal.getsignal(signal.SIGALRM)

    def expired(_signum: int, _frame: Any) -> None:
        raise TimeoutError("static lift exceeded its wall-clock limit")

    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)


def _lift_capture(
    vm_source: Path,
    proto_path: Path,
    chunks: list[Path],
    ast_exe: Path,
    walk_seconds: float,
    max_seconds: float,
) -> tuple[str, dict[str, int], int, int]:
    _read_regular_file(vm_source, MAX_VM_SOURCE_BYTES, "normalized VM source")
    _read_regular_file(proto_path, MAX_PROTO_BYTES, "proto snapshot")
    if len(chunks) > 32:
        raise DumpError("at most 32 VM chunks can be supplied")
    for chunk in chunks:
        _read_regular_file(chunk, MAX_CHUNK_BYTES, "VM chunk")
    if not 0 < walk_seconds <= MAX_WALK_SECONDS:
        raise DumpError("--walk-seconds must be greater than 0 and no more than 30")
    if not 1 <= max_seconds <= MAX_TOTAL_SECONDS:
        raise DumpError("--max-seconds must be between 1 and 180")

    engine_path = str(ENGINE)
    if engine_path not in sys.path:
        sys.path.insert(0, engine_path)
    try:
        from obfuscators.luraph_v15 import devirt  # type: ignore[import-not-found]
        import codegen  # type: ignore[import-not-found]
    except Exception as exc:
        raise DumpError(f"could not load the archived Luraph lifter: {exc}") from exc

    original_loader = devirt.vmmap.load_ast
    original_polish = devirt.backend.polish

    def load_ast(path: str | os.PathLike[str]) -> dict[str, Any]:
        return _parse_ast_file(Path(path), ast_exe)

    def minimal_polish(text: str) -> str:
        # Naming and formatting passes are cosmetic for literal extraction and
        # use a separately installed bin/luau-ast. Keep only the long-string
        # sentinel conversion; the final result is still reparsed below.
        return text.replace(codegen.LONG_NL, "\n")

    devirt.vmmap.load_ast = load_ast
    devirt.backend.polish = minimal_polish
    try:
        with _wall_clock_limit(max_seconds):
            # This is the archive's symbolic/static lifter over the supplied
            # snapshot. It does not launch or execute the protected Lua program.
            text, stats, requests, bufs = devirt.lift_program(
                str(vm_source),
                str(proto_path),
                [str(path) for path in chunks],
                None,
                walk_seconds,
            )
    except DumpError:
        raise
    except (KeyboardInterrupt, TimeoutError) as exc:
        raise DumpError("static lifting was interrupted") from exc
    except Exception as exc:
        raise DumpError(f"static lifting failed: {type(exc).__name__}: {str(exc)[:240]}") from exc
    finally:
        devirt.vmmap.load_ast = original_loader
        devirt.backend.polish = original_polish

    try:
        stats_out = {
            "functions": int(stats.get("functions", 0)),
            "errors": int(stats.get("errors", 0)),
            "fallbacks": int(stats.get("fallbacks", 0)),
        }
    except (TypeError, ValueError, AttributeError) as exc:
        raise DumpError("lifter returned malformed statistics") from exc
    return text, stats_out, len(requests), len(bufs)


def _write_output(path: Path, content: str, force: bool) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        encoded = content.encode("utf-8")
    except (OSError, UnicodeEncodeError) as exc:
        raise DumpError(f"could not prepare output: {exc}") from exc
    if len(encoded) > MAX_OUTPUT_BYTES:
        raise DumpError("Lua constants table exceeds the 16 MiB output limit")
    if force:
        temp_name = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb", dir=path.parent, prefix=".constants-", delete=False
            ) as temp:
                temp_name = temp.name
                temp.write(encoded)
            os.replace(temp_name, path)
            temp_name = None
        except OSError as exc:
            raise DumpError(f"could not write output: {exc}") from exc
        finally:
            if temp_name:
                try:
                    os.unlink(temp_name)
                except OSError:
                    pass
        return

    fd = None
    created = False
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o666)
        created = True
        with os.fdopen(fd, "wb") as output:
            fd = None
            output.write(encoded)
    except FileExistsError as exc:
        raise DumpError("output already exists (use --force to replace it)") from exc
    except OSError as exc:
        if created:
            try:
                path.unlink()
            except OSError:
                pass
        raise DumpError(f"could not write output: {exc}") from exc
    finally:
        if fd is not None:
            os.close(fd)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--lifted", type=Path, help="existing .devirt.luau or partial checkpoint; never executed")
    mode.add_argument("--vm-source", type=Path,
                      help="normalized VM source from an archive147 capture; use with --protos")
    parser.add_argument("--protos", type=Path, help="matching CHAIN.dumpProtos JSON snapshot")
    parser.add_argument("--chunk", type=Path, action="append", default=[],
                        help="captured source of a loadstring'd VM chunk (repeatable)")
    parser.add_argument("-o", "--output", required=True, type=Path, help="destination Lua table file")
    parser.add_argument("--walk-seconds", type=float, default=0.25,
                        help="per-function static walk budget in capture mode (default: 0.25)")
    parser.add_argument("--max-seconds", type=int, default=120,
                        help="static-lift wall-clock limit in seconds on POSIX (default: 120, max: 180)")
    parser.add_argument("--force", action="store_true", help="atomically replace an existing output file")
    return parser


def run(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if args.vm_source is not None and args.protos is None:
        print("[!] --vm-source requires --protos", file=sys.stderr)
        return 2
    if args.lifted is not None and (args.protos is not None or args.chunk):
        print("[!] --protos/--chunk are only valid with --vm-source", file=sys.stderr)
        return 2
    input_paths = [args.lifted] if args.lifted is not None else [args.vm_source, args.protos, *args.chunk]
    try:
        output_resolved = args.output.resolve()
        if any(path is not None and path.resolve() == output_resolved for path in input_paths):
            raise DumpError("output path must differ from every input path")
        ast_exe = _lua_ast_executable()
        stats = None
        pending = buffers = 0
        if args.lifted is not None:
            lifted = _read_lifted(args.lifted)
        else:
            assert args.vm_source is not None and args.protos is not None
            lifted, stats, pending, buffers = _lift_capture(
                args.vm_source,
                args.protos,
                args.chunk,
                ast_exe,
                args.walk_seconds,
                args.max_seconds,
            )
        root = _parse_ast_text(lifted, ast_exe)
        literals, _counts = extract_literals(root)
        output = render_table(literals)
        _write_output(args.output, output, args.force)
    except DumpError as exc:
        print(f"[!] {exc}", file=sys.stderr)
        return 3
    partial = stats is not None and bool(
        stats.get("errors") or stats.get("fallbacks") or pending or buffers
    )
    status = " (partial lift)" if partial else " (lift completeness unknown)" if stats is None else ""
    print(
        "[+] wrote %s: %d unique literals (%d strings, %d numbers, %d booleans)%s"
        % (
            args.output,
            len(literals),
            sum(item.kind == "string" for item in literals),
            sum(item.kind == "number" for item in literals),
            sum(item.kind == "boolean" for item in literals),
            status,
        )
    )
    if stats is not None:
        print("[*] lift: %d functions, %d unlifted blocks, %d pending requests" % (
            stats.get("functions", 0), stats.get("errors", 0), pending
        ))
    return 0


def main() -> int:
    try:
        return run()
    except KeyboardInterrupt:
        print("[!] interrupted", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
