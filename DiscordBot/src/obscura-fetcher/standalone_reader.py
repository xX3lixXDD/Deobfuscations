"""Read self-contained Obscura VMs without invoking their interpreters.

These builds carry their instruction pages, arithmetic keys and prototype
metadata in the source. Only the isolated arithmetic/constant readers and
prototype literal are evaluated, with memory and instruction limits.
"""

import re

from lupa.lua54 import LuaRuntime

from adaptive_reader import Profile as SessionProfile, function_end, table_end, require
from adaptive_seed import evaluate_arithmetic
from adaptive_opcodes import (
    arithmetic_maps,
    classify_body,
    normalize_rows,
    replace_names,
    strip_junk,
)
from read_vm import lua_literal
from vm_history import BoundedHistory
from progress import emit


class Profile:
    def __init__(self, source, *, bootstrap=False):
        if "local _SKRAW" in source:
            raise ValueError("Not a standalone VM")
        self.source = source
        main = list(re.finditer(r"local function (\w+)\((\w+),(\w+),\.\.\.\)", source))
        if not main:
            raise ValueError("Missing standalone VM interpreter")
        main = main[-1]
        self.main_start, self.main_end = main.start(), function_end(
            source, main.start()
        )
        self.main = source[self.main_start : self.main_end]
        self.argument, self.upvalues = main[2], main[3]
        modulus = require(
            r"local (\w+)=16777213 local (\w+)=(\d+) local (\w+)=(\d+)"
            + (r" local function \w+\(ip,f\)" if bootstrap else r" local _NST="),
            source,
            "static arithmetic",
        )
        self.crypto_start = modulus.start()
        decoder = require(
            r"local function (\w+)\(c,ip,f\)",
            source[self.crypto_start :],
            "affine decoder",
        )
        decoder_start = self.crypto_start + decoder.start()
        self.decoder = decoder[1]
        self.crypto_end = function_end(source, decoder_start)
        self.crypto = source[self.crypto_start : self.crypto_end]
        if bootstrap:
            # This older, nested bootstrap has no history/session cipher. Its
            # complete affine reader must be arithmetic-only before any
            # of it is admitted to the isolated reader environment.
            if "_NST" in source or "_HC" in source:
                raise ValueError("Not a static affine bootstrap")
            m, a, _, b, multiplier = modulus.groups()
            affine_prefix = (
                rf"local {m}=16777213 local {a}=\d+ local {b}=\d+ "
                rf"local function (\w+)\(ip,f\)return\({a}\+ip\*\d+\+f\*\d+\+ip\*f\*\d+\)%{m} end "
                rf"local function (\w+)\(ip,f\)return\(\d+\+ip\*\d+\+f\*\d+\+ip\*f\*\d+\)%{m} end "
            )
            double_affine = affine_prefix + (
                rf"local function {self.decoder}\(c,ip,f\)local t=\(\(\(c-\2\(ip,f\)\)%{m}\+{m}\)%{m}\*\d+\)%{m} "
                rf"return\(\(\(t-\1\(ip,f\)\)%{m}\+{m}\)%{m}\*{multiplier}\)%{m} end"
            )
            single_affine = affine_prefix + (
                rf"local function {self.decoder}\(c,ip,f\)"
                rf"return\(\(\(c-\1\(ip,f\)\)%{m}\+{m}\)%{m}\*{multiplier}\)%{m} end"
            )
            if not (re.fullmatch(double_affine, self.crypto)
                    or re.fullmatch(single_affine, self.crypto)):
                raise ValueError("Unsupported static bootstrap arithmetic")
            self.history = None
        else:
            history = require(
                r"local _HC=\{\}do local (\w+)=(\d+) for _i=1,(\d+) do \1=\(\1\*\(\((\d+)\+_i\)%\w+\)\+_i\*(\d+)\+(\d+)\)%\w+ _HC\[_i\]=\1 end end",
                self.crypto,
                "history sequence",
            )
            self.history = tuple(int(history[i]) for i in range(2, 7))
            self.crypto = (
                self.crypto[: history.start()]
                + "local _HC=setmetatable({}, {__index=function(_,ip)return _history(ip)end}) "
                + self.crypto[history.end() :]
            )
        self.aliases = SessionProfile._aliases(source[: self.crypto_start])
        data = require(
            r"local (\w+)="
            + self.argument
            + r"\.(\w+) local (\w+)="
            + self.argument
            + r"\.(\w+) local (\w+)="
            + self.argument
            + r"\.(\w+) local function (\w+)\(ip\)",
            self.main,
            "instruction reader",
        )
        (
            self.code_variable,
            self.code_field,
            self.extra_variable,
            self.extra_field,
            _,
            self.pid_field,
            self.reader_name,
        ) = data.groups()
        self.reader = self.main[
            data.start() : function_end(
                self.main, self.main.index("local function " + self.reader_name + "(")
            )
        ]
        self.stride = int(
            require(
                r"local N=#" + self.code_variable + r"/(\d+)",
                self.main,
                "instruction width",
            )[1]
        )
        constants = require(
            r"local (\w+)="
            + self.argument
            + r"\.(\w+) local _LDR="
            + self.argument
            + r"\.(\w+) local (\w+)=\((\d+)\+(\d+)\)%256 local (\w+)=(\w+) if",
            self.main,
            "scalar constant reader",
        )
        self.constant_variable, self.constant_field, self.reset_field, self.rolling = (
            constants.groups()[:4]
        )
        self.initial_rolling = (int(constants[5]) + int(constants[6])) % 256
        self.environment_offset = constants[7]
        string_reader = require(
            r"local function (\w+)\((\w+),(\w+),ip\)", self.main, "string reader"
        )
        constant_reader = require(
            r"local _z,_o=0,1 local function (\w+)\((\w+),ip\)",
            self.main,
            "constant reader",
        )
        self.constant_reader = constant_reader[1]
        self.constants = self.main[
            string_reader.start() : function_end(
                self.main,
                self.main.index("local function " + self.constant_reader + "("),
            )
        ]
        self.numeric_tag = int(
            require(
                r"(?:if|elseif) t==(\d+) then(?:(?!elseif t==).)*?return tonumber\(",
                self.constants,
                "numeric string tag",
            )[1]
        )
        string_body = self.main[
            string_reader.start() : function_end(self.main, string_reader.start())
        ]
        self.seed_name = require(r"\(\((\w+)\*\d+\+", string_body, "string seed")[1]
        initial = require(
            r"local "
            + self.seed_name
            + r"=(-?\d+) local (\w+)=\{\}local function (\w+)\(a,k\)",
            source[: self.main_start],
            "string initializer",
        )
        self.initial_seed, self.cache, self.xor = (
            int(initial[1]),
            initial[2],
            initial[3],
        )
        xor_start = source.index("local function " + self.xor + "(", initial.start())
        self.xor_source = source[xor_start : function_end(source, xor_start)]
        self.children_variable, self.children_field = require(
            r"local (\w+)="
            + self.argument
            + r"\.(\w+) local (\w+)=\{\}local (\w+)=\{\}local (\w+)=",
            self.main,
            "child prototypes",
        ).groups()[:2]
        self.params_field = require(
            r"local _NP=" + self.argument + r"\.(\w+)", self.main, "parameters"
        )[1]
        self.vararg_field = require(
            r"local _VA=" + self.argument + r"\.(\w+)", self.main, "varargs"
        )[1]
        self.capture_field = require(
            r"local (\w+)="
            + self.children_variable
            + r"\[a\+1\]local \w+=\{\}local \w+=\1\.(\w+)",
            self.main,
            "capture descriptors",
        )[2]
        self.tree_name = require(
            r"local (\w+)=\{" + self.code_field + "=",
            source,
            "root prototype",
        )[1]
        literal = require(
            r"local " + self.tree_name + r"=(\{)", source, "prototype literal"
        )
        self.literal = source[literal.start(1) : table_end(source, literal.start(1))]
        mapping = require(r"=\w+\[(\w+)\[_dop\]\]", self.main, "opcode mapping")
        self.mapping_name = mapping[1]
        self.mapping_literal = require(
            r"local " + self.mapping_name + r"=(\{[^{}]+\})",
            source[: literal.start()],
            "opcode mapping literal",
        )[1]
        step = require(
            self.rolling
            + r"=\("
            + self.rolling
            + r"\*(\d+)\+_dop\*(\d+)\+\("
            + self.rolling
            + r"%257\)\*\(_dop%263\)\+(\d+)\)%16777213",
            self.main,
            "rolling step",
        )
        self.rolling_step = tuple(map(int, step.groups()))
        self.rolling_reset = tuple(
            map(
                int,
                require(
                    self.rolling + r"=\((\d+)\+_dc\*(\d+)\)%256",
                    self.main,
                    "rolling reset",
                ).groups(),
            )
        )


def supports_profile(source):
    """Recognize the static reader layout without evaluating any Lua."""
    if "local _SKRAW" in source or "local _NST=" not in source:
        return False
    try:
        Profile(source)
    except (ValueError, IndexError):
        return False
    return True


def seed_parts(profile):
    """Evaluate checksum arithmetic and the VM's default environment probes."""
    source = profile.source
    finish = source.rfind("return ")
    body = source[profile.main_end : finish]
    seed = profile.seed_name
    delta = require(
        seed + "=" + seed + r"\+\((\w+)-(\w+)\)if \1~=\2 then",
        body,
        "integrity contribution",
    )
    actual, expected = delta.groups()
    check = require(
        r"local " + actual + r"=(\w+)\((\w+),0\)",
        body[: delta.start()],
        "prototype checksum",
    )
    expected_code = body[check.end() : delta.start()] + "\nreturn " + expected
    body = body[: check.start()] + "local " + actual + "=0 " + body[check.end() :]
    body = body.replace(delta[0], seed + "=" + seed + "+0 if false then", 1)
    environment, decoder = require(
        r"local \w+=(\w+)\[(\w+)\(\"", body, "environment probes"
    ).groups()
    libraries = re.findall(
        r"local (\w+)=" + environment + r'\["(?:\\.|[^"\\])*"\]',
        source[: profile.crypto_start],
    )
    header = f"local {seed}={profile.initial_seed}.0 local function ignored(...)return false,nil end local {environment}=setmetatable({{}},{{__index=function()return ignored end}}) local function {decoder}(s)return s end "
    header += " ".join("local " + name + "={}" for name in libraries)
    return evaluate_arithmetic(expected_code), evaluate_arithmetic(
        header + "\n" + body + "\nreturn " + seed
    )


class Arithmetic:
    def __init__(self, profile):
        self.profile = profile
        self.history = BoundedHistory(*profile.history) if profile.history else None
        self.lua = LuaRuntime(
            encoding=None,
            register_eval=False,
            register_builtins=False,
            max_memory=128 * 1024 * 1024,
        )
        environment = self.lua.table()
        self.lua.eval(
            b"function(e)e.math=math;e.string=string;e.table=table;e.tonumber=tonumber;e.type=type;e.setmetatable=setmetatable end"
        )(environment)
        if profile.history is not None:
            environment[b"_history"] = self._history
        self.bounded = self.lua.eval(b"""function(fn,...)
            local ticks=0
            debug.sethook(function()ticks=ticks+1 if ticks>10000 then error("Standalone reader instruction limit")end end,"",1000)
            local r=table.pack(pcall(fn,...)) debug.sethook()
            if not r[1] then error(r[2])end return table.unpack(r,2,r.n)
        end""")
        constants = (
            f"function({profile.argument},{profile.seed_name}) local {profile.constant_variable}={profile.argument}.{profile.constant_field} local {profile.rolling}=0 local {profile.environment_offset}=0 local {profile.cache}={{}} "
            + profile.constants
            + f" return function(offset,ip,rolling){profile.rolling}=rolling return {profile.constant_reader}(offset,ip)end end"
        )
        code = profile.aliases + "\n" + profile.crypto + "\n" + profile.xor_source
        code += (
            f"\nreturn {{decode={profile.decoder},reader=function({profile.argument}) "
            + profile.reader
            + f" return {profile.reader_name} end, constants="
            + constants
            + ",mapping="
            + profile.mapping_literal
            + "}"
        )
        compiler = self.lua.eval(
            b'function(s,e)return assert(load(s,"standalone arithmetic","t",e))()end'
        )
        self.api = self.bounded(compiler, code.encode(), environment)

    def _history(self, ip):
        return self.history(ip)


def handlers(profile, used):
    main = profile.main
    state = require(
        r"local (\w+)=\{ip=1,sp=0\}local (\w+)=\{\}local function (\w+)\(v\)",
        main,
        "stack state",
    )
    state_name, stack, push = state.groups()
    locals_name, forstate = require(
        r"local "
        + profile.children_variable
        + r"=\w+\.\w+ local (\w+)=\{\}local (\w+)=\{\}",
        main,
        "locals frame",
    ).groups()
    group = require(
        r"local function (\w+)\(\)local \w+,n=\{\},0 local p=", main, "result groups"
    )[1]
    pop = require(
        r"local function (\w+)\(\)local p=" + state_name + r"\.sp;", main, "stack pop"
    )[1]
    marker = require(r"while p>0 and \w+\[p\]~=(\w+)", main, "group marker")[1]
    nil = require(
        r"if v==nil then " + stack + r"\[" + state_name + r"\.sp\]=(\w+)",
        main,
        "nil sentinel",
    )[1]
    varargs = require(r"local (\w+) if _VA then", main, "vararg frame")[1]
    environment = require(
        r"return\(function\(\.\.\.\)local (\w+)=\(function",
        profile.source,
        "environment",
    )[1]
    replacements = {
        state_name: "STATE",
        stack: "STACK",
        push: "PUSH",
        locals_name: "LOCALS",
        forstate: "FORSTATE",
        group: "GROUP",
        pop: "POP",
        marker: "MARKER",
        nil: "NIL",
        varargs: "VARARGS",
        environment: "ENV",
        profile.children_variable: "CHILDREN",
        profile.upvalues: "UPVALUES",
        profile.constant_reader: "CONSTANT",
    }
    definitions = {
        m[1]: int(m[2])
        for m in re.finditer(
            r"local (\w+)=(\d+)\b", profile.source[: profile.main_start]
        )
    }
    result = {}
    for match in re.finditer(r"\w+\[([A-Za-z_]\w*|\d+)\]=function\(([^)]*)\)", main):
        ident = int(match[1]) if match[1].isdigit() else definitions.get(match[1])
        if ident not in used:
            continue
        start = main.index("function", match.start())
        body = main[match.end() : function_end(main, start) - 3]
        body = replace_names(body, replacements)
        continuation = body.find("if STATE.ip>STATE.N then")
        if continuation >= 0:
            body = body[:continuation]
        decoder = re.search(r"a=\(\(a-(\d+)-ip\*(\d+)\)%(\d+)\*(\d+)\)%(\d+)", body)
        if decoder:
            body = body[: decoder.start()] + body[decoder.end() :]
        body = strip_junk(body)
        try:
            if re.fullmatch(r"\s*LOCALS\[a\]=\{\}\s*", body):
                operations = [(33, "a", "b")]
            else:
                operations = classify_body(body)
        except ValueError as error:
            raise ValueError(f"Standalone handler {ident}: {error}") from error
        result[ident] = {
            "ops": operations,
            "a_decoder": None,
            "ip_decoder": list(map(int, decoder.groups())) if decoder else None,
            "body": body,
        }
    if used != set(result):
        raise ValueError(
            "Missing standalone opcode handlers: " + str(used - set(result))
        )
    binary, unary = arithmetic_maps(profile.source)
    return {
        "handlers": result,
        "binary": binary,
        "unary": unary,
        "constant_ops": [
            op
            for op, row in result.items()
            if any(item[0] in (13, 29, 38) for item in row["ops"])
        ],
    }


def decode_vm(source, *, bootstrap=False):
    emit("prototypes")
    profile = Profile(source, bootstrap=bootstrap)
    expected, seed = (None, profile.initial_seed) if bootstrap else seed_parts(profile)
    arithmetic = Arithmetic(profile)
    compiler = arithmetic.lua.eval(
        b'function(s)return assert(load(s,"standalone prototypes","t",{}))()end'
    )
    tree = arithmetic.bounded(compiler, ("return " + profile.literal).encode())
    prototypes = []
    used = set()
    integrity = 0

    def visit(table):
        nonlocal integrity
        ident = len(prototypes) if bootstrap else int(table[profile.pid_field.encode()])
        reader = arithmetic.bounded(arithmetic.api[b"reader"], table)
        code = table[profile.code_field.encode()]
        if len(code) % profile.stride:
            raise ValueError("Truncated standalone instructions")
        extras = table[profile.extra_field.encode()]
        rows = []
        for ip in range(1, len(code) // profile.stride + 1):
            raw = arithmetic.bounded(reader, ip)
            op, a, b = [
                int(
                    arithmetic.bounded(arithmetic.api[b"decode"], raw[field], ip, field)
                )
                for field in range(3)
            ]
            physical = arithmetic.api[b"mapping"][op]
            if physical is None or physical is False:
                raise ValueError("Invalid standalone opcode mapping")
            used.add(int(physical))
            integrity = (integrity * 31 + op) % 2147483647
            extra = extras[ip] if extras is not None else None
            rawextra = (
                [extra[i] for i in range(1, len(extra) + 1)]
                if extra is not None
                else None
            )
            rows.append(
                {
                    "ip": ip,
                    "rawop": op,
                    "op": int(physical),
                    "a": a,
                    "b": b,
                    "extra": rawextra,
                    "decoded_extra": (
                        [
                            int(
                                arithmetic.bounded(
                                    arithmetic.api[b"decode"], v, ip, i + 3
                                )
                            )
                            for i, v in enumerate(rawextra)
                        ]
                        if rawextra
                        else None
                    ),
                }
            )
        item = {
            "id": ident,
            "native": False,
            "table": table,
            "instructions": rows,
            "children": [],
        }
        prototypes.append(item)
        children = table[profile.children_field.encode()]
        item["children"] = (
            [visit(children[i]) for i in range(1, len(children) + 1)]
            if children is not None
            else []
        )
        return ident

    visit(tree)
    emit("integrity")
    if expected is not None and integrity != expected:
        raise ValueError(f"Prototype integrity mismatch: {integrity} != {expected}")
    emit("opcodes")
    opcodes = handlers(profile, used)
    counts = {"total": 0, "string": 0, "number": 0}
    functions = []
    for position, prototype in enumerate(prototypes, 1):
        emit("constants", position - 1, len(prototypes))
        table, rows = prototype["table"], prototype["instructions"]
        factory = arithmetic.bounded(arithmetic.api[b"constants"], table, float(seed))
        resets = set(table[profile.reset_field.encode()].keys())
        rolling = profile.initial_rolling
        ra, rb = profile.rolling_reset
        ma, mb, mc = profile.rolling_step
        for row in rows:
            ip, op = row["ip"], row["rawop"]
            if ip in resets:
                rolling = (ra + ip * rb) % 256
            rolling = (
                rolling * ma + op * mb + (rolling % 257) * (op % 263) + mc
            ) % 16777213
            row["rolling_state"] = rolling
            if row["op"] in opcodes["constant_ops"]:
                value = arithmetic.bounded(factory, row["a"], ip, rolling)
                if (
                    value is None
                    and table[profile.constant_field.encode()][row["a"] - 1]
                    == profile.numeric_tag
                ):
                    raise ValueError(
                        f"Invalid numeric constant in prototype {prototype['id']}, instruction {ip}; "
                        "the VM environment seed or constant profile does not match"
                    )
                row["constant"] = {"lua": lua_literal(value)}
                counts["total"] += 1
                if isinstance(value, bytes):
                    row["constant"]["text"] = value.decode("utf8", errors="replace")
                    counts["string"] += 1
                elif value is not None and not isinstance(value, bool):
                    counts["number"] += 1
            decoder = opcodes["handlers"][row["op"]]["ip_decoder"]
            if decoder:
                # Unlike the transport VM, these handler operands include an
                # instruction-address term. Normalize it before expanding
                # superinstructions and relocating canonical branch addresses.
                offset, slope, modulus, multiplier, final = decoder
                row["a"] = (
                    (row["a"] - offset - ip * slope) % modulus * multiplier
                ) % final
        captures = table[profile.capture_field.encode()]
        params = int(table[profile.params_field.encode()])
        vararg = table[profile.vararg_field.encode()]
        if not isinstance(vararg, bool):
            raise ValueError("Standalone vararg metadata must be Boolean")
        functions.append(
            {
                "id": prototype["id"],
                "native": False,
                "children": prototype["children"],
                "upvalues": (
                    [
                        [int(captures[i][1]), int(captures[i][2])]
                        for i in range(1, len(captures) + 1)
                    ]
                    if captures is not None
                    else []
                ),
                "params": params,
                "vararg": vararg,
                "boxed_locals": list(range(params)),
                "instructions": normalize_rows(rows, opcodes),
            }
        )
    emit("constants", len(prototypes), len(prototypes))
    return {
        "entry": functions[0]["id"],
        "functions": functions,
        "operands_normalized": True,
        "profile": "obscura-bootstrap" if bootstrap else "obscura-standalone",
        "integrity": integrity,
        "seed": seed,
        "constant_counts": counts,
    }
