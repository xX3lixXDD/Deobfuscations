#!/usr/bin/env python3
"""Static deobfuscator for scripts tagged 'obfuscated @ discord.gg/25ms'. Never executes the input.
usage: python3 -I deob.py INPUT [INPUT...] [-o OUTDIR]"""
import sys, os, re, argparse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.setrecursionlimit(100000)
import lua, prometheus as P, unbox, p25ms

def deob_table_variant(src, out, log):
    ast = lua.Parser(src).chunk()
    P.walk(ast, P.fold)
    strings = P.string_table(ast); found = P.table_offset(ast)
    if not strings or not found: raise ValueError('string table or accessor not found')
    wname, off = found
    stats = dict(table=0, joined=0, decrypted=0)
    def lookups(n):
        if n[0] == 'call' and len(n[2]) == 1:
            f, a = n[1], n[2][0]
            if f[0] == 'bin' and f[1] == '*' and f[2] == ['name', wname] and f[3][0] == 'str' and P.number(a) is not None:
                i = P.number(a) + off
                if 1 <= i <= len(strings): stats['table'] += 1; return ['str', strings[i-1]]
            if f[0] == 'name' and f[1] == wname and P.number(a) is not None:
                i = P.number(a) + off
                if 1 <= i <= len(strings): stats['table'] += 1; return ['str', strings[i-1]]
            if a[0] == 'table' and len(a[1]) >= 2 and a[1][-1][1][0] == 'table':
                order = [P.number(v) for _, v in a[1][:-1]]; parts = [v for _, v in a[1][-1][1][1]]
                if None not in order and sorted(order) == list(range(1, len(parts)+1)) and all(p[0] == 'str' for p in parts):
                    stats['joined'] += 1; return ['str', ''.join(parts[i-1][1] for i in order)]
        return n
    P.walk(ast, lookups)
    params = P.prometheus_params(ast); init = P.initial_value(ast, strings, off)
    style = 'legacy'
    if init is None:
        found = P.decoder_init(ast)
        if found: init, style = found
    if init is not None and {'mul45', 'add45', 'mul8'} <= params.keys():
        dec = P.make_decrypt(params, init, style); plain = []
        def decrypt(n):
            if n[0] == 'index' and n[2][0] == 'call' and len(n[2][2]) == 2:
                s, k = n[2][2]
                if s[0] == 'str' and (P.number(k) or 0) > 10**9:
                    v = dec(s[1], P.number(k)); stats['decrypted'] += 1; plain.append(v); return ['str', v]
            return n
        P.walk(ast, decrypt)
        open(out + '.strings.txt', 'w').write(''.join(lua.quote(v) + '\n' for v in plain))
        log(f'cipher constants: {params} initial={init}')
    else: log(f'string cipher constants not recovered: {params} initial={init}')
    removed, total = unbox.unbox(ast)
    P.walk(ast, P.fold)
    text = lua.dump(ast); lua.Parser(text).chunk()
    open(out + '.deob.lua', 'w').write(text)
    log(f'table lookups inlined: {stats["table"]}, split strings joined: {stats["joined"]}, encrypted strings: {stats["decrypted"]}')
    log(f'wrappers removed: {removed}/{total}')
    open(out + '.table.txt', 'w').write(''.join(f'{i+1}\t{lua.quote(v)}\n' for i, v in enumerate(strings)))

def deob_packed_variant(src, out, log):
    key, body = next(p25ms.long_strings(src))
    alpha = re.search(r'\(\[(=*)\[(.{85})\]\1\],B,B\)', src, re.S).group(2)
    data = p25ms.ld2(p25ms.b85(body, alpha))
    subs = [int(x) for x in re.findall(r'-(\d+)\)%4294967296', src)][:2]
    n1, n2 = [(int.from_bytes(data[i*4:i*4+4], 'big') - subs[i]) % 2**32 for i in range(2)]
    if 8 + n1 + n2 != len(data): raise ValueError('section lengths do not match')
    loader, payload = data[8:8+n1].decode('latin-1'), data[8+n1:]
    open(out + '.payload.bin', 'wb').write(payload)
    ast = lua.Parser(loader).chunk(); P.walk(ast, P.fold)
    base, count = packed_strings(ast)
    text = lua.dump(ast); lua.Parser(text).chunk()
    open(out + '.loader.lua', 'w').write(text)
    log(f'unpacked: loader {n1} bytes, encrypted VM payload {n2} bytes')
    log(f'loader strings decoded: {count} (shift base {base})')

def packed_strings(ast):
    """Decode ou({..}) :  char((b[j] - BASE - j) % 256).  BASE is a parameter of the outer function."""
    dec = None
    for n in P.find(ast):
        if n[0] == 'localfunc' and len(n[2][1]) == 1:
            for x in P.find(n[2][2]):
                if (x[0] == 'bin' and x[1] == '%' and P.number(x[3]) == 256 and x[2][0] in ('bin', 'paren')):
                    e = x[2][1] if x[2][0] == 'paren' else x[2]
                    if e[1] == '-' and e[2][0] == 'bin' and e[2][1] == '-' and e[2][2][0] == 'index' and e[2][3][0] == 'name':
                        dec, basename = n[1], e[2][3][1]
    if not dec: return None, 0
    base = None
    for n in P.find(ast):
        if n[0] == 'call':
            f = n[1][1] if n[1][0] == 'paren' else n[1]
            if f[0] == 'func' and basename in f[1]:
                i = f[1].index(basename)
                if i < len(n[2]) and P.number(n[2][i]) is not None: base = P.number(n[2][i])
    if base is None: return None, 0
    count = 0
    def sub(n):
        nonlocal count
        if n[0] == 'call' and n[1] == ['name', dec] and len(n[2]) == 1 and n[2][0][0] == 'table':
            vals = [P.number(v) for _, v in n[2][0][1]]
            if vals and None not in vals:
                count += 1; return ['str', ''.join(chr((v - base - j) % 256) for j, v in enumerate(vals, 1))]
        return n
    P.walk(ast, sub)
    return base, count

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('inputs', nargs='+'); ap.add_argument('-o', '--outdir', default='deobfuscated')
    a = ap.parse_args(); os.makedirs(a.outdir, exist_ok=True); failed = 0
    for path in a.inputs:
        src = open(path, encoding='latin-1').read()
        out = os.path.join(a.outdir, os.path.splitext(os.path.basename(path))[0])
        log = lambda m: print('   ', m)
        packed = 'LD2' in src and re.search(r'\[\d+\]=\[=*\[', src)
        print(f'{path}: {"packed (base85 + LD2) variant" if packed else "string-table variant"}')
        try: (deob_packed_variant if packed else deob_table_variant)(src, out, log)
        except Exception as e: failed += 1; print('    FAILED:', type(e).__name__, e)
    sys.exit(1 if failed else 0)
if __name__ == '__main__': main()
