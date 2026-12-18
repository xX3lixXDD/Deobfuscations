"""Decode arithmetic and serialization from an Obscura VM's own reader routines."""

from __future__ import annotations

import json
from itertools import islice
from pathlib import Path
import re
import sys

if Path(__file__).resolve().parent.name != "deobf":
    sys.path.insert(0, str(Path(__file__).resolve().parent / "deobf"))
from clean import decode_string, tokenize
from lupa.lua54 import LuaRuntime
from read_vm import lua_literal
from vm_history import BoundedHistory
from progress import emit


def function_end(source, start, tokens=None):
    stack = []
    offset = start if tokens is None else 0
    for item in tokenize(source[start:]) if tokens is None else tokens:
        if item.text == "`":
            raise ValueError("Unsupported backtick string in VM source")
        if item.kind != "name":
            continue
        token = item.text
        if token in ("function", "if", "repeat"):
            stack.append(token)
        elif token in ("for", "while"):
            stack.append("pending")
        elif token == "do":
            if stack and stack[-1] == "pending":
                stack[-1] = "loop"
            else:
                stack.append("do")
        elif token in ("end", "until"):
            stack.pop()
            if not stack:
                return offset + item.start + len(token)
    raise ValueError("Unterminated function")


def table_end(source, start):
    depth = 0
    for token in tokenize(source[start:]):
        if token.text == "`":
            raise ValueError("Unsupported backtick string in VM source")
        if token.kind in ("string", "comment"):
            continue
        if token.text == "{":
            depth += 1
        elif token.text == "}":
            depth -= 1
            if depth == 0:
                return start + token.start + len(token.text)
    raise ValueError("Unterminated prototype table")


def require(pattern, source, label, flags=0):
    match = re.search(pattern, source, flags)
    if match is None:
        raise ValueError("Unsupported VM reader: " + label)
    return match


class Profile:
    def __init__(self, source):
        self.source = source
        main_matches = list(
            re.finditer(r"local function (\w+)\((\w+),(\w+),\.\.\.\)", source)
        )
        self.main_start = main_matches[-1].start()
        self.main_end = function_end(source, self.main_start)
        self.main = source[self.main_start : self.main_end]
        self.argument = main_matches[-1][2]
        self.main_argument = self.argument
        key_start = source.rfind("local _SKRAW", 0, self.main_start)
        self.segment_start = source.rfind("return(function(...)", 0, key_start)
        self.segment = source[self.segment_start :]
        before = source[:key_start]
        modulus = require(
            r"local (\w+)=16777213 local (\w+)=(\d+) local (\w+)=(\d+)\s*$",
            before,
            "key modulus",
        )
        self.modulus_name = modulus[1]
        self.crypto_start = modulus.start()
        aliases_start = self.segment_start
        self.aliases = self._aliases(source[aliases_start : self.crypto_start])

        decoder_start = source.index("local function _kscore", key_start)
        self.crypto_end = source.index("end do local", decoder_start) + 3
        self.crypto = source[self.crypto_start : self.crypto_end]
        decoder = require(
            r"local function (\w+)\(c,ip,f\)", self.crypto, "affine decoder"
        )
        self.decoder_name = decoder[1]
        history = require(
            r"local _HC=\{\}do local (\w+)=(\d+) for _i=1,(\d+) do \1=\(\1\*\(\((\d+)\+_i\)%\w+\)\+_i\*(\d+)\+(\d+)\)%\w+ _HC\[_i\]=\1 end end",
            self.crypto,
            "history sequence",
        )
        self.history_parameters = tuple(int(history[i]) for i in range(2, 7))
        self.crypto = (
            self.crypto[: history.start()]
            + "local _HC=setmetatable({}, {__index=function(_,ip) return _history(ip) end}) "
            + self.crypto[history.end() :]
        )
        data = require(
            r"local (\w+)=" + re.escape(self.argument) + r"\.(\w+) local _CT=",
            self.main,
            "instruction field",
        )
        self.code_variable, self.code_field = data.groups()
        self.reader_start = data.start()
        reader = require(
            r"local function (\w+)\(ip\)local _fb=", self.main, "instruction reader"
        )
        self.reader_name = reader[1]
        self.reader_end = function_end(self.main, reader.start())
        self.reader = self.main[self.reader_start : self.reader_end]
        pid_variable = require(
            r"if (\w+)~=0 then", self.reader, "prototype ID variable"
        )[1]
        self.pid_field = require(
            r"local "
            + re.escape(pid_variable)
            + "="
            + re.escape(self.argument)
            + r"\.(\w+)",
            self.reader,
            "prototype ID",
        )[1]
        extra_variable = require(
            r"return \w+,\w+,\w+,(\w+) and \1\[ip\]",
            self.reader,
            "extra operand variable",
        )[1]
        self.extra_field = require(
            r"local "
            + re.escape(extra_variable)
            + "="
            + re.escape(self.argument)
            + r"\.(\w+)",
            self.reader,
            "extra operands",
        )[1]
        self.stride = int(
            require(
                r"local N=#" + re.escape(self.code_variable) + r"/(\d+)",
                self.main,
                "instruction width",
            )[1]
        )
        constants = require(
            r"local (\w+)="
            + re.escape(self.argument)
            + r"\.(\w+) local _LDR="
            + re.escape(self.argument)
            + r"\.(\w+) local (\w+)=\{\((\d+)\+(\d+)\)%256\}",
            self.main,
            "constant and rolling state",
        )
        (
            self.constant_variable,
            self.constant_field,
            self.reset_field,
            self.rolling_variable,
        ) = constants.groups()[:4]
        self.initial_rolling = (int(constants[5]) + int(constants[6])) % 256
        self.environment_offset = require(
            r"local (\w+)=\w+ if \1==nil then \1=0",
            self.main[constants.end() :],
            "environment offset",
        )[1]
        key_bytes = list(
            re.finditer(
                r"local \w+,\w+ do local \w+=\(getgenv and getgenv\(\)\)or _G or _ENV",
                self.main[: self.main.index("local _WSB")],
            )
        )
        if not key_bytes:
            raise ValueError("Missing constant key setup")
        self.constant_start = key_bytes[-1].start()
        constant_fn = require(
            r"local _z,_o=0,1 local function (\w+)\((\w+),ip\)",
            self.main,
            "constant reader",
        )
        self.constant_reader_name = constant_fn[1]
        self.constant_end = function_end(
            self.main,
            self.main.index("function " + constant_fn[1] + "(", constant_fn.start()),
        )
        self.constant_source = self.main[self.constant_start : self.constant_end]
        numeric_tag = require(
            r"(?:if|elseif) t==(\d+) then(?:(?!elseif t==).)*?return tonumber\(",
            self.constant_source,
            "numeric constant tag",
        )
        self.numeric_tag = int(numeric_tag[1])
        seed = require(
            r"local (\w+)=(-?\d+) (\w+)=\{\}local function (\w+)\(a,k\)",
            source[self.crypto_end : self.main_start],
            "string seed",
        )
        self.seed_variable, self.cache_variable, self.xor_name = (
            seed[1],
            seed[3],
            seed[4],
        )
        xor_start = (
            self.crypto_end
            + seed.end()
            - len("local function " + self.xor_name + "(a,k)")
        )
        self.xor_source = source[xor_start : function_end(source, xor_start)]
        children = require(
            r"local (\w+)="
            + re.escape(self.argument)
            + r"\.(\w+) local \w+;do local _n=#_PLL",
            self.main,
            "children field",
        )
        self.children_field = children[2]
        self.params_field = require(
            r"local _NP=\(" + re.escape(self.argument) + r"\.(\w+)-_fks",
            self.main,
            "parameter count",
        )[1]
        self.vararg_field = require(
            r"local _VA=\(\(" + re.escape(self.argument) + r"\.(\w+)-_fks",
            self.main,
            "varargs",
        )[1]
        self.box_field = require(
            r"local _PCP=" + re.escape(self.argument) + r"\.(\w+)",
            self.main,
            "boxed locals",
        )[1]
        splitting = require(
            r"local function _spl\(pt\)local _id=pt\.(\w+)", source, "split pages"
        )
        split_start = splitting.start()
        split_source = source[split_start : function_end(source, split_start)]
        self.split_field = splitting[1]
        self.tree_name = require(
            r"_spl\((\w+)\)end end", source[split_start:], "root prototype"
        )[1]
        literal = require(
            r"local "
            + re.escape(self.tree_name)
            + r"=\{"
            + re.escape(self.code_field)
            + "=",
            source[self.crypto_end : self.main_start],
            "root literal",
        )
        self.literal_start = self.crypto_end + literal.end() - len(self.code_field) - 2
        self.literal_end = table_end(source, self.literal_start)
        self.literal = source[self.literal_start : self.literal_end]
        native = require(
            r"if (\w+)\.(\w+) then local _nu=\1\.(\w+)",
            source[self.literal_end : self.main_start],
            "native capture fields",
        )
        self.native_field, self.capture_field = native[2], native[3]
        step = require(
            re.escape(self.rolling_variable)
            + r"\[1\]=\("
            + re.escape(self.rolling_variable)
            + r"\[1\]\*(\d+)\+_dop\*(\d+)\+\("
            + re.escape(self.rolling_variable)
            + r"\[1\]%257\)\*\(_dop%263\)\+(\d+)\)%16777213",
            self.main,
            "rolling step",
        )
        self.rolling_step = tuple(map(int, step.groups()))
        reset = require(
            re.escape(self.rolling_variable) + r"\[1\]=\((\d+)\+_dc\*(\d+)\)%256",
            self.main,
            "rolling reset",
        )
        self.rolling_reset = tuple(map(int, reset.groups()))
        mapping = require(
            r"=\w+\[(\w+)\[_dop%(\d+)\+1\]\]", self.main, "opcode permutation"
        )
        self.mapping_name, self.mapping_length = mapping[1], int(mapping[2])
        self.mapping_literal = require(
            r"local " + re.escape(self.mapping_name) + r"=(\{[^{}]+\})",
            source[self.crypto_end : self.literal_start],
            "opcode permutation literal",
        )[1]

    @staticmethod
    def _aliases(source):
        values = {}
        declarations = []
        for match in re.finditer(r'local (\w+)=(\w+)\[("(?:\\.|[^"\\])*")\]', source):
            alias, base, literal = match.groups()
            field = decode_string(literal).decode("ascii", errors="replace")
            if field in ("string", "table", "math"):
                value = field
            elif field == "select":
                value = "select"
            elif (
                base in values
                and values[base] in ("string", "table", "math")
                and re.fullmatch(r"[A-Za-z_]\w*", field)
            ):
                value = values[base] + "." + field
            else:
                continue
            values[alias] = value
            declarations.append(f"local {alias}={value}")

        char_alias = require(r"(\w+)=function\(n\)", source, "character lookup")[1]
        declarations.append(f"local {char_alias}=string.char")
        return "\n".join(declarations)


class ArithmeticReader:
    def __init__(self, profile, session_key):
        self.profile = profile
        seed, count, multiplier, increment, offset = profile.history_parameters
        self.history_seed = seed
        self.history_multiplier = multiplier
        self.history_increment = increment
        self.history_offset = offset
        self.history_limit = count
        self.history = BoundedHistory(seed, count, multiplier, increment, offset)
        self.lua = LuaRuntime(
            encoding=None,
            register_eval=False,
            register_builtins=False,
            max_memory=128 * 1024 * 1024,
        )
        environment = self.lua.table()
        self.lua.eval(
            b"function(e) e.math=math;e.string=string;e.table=table;e.tonumber=tonumber;e.type=type;e.next=next;e.pairs=pairs;e.ipairs=ipairs;e.select=select;e.setmetatable=setmetatable end"
        )(environment)
        environment[b"_history"] = self._history
        environment[b"getgenv"] = lambda: self.lua.table_from(
            {
                require(
                    r"_SKRAW=\w+ and \w+\.(\w+)", profile.crypto, "session key field"
                )[1].encode(): session_key.encode()
            }
        )
        environment[b"getfenv"] = environment[b"getgenv"]
        reader = (
            "function("
            + profile.argument
            + ") "
            + profile.reader
            + " return "
            + profile.reader_name
            + " end"
        )
        constants = (
            f"function({profile.argument},{profile.seed_variable}) local {profile.constant_variable}={profile.argument}.{profile.constant_field} "
            f"local {profile.rolling_variable}={{0}} local {profile.environment_offset}=0 "
            + profile.constant_source
            + f" return function(offset,ip,rolling) {profile.rolling_variable}[1]=rolling return {profile.constant_reader_name}(offset,ip) end end"
        )
        code = (
            profile.aliases
            + "\n"
            + profile.crypto
            + "\n"
            + f"local {profile.cache_variable}={{}}\n"
            + profile.xor_source
        )
        code += (
            "\nreturn {decode="
            + profile.decoder_name
            + ",fks=_fks,reader="
            + reader
            + ",constants="
            + constants
            + ",mapping="
            + profile.mapping_literal
            + "}"
        )
        self.code = code
        self.bounded = self.lua.eval(b"""function(fn, ...)
            local ticks=0
            debug.sethook(function()
                ticks=ticks+1
                if ticks>10000 then error("Arithmetic reader instruction limit") end
            end,"",1000)
            local result=table.pack(pcall(fn,...))
            debug.sethook()
            if not result[1] then error(result[2]) end
            return table.unpack(result,2,result.n)
        end""")
        compile_code = self.lua.eval(
            b'function(s,e) return assert(load(s,"arithmetic reader","t",e))() end'
        )
        self.api = self.bounded(compile_code, code.encode(), environment)
        self.mapping = list(self.api[b"mapping"].values())

    def _history(self, ip):
        return self.history(ip)

    def decode(self, value, ip, field):
        return int(self.bounded(self.api[b"decode"], value, ip, field))

    def fks(self, ip, position):
        return int(self.bounded(self.api[b"fks"], ip, position))


def load_tree(profile, arithmetic, split_blob):
    pages = {}
    position = 0
    while position < len(split_blob):
        if position + 6 > len(split_blob):
            raise ValueError("Truncated split page header")
        ident = int.from_bytes(split_blob[position : position + 3], "big")
        length = int.from_bytes(split_blob[position + 3 : position + 6], "big")
        position += 6
        if ident in pages or position + length > len(split_blob):
            raise ValueError("Invalid split page")
        pages[ident] = split_blob[position : position + length]
        position += length
    native_texts = []
    literal_parts = []
    cursor = 0
    literal_tokens = [token for token in tokenize(profile.literal) if token.kind != "comment"]
    for index in range(len(literal_tokens) - 2):
        field, equals, function = literal_tokens[index : index + 3]
        if (field.kind != "name" or field.text != profile.native_field
                or equals.text != "=" or function.text != "function"
                or function.start < cursor):
            continue
        end = function_end(profile.literal, function.start,
                           islice(literal_tokens, index + 2, None))
        native_texts.append(profile.literal[function.start : end])
        literal_parts.extend((profile.literal[cursor : function.start], "true"))
        cursor = end
    literal_parts.append(profile.literal[cursor:])
    # Native bodies are retained as source only. Replacing them with non-nil
    # markers avoids compiling Luau syntax (for example +=) in the Lua reader
    # and makes even closure instantiation unnecessary.
    compile_literal = arithmetic.lua.eval(
        b'function(s) return assert(load(s,"prototype literal","t",{}))() end'
    )
    literal = "".join(literal_parts)
    tree = arithmetic.bounded(compile_literal, ("return " + literal).encode())
    natives = iter(native_texts)
    prototypes = []

    def visit(table):
        native = table[profile.native_field.encode()] is not None
        ident = (
            f"native_{sum(item['native'] for item in prototypes)}"
            if native
            else int(table[profile.pid_field.encode()])
        )
        if table[profile.split_field.encode()] is not None:
            page = int(table[profile.split_field.encode()])
            if page not in pages:
                raise ValueError("Missing split page")
            table[profile.code_field.encode()] = pages[page]
        item = {"id": ident, "native": native, "table": table}
        if native:
            item["native_lua"] = next(natives)
        prototypes.append(item)
        children = table[profile.children_field.encode()]
        item["children"] = (
            [visit(child) for child in children.values()]
            if children is not None
            else []
        )
        return ident

    visit(tree)
    return prototypes


def decode_raw(source, session_key, split_blob):
    profile = Profile(source)
    arithmetic = ArithmeticReader(profile, session_key)
    prototypes = load_tree(profile, arithmetic, split_blob)
    for prototype in prototypes:
        if prototype["native"]:
            continue
        table = prototype["table"]
        reader = arithmetic.bounded(arithmetic.api[b"reader"], table)
        code = table[profile.code_field.encode()]
        count = len(code) // profile.stride
        rows = []
        extras = table[profile.extra_field.encode()]
        for ip in range(1, count + 1):
            values = arithmetic.bounded(reader, ip)
            rawop, a, b = [
                arithmetic.decode(values[field], ip, field) for field in range(3)
            ]
            if not 0 <= rawop < 16777213:
                raise ValueError(
                    f"Invalid decoded opcode {rawop} in {prototype['id']}:{ip}"
                )
            extra = extras[ip] if extras is not None else None
            rawextra = list(extra.values()) if extra is not None else None
            rows.append(
                {
                    "ip": ip,
                    "rawop": rawop,
                    "op": arithmetic.mapping[rawop % profile.mapping_length],
                    "a": a,
                    "b": b,
                    "extra": rawextra,
                    "decoded_extra": (
                        [
                            arithmetic.decode(value, ip, index + 3)
                            for index, value in enumerate(rawextra)
                        ]
                        if rawextra
                        else None
                    ),
                }
            )
        prototype["instructions"] = rows
    return profile, arithmetic, prototypes


def checksum(prototypes, profile):
    by_id = {prototype["id"]: prototype for prototype in prototypes}

    def visit(ident, state):
        prototype = by_id[ident]
        if prototype["native"]:
            return state
        for row in prototype["instructions"]:
            state = (state * 31 + row["rawop"]) % 2147483647
        for byte in prototype["table"][profile.constant_field.encode()]:
            state = (state * 31 + byte) % 2147483647
        for child in prototype["children"]:
            state = visit(child, state)
        return state

    return visit(prototypes[0]["id"], 0)


def attach_constants(arithmetic, prototypes, seed, constant_ops):
    profile = arithmetic.profile
    count = {"total": 0, "string": 0, "number": 0}
    for position, prototype in enumerate(prototypes, 1):
        emit("constants", position - 1, len(prototypes))
        if prototype["native"]:
            continue
        factory = arithmetic.bounded(
            arithmetic.api[b"constants"], prototype["table"], float(seed)
        )
        resets = set(prototype["table"][profile.reset_field.encode()].keys())
        rolling = profile.initial_rolling
        ra, rb = profile.rolling_reset
        ma, mb, mc = profile.rolling_step
        for row in prototype["instructions"]:
            ip = row["ip"]
            if ip in resets:
                rolling = (ra + ip * rb) % 256
            op = row["rawop"]
            rolling = (
                rolling * ma + op * mb + (rolling % 257) * (op % 263) + mc
            ) % 16777213
            row["rolling_state"] = rolling
            if row["op"] not in constant_ops:
                continue
            value = arithmetic.bounded(factory, row["a"], ip, rolling)
            if value is None:
                data = prototype["table"][profile.constant_field.encode()]
                tag = (data[row["a"] - 1] - arithmetic.fks(ip, 0)) % 256
                if tag == profile.numeric_tag:
                    raise ValueError(
                        f"Invalid numeric constant in prototype {prototype['id']}, instruction {ip}; "
                        "the VM environment seed or constant profile does not match"
                    )
            row["constant"] = {"lua": lua_literal(value)}
            count["total"] += 1
            if isinstance(value, bytes):
                row["constant"]["text"] = value.decode("utf-8", errors="replace")
                count["string"] += 1
            elif value is not None and not isinstance(value, bool):
                count["number"] += 1
    emit("constants", len(prototypes), len(prototypes))
    return count


def decode_native_strings(source, session_key, whole_source):
    numeric_runtime = LuaRuntime(encoding=None, register_eval=False, register_builtins=False)
    number = numeric_runtime.eval(b"tonumber")
    patterns = list(
        re.finditer(
            r"(\w+)=\(function\(\) local c=\{\} local bt=string.byte local ch=string.char local cc=table.concat.*?local _kp=ch\(([\d,]+)\)\.\._sk",
            whole_source,
        )
    )
    for definition in patterns:
        function_name = definition[1]
        prefix = bytes(map(int, definition[2].split(",")))

        def decrypt(literal):
            cipher = decode_string(literal)
            key = prefix + session_key.encode("ascii") + cipher[:1]
            state = list(range(256))
            j = 0
            for i in range(256):
                j = (j + state[i] + key[i % len(key)]) % 256
                state[i], state[j] = state[j], state[i]
            i = j = 0
            result = bytearray()
            for byte in cipher[1:]:
                i = (i + 1) % 256
                j = (j + state[i]) % 256
                state[i], state[j] = state[j], state[i]
                result.append((byte - state[(state[i] + state[j]) % 256]) % 256)
            return bytes(result)

        def replace(match):
            return lua_literal(decrypt(match[1]))

        wrappers = re.findall(
            r"(\w+)\s*=\s*function\((\w+)\)\s*return\s+tonumber\("
            + re.escape(function_name)
            + r"\(\2\)\)\s*end", whole_source,
        )
        for wrapper, _ in wrappers:
            source = re.sub(
                re.escape(wrapper) + r'\(("(?:\\.|[^"\\])*")\)',
                lambda match: "(" + lua_literal(number(decrypt(match[1]))) + ")", source,
            )

        source = re.sub(
            re.escape(function_name) + r'\(("(?:\\.|[^"\\])*")\)', replace, source
        )
    return source


def decode_vm(source, session_key, split_blob, seed):
    from adaptive_seed import expected_integrity
    from adaptive_opcodes import classify, normalize_rows

    if not re.fullmatch(r"[0-9a-fA-F]{48}", session_key):
        raise ValueError("Expected a 24-byte hexadecimal session key")
    emit("prototypes")
    profile, arithmetic, prototypes = decode_raw(source, session_key, split_blob)
    emit("integrity")
    integrity = checksum(prototypes, profile)
    expected = expected_integrity(source)
    if integrity != expected:
        raise ValueError(f"Prototype integrity mismatch: {integrity} != {expected}")
    emit("opcodes")
    opcodes = classify(source)
    emit("constants", 0, len(prototypes))
    stats = attach_constants(arithmetic, prototypes, seed, opcodes["constant_ops"])
    functions = []
    for position, prototype in enumerate(prototypes, 1):
        emit("functions", position - 1, len(prototypes))
        table = prototype["table"]
        pid = prototype["id"]
        captures = []
        descriptors = table[profile.capture_field.encode()]
        for index, descriptor in enumerate(descriptors.values() if descriptors else []):
            if prototype["native"]:
                captures.append([int(descriptor[1]), int(descriptor[2])])
            else:
                captures.append(
                    [
                        int(descriptor[1]) - arithmetic.fks(pid, 200 + 2 * index),
                        int(descriptor[2]) - arithmetic.fks(pid, 201 + 2 * index),
                    ]
                )
        fn = {
            "id": pid,
            "native": prototype["native"],
            "children": prototype["children"],
            "upvalues": captures,
        }
        functions.append(fn)
        if prototype["native"]:
            fn["native_lua"] = decode_native_strings(
                prototype["native_lua"], session_key, source
            )
            continue
        fn["params"] = (
            int(table[profile.params_field.encode()]) - arithmetic.fks(pid, 100)
        ) % 256
        fn["vararg"] = (
            int(table[profile.vararg_field.encode()]) - arithmetic.fks(pid, 101)
        ) % 256 == 1
        boxed = table[profile.box_field.encode()]
        fn["boxed_locals"] = list(boxed.values()) if boxed is not None else []
        fn["instructions"] = normalize_rows(prototype["instructions"], opcodes)
    emit("functions", len(prototypes), len(prototypes))
    return {
        "entry": functions[0]["id"],
        "functions": functions,
        "operands_normalized": True,
        "profile": "obscura-adaptive",
        "integrity": integrity,
        "seed": seed,
        "constant_counts": stats,
    }


def supports_profile(source):
    try:
        Profile(source)
    except (ValueError, IndexError):
        return False
    return True


def main():
    import argparse
    from adaptive_seed import derive_seed

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payload", type=Path)
    parser.add_argument("--key-file", type=Path, required=True)
    parser.add_argument("--split-file", type=Path, required=True)
    parser.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    source = args.payload.read_text(encoding="utf-8-sig")
    key = args.key_file.read_text(encoding="utf-8-sig").rsplit(":", 1)[-1].strip()
    blob = args.split_file.read_bytes()
    if blob.startswith(b"NAME:"):
        from read_vm import bytes_capture

        blob = bytes_capture(args.split_file)
    document = decode_vm(source, key, blob, derive_seed(source))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    print(
        f"Decoded {len(document['functions'])} functions; integrity {document['integrity']}"
    )


if __name__ == "__main__":
    main()
