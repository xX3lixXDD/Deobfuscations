"""Safe lexical renaming for Hercules decompiler output.

This is deliberately conservative: it only renames synthetic identifiers
(R0/R15, v0/v12, a1/a2) and never touches strings or comments. It does not
attempt to rename globals, Roblox APIs, table keys, or user identifiers.
"""
from __future__ import annotations
import re
from typing import Dict, Tuple

_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_SYNTHETIC = re.compile(r"(?:R|r|v|V|a|A)(\d+)$")
_RESERVED = {
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
    "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return",
    "then", "true", "until", "while",
}


def _scan_code(source: str):
    """Yield (kind, text) while protecting Lua strings/comments."""
    i, n = 0, len(source)
    while i < n:
        if source.startswith("--", i):
            j = source.find("\n", i)
            if j < 0: j = n
            yield "protected", source[i:j]
            i = j
        elif source[i] in "'\"":
            q, j = source[i], i + 1
            while j < n:
                if source[j] == "\\": j += 2; continue
                if source[j] == q: j += 1; break
                j += 1
            yield "protected", source[i:j]
            i = j
        elif source.startswith("[[", i):
            j = source.find("]]", i + 2)
            j = n if j < 0 else j + 2
            yield "protected", source[i:j]
            i = j
        else:
            j = i + 1
            while j < n and not source.startswith("--", j) and source[j] not in "'\"":
                if source.startswith("[[", j): break
                j += 1
            yield "code", source[i:j]
            i = j


def _mapping(source: str) -> Dict[str, str]:
    counts: Dict[str, int] = {}
    for kind, text in _scan_code(source):
        if kind != "code": continue
        for m in _IDENT.finditer(text):
            name = m.group(0)
            if name in _RESERVED: continue
            sm = _SYNTHETIC.fullmatch(name)
            if sm:
                counts[name] = counts.get(name, 0) + 1
    mapping = {}
    for old, count in sorted(counts.items(), key=lambda x: (x[0].lower(), x[0])):
        if count < 1: continue
        prefix = old[0].lower()
        label = {"r": "reg", "v": "var", "a": "arg"}.get(prefix, "var")
        mapping[old] = f"{label}_{int(old[1:])}"
    return mapping


def rename_synthetic(source: str) -> Tuple[str, Dict[str, str]]:
    """Rename synthetic identifiers without modifying strings/comments."""
    mapping = _mapping(source)
    if not mapping: return source, mapping
    out = []
    for kind, text in _scan_code(source):
        if kind == "protected":
            out.append(text)
        else:
            out.append(_IDENT.sub(lambda m: mapping.get(m.group(0), m.group(0)), text))
    return "".join(out), mapping
