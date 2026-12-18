"""Extract Obscura's custom Base85 Lua wrapper without running its code."""

import argparse
import hashlib
import json
from pathlib import Path
import re


def decode_base85(encoded: str, alphabet: str) -> bytes:
    if len(alphabet) != 85 or len(set(alphabet)) != 85:
        raise ValueError("Base85 alphabet must contain 85 distinct characters")
    lookup = {character: value for value, character in enumerate(alphabet)}
    values = [lookup[character] for character in encoded if character in lookup]
    if len(values) % 5 == 1:
        raise ValueError("Truncated Base85 group")
    decoded = bytearray()
    for offset in range(0, len(values), 5):
        group = values[offset : offset + 5]
        value = 0
        for digit in group + [84] * (5 - len(group)):
            value = value * 85 + digit
        decoded.extend((value & 0xFFFFFFFF).to_bytes(4, "big")[: len(group) - 1])
    return bytes(decoded)


def unpack(source: str) -> list[bytes]:

    alphabets = re.findall(r'\b(\w+)\s*=\s*"([^"\\\r\n]{85})"', source)
    for name, alphabet in alphabets:
        if len(set(alphabet)) != 85:
            continue
        lookup = re.search(
            r"(\w+)\s*\[\s*\w+\(\s*" + re.escape(name) + r"\s*,\s*\w+\)\s*\]",
            source,
        )
        if not lookup:
            continue
        decoder = re.search(
            r"\b(\w+)\s*=\s*function\(\w+\)(?:(?!\bend\b).){0,500}"
            + re.escape(lookup[1])
            + r"\[",
            source,
        )
        if not decoder:
            continue
        literals = re.findall(
            r"\b" + re.escape(decoder[1]) + r'\("([^"\\]*)"\)',
            source,
        )
        if literals:
            return [decode_base85(literal, alphabet) for literal in literals]
    raise ValueError("No supported Obscura Base85 wrapper found")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument(
        "output", type=Path, help="Write the largest extracted Lua chunk here"
    )
    parser.add_argument(
        "--all", type=Path, help="Also save every embedded Lua chunk and its hashes"
    )
    args = parser.parse_args()
    chunks = unpack(args.input.read_text(encoding="utf-8-sig"))
    main_chunk = max(chunks, key=len)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(main_chunk)
    if args.all:
        args.all.mkdir(parents=True, exist_ok=True)
        manifest = []
        for index, chunk in enumerate(chunks):
            name = f"chunk_{index:02d}.lua"
            (args.all / name).write_bytes(chunk)
            manifest.append(
                {
                    "file": name,
                    "bytes": len(chunk),
                    "sha256": hashlib.sha256(chunk).hexdigest(),
                }
            )
        (args.all / "manifest.json").write_text(
            json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
        )
    print(
        f"Extracted {len(chunks)} chunks; main chunk {len(main_chunk)} bytes -> {args.output}"
    )


if __name__ == "__main__":
    main()
