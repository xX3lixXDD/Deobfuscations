"""Bounded CLI for the static wYnFuscate constant-pool dumper."""
import argparse
import sys
import time
from pathlib import Path

from .core import MAX_EXPANDED_BYTES, MAX_POOL_RECORDS, MAX_SOURCE_BYTES, parse, record, solve_qe, stream

MAX_OUTPUT_BYTES = 16 * 1024 * 1024

_BACKSLASH = chr(92)
_LUA_QUOTE_TABLE = str.maketrans({
    chr(0x5C): _BACKSLASH * 2,
    chr(0x22): _BACKSLASH + '"',
    chr(0x0A): _BACKSLASH + "n",
    chr(0x0D): _BACKSLASH + "r",
    chr(0x09): _BACKSLASH + "t",
} | {
    chr(value): _BACKSLASH + "%03d" % value
    for value in range(256)
    if value < 32 and value not in (9, 10, 13) or value >= 127
})


class OutputLimitError(Exception):
    pass


def _lua_quote(s):
    return '"' + s.translate(_LUA_QUOTE_TABLE) + '"'


def _progress(enabled, stage):
    if enabled:
        sys.stdout.write("ZZ_PROGRESS_V1:%s\n" % stage)
        sys.stdout.flush()


def _error(code, message):
    sys.stderr.write("WYN_ERROR_V1:%s\n[!] %s\n" % (code, message))
    sys.stderr.flush()


def _parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Lua/Luau source file")
    parser.add_argument("output", type=Path, nargs="?", help="destination .lua file (defaults next to input)")
    parser.add_argument("--max-input-bytes", type=int, default=MAX_SOURCE_BYTES)
    parser.add_argument("--max-output-bytes", type=int, default=MAX_OUTPUT_BYTES)
    parser.add_argument("--max-buffer-bytes", type=int, default=MAX_EXPANDED_BYTES)
    parser.add_argument("--max-records", type=int, default=MAX_POOL_RECORDS)
    parser.add_argument("--progress-protocol", action="store_true")
    return parser


def run(argv):
    parser = _parser()
    if not argv or argv[0] in ("-h", "--help"):
        parser.print_help()
        return 0 if argv else 1
    try:
        args = parser.parse_args(argv)
    except SystemExit as error:
        return int(error.code or 0)

    max_input = min(args.max_input_bytes, MAX_SOURCE_BYTES)
    max_output = min(args.max_output_bytes, MAX_OUTPUT_BYTES)
    max_buffer = min(args.max_buffer_bytes, MAX_EXPANDED_BYTES)
    max_records = min(args.max_records, MAX_POOL_RECORDS)
    if min(max_input, max_output, max_buffer, max_records) < 1:
        _error("LIMIT_INVALID", "a configured static analysis limit is invalid")
        return 2

    src_path = args.input
    if not src_path.is_file() or src_path.is_symlink():
        _error("INPUT_NOT_FILE", "the input is not a regular file")
        return 1
    try:
        if src_path.stat().st_size > max_input:
            _error("INPUT_LIMIT", "input exceeds the static analysis size limit")
            return 2
        src = src_path.read_text(encoding="latin-1", errors="replace")
    except OSError:
        _error("INPUT_READ_FAILED", "the input could not be read")
        return 2

    dumped = args.output or src_path.with_name(src_path.stem + "_dumped.lua")
    if src_path.resolve() == dumped.resolve():
        _error("OUTPUT_PATH_INVALID", "input and output paths must differ")
        return 2

    t0 = time.monotonic()
    _progress(args.progress_protocol, "wynfuscate-parsing")
    try:
        p = parse(src, max_buffer_bytes=max_buffer, max_records=max_records)
    except SystemExit as error:
        _error("UNSUPPORTED_LAYOUT", str(error))
        return 2
    except (ValueError, IndexError, OverflowError) as error:
        _error("INVALID_POOL", str(error))
        return 2

    _progress(args.progress_protocol, "wynfuscate-key-search")
    try:
        found = solve_qe(p)
    except KeyboardInterrupt:
        _error("INTERRUPTED", "static key search was interrupted before output was written")
        return 130
    except (ValueError, IndexError, OverflowError, MemoryError) as error:
        _error("INVALID_POOL", str(error))
        return 2
    if found is None:
        _error("KEY_NOT_FOUND", "no validated constant-pool key was found")
        return 3

    qe, confirmations = found
    _progress(args.progress_protocol, "wynfuscate-decoding")
    written = 0

    def write_limited(output, text):
        nonlocal written
        encoded = text.encode("utf-8")
        if written + len(encoded) > max_output:
            raise OutputLimitError
        output.write(text)
        written += len(encoded)

    created = False
    try:
        with dumped.open("x", encoding="utf-8", newline="\n") as output:
            created = True
            write_limited(output, "-- Constant pool reconstructed by the static wYnFuscate dumper.\n")
            write_limited(output, "-- The submitted sample was parsed as data and never executed.\n\n")
            write_limited(output, "local VTlua_Constant = {\n")
            for index, le in enumerate(range(1, len(p.offsets) + 1)):
                n, data = record(p, le)
                decoded = stream(p, qe, le, n, data)
                if index:
                    write_limited(output, ",\n")
                write_limited(output, "    ")
                write_limited(output, _lua_quote(decoded.decode("latin-1")))
            write_limited(output, "\n}\n\nreturn VTlua_Constant\n")
    except OutputLimitError:
        if created:
            dumped.unlink(missing_ok=True)
        _error("OUTPUT_LIMIT", "the reconstructed constant pool exceeds the output size limit")
        return 4
    except OSError:
        if created:
            dumped.unlink(missing_ok=True)
        _error("OUTPUT_WRITE_FAILED", "the reconstructed constants could not be written")
        return 4
    except (ValueError, IndexError, OverflowError) as error:
        if created:
            dumped.unlink(missing_ok=True)
        _error("INVALID_POOL", str(error))
        return 2

    sys.stdout.write("[*] records: %d, buffer: %d bytes\n" % (len(p.offsets), len(p.buffer)))
    sys.stdout.write("[+] pool key qE = %d (%d confirmations)\n" % (qe, confirmations))
    sys.stdout.write("[+] constants: %d strings; output: %s\n" % (len(p.offsets), dumped.name))
    sys.stdout.write("[*] done in %.1fs\n" % (time.monotonic() - t0))
    return 0
