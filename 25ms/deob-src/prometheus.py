"""Static passes for the table-of-strings + metatable-box variant (sample 1)."""
import re, math
import lua

def walk(n, f):
    """Bottom-up rewrite of any nested AST list."""
    if isinstance(n, list):
        for i, c in enumerate(n): n[i] = walk(c, f)
        if n and isinstance(n[0], str): return f(n)
    return n
def find(n):
    if isinstance(n, list):
        if n and isinstance(n[0], str): yield n
        for c in n: yield from find(c)

def number(n):
    if n[0] == 'num':
        s = n[1].replace('_', '')
        if s[:2].lower() in ('0x', '0b'): return int(s, 0)
        return float(s) if re.search(r'[.eE]', s) else int(s)
    if n[0] == 'un' and n[1] == '-':
        v = number(n[2]); return None if v is None else -v
    return None
def numnode(v):
    t = repr(v)
    return ['num', t] if v >= 0 else ['un', '-', ['num', t[1:]]]
def fold(n):
    if n[0] == 'paren' and n[1][0] not in ('call', 'method') and n[1] != ['const', '...']:
        return n[1]
    if n[0] == 'bin' and n[1] in ('+', '-', '*'):
        a, b = n[2], n[3]
        y = number(b)
        if y is None: return n
        x = number(a)
        if x is None and a[0] == 'str' and re.fullmatch(r'-?\d+(\.\d+)?', a[1]):
            x = float(a[1]) if '.' in a[1] else int(a[1])
        if x is None: return n
        r = {'+': x + y, '-': x - y, '*': x * y}[n[1]]
        if abs(r) >= 2**53: return n
        return numnode(r)
    return n

# ---------------------------------------------------------------- string table
def field(tbl, key):
    for k, v in tbl[1]:
        if k == ['str', key]: return v
def string_table(ast):
    strings = alphabet = None
    for n in find(ast):
        if n[0] != 'table': continue
        t = n[1]
        # Either a single-entry wrapper ({ inner = {...} }) or the direct
        # table this generation writes (local Z = {906 strings}).
        if len(t) == 1 and t[0][1][0] == 'table':
            t = t[0][1][1]
        if len(t) > 100 and all(k is None and v[0] == 'str' for k, v in t):
            strings = strings or [v[1] for _, v in t]
        if len(t) == 64 and all(k and k[0] == 'str' and number(v) is not None for k, v in t):
            alphabet = alphabet or {k[1]: number(v) for k, v in t}
    if not strings or not alphabet: return None
    # rotation: for _, r in ipairs{{1,n},{1,k},{k+1,n}} do reverse(r) end
    ranges = None
    for n in find(ast):
        if n[0] == 'forin' and n[2][0][0] == 'call' and n[2][0][1] == ['name', 'ipairs']:
            t = n[2][0][2][0]
            ranges = [[number(x) for _, x in v[1]] for _, v in t[1]]; break
    for lo, hi in ranges or []:
        strings[lo-1:hi] = strings[lo-1:hi][::-1]
    def decode(s):
        v = bits = 0; out = bytearray()
        for c in s:
            if c == '=': break
            if c not in alphabet: return s
            v = v << 6 | alphabet[c]; bits += 6
            if bits >= 8: bits -= 8; out.append(v >> bits & 255)
        return out.decode('latin-1')
    return [decode(s) for s in strings]

def _offset_of(r):
    """Walk the key expression of strtab[key +/- n] down to the parameter."""
    off, e = 0, r[2]
    while e[0] == 'bin' and number(e[3]) is not None:
        y = number(e[3])
        if e[1] == '+': off += y
        elif e[1] == '-': off -= y
        elif e[1] == '*' and y == 1: pass
        else: break
        e = e[2]
    return off, e

def table_offset(ast):
    """Find the string accessor: box{R3 = function(T) return strtab[T + off] end}
    or this generation's direct `local function w(T) return strtab[T - off] end`."""
    for n in find(ast):
        if n[0] == 'localfunc':
            fn = n[2]
            if len(fn[1]) == 1 and fn[2] and fn[2][0][0] == 'return' and len(fn[2][0][1]) == 1:
                r = fn[2][0][1][0]
                if r[0] == 'index' and r[1][0] == 'name':
                    off, e = _offset_of(r)
                    if e == ['name', fn[1][0]]: return n[1], off
            continue
        if n[0] != 'local': continue
        for name, v in zip(n[1], n[2]):
            if v[0] != 'call' or len(v[2]) != 2 or v[2][0][0] != 'table': continue
            fn = v[2][0][1][0][1] if v[2][0][1] else None
            if not fn or fn[0] != 'func' or len(fn[1]) != 1 or len(fn[2]) != 1 or fn[2][0][0] != 'return': continue
            r = fn[2][0][1][0]
            if r[0] != 'index': continue
            off, e = _offset_of(r)
            if e == ['name', fn[1][0]]: return name, off
    return None

# ---------------------------------------------------------------- string cipher
def prometheus_params(ast):
    """Read the cipher constants out of the decoder body instead of hard-coding them."""
    seed_sub = 0; found = {}
    for n in find(ast):
        if n[0] == 'assign' and len(n[1]) == 1 and n[1][0][0] == 'func': pass
        if n[0] == 'assign' and len(n[1]) == 1 and n[1][0][0] == 'index' and n[2][0][0] == 'func' and len(n[2][0][1]) == 2:
            f = n[2][0]; seed = f[1][1]
            subs = [number(x[2][0][3]) for x in find(f[2]) if x[0] == 'assign' and x[1] == [['name', seed]]
                    and x[2][0][0] == 'bin' and x[2][0][1] == '-' and x[2][0][2] == ['name', seed]]
            if subs: found['seed_sub'] = sum(subs)
    mod45 = 35184372088832
    for n in find(ast):
        if n[0] == 'bin' and n[1] == '%' and number(n[3]) == mod45:
            e = n[2]
            if e[0] == 'bin' and e[1] == '+' and e[2][0] == 'bin' and e[2][1] == '*':
                found['add45'] = number(e[3]); found['mul45'] = number(e[2][3])
        if n[0] == 'bin' and n[1] == '%' and number(n[3]) == 257 and n[2][0] == 'bin' and n[2][1] == '*':
            if number(n[2][3]) is not None: found['mul8'] = number(n[2][3])
    return found

def decoder_init(ast):
    """This generation seeds the cipher inside the decoder itself:
    `g = seed % 2^45` beside `local v = <init>` — return (init, 'forward')."""
    mod45 = 35184372088832
    for n in find(ast):
        if n[0] not in ('func', 'localfunc'): continue
        seed_assign = False
        for x in find(n):
            if (x[0] == 'assign' and x[2] and x[2][0][0] == 'bin' and x[2][0][1] == '%'
                    and x[2][0][3][0] == 'num' and number(x[2][0][3]) == mod45
                    and x[2][0][2][0] == 'name'):
                seed_assign = True
                break
        if not seed_assign: continue
        for x in find(n):
            if x[0] == 'local' and len(x[1]) == 1 and len(x[2]) == 1 and x[2][0][0] == 'num':
                v = number(x[2][0])
                if v is not None: return v, 'forward'
    return None

def make_decrypt(p, init, style='legacy'):
    def decrypt(data, seed):
        seed -= p.get('seed_sub', 0)
        s45, s8, prev, buf = seed % 2**45, seed % 255 + 2, init, []
        out = []
        for ch in (data if style == 'forward' else data[::-1]):
            if not buf:
                s45 = (s45 * p['mul45'] + p['add45']) % 2**45
                while True:
                    s8 = s8 * p['mul8'] % 257
                    if s8 != 1: break
                r = s8 % 32
                x = (math.floor(s45 / 2.0 ** (13 - (s8 - r) / 32)) % 4294967296.0) / 2.0 ** r
                rnd = math.floor((x % 1) * 4294967296.0) + math.floor(x)
                buf = list((rnd & 0xffffffff).to_bytes(4, 'little'))
            prev = (ord(ch) + buf.pop() + prev) % 256
            out.append(chr(prev))
        return ''.join(out)
    return decrypt

def initial_value(ast, strings, off):
    """prevVal starts at the secret_key_8 box:  box{iX = N}  declared right before the byte loop."""
    for n in find(ast):
        if n[0] == 'local' and len(n[1]) == 1 and n[2] and n[2][0][0] == 'call':
            a = n[2][0][2]
            if len(a) == 2 and a[0][0] == 'table' and len(a[0][1]) == 1:
                k, v = a[0][1][0]
                if k == ['str', 'iX']: return number(v)
    # generic fallback: the single-number box assigned inside the loop with "% 256"
    return None
