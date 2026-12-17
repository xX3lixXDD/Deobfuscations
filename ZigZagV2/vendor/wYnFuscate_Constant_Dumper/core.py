import os
import re
import struct
import sys
import time
from pathlib import Path

BASELINE = set(['', '%*', '%*:%*', '-inf', '.*%:(%-?%d+)%:', '.*%:(%-?%d+)%:%s', '.*:%s*(%-%d+):%s', '1', '42', '=[C]', 'C', 'S', '[C]', "^%[string%s+'(.*)'%]$", '^%[string%s+\\"(.*)\\"%]$', '^[^:]+:%d+:', '^[^:]+:(%d+):', '^[^:]+:([a-z0-9]+)$', '^__no_match__$', '_ENV', '__call', '__idiv', '__index', '__ipairs', '__iter', '__len', '__metatable', '__mode', '__namecall', '__newindex', '__pairs', '__tostring', '__uv', 'a:7', 'abs', 'bad argument', 'boolean', 'byte', 'ceil', 'char', 'closed', 'concat', 'create', 'currentline', 'debug', 'delay', 'dump', 'error', 'f', 'floor', 'fmod', 'format', 'func', 'function', 'getfenv', 'getgenv', 'gethook', 'getinfo', 'getupvalue', 'gfvs', 'gmatch', 'hookfunc', 'hookfunction', 'hookmetamethod', 'huge', 'inf', 'info', 'insert', 'islclosure', 'jgc', 'jic', 'jit', 'k', 'l', 'lastlinedefined', 'linedefined', 'locked', 'match', 'max', 'min', 'missing argument', 'n', 'nSl', 'name', 'nan', 'newcclosure', 'nsl', 'number', 'number expected', 'nups', 'nv', 'nv_inline', 'nv_uv', 'owner', 'pack', 'pcall', 'pow', 'random', 'rawget', 'rawset', 'reg', 'replaceclosure', 'restorefunction', 'resume', 'running', 's', 'setfenv', 'setreadonly', 'setupvalue', 'source', 'sqrt', 'string', 'string expected', 'sub', 'table', 'table expected', 'test error message', 'tostring', 'traceback', 'unpack', 'v', 'value', 'what', 'x'])

API_WORDS = set("""assert collectgarbage error getfenv getmetatable ipairs loadstring newproxy next pairs pcall print rawequal rawget rawset rawlen select setfenv setmetatable tonumber tostring type typeof unpack xpcall require warn wait spawn delay tick time version settings game workspace script plugin shared task Instance Vector3 Vector2 CFrame Color3 UDim UDim2 Enum Random Ray Region3 TweenInfo BrickColor NumberRange NumberSequence ColorSequence Rect Axes Faces PhysicalProperties Vector3int16 Vector2int16 RaycastParams OverlapParams Font DateTime coroutine bit32 buffer debug math os string table utf8
create wrap yield resume status running isyieldable close abs acos asin atan atan2 ceil clamp cos deg exp floor fmod frexp ldexp log log10 map max min modf noise pi pow rad random randomseed round sign sin sinh sqrt tan tanh huge
byte char find format gmatch gsub len lower match rep reverse split sub upper pack unpack concat insert remove sort getn foreach move clear clone freeze isfrozen band bnot bor btest bxor extract lrotate lshift replace rrotate rshift arshift
getinfo traceback info profilebegin profileend clock date difftime charpattern codepoint codes offset
Players LocalPlayer GetService FindFirstChild WaitForChild Heartbeat RenderStepped Stepped RunService UserInputService ReplicatedStorage Workspace Lighting TweenService HttpService StarterGui CoreGui TeleportService MarketplaceService
Connect Disconnect Destroy Clone GetChildren GetDescendants IsA Name Parent ClassName Character Humanoid HumanoidRootPart Position Size
getgenv getrenv getreg getgc getinstances getnilinstances getloadedmodules getconnections firesignal fireclickdetector firetouchinterest fireproximityprompt getrawmetatable setrawmetatable setreadonly isreadonly make_writeable make_readonly hookfunction hookmetamethod newcclosure iscclosure islclosure checkcaller getnamecallmethod setnamecallmethod identifyexecutor getexecutorname request http_request syn readfile writefile appendfile isfile isfolder listfiles makefolder delfile delfolder loadfile dofile setclipboard toclipboard queue_on_teleport saveinstance decompile getscripts getscriptbytecode getcallingscript getscriptclosure cloneref clonefunction compareinstances Drawing mouse1click mouse1press mouse1release mousemoverel mousemoveabs keypress keyrelease isrbxactive setfpscap getfpscap gethui gethiddenproperty sethiddenproperty setscriptable isscriptable getcustomasset base64encode base64decode crypt getupvalue getupvalues setupvalue getconstant getconstants setconstant getproto getprotos getstack setstack restorefunction isfunctionhooked getsenv getthreadidentity setthreadidentity isexecutorclosure replaceclosure rconsoleprint rconsolewarn rconsoleinfo rconsoleerr consoleclear rconsolename WebSocket HttpGet HttpGetAsync HttpPost""".split())

from .luastr import iter_literals, unescape

M32 = 0xFFFFFFFF
LCG_A = 1664525
LCG_C = 1013904223
HASH_MOD = 2147483647
MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_EXPANDED_BYTES = 16 * 1024 * 1024
MAX_POOL_RECORDS = 100_000
_LITTLE = sys.byteorder == "little"


# --------------------------------------------------------------------------- #
# base91 / LZ / varint layers
# --------------------------------------------------------------------------- #

def find_alphabet(src):
    m = re.search(r"local \w+=\{((?:\[[0-9]{1,3}\]=[0-9]{1,2},?){80,})\}local \w+=function\(\w+\)return", src)
    if not m:
        raise SystemExit("base91 alphabet table not found: unsupported build layout")
    alphabet = {int(k): int(v) for k, v in re.findall(r"\[([0-9]{1,3})\]=([0-9]{1,2})", m.group(1))}
    if (not 80 <= len(alphabet) <= 256
            or any(key > 255 or value > 90 for key, value in alphabet.items())):
        raise SystemExit("base91 alphabet table is outside the static analysis limits")
    return alphabet


def b91(data, alphabet):
    """Decode base91 (basE91 bit layout). `data` is bytes; `alphabet` maps byte -> value."""
    lut = [-1] * 256
    for k, v in alphabet.items():
        if 0 <= k < 256:
            lut[k] = v
    out = bytearray()
    pending = -1
    acc = 0
    nbits = 0
    for ch in data:
        v = lut[ch]
        if v < 0:
            continue
        if pending < 0:
            pending = v
            continue
        pending += v * 91
        acc |= pending << nbits
        nbits += 13 if (pending & 8191) > 88 else 14
        while nbits >= 8:
            out.append(acc & 255)
            acc >>= 8
            nbits -= 8
        pending = -1
    if pending >= 0:
        # Trailing lone character: the reference basE91 decoder always emits one
        # final byte (b | v << n). Dropping it when no bits were pending lost data.
        out.append((acc | (pending << nbits)) & 255)
    return bytes(out)


def lz_expand(data, total):
    """Expand the LZ-style stream used by the data buffer (flag byte + 8 items)."""
    if not isinstance(total, int) or total < 0 or total > MAX_EXPANDED_BYTES:
        raise ValueError("expanded pool exceeds the static analysis limit")
    data = bytes(data)
    n = len(data)
    out = bytearray()
    pos = 0
    while len(out) < total:
        flags = data[pos] if pos < n else 0
        pos += 1
        for bit in range(8):
            if len(out) >= total:
                break
            if flags & (1 << bit):
                lo = data[pos] if pos < n else 0
                hi = data[pos + 1] if pos + 1 < n else 0
                pos += 2
                top = hi >> 4
                dist = top * 256 + lo
                if top == 15:
                    dist = (data[pos] if pos < n else 0) * 256 + lo
                    pos += 1
                low = hi & 15
                length = low + 3
                if low == 15:
                    extra = 0
                    while True:
                        x = data[pos] if pos < n else 0
                        pos += 1
                        extra += x
                        if x != 255:
                            break
                    length = 18 + extra
                start = len(out) - (dist + 1)
                if start >= 0 and dist + 1 >= length:
                    # non-overlapping back-reference: one slice copy
                    take = min(length, total - len(out))
                    out += out[start:start + take]
                else:
                    # overlapping (run-length style) copy must go byte by byte
                    for k in range(length):
                        if len(out) >= total:
                            break
                        j = start + k
                        out.append(out[j] if 0 <= j < len(out) else 0)
            else:
                out.append(data[pos] if pos < n else 0)
                pos += 1
    return bytes(out[:total])


def varints(data, count):
    if not isinstance(count, int) or count < 0 or count > MAX_POOL_RECORDS:
        raise ValueError("constant record count exceeds the static analysis limit")
    vals = []
    acc = 0
    cur = 0
    shift = 0
    for byte in data:
        if shift > 28:
            raise ValueError("constant record offset exceeds the static analysis limit")
        cur += (byte & 127) << shift
        if byte < 128:
            acc += cur
            vals.append(acc)
            if len(vals) >= count:
                break
            cur = 0
            shift = 0
        else:
            shift += 7
    return vals


def find_x6(src):
    m = re.search(
        r"local (\w+)=\{([0-9,]{20,})\};local (\w+)=(\d{1,10});for \w+=1,#\1 do \3=\(\(\3\*(\d{1,10})\)\+(\d{1,10})\+\(\w+\*(\d{1,10})\)\)%2147483647",
        src,
    )
    if not m:
        return None
    raw_data = m.group(2).split(",")
    if (not 8 <= len(raw_data) <= 256
            or any(not value.isdigit() or len(value) > 3 for value in raw_data)):
        return None
    data = [int(value) for value in raw_data]
    if any(value > 255 for value in data):
        return None
    parameters = [int(m.group(index)) for index in range(4, 8)]
    if any(value > M32 for value in parameters):
        return None
    return data, parameters[0], parameters[1], parameters[2], parameters[3]


def keys_from_x6(info):
    data, state, mul, add, idx = info
    data = list(data)
    for i in range(1, len(data) + 1):
        state = ((state * mul) + add + (i * idx)) % HASH_MOD
        data[i - 1] ^= state % 256
    k1 = sum(data[j] << (8 * j) for j in range(4))
    k2 = sum(data[4 + j] << (8 * j) for j in range(4))
    return k1, k2


class Pool:
    pass


def _find_table(src):
    """Locate the 256-byte substitution table (a long literal followed by a `1,256` loop)."""
    for start, end, body in iter_literals(src):
        if re.match(r"\s*(local|for)", src[end:end + 20]) is None:
            continue
        if "1,256" not in src[end:end + 120]:
            continue
        s = unescape(body)
        if len(s) >= 256:
            return s[:256]
    return None


def parse(src, max_buffer_bytes=MAX_EXPANDED_BYTES, max_records=MAX_POOL_RECORDS):
    if len(src) > MAX_SOURCE_BYTES:
        raise SystemExit("input exceeds the static analysis limit")
    if (not isinstance(max_buffer_bytes, int) or max_buffer_bytes < 1
            or not isinstance(max_records, int) or max_records < 1):
        raise ValueError("invalid static analysis limits")
    max_buffer_bytes = min(max_buffer_bytes, MAX_EXPANDED_BYTES)
    max_records = min(max_records, MAX_POOL_RECORDS)

    p = Pool()
    p.alphabet = find_alphabet(src)
    m = re.search(r"=(\w+):sub\(1,(\d{1,8})\)local \w+=\1:sub\((\d{1,8}),(\d{1,8})\)", src)
    if not m:
        raise SystemExit("data container slices not found: unsupported build layout")
    cut1, cut2, cut3 = int(m.group(2)), int(m.group(3)), int(m.group(4))
    name = re.escape(m.group(1))
    mm = re.search(r'local %s="((?:[^"\\]|\\.)*)"' % name, src)
    if not mm:
        raise SystemExit("packed data literal not found: unsupported build layout")
    packed = unescape(mm.group(1))
    if not (1 <= cut1 <= len(packed) and 1 <= cut2 <= cut3 <= len(packed)):
        raise SystemExit("packed data slices exceed the static analysis input")
    m = re.search(r"=\w+\(\w+,(\d{1,8})\)return \w+\[\w+\]end", src)
    if not m:
        raise SystemExit("buffer size not found: unsupported build layout")
    total = int(m.group(1))
    if total < 1 or total > max_buffer_bytes:
        raise SystemExit("expanded pool exceeds the static analysis limit")
    m = re.search(r"while \w+<=(\d{1,6}) do local \w+=\w+\[\w+\]if not", src)
    if not m:
        raise SystemExit("record count not found: unsupported build layout")
    count = int(m.group(1))
    if count < 1 or count > max_records:
        raise SystemExit("constant record count exceeds the static analysis limit")
    p.buffer = lz_expand(b91(packed[:cut1], p.alphabet), total)
    p.offsets = varints(b91(packed[cut2 - 1:cut3], p.alphabet), count)
    if len(p.offsets) != count:
        raise SystemExit("constant record offsets are truncated")
    for offset in p.offsets:
        start = offset - 1
        if start < 0 or start + 4 > len(p.buffer):
            raise SystemExit("constant record offset is outside the decoded buffer")
        length = struct.unpack_from("<I", p.buffer, start)[0]
        if length > len(p.buffer) - start - 4:
            raise SystemExit("constant record extends beyond the decoded buffer")
    x6 = find_x6(src)
    p.keys = keys_from_x6(x6) if x6 else None
    m = re.search(
        r"\+\(\w+\*131\)\+(?:(\d{1,10})\+(\d{1,10})|\(\w+\[\w+\[\d{1,8}\]\]%65536\)\+\(\w+\[\w+\[\d{1,8}\]\]%65536\))\+\(\((\d{1,10})%65536\)\*17\)\+(\d{1,10})\)",
        src,
    )
    if not m:
        raise SystemExit("pool base expression not found: unsupported build layout")
    z = int(m.group(3))
    if m.group(1) is not None:
        p.base = int(m.group(1)) + int(m.group(2)) + (z % 65536) * 17 + int(m.group(4))
    else:
        if p.keys is None:
            raise SystemExit("pool base depends on key table, but the key table was not found")
        p.base = (p.keys[0] % 65536) + (p.keys[1] % 65536) + (z % 65536) * 17 + int(m.group(4))
    p.base &= M32
    p.z = z
    p.table = _find_table(src)
    if p.table is None:
        raise SystemExit("substitution table not found: unsupported build layout")
    return p


def record(p, le):
    if not isinstance(le, int) or le < 1 or le > len(p.offsets):
        raise ValueError("constant record index is outside the decoded pool")
    off = p.offsets[le - 1] - 1
    if off < 0 or off + 4 > len(p.buffer):
        raise ValueError("constant record offset is outside the decoded buffer")
    n = struct.unpack_from("<I", p.buffer, off)[0]
    if n > len(p.buffer) - off - 4:
        raise ValueError("constant record extends beyond the decoded buffer")
    return n, p.buffer[off + 4:off + 4 + n]


# --------------------------------------------------------------------------- #
# Stream cipher (pure Python, no numpy).
#
# For character xf (1..n) of a record the state is affine in the pool key:
#     s_xf(q) = a_xf * q + b_xf   (mod 2^32)
# and the substitution index is
#     t = b0 ^ b2 ^ data[xf-1] ^ (b1 + xf) ^ (b3 + dadd)     (mod 256 per byte)
# where b0..b3 are the bytes of s, b0 being the lowest.
# --------------------------------------------------------------------------- #

def _affine_steps(base, le, n):
    """[(xf, a, b)] for xf = 1..n with s_xf(q) = a*q + b mod 2^32."""
    a = (LCG_A) & M32                     # after the first multiply
    b = ((base + le * 257 + n * 131) * LCG_A + LCG_C + le * 40503 + n * 11117) & M32
    steps = []
    for xf in range(1, n + 1):
        a = (a * LCG_A) & M32
        b = (b * LCG_A + LCG_C + le * 257 + xf * 131 + n * 17 + 1831565813) & M32
        steps.append((xf, a, b))
    return steps


def _ident_ok(c):
    return (48 <= c <= 57) or (65 <= c <= 90) or (97 <= c <= 122) or c in (95, 46)


def _okt_table(table):
    """okt[i] == 1 when table[i] is an identifier-safe character."""
    ok = [1 if _ident_ok(c) else 0 for c in range(256)]
    return bytes(ok[table[i]] for i in range(256))


def stream(p, qe, le, n, data):
    """Decrypt one pool record without allocating an affine-step list."""
    if n == 0:
        return b""
    if len(data) < n:
        raise ValueError("record %d truncated: %d of %d bytes" % (le, len(data), n))

    tab = p.table if isinstance(p.table, bytes) else bytes(p.table)
    dadd = (le + n) & 255
    qe &= M32

    # Keep the exact LCG recurrence, but calculate each step inline. The old
    # version built an (xf, a, b) tuple for every byte before decrypting it.
    a = LCG_A
    b = ((int(p.base) + le * 257 + n * 131) * LCG_A
         + LCG_C + le * 40503 + n * 11117) & M32
    common = le * 257 + n * 17 + 1831565813
    out = bytearray()
    append = out.append
    for i, d in enumerate(data, 1):
        if i > n:
            break
        a = (a * LCG_A) & M32
        b = (b * LCG_A + LCG_C + common + i * 131) & M32
        state = (a * qe + b) & M32
        sub_index = (
            (state & 255)
            ^ ((state >> 16) & 255)
            ^ ((((state >> 8) & 255) + i) & 255)
            ^ (((state >> 24) + dadd) & 255)
        )
        append(tab[sub_index ^ d])
    return bytes(out)


def pick_records(p, probe):
    recs = []
    for le in range(1, min(probe, len(p.offsets)) + 1):
        n, d = record(p, le)
        recs.append((le, n, d))
    return recs


_PRINTABLE_FLAGS = bytes(
    1 if chr(value).isprintable() or value in (9, 10, 13) else 0
    for value in range(256)
)


def _verify_pool_key(p, qe, minimum_printable=0.95):
    """Validate a promising key against the complete pool using C-level byte operations."""
    total = 0
    printable = 0
    for le in range(1, len(p.offsets) + 1):
        n, data = record(p, le)
        raw = stream(p, qe, le, n, data)
        total += len(raw)
        printable += raw.translate(_PRINTABLE_FLAGS).count(1)
    return total >= 64 and printable / total >= minimum_printable


# --------------------------------------------------------------------------- #
# Pool-key search (pure Python, no numpy).
#
# Split the 32-bit key as q = L + 65536*H with L, H in [0, 65536). For one
# character with multiplier a and offset b:
#   * the low 16 bits of s = a*q + b depend only on L: u = (a*L + b) mod 2^32
#   * the high 16 bits are V = (u >> 16) + a*H   (mod 65536)
# So the character test splits into K (fixed by L) and X[V] (depends only on
# V): t = K ^ X[V]. The high byte is represented by sparse 2048-bit integer
# rows (one possible set bit at bit position 8*high). bytes.translate applies
# each affine byte mapping in optimized C, then integer AND intersects candidates without allocating large
# Python lists for every L value.
#
# A record's first character builds the initial bitset; all other characters
# filter the bitset before surviving keys are checked against confirmation records.
# --------------------------------------------------------------------------- #

M16 = 0xFFFF
L_CHUNK = 512                # low-16-bit values of L per work unit
_W = None                    # per-process search state (set by _init_worker)


def _plan(base, le, n, data):
    """(le, [(a, b, xf, dbyte, dadd)]) for one record."""
    if len(data) < n:
        raise ValueError("record %d truncated: %d of %d bytes" % (le, len(data), n))
    dadd = (le + n) & 255
    return le, [(a, b, xf & 255, data[xf - 1], dadd) for xf, a, b in _affine_steps(base, le, n)]


def _init_worker(okt, stage, checks, rest, need):
    """Prepare compact 256x256 bitset lookup tables in each worker."""
    global _W
    a1, _, _, _, d1 = stage
    inv1 = pow(a1, -1, 1 << 16)

    d_values = {d1}
    a_values = set()
    cinfo = []
    for a, b, xf, db, da in checks:
        A = (a * inv1) & M16
        a_values.add(A & 255)
        d_values.add(da)
        cinfo.append((A, a, b, xf, db, da))

    # Each row contains 256 byte flags for the allowed high byte.
    # bytes.translate performs the affine high-byte mapping in optimized C.
    allowed = {}
    for dadd in d_values:
        by_code = []
        for code in range(256):
            by_code.append(bytes(
                1 if okt[code ^ ((high + dadd) & 255)] else 0
                for high in range(256)
            ))
        allowed[dadd] = by_code

    # Sparse 2048-bit rows: each of the 256 flag bytes contributes either
    # bit (8 * high) or zero. Keep this representation because int.from_bytes
    # and integer AND are fast C operations; _scan_L converts bit positions
    # back to byte indices with >> 3 when extracting candidates.
    first_rows = []
    for key in range(256):
        first_rows.append(tuple(
            int.from_bytes(allowed[d1][key ^ low], "little")
            for low in range(256)
        ))

    # For each odd multiplier and 8-bit offset, map V-high to Y-high.
    permutations = {}
    for multiplier in a_values:
        permutations[multiplier] = tuple(
            bytes((multiplier * high + offset) & 255 for high in range(256))
            for offset in range(256)
        )

    _W = (okt, stage, cinfo, rest, need, first_rows, allowed, permutations, inv1)


def _pass_all(q, steps):
    okt = _W[0]
    for a, b, xf, db, da in steps:
        s = (a * q + b) & M32
        t = ((s & 255) ^ ((s >> 16) & 255) ^ db
             ^ ((((s >> 8) & 255) + xf) & 255)
             ^ (((s >> 24) + da) & 255))
        if not okt[t]:
            return False
    return True


def _scan_L(L0, L1):
    """Search a low-key interval using sparse integer rows instead of Python candidate lists."""
    okt, stage, cinfo, rest, need, first_rows, allowed, permutations, inv1 = _W
    a1, b1, xf1, db1, _ = stage
    best = None
    rest_count = len(rest)

    for L in range(L0, L1):
        u = (a1 * L + b1) & M32
        K1 = (u & 255) ^ db1 ^ ((((u >> 8) & 255) + xf1) & 255)
        c1 = u >> 16
        rows = list(first_rows[K1])
        # Most checks eliminate rows quickly. Keep only live row indices
        # instead of repeatedly iterating over all 256 rows and testing zero.
        live_rows = list(range(256))

        for A, a, b, xf, db, dadd in cinfo:
            u2 = (a * L + b) & M32
            B = ((u2 >> 16) - A * c1) & M16
            B_low = B & 255
            B_high = B >> 8
            K = (u2 & 255) ^ db ^ ((((u2 >> 8) & 255) + xf) & 255)
            allowed_rows = allowed[dadd]
            perm_rows = permutations[A & 255]
            next_live_rows = []
            for low in live_rows:
                tmp = A * low + B_low
                y_low = tmp & 255
                offset = ((tmp >> 8) + B_high) & 255
                code = K ^ y_low
                mask = int.from_bytes(
                    perm_rows[offset].translate(allowed_rows[code]), "little"
                )
                updated = rows[low] & mask
                rows[low] = updated
                if updated:
                    next_live_rows.append(low)

            live_rows = next_live_rows
            if not live_rows:
                break

        for low in live_rows:
            mask = rows[low]
            while mask:
                lowest = mask & -mask
                bit_position = lowest.bit_length() - 1
                # Each allowed byte is 0 or 1, so set bits are at 8*high.
                # Dividing by eight recovers the original high-byte index.
                high = bit_position >> 3
                mask ^= lowest
                V = (high << 8) | low
                q = L | ((((V - c1) * inv1) & M16) << 16)
                confirmations = 0
                if rest_count:
                    for index, steps in enumerate(rest):
                        if _pass_all(q, steps):
                            confirmations += 1
                        if confirmations + (rest_count - index - 1) < need:
                            break
                    if confirmations < need:
                        continue
                if (best is None or confirmations > best[1]
                        or (confirmations == best[1] and q < best[0])):
                    best = (q, confirmations)

    return best


def _fmt_time(sec):
    sec = int(sec)
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return "%d:%02d:%02d" % (h, m, s) if h else "%d:%02d" % (m, s)


def _effective_cpu_count():
    """Respect CPU affinity and common Linux container CPU quotas."""
    count = os.cpu_count() or 1
    try:
        count = min(count, len(os.sched_getaffinity(0)))
    except (AttributeError, OSError):
        pass

    # cgroup v2: cpu.max contains "quota period" or "max period".
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()[:2]
        if quota != "max":
            count = min(count, max(1, int(quota) // max(1, int(period))))
    except (OSError, ValueError, IndexError):
        pass
    return max(1, count)


def _memory_limit_bytes():
    """Return a cgroup memory limit when available, otherwise None."""
    for filename in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            raw = Path(filename).read_text().strip()
            if raw != "max":
                value = int(raw)
                # Some cgroup v1 hosts use a huge sentinel for unlimited RAM.
                if 0 < value < (1 << 60):
                    return value
        except (OSError, ValueError):
            continue
    return None


def _default_workers():
    for name in ("WYNFUSCATE_WORKERS", "WYNFUSCATE_THREADS"):
        value = os.getenv(name)
        if value:
            try:
                return max(1, min(8, int(value)))
            except ValueError:
                pass

    workers = min(8, _effective_cpu_count())
    memory_limit = _memory_limit_bytes()
    if memory_limit is not None:
        if memory_limit < 512 * 1024 * 1024:
            workers = 1
        elif memory_limit < 1024 * 1024 * 1024:
            workers = min(workers, 2)
        elif memory_limit < 2 * 1024 * 1024 * 1024:
            workers = min(workers, 4)
    else:
        # On hosts where container memory limits are not visible, keep a
        # conservative cap instead of risking an out-of-memory kill.
        workers = min(workers, 4)
    return max(1, workers)


def _search(p, recs, first, need, workers, progress=True, l_range=(0, 1 << 16)):
    okt = _okt_table(bytes(p.table))
    base = int(p.base)
    plans = [_plan(base, le, n, d) for le, n, d in recs if n > 0]
    # Exactly one record is the anchor. All other probe records remain
    # independent confirmation checks, even when their indices are smaller.
    mand = [pl for pl in plans if pl[0] == first]
    rest = sorted((pl for pl in plans if pl[0] != first), key=lambda pl: len(pl[1]))
    if not mand:
        return None
    stage = mand[0][1][0]
    checks = mand[0][1][1:] + [st for _, steps in mand[1:] for st in steps]
    rest_steps = [steps for _, steps in rest]
    init_args = (okt, stage, checks, rest_steps, need)

    chunks = [(s, min(s + L_CHUNK, l_range[1])) for s in range(l_range[0], l_range[1], L_CHUNK)]
    total = len(chunks)
    best = None
    early_result = None
    last_verified = None
    # An early candidate needs a strong probe score and must also decode the
    # entire pool into printable text. Otherwise the full scan continues.
    early_threshold = max(need + 5, (4 * len(rest_steps) + 4) // 5)
    early_enabled = len(rest_steps) >= need + 5
    done = 0
    t0 = time.monotonic()
    last_print = 0.0
    smoothed_eta = None
    if progress:
        sys.stderr.write("  key search starting (anchor=%d, chunks=%d, workers=%d)\n" % (first, total, workers))
        sys.stderr.flush()
    warmup_chunks = min(total, max(4, total // 25))

    def consume(res):
        nonlocal best, early_result, last_verified, done, last_print, smoothed_eta
        done += 1
        if res is not None and (best is None or res[1] > best[1]
                                or (res[1] == best[1] and res[0] < best[0])):
            best = res
        if (early_enabled and early_result is None and best is not None
                and best[1] >= early_threshold and best != last_verified):
            last_verified = best
            if _verify_pool_key(p, best[0]):
                early_result = best
        now = time.monotonic()
        if progress and (now - last_print >= 1.5 or done == total):
            last_print = now
            elapsed = now - t0
            frac = done / total
            if done >= warmup_chunks and done < total:
                raw_eta = elapsed * (total - done) / max(1, done)
                # Smooth noisy early chunk timings so the displayed ETA does
                # not jump wildly while the process pool is warming up.
                smoothed_eta = raw_eta if smoothed_eta is None else (0.70 * smoothed_eta + 0.30 * raw_eta)
                eta_text = _fmt_time(smoothed_eta)
            elif done == total:
                eta_text = _fmt_time(0)
            else:
                eta_text = "estimating"
            # Include completed/total chunks so the dashboard is auditable.
            sys.stderr.write("  key search (anchor=%d): %5.1f%% (%d/%d) elapsed %s eta %s best %s\n"
                             % (first, 100 * frac, done, total, _fmt_time(elapsed), eta_text,
                                "-" if best is None else "%d (%d)" % (best[0], best[1])))
            sys.stderr.flush()

    try:
        if workers <= 1:
            _init_worker(*init_args)
            for c in chunks:
                consume(_scan_L(*c))
                if early_result is not None:
                    break
        else:
            from concurrent.futures import ProcessPoolExecutor, as_completed
            ex = ProcessPoolExecutor(max_workers=workers, initializer=_init_worker,
                                     initargs=init_args)
            try:
                futs = [ex.submit(_scan_L, *c) for c in chunks]
                for f in as_completed(futs):
                    consume(f.result())
                    if early_result is not None:
                        for pending in futs:
                            if not pending.done():
                                pending.cancel()
                        break
            finally:
                ex.shutdown(wait=True, cancel_futures=True)
    except KeyboardInterrupt:
        raise
    if early_result is not None:
        if progress:
            sys.stderr.write("  key search accepted early after %d/%d chunks; full-pool text validation passed\n"
                             % (done, total))
            sys.stderr.flush()
        return early_result
    return best


def solve_qe(p, probe=30, need=5, threads=None):
    """Find the pool key over the full 32-bit space in one search pass.

    The old implementation searched with records <= 2 mandatory, then—if no
    key was found—repeated the entire 32-bit search with only record 1
    mandatory. The second search is a superset: every candidate accepted by
    the stricter search also satisfies the looser search and its confirmation
    threshold. Starting at the first non-empty record therefore avoids a
    complete duplicate scan while retaining the broader candidate set.
    """
    recs = pick_records(p, probe)
    anchors = [le for le, n, _ in recs if n > 0]
    if not anchors:
        return None
    workers = threads if threads is not None else _default_workers()
    # Prefer a long, information-rich record as the anchor. Its extra
    # character constraints prune candidates before cross-record checks.
    anchor = max(recs, key=lambda item: item[1])[0]
    best = _search(p, recs, first=anchor, need=need, workers=workers)
    if best is None or not _verify_pool_key(p, best[0]):
        return None
    return best


def hash_name(word, seed):
    a = seed
    for c in word.encode("latin-1"):
        a = (a * 131 + c) % HASH_MOD
    return a


def find_hashed_table(src):
    m = re.search(r"\w+\[\w+\[\d+\]\]=\{((?:\[\d+\]=\{\d+(?:,\d+)+\},?)+)\}", src)
    if not m:
        return {}
    entries = {}
    for em in re.finditer(r"\[(\d+)\]=\{(\d+(?:,\d+)+)\}", m.group(1)):
        nums = [int(x) for x in em.group(2).split(",")]
        parts = []
        for i in range(nums[0]):
            seg = nums[1 + i * 4:5 + i * 4]
            if len(seg) == 4:
                parts.append(seg)
        entries[int(em.group(1))] = parts
    return entries


def resolve_hashed(src, extra_words):
    entries = find_hashed_table(src)
    if not entries:
        return {}
    seeds = set()
    for m in re.finditer(r"local \w+=(\d{9,10}) local \w+=2147483647", src):
        seeds.add(int(m.group(1)))
    for m in re.finditer(r"\*131\+", src):
        window = src[max(0, m.start() - 400):m.start()]
        for s in re.findall(r"\b(\d{9,10})\b", window):
            v = int(s)
            if v < HASH_MOD:
                seeds.add(v)
    words = set(API_WORDS) | set(extra_words)
    best_seed = None
    best_hits = 0
    for seed in seeds:
        table = {hash_name(w, seed) for w in words}
        hits = sum(1 for parts in entries.values() for part in parts if part[0] in table)
        if hits > best_hits:
            best_hits = hits
            best_seed = seed
    if best_seed is None:
        return {}
    table = {}
    for w in words:
        table.setdefault(hash_name(w, best_seed), []).append(w)
    resolved = {}
    for idx, parts in entries.items():
        names = []
        for h, ln, first, last in parts:
            cand = [w for w in table.get(h, []) if len(w) == ln and ord(w[0]) == first and ord(w[-1]) == last]
            names.append(cand[0] if cand else "?(len=%d,%s..%s)" % (ln, chr(first), chr(last)))
        resolved[idx] = ".".join(names)
    return resolved


URL_RE = re.compile(r"https?://[^\s\"'<>]+", re.I)
DISCORD_RE = re.compile(r"discord(?:app)?\.(?:gg|com/invite)/[\w-]+", re.I)
DOMAIN_RE = re.compile(r"^[\w.-]+\.(?:com|net|org|io|gg|dev|app|xyz|cc|me|ly|co|sh|ink|pro)(?:/\S*)?$", re.I)
JUNK_RES = [
    re.compile(r"^_[A-Za-z0-9]{8,16}$"),
    re.compile(r"^LocalScript:\d+: \w+$"),
    re.compile(r"^[a-z0-9]{4,12}:.*:[a-z0-9]{3,8}$"),
]


def classify(value):
    try:
        text = value.decode("utf-8")
    except UnicodeDecodeError:
        return "binary", value.decode("latin-1")
    if any(ord(c) < 32 and c not in "\t\n\r" for c in text):
        return "binary", text
    if text in BASELINE:
        return "protector", text
    for r in JUNK_RES:
        if r.match(text):
            return "protector", text
    return "payload", text


def build_report(path, p, qe, pool, resolved, show_all):
    rows = [(idx,) + classify(text) for idx, text in pool]   # (idx, category, text)
    cats = {}
    for idx, cat, _ in rows:
        cats.setdefault(cat, []).append(idx)
    lines = [
        "source: %s" % os.path.basename(str(path)),
        "records: %d, qE: %d (%d confirmations)" % (len(pool), qe[0], qe[1]),
        "payload candidates: %d, protector strings: %d, binary blobs: %d" % (
            len(cats.get("payload", [])), len(cats.get("protector", [])), len(cats.get("binary", []))),
        "",
    ]
    urls, discords, domains, apis = [], [], [], []
    for idx, cat, s in rows:
        if cat == "binary":
            continue
        urls += [(idx, u) for u in URL_RE.findall(s)]
        discords += [(idx, d) for d in DISCORD_RE.findall(s)]
        if DOMAIN_RE.match(s) and not URL_RE.search(s):
            domains.append((idx, s))
        if s in API_WORDS and cat != "protector":
            apis.append((idx, s))

    def section(title, items):
        lines.append(title)
        lines.extend("%d\t%s" % it for it in items)
        lines.append("")

    section("[urls]", urls)
    section("[discord]", discords)
    section("[domains and paths]", domains)
    section("[api names in the constant pool]", apis)
    section("[api names resolved from hashes]", [(i, resolved[i]) for i in sorted(resolved)])
    section("[payload candidates in constant order]",
            [(idx, ascii(s)) for idx, cat, s in rows if cat == "payload"])
    if show_all:
        section("[protector strings]", [(idx, ascii(s)) for idx, cat, s in rows if cat == "protector"])
        section("[binary blobs]", [(idx, "%d bytes" % len(text)) for idx, text in pool
                                   if classify(text)[0] == "binary"])
    return "\n".join(lines) + "\n"
