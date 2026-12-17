#!/usr/bin/env python3
"""Discord adapter for the bundled primary Hercules static deobfuscator."""
from __future__ import annotations

import os
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRIMARY = HERE / "primary"
# Put the uploaded primary package ahead of the former in-tree implementation.
# The bot path never imports the legacy `deobfhercules` package.
sys.path.insert(0, str(PRIMARY))

try:
    from deobfhercules import deobfuscate, is_hercules  # noqa: E402
    _renamer_spec = spec_from_file_location(
        "_hercules_primary_renamer", PRIMARY / "deobfhercules" / "renamer.py"
    )
    if _renamer_spec is None or _renamer_spec.loader is None:
        raise ImportError("primary Renamer is not installed")
    _renamer_module = module_from_spec(_renamer_spec)
    _renamer_spec.loader.exec_module(_renamer_module)
    rename_synthetic = _renamer_module.rename_synthetic
except Exception:
    print("HERCULES_V1:ERROR=INTERNAL_ERROR", file=sys.stderr)
    raise SystemExit(2)

BANNER = (
    "-- deobfuscated by Arena Deobfuscations (Hercules)\n"
    "-- Static reconstruction; behavior and source equivalence are unverified.\n"
    "-- Any names inferred by the Renamer are reading aids, not recovered originals.\n\n"
)
MAX_INPUT_BYTES = 8 * 1024 * 1024


def fail(code: str) -> int:
    # Fixed protocol only; never echo submitted source or parser diagnostics.
    print(f"HERCULES_V1:ERROR={code}", file=sys.stderr)
    return 2


def result_error_code(error: str | None) -> str:
    message = str(error or "").lower()
    if "no vm or bytecodeencoder payload" in message:
        return "NO_PAYLOAD"
    if "decode vm payload" in message or "deserialize bytecode" in message:
        return "MALFORMED_VM"
    if "bytecodeencoder" in message and ("decode" in message or "parse" in message or "bytecode" in message):
        return "MALFORMED_BYTECODE"
    if "truncat" in message:
        return "TRUNCATED_PAYLOAD"
    return "INCOMPLETE"


def write_output(output_path: Path, content: str) -> bool:
    try:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
        fd = os.open(output_path, flags, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
        return True
    except OSError:
        return False


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) not in (2, 4) or (len(args) == 4 and args[2] not in (
        "--candidate-or-constants", "--partial-report", "--constants-report"
    )):
        return fail("USAGE")

    input_path, output_path = map(Path, args[:2])
    report_path = Path(args[3]) if len(args) == 4 else None
    try:
        resolved_input = input_path.resolve(strict=True)
        resolved_output = output_path.resolve()
        if resolved_input == resolved_output or (report_path and report_path.resolve() in {resolved_input, resolved_output}):
            return fail("USAGE")
        if report_path:
            # This primary implementation only returns source-mode results.
            # Remove stale artifacts from the former partial-report adapter.
            report_path.unlink(missing_ok=True)
            Path(str(report_path) + ".isolated.txt").unlink(missing_ok=True)
        if resolved_input.stat().st_size > MAX_INPUT_BYTES:
            return fail("INCOMPLETE")
        source = resolved_input.read_text(encoding="utf-8")
    except (OSError, UnicodeError, ValueError):
        return fail("INPUT")

    try:
        if not is_hercules(source):
            return fail("UNSUPPORTED_FORMAT")
        result = deobfuscate(source)
    except Exception:
        return fail("INTERNAL_ERROR")

    if not result.success or result.mode not in {"source", "decompiled"} or not str(result.output or "").strip():
        return fail(result_error_code(getattr(result, "error", None)))

    renamed, rename_map = rename_synthetic(str(result.output))
    rename_note = (
        "-- Automatic Renamer: synthetic identifiers normalized "
        f"({len(rename_map)} names; strings and comments preserved).\n"
    )
    recovered = BANNER + rename_note + renamed.lstrip("\ufeff\r\n")
    if len(recovered.encode("utf-8")) > MAX_INPUT_BYTES:
        return fail("INCOMPLETE")
    if not write_output(output_path, recovered):
        return fail("OUTPUT")

    print(f"HERCULES_V1:MODE={result.mode}")
    print(f"HERCULES_V1:RENAMER=automatic;names={len(rename_map)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
