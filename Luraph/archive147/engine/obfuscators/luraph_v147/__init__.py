"""Luraph 14.7 envelope decoder and version-specific VM normalization."""
import os
import re
from pathlib import Path

from obfuscators.base import Obfuscator
from obfuscators.luraph_v15 import driver, restore_header_newline, vmmap
from obfuscators.luraph_v147.unpack import unpack, ascii85, decode_zstd_frame

HEADER = re.compile(r"Luraph Obfuscator v14\.7(?:\s|\[|$)")


def repeat_terminator(source, start, end):
    """Locate the real until token between the AST body and its condition.

    Comments may contain the word until (including long comments). Never use
    substring search here: replacing a comment instead corrupts valid inputs.
    """
    pos = start
    found = None
    while pos < end:
        if source[pos].isspace():
            pos += 1
            continue
        if source.startswith("--", pos):
            match = re.match(r"--\[(=*)\[", source[pos:end])
            if match:
                close = "]" + match.group(1) + "]"
                at = source.find(close, pos + match.end(), end)
                if at < 0:
                    raise ValueError("unterminated repeat comment")
                pos = at + len(close)
            else:
                at = source.find("\n", pos, end)
                pos = end if at < 0 else at + 1
            continue
        if found is None and source.startswith("until", pos) and (pos + 5 == end or not (source[pos + 5].isalnum() or source[pos + 5] == "_")):
            found = pos
            pos += 5
            continue
        raise ValueError("unexpected repeat terminator syntax")
    if found is None:
        raise ValueError("could not locate repeat terminator")
    return found


def normalize_loops(source, path):
    """repeat/until false and while true have identical infinite-loop semantics."""
    root = vmmap.load_ast(path)
    lines = source.split("\n")
    offsets = [0]
    for line in lines:
        offsets.append(offsets[-1] + len(line) + 1)
    edits = []
    def visit(node):
        if node.get("type") != "AstStatRepeat":
            return
        condition = vmmap.unwrap_group(node["condition"])
        if condition.get("type") != "AstExprConstantBool" or condition["value"]:
            return
        l, c, end_l, end_c = vmmap.loc(node)
        body_l, body_c, body_end_l, body_end_c = vmmap.loc(node["body"])
        cond_l, cond_c, cond_end_l, cond_end_c = vmmap.loc(node["condition"])
        start = offsets[l] + c
        cond_start = offsets[cond_l] + cond_c
        cond_end = offsets[cond_end_l] + cond_end_c
        tail_start = repeat_terminator(source, offsets[body_end_l] + body_end_c, cond_start)
        # Preserve comments and whitespace around the terminator. Only replace
        # the keywords and remove the literal/grouped false condition.
        edits.append((start, start + len("repeat"), "while true do "))
        edits.append((tail_start, tail_start + len("until"), "end "))
        edits.append((cond_start, cond_end, ""))
    vmmap.walk(root, visit)
    for start, end, replacement in sorted(edits, reverse=True):
        source = source[:start] + replacement + source[end:]
    return source


def lua_bytes(value):
    return '"' + ''.join('\\%03d' % byte for byte in value) + '"'


def encoding_cache(root):
    """Decode embedded Zstd buffers; the harness requires exact input bytes."""
    values = []
    def visit(node):
        if node.get("type") != "AstExprConstantString" or not node.get("value", "").startswith("LPH"):
            return
        try:
            packed = ascii85(node["value"])
            if packed.startswith(b"\x28\xb5\x2f\xfd"):
                decoded, frame_size = decode_zstd_frame(packed)
                values.append((packed, decoded))
                # Both forms occur in service calls: padded encoded bytes and
                # the precise frame. Derive the length without a second decode.
                if frame_size != len(packed):
                    values.append((packed[:frame_size], decoded))
        except (ValueError, OverflowError, EOFError):
            # Not every string beginning LPH is an encoded envelope.
            return
    vmmap.walk(root, visit)
    return values


def patch_watchdog(source, path):
    Path(path).write_bytes(source.encode("latin-1"))
    root = vmmap.load_ast(path)
    lines = source.split("\n")
    offsets = [0]
    for line in lines:
        offsets.append(offsets[-1] + len(line) + 1)
    edits = []
    def visit(node):
        if node.get("type") not in ("AstStatWhile", "AstStatRepeat", "AstStatFor", "AstStatForIn"):
            return
        body = node["body"]["body"]
        if not body:
            l, c, _, _ = vmmap.loc(node["body"])
        else:
            l, c, _, _ = vmmap.loc(body[0])
        edits.append(offsets[l] + c)
    vmmap.walk(root, visit)
    code = " __SPIN.n=__SPIN.n+1;if __SPIN.n>=__SPIN.step then __SPIN.f()end; "
    for offset in sorted(set(edits), reverse=True):
        source = source[:offset] + code + source[offset:]
    return source


class LuraphV147(Obfuscator):
    name = "luraph_v147"
    label = "Luraph v14.7"
    doc = "LURAPH-14.7.md"

    def detect(self, source):
        return 1.0 if HEADER.search(source[:500]) else 0.0

    def deobfuscate(self, job):
        source = restore_header_newline(job.source)
        if re.search(r"\.\.\.\s*\(\d+\s*(?:KB|MB|GB) left\)\s*$", source):
            raise ValueError("Incomplete input: the uploaded source ends with a truncation marker; missing bytes cannot be recovered")
        path = job.write(job.path(".v147-input.lua"), source, encoding="latin-1")
        root = vmmap.load_ast(path)
        decompressed = encoding_cache(root)
        if "Luraph decompression error:" in source:
            vm, bytecode = unpack(source, root)
            Path(job.path(".bytecode.bin")).write_bytes(bytecode)
            job.wrote(job.path(".bytecode.bin"))
            # Decoding the envelope is static. The VM and its buffer are then
            # analyzed by the isolated capture/lift backend, never live Roblox.
            source = "return (function(...)\n" + vm + "\nend)(buffer.fromstring(" + lua_bytes(bytecode) + "))"
            path = job.write(job.path(".v147-vm.lua"), source, encoding="latin-1")
        source = normalize_loops(source, path)
        job.source = source
        job.source_path = job.write(job.path(".v147-normalized.lua"), source, encoding="latin-1")
        job.spin_patch = lambda text: patch_watchdog(text, job.path(".v147-watchdog.lua"))
        job.spin_checks = 64
        job.tag_helpers = True
        # A fallback analysis is intentionally time-bounded per VM walk. It may
        # produce incomplete VM code and is never represented as recovered source.
        bounded = os.environ.get("ARENA_LURAPH_BOUNDED_LIFT") == "1"
        job.walk_seconds = 0.25 if bounded else max(1, float(job.args.timeout))
        if bounded:
            # Checkpoint the latest snapshot after discovery has run for a
            # while, then keep working until the worker's hard timeout.
            job.devirt_discovery_seconds = 5.0
            # If the optional live harness is enabled, bound each handshake and
            # request so a stalled session does not consume the whole retry.
            job.serve_timeout_seconds = 2.5
            job.devirt_checkpoint = os.path.join(os.getcwd(), "bounded-checkpoint.luau")
        def normalize_chunk(text):
            path = job.write(job.path(".v147-chunk.lua"), text, encoding="latin-1")
            return normalize_loops(text, path)
        job.normalize_chunk = normalize_chunk
        job.runtime_cfg = {"spin_trap": True, "chunk_min_bytes": 1,
                           "spin_step": 65536, "watchdog_budget": True, "no_luajit_bit": True,
                           "capture_standalone_root": True, "player_name": "ArenaPlayer"}
        if decompressed:
            job.runtime_cfg["encoding_decompressed"] = decompressed
        return driver.run(job)
