"""Decode Lua string escapes and format source without rewriting expressions.

Only whitespace and the spelling of quoted strings change. Optional luaparser
support supplies statement boundaries, while output always uses original tokens.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
import re


@dataclass(frozen=True)
class Token:
    kind: str
    text: str
    start: int


NUMBER = re.compile(
    r"(?:0[xX][0-9a-fA-F]+(?:\.(?!\.)[0-9a-fA-F]*)?(?:[pP][+-]?\d+)?"
    r"|0[bB][01]+"
    r"|(?:\d+(?:\.(?!\.)\d*)?|\.\d+)(?:[eE][+-]?\d+)?)"
)
NAME = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]*")
LONG_OPEN = re.compile(r"\[(=*)\[")
OPERATORS = (
    "...",
    "..=",
    "//=",
    "==",
    "~=",
    "<=",
    ">=",
    "::",
    "..",
    "//",
    "<<",
    ">>",
    "+=",
    "-=",
    "*=",
    "/=",
    "%=",
    "^=",
    "->",
)
ESCAPES = {
    "a": 7,
    "b": 8,
    "f": 12,
    "n": 10,
    "r": 13,
    "t": 9,
    "v": 11,
    "\\": 92,
    '"': 34,
    "'": 39,
}


def long_end(source: str, start: int) -> int | None:
    opening = LONG_OPEN.match(source, start)
    if not opening:
        return None
    closing = "]" + opening[1] + "]"
    end = source.find(closing, opening.end())
    if end < 0:
        raise ValueError(f"Unterminated long bracket at offset {start}")
    return end + len(closing)


def tokenize(source: str) -> list[Token]:
    tokens = []
    pos = 0
    while pos < len(source):
        char = source[pos]
        if char.isspace():
            pos += 1
            continue
        start = pos
        if source.startswith("--", pos):
            end = long_end(source, pos + 2)
            if end is None:
                end = source.find("\n", pos)
                if end < 0:
                    end = len(source)
            tokens.append(Token("comment", source[pos:end], pos))
            pos = end
            continue
        if char in "\"'":
            quote = char
            pos += 1
            while pos < len(source):
                if source[pos] == quote:
                    pos += 1
                    break
                if source[pos] == "\\":
                    pos += 1
                    if pos < len(source) and source[pos] == "\r":
                        pos += 1
                        if pos < len(source) and source[pos] == "\n":
                            pos += 1
                    else:
                        pos += 1
                else:
                    pos += 1
            else:
                raise ValueError(f"Unterminated string at offset {start}")
            tokens.append(Token("string", source[start:pos], start))
            continue
        if char == "[":
            end = long_end(source, pos)
            if end is not None:
                tokens.append(Token("long_string", source[pos:end], pos))
                pos = end
                continue
        match = NUMBER.match(source, pos)
        if match:
            tokens.append(Token("number", match[0], pos))
            pos = match.end()
            continue
        match = NAME.match(source, pos)
        if match:
            tokens.append(Token("name", match[0], pos))
            pos = match.end()
            continue
        operator = next((op for op in OPERATORS if source.startswith(op, pos)), char)
        tokens.append(Token("symbol", operator, pos))
        pos += len(operator)
    return tokens


def decode_string(literal: str) -> bytes:
    """Read a short Lua string, including greedy 1-3 digit decimal escapes."""
    result = bytearray()
    pos = 1
    stop = len(literal) - 1
    while pos < stop:
        char = literal[pos]
        pos += 1
        if char != "\\":
            result.extend(char.encode("utf-8"))
            continue
        char = literal[pos]
        pos += 1
        if char in ESCAPES:
            result.append(ESCAPES[char])
        elif char.isdigit() and char.isascii():
            end = pos
            while end < min(pos + 2, stop) and literal[end] in "0123456789":
                end += 1
            value = int(literal[pos - 1 : end])
            if value > 255:
                raise ValueError("Lua decimal escape exceeds 255")
            result.append(value)
            pos = end
        elif char == "x":
            result.append(int(literal[pos : pos + 2], 16))
            pos += 2
        elif char == "u" and literal[pos : pos + 1] == "{":
            end = literal.index("}", pos)
            result.extend(chr(int(literal[pos + 1 : end], 16)).encode("utf-8"))
            pos = end + 1
        elif char == "z":
            while pos < stop and literal[pos].isspace():
                pos += 1
        elif char in "\r\n":
            if char == "\r" and literal[pos : pos + 1] == "\n":
                pos += 1
            result.append(10)
        else:
            raise ValueError(f"Unsupported Lua escape {char!r}")
    return bytes(result)


def quote_bytes(value: bytes) -> str:
    out = ['"']
    named = {7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r"}
    for byte in value:
        if byte == 34:
            out.append('\\"')
        elif byte == 92:
            out.append("\\\\")
        elif byte in named:
            out.append(named[byte])
        elif 32 <= byte < 127:
            out.append(chr(byte))
        else:

            out.append(f"\\{byte:03d}")
    out.append('"')
    return "".join(out)


def statement_starts(source: str) -> set[int]:
    try:
        from luaparser import ast
    except ImportError:
        return set()
    tree = ast.parse(source)
    starts = set()
    for node in ast.walk(tree):
        if type(node).__name__ == "Block":
            for statement in node.body:
                token = statement.first_token
                if token is not None:
                    starts.add(token.start)
    return starts


def join_tokens(items: list[str]) -> str:
    result = []
    previous = ""
    spaced_call = {"if", "while", "until", "return", "and", "or", "not", "in"}
    for item in items:
        callable_prefix = (
            bool(NAME.fullmatch(previous))
            and previous not in spaced_call
            or previous in {")", "]", "}"}
        )
        compact = (
            item in {")", "]", ",", ";", ".", ":"}
            or previous in {"(", "[", ".", ":"}
            or item == "["
            or (item == "(" and callable_prefix)
        )

        if previous == "[" and item.startswith("["):
            compact = False
        if result and not compact:
            result.append(" ")
        result.append(item)
        previous = item
    return "".join(result)


def format_tokens(tokens: list[Token], starts: set[int], width: int = 120) -> str:
    lines = []
    line = []
    indent = 0
    line_indent = 0
    delimiters = []
    function_header = False

    def flush() -> None:
        nonlocal line, line_indent
        if line:
            lines.append("    " * line_indent + join_tokens(line))
            line = []
        line_indent = indent

    def append(text: str) -> None:
        nonlocal line_indent
        if not line:
            line_indent = indent
        line.append(text)

    before = {
        "local",
        "if",
        "elseif",
        "else",
        "for",
        "while",
        "repeat",
        "until",
        "return",
        "break",
    }
    for index, token in enumerate(tokens):
        text = token.text
        previous = tokens[index - 1].text if index else None
        following = tokens[index + 1].text if index + 1 < len(tokens) else None
        if token.kind == "comment":
            flush()
            append(text)
            flush()
            continue
        if token.start in starts or (token.kind == "name" and text in before):
            flush()
        if text == "do" and line and line[0] not in {"for", "while"}:
            flush()
        if token.kind == "name" and text in {"end", "until", "else", "elseif"}:
            flush()
            indent = max(0, indent - 1)
        if token.kind == "string":
            text = quote_bytes(decode_string(text))
        if text == "}":
            flush()
            indent = max(0, indent - 1)
        append(text)
        if token.kind == "name" and text == "function":
            function_header = True
        elif text in {"(", "[", "{"}:
            is_header = text == "(" and function_header
            delimiters.append((text, is_header))
            if is_header:
                function_header = False
            if text == "{":
                indent += 1
                if following != "}":
                    flush()
        elif text in {")", "]", "}"}:
            opening, is_header = delimiters.pop() if delimiters else (None, False)
            if is_header:
                indent += 1
                flush()
        elif token.kind == "name" and text in {"then", "do", "else", "repeat"}:
            indent += 1
            flush()
        elif text == ";":
            flush()
        elif text == "," and delimiters and delimiters[-1][0] == "{":
            flush()
        elif sum(map(len, line)) + len(line) + line_indent * 4 > width:

            flush()
    flush()
    return "\n".join(lines) + "\n"


def signature(tokens: list[Token]) -> list[tuple[str, str | bytes]]:
    return [
        (
            token.kind,
            decode_string(token.text) if token.kind == "string" else token.text,
        )
        for token in tokens
    ]


def clean_source(source: str, use_parser: bool = True, width: int = 120) -> str:
    tokens = tokenize(source)
    starts = statement_starts(source) if use_parser else set()
    result = format_tokens(tokens, starts, width)
    if signature(tokenize(result)) != signature(tokens):
        raise ValueError("Formatting changed the Lua token stream")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--fast", action="store_true", help="Skip optional AST statement boundaries"
    )
    parser.add_argument("--width", type=int, default=120)
    args = parser.parse_args()
    source = args.input.read_text(encoding="utf-8-sig")
    result = clean_source(source, use_parser=not args.fast, width=args.width)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(result, encoding="utf-8", newline="\n")
    print(f"Wrote {args.output} ({len(result)} characters)")


if __name__ == "__main__":
    main()
