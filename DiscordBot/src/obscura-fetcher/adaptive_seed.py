"""Derive environment and integrity constants from a generated Obscura VM."""

from collections import Counter
from pathlib import Path
import re
import sys

try:
    from clean import decode_string, tokenize
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent / "deobf"))
    from clean import decode_string, tokenize

from lupa.lua54 import LuaRuntime


def function_end(source: str, start: int) -> int:
    stack = []
    began = False
    for token in tokenize(source[start:]):
        if token.kind != "name":
            continue
        word = token.text
        if word == "function":
            stack.append(word)
            began = True
        elif began and word in ("if", "repeat"):
            stack.append(word)
        elif began and word in ("for", "while"):
            stack.append("pending_loop")
        elif began and word == "do":
            if stack[-1] == "pending_loop":
                stack[-1] = "loop"
            else:
                stack.append(word)
        elif began and word in ("end", "until"):
            stack.pop()
            if not stack:
                return start + token.start + len(word)
    raise ValueError("Unclosed VM function")


def seed_sections(source: str) -> dict:
    main = list(re.finditer(r"local function (\w+)\((\w+),(\w+),\.\.\.\)", source))
    if not main:
        raise ValueError("Missing VM interpreter function")
    main = main[-1]
    end = function_end(source, main.start())
    factory = re.match(r"\s*\w+=function\(", source[end:])
    if factory:
        end = function_end(source, end + factory.start())
    final = [
        match
        for match in re.finditer(
            r"local (\w+),(\w+)="
            + re.escape(main[1])
            + r",(\w+);return \1\(\2,\{\},\.\.\.\)",
            source,
        )
        if match.start() > end
    ]
    if final:
        finish = final[-1].start()
    else:
        invocation = re.search(
            r"return\s+[A-Za-z_]\w*(?:\[\d+\])?"
            r"\(\s*\w+\s*,\s*\{\s*\}"
            r"(?:\s*,\s*\.\.\.)?\s*\)"
            r"(?:\s*\(\s*\.\.\.\s*\))?\s*end\)\(\.\.\.\)\s*$",
            source,
        )
        finish = invocation.start() if invocation else -1
    if finish <= end:
        raise ValueError("Missing final VM invocation")
    body = source[end:finish]
    seed_match = re.search(
        r"local _WSB do local _s=\((\w+)\+\d+\)%1099511627776",
        source[main.start() : end],
    )
    if seed_match is None:
        raise ValueError("Missing string environment seed")
    seed_name = seed_match[1]
    initials = list(
        re.finditer(
            r"local "
            + re.escape(seed_name)
            + r"=(-?\d+)\s+\w+=\{\}local function \w+\(a,k\)",
            source[: main.start()],
        )
    )
    if not initials:
        raise ValueError("Missing environment seed initializer")
    initial = initials[-1]
    pairs = Counter(re.findall(r'\b(\w+)\[(\w+)\("', body))
    if not pairs:
        raise ValueError("Missing environment probes")
    environment, decoder = pairs.most_common(1)[0][0]
    delta = re.search(
        re.escape(seed_name)
        + r"="
        + re.escape(seed_name)
        + r"\+\((\w+)-(\w+)\)if \1~=\2 then",
        body,
    )
    if delta is None:
        raise ValueError("Missing integrity contribution")
    actual, expected = delta.groups()
    checksum = re.search(
        r"local " + re.escape(actual) + r"=(\w+)\((\w+),0\)", body[: delta.start()]
    )
    if checksum is None:
        raise ValueError("Missing prototype checksum")
    expected_code = body[checksum.end() : delta.start()] + "\nreturn " + expected
    body = body[: checksum.start()] + "local " + actual + "=0 " + body[checksum.end() :]
    body = body.replace(delta[0], seed_name + "=" + seed_name + "+0 if false then", 1)
    libraries = []
    for match in re.finditer(
        r"local (\w+)=" + re.escape(environment) + r'\[("(?:\\.|[^"\\])*")\]',
        source[: main.start()],
    ):
        if decode_string(match[2]) in (b"string", b"table"):
            libraries.append(match[1])
    return {
        "seed_name": seed_name,
        "initial_seed": int(initial[1]),
        "environment": environment,
        "decoder": decoder,
        "libraries": libraries,
        "body": body,
        "expected_code": expected_code,
    }


def evaluate_arithmetic(source: str) -> int:
    runtime = LuaRuntime(
        encoding=None,
        register_eval=False,
        register_builtins=False,
        max_memory=64 * 1024 * 1024,
    )
    evaluate = runtime.eval(b"""function(source)
        local environment = {
            math=math, string=string, table=table, pcall=pcall, error=error,
            type=type, tonumber=tonumber, tostring=tostring, pairs=pairs,
            ipairs=ipairs, next=next, select=select, setmetatable=setmetatable
        }
        local chunk, message = load(source, "environment_seed", "t", environment)
        if not chunk then error(message) end
        local ticks = 0
        debug.sethook(function()
            ticks = ticks + 1
            if ticks > 4000 then error("Environment seed instruction limit") end
        end, "", 1000)
        local ok, result = pcall(chunk)
        debug.sethook()
        if not ok then error(result) end
        return result
    end""")
    result = evaluate(source.encode("utf-8"))
    if not isinstance(result, (float, int)) or int(result) != result:
        raise ValueError("Nonintegral environment constant")
    return int(result)


def expected_integrity(source: str) -> int:
    return evaluate_arithmetic(seed_sections(source)["expected_code"])


def derive_seed(source: str) -> int:
    parts = seed_sections(source)
    header = "\n".join(
        (
            f"local {parts['seed_name']}={parts['initial_seed']}.0",
            "local function ignored(...) return false,nil end",
            f"local {parts['environment']}=setmetatable({{}}, {{__index=function() return ignored end}})",
            f"local function {parts['decoder']}(s) return s end",
            *(f"local {name}={{}}" for name in parts["libraries"]),
        )
    )
    return evaluate_arithmetic(
        header + "\n" + parts["body"] + "\nreturn " + parts["seed_name"]
    )


if __name__ == "__main__":
    for path in sys.argv[1:]:
        source = Path(path).read_text(encoding="utf-8-sig")
        print(path, "expected", expected_integrity(source), "seed", derive_seed(source))
