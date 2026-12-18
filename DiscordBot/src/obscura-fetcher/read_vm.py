"""Decode the captured Obscura VM profile into prototypes and constants.

Requires lupa. Only the prototype literal is evaluated in an empty Lua environment.
Native closures are instantiated and retained as source, never invoked.
"""

from pathlib import Path
import re, json, math
from array import array
from lupa.lua54 import LuaRuntime

MOD = 16777213


class Keys:
    def __init__(self, key):
        raw = bytes.fromhex(key)
        self.raw = raw
        self.kst = []
        for n in range(1, 492):
            state = (n * 5768759 + 14179454) % MOD
            for i, k in enumerate(raw, 1):
                state = (state * 5768759 + k * (i + n) + state * k) % MOD
            self.kst.append((state + 1) % MOD)
        state = 6554177 % MOD
        for k in raw:
            state = (state * 7567879 + k) % MOD
        self.sbox = list(range(256))
        for i in range(255, 0, -1):
            state = (state * 7567879 + i) % MOD
            j = state % (i + 1)
            self.sbox[i], self.sbox[j] = self.sbox[j], self.sbox[i]
        self.fstream = []
        for n in range(1, 481):
            state = (n * 2489108 + 9200529) % MOD
            for i, k in enumerate(raw, 1):
                state = (state * 2489108 + k * (i + n) + state * k) % MOD
            self.fstream.append(state % 256)
        self.nst = [
            51,
            102,
            38,
            39,
            101,
            116,
            113,
            179,
            23,
            152,
            84,
            199,
            128,
            244,
            85,
            110,
            144,
            108,
            252,
            222,
            156,
            215,
            49,
            139,
            19,
            157,
            136,
            153,
            210,
            53,
            40,
            219,
            245,
            64,
            77,
            7,
            229,
            124,
            140,
            143,
            60,
            98,
            209,
            70,
            164,
            20,
            134,
            12,
            161,
            14,
            168,
            218,
            24,
            193,
            29,
            37,
            160,
            150,
            4,
            22,
            154,
            176,
            249,
            66,
            61,
            208,
            132,
            188,
            71,
            59,
            93,
            165,
            159,
            35,
            121,
            36,
            78,
            80,
            169,
            195,
            86,
            221,
            99,
            32,
            126,
            211,
            239,
            54,
            76,
            89,
            235,
            175,
            248,
            170,
            65,
            109,
            207,
            148,
            3,
            45,
            43,
            42,
            205,
            223,
            112,
            91,
            230,
            171,
            131,
            163,
            15,
            68,
            106,
            55,
            90,
            34,
            120,
            198,
            56,
            233,
            178,
            206,
            173,
            203,
            197,
            6,
            117,
            1,
            87,
            8,
            103,
            167,
            41,
            213,
            172,
            180,
            133,
            95,
            182,
            166,
            44,
            149,
            146,
            72,
            184,
            202,
            220,
            228,
            30,
            200,
            135,
            21,
            253,
            236,
            105,
            83,
            242,
            114,
            214,
            16,
            27,
            28,
            48,
            234,
            127,
            183,
            97,
            201,
            10,
            224,
            158,
            254,
            217,
            216,
            5,
            191,
            247,
            225,
            25,
            186,
            194,
            187,
            52,
            192,
            145,
            50,
            177,
            58,
            231,
            118,
            88,
            73,
            212,
            31,
            241,
            129,
            74,
            123,
            232,
            18,
            17,
            67,
            0,
            189,
            243,
            92,
            255,
            119,
            226,
            115,
            75,
            237,
            111,
            104,
            138,
            46,
            57,
            47,
            142,
            33,
            13,
            196,
            2,
            181,
            9,
            204,
            11,
            147,
            190,
            122,
            246,
            79,
            96,
            185,
            155,
            26,
            82,
            107,
            238,
            69,
            251,
            250,
            162,
            100,
            81,
            151,
            130,
            63,
            240,
            141,
            227,
            137,
            94,
            174,
            62,
            125,
        ]
        self.hc = array("I", [7956589])
        self.cache = {}

    def fks(self, ip, pos):
        return self.fstream[(abs(ip) * 131 + pos * 17 + 91) % 480]

    def history(self, ip):
        state = self.hc[-1]
        for i in range(len(self.hc), ip + 1):
            state = (state * ((7918781 + i) % MOD) + i * 3149210 + 14164627) % MOD
            self.hc.append(state)
        return self.hc[ip]

    def base(self, ip, f):
        k = self.kst
        n = 491
        m = (ip + f * 7739532 + 3963238) % MOD
        i1 = (ip + f + k[ip % n]) % n
        i2 = (ip * 6051628 + f * 5840981 + k[f % n]) % n
        i3 = (ip * 5840981 + f * 6051628 + k[(ip + f) % n]) % n
        trial = (self.sbox[(k[i1] + k[i2]) % 256] + k[i3] * m) % MOD
        return (4317622 + ip * 3941615 + f * 1378885 + ip * f * 3911396 + trial) % MOD

    def core(self, ip, f):
        key = (ip, f)
        if key in self.cache:
            return self.cache[key]
        ns = self.nst
        m = (ip + f * 35481 + 3759988) % MOD
        j1 = (ip + f) % 256
        j2 = (ip * 37248 + f * 23776 + ns[j1]) % 256
        j3 = (ip * 23776 + f * 37248 + ns[j2]) % 256
        nx = ns[(ns[j1] + ns[j2]) % 256]
        nc = (nx + ns[j3] * m) % MOD
        chn = self.history(ip) * ((3415147 + f) % MOD) % MOD
        val = (self.base(ip, f) + nc + chn) % MOD
        self.cache[key] = val
        return val

    def decode(self, c, ip, f):
        return ((c - self.core(ip, f)) % MOD * 1862748) % MOD


def bytes_capture(path):
    data = path.read_bytes()
    m = re.search(rb"VALUE: str:(\d+):", data)
    if m is None:
        raise ValueError("Capture does not contain a string value header")
    value = re.sub(rb"\\([0-9]{3})", lambda m: bytes([int(m[1])]), data[m.end() :])
    if len(value) != int(m[1]):
        raise ValueError(f"Capture length mismatch: {len(value)} != {int(m[1])}")
    return value


def literal_span(source):
    start = source.index("local lac={acs=") + len("local lac=")
    depth = 0
    pat = re.compile(r'"(?:\\.|[^"\\])*"|\x27(?:\\.|[^\x27\\])*\x27|[{}]')
    for m in pat.finditer(source, start):
        if m[0] == "{":
            depth += 1
        elif m[0] == "}":
            depth -= 1
            if depth == 0:
                return start, m.end()
    raise ValueError("Unclosed proto table")


def native_sources(source):
    token = re.compile(r'"(?:\\.|[^"\\])*"|\x27(?:\\.|[^\x27\\])*\x27|--[^\n]*|[A-Za-z_]\w*')
    out = []
    for match in re.finditer(r"qzs=(function\b)", source):
        start = match.start(1)
        stack = []
        for m in token.finditer(source, start):
            t = m[0]
            if t in ("function", "if", "repeat"):
                stack.append(t)
            elif t in ("for", "while"):
                stack.append("loop_pending")
            elif t == "do":
                if stack and stack[-1] == "loop_pending":
                    stack[-1] = "loop"
                else:
                    stack.append("do")
            elif t in ("end", "until"):
                stack.pop()
                if not stack:
                    out.append(source[start : m.end()])
                    break
    return out


def load_tree(source, split_blob):
    start, end = literal_span(source)

    lua = LuaRuntime(
        encoding=None, register_eval=False, register_builtins=False, max_memory=64 * 1024 * 1024
    )
    compile_literal = lua.eval(b'function(s) return assert(load(s,"proto literal","t",{}))() end')
    tree = compile_literal(("return " + source[start:end]).encode())
    pages = {}
    blob = split_blob
    pos = 0
    while pos < len(blob):
        ident = int.from_bytes(blob[pos : pos + 3], "big")
        size = int.from_bytes(blob[pos + 3 : pos + 6], "big")
        pos += 6
        assert pos + size <= len(blob)
        pages[ident] = blob[pos : pos + size]
        pos += size
    natives = iter(native_sources(source[start:end]))
    functions = []

    def visit(pt):
        native = pt[b"qzs"] is not None
        ident = pt[b"vvzf"] if not native else f'native_{sum(1 for f in functions if f["native"])}'
        p = {k.decode(): v for k, v in pt.items() if isinstance(k, bytes)}
        p["id"] = ident
        p["native"] = native
        if native:
            p["native_lua"] = next(natives)
        if p.get("xzn") is not None:
            assert p["xzn"] in pages
            p["acs"] = pages[p["xzn"]]
        functions.append(p)
        p["children"] = [
            visit(ch) for ch in (pt[b"pni"].values() if pt[b"pni"] is not None else [])
        ]
        return ident

    visit(tree)
    return functions


def make_ir(source, session_key, split_blob):
    keys = Keys(session_key)
    functions = load_tree(source, split_blob)
    mapping = [
        75,
        3,
        25,
        2,
        7,
        5,
        65,
        17,
        59,
        52,
        26,
        77,
        30,
        13,
        46,
        59,
        71,
        44,
        29,
        71,
        40,
        21,
        57,
        70,
        49,
        23,
        34,
        58,
        56,
        16,
        15,
        32,
        1,
        10,
        67,
        62,
        69,
        14,
        55,
        48,
        76,
        42,
        68,
        69,
        25,
        50,
        17,
        50,
        35,
        16,
        14,
        8,
        72,
        74,
        37,
        60,
        22,
        39,
        38,
        66,
        18,
        41,
        55,
        73,
        8,
        7,
        44,
        12,
        31,
        38,
        36,
        24,
        65,
        28,
        11,
        34,
        9,
        69,
        47,
        27,
        11,
        63,
        61,
        26,
        19,
        20,
        6,
        49,
        61,
        59,
        52,
        64,
        9,
        26,
        41,
        45,
        30,
        5,
        4,
        78,
        46,
        33,
        58,
        43,
        23,
        36,
        51,
        75,
        74,
        4,
        29,
        53,
        43,
        54,
        67,
        68,
        43,
    ]
    output = []
    for pt in functions:
        pid = pt["id"]
        native = pt["native"]
        up = []
        for i, d in enumerate(pt["cvjd"].values()):
            if native:
                up.append([d[1], d[2]])
            else:
                up.append([d[1] - keys.fks(pid, 200 + 2 * i), d[2] - keys.fks(pid, 201 + 2 * i)])
        fn = {"id": pid, "native": native, "children": pt["children"], "upvalues": up}
        output.append(fn)
        if native:
            fn["native_lua"] = pt["native_lua"]
            continue
        fn["params"] = (pt["oogo"] - keys.fks(pid, 100)) % 256
        fn["vararg"] = (pt["nfmr"] - keys.fks(pid, 101)) % 256 == 1
        fn["boxed_locals"] = list(pt["zmj"].values()) if pt.get("zmj") is not None else []
        fn["reset_ips"] = list(pt["dbn"].keys())
        data = pt["acs"]
        ins = []
        assert len(data) % 9 == 0
        for offset in range(0, len(data), 9):
            ip = offset // 9 + 1
            triplets = [
                int.from_bytes(data[offset + i : offset + i + 3], "little") for i in (6, 3, 0)
            ]
            mask = (8168334 + ip * 10408675) % MOD
            decoded = []
            for field, c in enumerate(triplets):
                value = (c - mask) % MOD
                if pid != 0:
                    value = (
                        value - (16166177 + pid * 2654435761 + ip * 40503 + field * 97) % MOD
                    ) % MOD
                decoded.append(keys.decode(value, ip, field))
                mask = (mask + 14495519) % MOD
            rawop, a, b = decoded
            if not 0 <= rawop < 117:
                raise ValueError(
                    f"Invalid opcode in prototype {pid}, instruction {ip}. Check the key, split capture and profile."
                )
            extra = pt["kpo"][ip] if pt.get("kpo") is not None else None
            extra = list(extra.values()) if extra is not None else None
            op = mapping[rawop % 117]
            row = {"ip": ip, "rawop": rawop, "op": op, "a": a, "b": b, "extra": extra}
            if extra and op in (71, 72):
                row["binary_subcode"] = keys.decode(extra[0], ip, 3)
            if extra and op == 35:
                row["decoded_extra"] = [keys.decode(v, ip, i + 3) for i, v in enumerate(extra)]
            ins.append(row)
        fn["instructions"] = ins
    return {"functions": output}, keys, functions


def lua_literal(value):
    if value is None:
        return "nil"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, bytes):
        return (
            '"'
            + "".join(
                chr(c) if 32 <= c < 127 and c not in (34, 92) else "\\" + str(c).zfill(3)
                for c in value
            )
            + '"'
        )
    if math.isnan(value):
        return "(0/0)"
    if math.isinf(value):
        return "(1/0)" if value > 0 else "(-1/0)"
    return str(value)


class Constants:
    def __init__(self, keys, seed):
        self.keys = keys
        self.seed = seed
        self.cache = {}
        state = (seed + 1343065613) % 1099511627776
        self.wsb = list(range(256))
        for k in range(255, 0, -1):
            state = (state * 4093 + k) % 1099511627776
            j = state % (k + 1)
            self.wsb[k], self.wsb[j] = self.wsb[j], self.wsb[k]

    def string(self, ident, data, ip, rolling):
        if ident in self.cache:
            return self.cache[ident]
        out = bytearray()
        raw = self.keys.raw
        seed = self.seed
        sb = self.wsb
        for j, c in enumerate(data):
            state = (ident * 5207095 + j * 2248588 + 10083610) % MOD
            for i, b in enumerate(raw, 1):
                state = (state * 3998966 + b * (i + ident * 7289408 + j) + state * b) % MOD
            trial = state % 256
            v = (
                seed * 51
                + sb[
                    (sb[(ident * 175 + j * 183) % 256] * 153 + sb[(ident * 183 + j * 175) % 256])
                    % 256
                ]
                + ident * 175
                + j * 7
                + rolling
                + ip * 111
                + trial
            ) % 256
            v2 = (seed + (ident + j) * 89 + v * 63) % 256
            out.append(c ^ v ^ v2)
        result = bytes(out)
        self.cache[ident] = result
        return result

    def read(self, pt, offset, ip, rolling):
        p = offset - 1
        data = pt["ujgo"]
        k = self.keys
        t = (data[p] - k.fks(ip, 0)) % 256
        if t in (3, 8):
            header = bytes((data[p + i] - k.fks(ip, i)) % 256 for i in range(1, 7))
            ident = int.from_bytes(header[:3], "big")
            size = int.from_bytes(header[3:], "big")
            assert p + 7 + size <= len(data), (pt["id"], ip, t, offset, size, len(data))
            value = self.string(ident, data[p + 7 : p + 7 + size], ip, rolling)
            return value if t == 3 else float(value)
        if t == 9:
            ident = int.from_bytes(
                bytes((data[p + i] - k.fks(ip, i)) % 256 for i in range(1, 4)), "big"
            )
            c = int.from_bytes(data[p + 4 : p + 7], "big")
            sub = int.from_bytes(data[p + 7 : p + 10], "big")
            return k.decode(c, ident + ip * 111 + rolling, 7) - sub
        if t == 5:
            return True
        if t == 1:
            return False
        if t == 7:
            return None
        if t == 2:
            return math.inf
        if t == 0:
            return -math.inf
        return math.nan


def attach_constants(ir, keys, pts, seed):
    constants = Constants(keys, seed)
    stats = {"total": 0, "string": 0, "number": 0}
    for fn, pt in zip(ir["functions"], pts):
        if fn["native"]:
            continue
        rolling = 87
        reset = set(fn["reset_ips"])
        for ins in fn["instructions"]:
            ip = ins["ip"]
            if ip in reset:
                rolling = (104 + ip * 239) % 256
            op = ins["rawop"]
            rolling = (rolling * 105 + op * 91 + (rolling % 257) * (op % 263) + 27963) % MOD
            ins["rolling_state"] = rolling
            if ins["op"] in (38, 13, 46, 47, 29, 48):
                try:
                    value = constants.read(pt, ins["a"], ip, rolling)
                except (ValueError, AssertionError) as error:
                    raise ValueError(
                        f'Cannot decode constant in prototype {fn["id"]}, instruction {ip}'
                    ) from error
                ins["constant"] = {"lua": lua_literal(value)}
                if isinstance(value, bytes):
                    ins["constant"]["text"] = value.decode("utf-8", errors="replace")
                    stats["string"] += 1
                elif value is not None and not isinstance(value, bool):
                    stats["number"] += 1
                stats["total"] += 1
    return stats


def decode_native_strings(source, session_key):
    """Decode literal calls to the capture's RC4-derived string helper."""
    escapes = {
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

    def unescape(text):
        result = bytearray()
        i = 0
        while i < len(text):
            if text[i] != "\\":
                result.extend(text[i].encode("utf-8"))
                i += 1
                continue
            i += 1
            match = re.match(r"[0-9]{1,3}", text[i:])
            if match:
                result.append(int(match[0]))
                i += len(match[0])
            else:
                result.append(escapes[text[i]])
                i += 1
        return bytes(result)

    def replace(match):
        cipher = unescape(match[1])
        key = bytes([28, 46, 3]) + session_key.encode("ascii") + cipher[:1]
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
            stream = state[(state[i] + state[j]) % 256]
            result.append((byte - stream) % 256)
        return lua_literal(bytes(result))

    return re.sub(r'_o040a506\("((?:\\.|[^"\\])*)"\)', replace, source)


def verify_integrity(ir, prototypes):
    by_id = {p["id"]: p for p in prototypes}
    decoded = {p["id"]: p for p in ir["functions"]}

    def checksum(ident, state):
        proto = by_id[ident]
        if proto["native"]:
            return state
        for instruction in decoded[ident]["instructions"]:
            state = (state * 31 + instruction["rawop"]) % 2147483647
        for byte in proto["ujgo"]:
            state = (state * 31 + byte) % 2147483647
        for child in proto["children"]:
            state = checksum(child, state)
        return state

    actual = checksum(1, 0)
    expected = 796652508
    if actual != expected:
        raise ValueError(f"Prototype integrity mismatch: {actual} != {expected}")
    return actual


def decode_vm(source, session_key, split_blob, seed):
    """Decode this captured Obscura 5.3.2 profile without running its VM.

    source is the unpacked payload text, session_key is the captured hex key,
    split_blob is the decoded binary split page capture, and seed is the valid
    environment seed. Returns a JSON-compatible intermediate representation.
    """
    if not re.fullmatch(r"[0-9a-fA-F]{48}", session_key):
        raise ValueError("Expected the captured 24-byte session key in hex")
    profile_marker = "local lce=16777213 local lcf=4317622 local lcg=1862748"
    if profile_marker not in source:
        raise ValueError("Unsupported Obscura VM profile")
    ir, keys, prototypes = make_ir(source, session_key, split_blob)
    for fn in ir["functions"]:
        if fn["native"]:
            fn["native_lua"] = decode_native_strings(fn["native_lua"], session_key)
    ir["profile"] = "obscura-5.3.2-capture"
    ir["integrity"] = verify_integrity(ir, prototypes)
    ir["seed"] = seed
    ir["constant_counts"] = attach_constants(ir, keys, prototypes, seed)
    return ir


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payload", type=Path)
    parser.add_argument(
        "--key-file",
        required=True,
        type=Path,
        help="Captured _hr string file or plain hex key file",
    )
    parser.add_argument(
        "--split-file",
        required=True,
        type=Path,
        help="Captured _we string file or decoded binary split blob",
    )
    parser.add_argument("--seed", required=True, type=int)
    parser.add_argument("-o", "--output", required=True, type=Path)
    args = parser.parse_args()
    key_text = args.key_file.read_text().strip()
    key = key_text.rsplit(":", 1)[-1].strip()
    split_data = args.split_file.read_bytes()
    if split_data.startswith(b"NAME:"):
        split_data = bytes_capture(args.split_file)
    result = decode_vm(args.payload.read_text(), key, split_data, args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(
        f"Decoded {len(result['functions'])} prototypes and "
        f"{sum(len(f.get('instructions', [])) for f in result['functions'])} instructions"
    )


if __name__ == "__main__":
    main()
