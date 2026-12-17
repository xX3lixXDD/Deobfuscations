"""Lua string-literal helpers shared by static_core and dump_constants."""
import re

_ESC = {
    "a": 7, "b": 8, "f": 12, "n": 10, "r": 13, "t": 9, "v": 11,
    "\\": 92, '"': 34, "'": 39,
}
_STR_RE = re.compile(r'"((?:[^"\\]|\\.)*)"', re.S)
_LUA_WS = " \t\r\n\f\v"


def _is_dec(ch):
    # str.isdigit() is True for things like '²' which int() rejects, so test the range.
    return "0" <= ch <= "9"


def _is_hex(ch):
    return ("0" <= ch <= "9") or ("a" <= ch <= "f") or ("A" <= ch <= "F")


def unescape(body):
    """Decode the body of a Lua double-quoted string into bytes (Lua 5.1-5.3 escapes)."""
    out = bytearray()
    i = 0
    n = len(body)
    while i < n:
        c = body[i]
        if c != "\\":
            out.append(ord(c) & 255)
            i += 1
            continue
        i += 1
        if i >= n:
            break
        d = body[i]
        if _is_dec(d):
            j = i
            while j < n and j < i + 3 and _is_dec(body[j]):
                j += 1
            out.append(int(body[i:j]) & 255)
            i = j
        elif d == "x" and i + 2 < n and _is_hex(body[i + 1]) and _is_hex(body[i + 2]):
            out.append(int(body[i + 1:i + 3], 16))
            i += 3
        elif d == "z":
            i += 1
            while i < n and body[i] in _LUA_WS:
                i += 1
        elif d == "u" and i + 1 < n and body[i + 1] == "{":
            end = body.find("}", i + 2)
            if end < 0:
                break
            cp = int(body[i + 2:end], 16)
            out += chr(cp).encode("utf-8", "surrogatepass")
            i = end + 1
        elif d in "\r\n":
            out.append(10)
            i += 1
            if i < n and body[i] in "\r\n" and body[i] != d:
                i += 1
        else:
            out.append(_ESC.get(d, ord(d) & 255))
            i += 1
    return bytes(out)


def literals(src):
    """All double-quoted literals as (start, end, decoded bytes)."""
    return [(m.start(), m.end(), unescape(m.group(1))) for m in _STR_RE.finditer(src)]


def iter_literals(src):
    """Lazily yield (start, end, group_text) for double-quoted literals (no decoding)."""
    for m in _STR_RE.finditer(src):
        yield m.start(), m.end(), m.group(1)
