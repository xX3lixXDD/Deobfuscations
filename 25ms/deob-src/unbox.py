"""Scope-aware removal of the single-field metatable wrappers ("boxes")."""
import lua
OPS = {'__add':'+', '__sub':'-', '__mul':'*', '__div':'/', '__pow':'^', '__concat':'..', '__index':'[]'}
def box_info(v):
    if v[0] != 'call' or v[1][0] != 'name' or len(v[2]) != 2: return None
    data, meta = v[2]
    if data[0] != 'table' or meta[0] != 'table' or len(data[1]) != 1 or len(meta[1]) != 2: return None
    key, init = data[1][0]
    if not key or key[0] != 'str': return None
    key = key[1]; get, sett = set(), set()
    self_field = ['index', None, ['str', key]]
    for mk, f in meta[1]:
        if not mk or mk[1] not in OPS or f[0] != 'func' or len(f[1]) != 2 or len(f[2]) != 1: return None
        T, N = f[1]; st = f[2][0]; fld = ['index', ['name', T], ['str', key]]
        if st == ['assign', [fld], [['name', N]]]: sett.add(OPS[mk[1]])
        elif st == ['return', [fld]] or st == ['return', [['call', ['name','rawget'], [['name',T], ['str',key]]]]]:
            get.add(OPS[mk[1]])
        else: return None
    return {'key': key, 'init': init, 'get': get, 'set': sett, 'bad': False, 'noop': init[0] == 'func' and not init[2]}

class Walker:
    """One traversal; mode 'scan' marks unsafe boxes, mode 'rewrite' removes safe ones."""
    def __init__(s, rewrite, infos): s.rewrite, s.infos, s.scopes, s.count = rewrite, infos, [{}], 0
    def look(s, name):
        for sc in reversed(s.scopes):
            if name in sc: return sc[name]
    def box(s, e):
        while e[0] == 'paren': e = e[1]
        if e[0] == 'name':
            b = s.look(e[1])
            if b and not (s.rewrite and b['bad']): return e, b
        return None, None
    def block(s, b, names=(), keep=False):
        s.scopes.append({n: None for n in names})
        b[:] = [s.stat(x) for x in b]
        if not keep: s.scopes.pop()
    def stat(s, n):
        k = n[0]
        if k == 'local':
            infos = []
            for i, v in enumerate(n[2]):
                inf = s.infos.get(id(v))
                if inf is None and not s.rewrite:
                    inf = box_info(v)
                    if inf: s.infos[id(v)] = inf
                infos.append(inf)
            for i, v in enumerate(n[2]):
                inf = infos[i]
                if inf:
                    if s.rewrite and not inf['bad']:
                        n[2][i] = s.expr(inf['init']); s.count += 1
                    else:
                        v[2][0][1][0][1] = s.expr(v[2][0][1][0][1])
                else: n[2][i] = s.expr(v)
            for i, name in enumerate(n[1]):
                s.scopes[-1][name] = infos[i] if i < len(infos) else None
        elif k == 'localfunc':
            s.scopes[-1][n[1]] = None; n[2] = s.expr(n[2])
        elif k == 'assign':
            n[1] = [s.target(t) for t in n[1]]; n[2] = [s.expr(e) for e in n[2]]
        elif k == 'compound': n[2] = s.target(n[2]); n[3] = s.expr(n[3])
        elif k == 'callstat':
            c = n[1]
            if c[0] == 'call' and c[1][0] == 'index' and len(c[2]) == 1:
                _, jb = s.box(c[1][1])
                if jb and jb['noop']:
                    a = c[2][0]
                    while a[0] == 'paren': a = a[1]
                    if a[0] in ('bin', 'index'):
                        lhs = a[2] if a[0] == 'bin' else a[1]
                        e, b = s.box(lhs)
                        op = a[1] if a[0] == 'bin' else '[]'
                        if e and op in b['set']:
                            val = s.expr(a[3] if a[0] == 'bin' else a[2])
                            if s.rewrite: return ['assign', [e], [val]]
                            if a[0] == 'bin': a[3] = val
                            else: a[2] = val
                            return n
            n[1] = s.expr(c)
        elif k == 'if':
            for arm in n[1]: arm[0] = s.expr(arm[0]); s.block(arm[1])
            if n[2] is not None: s.block(n[2])
        elif k == 'while': n[1] = s.expr(n[1]); s.block(n[2])
        elif k == 'do': s.block(n[1])
        elif k == 'repeat': s.block(n[1], keep=True); n[2] = s.expr(n[2]); s.scopes.pop()
        elif k == 'fornum': n[2] = [s.expr(e) for e in n[2]]; s.block(n[3], [n[1]])
        elif k == 'forin': n[2] = [s.expr(e) for e in n[2]]; s.block(n[3], n[1])
        elif k == 'return': n[1] = [s.expr(e) for e in n[1]]
        return n
    def target(s, t):
        if t[0] == 'name':
            b = s.look(t[1])
            if b: b['bad'] = True
            return t
        if t[0] == 'index':
            e, b = s.box(t[1])
            if e:
                if t[2] == ['str', b['key']]: return e if s.rewrite else t
                b['bad'] = True
        return s.expr(t)
    def expr(s, n):
        k = n[0]
        if k == 'name':
            b = s.look(n[1])
            if b and not b['noop']: b['bad'] = True
        elif k == 'bin':
            e, b = s.box(n[2])
            if e and n[1] in b['get'] and n[3][0] == 'str': return e if s.rewrite else n
            n[2] = s.expr(n[2]); n[3] = s.expr(n[3])
        elif k == 'index':
            e, b = s.box(n[1])
            if e:
                if '[]' in b['get'] and n[2][0] == 'str' or n[2] == ['str', b['key']]: return e if s.rewrite else n
                b['bad'] = True
            n[1] = s.expr(n[1]); n[2] = s.expr(n[2])
        elif k == 'func': s.block(n[2], n[1])
        elif k == 'call': n[1] = s.expr(n[1]); n[2] = [s.expr(x) for x in n[2]]
        elif k == 'method': n[1] = s.expr(n[1]); n[3] = [s.expr(x) for x in n[3]]
        elif k == 'table': n[1] = [[None if a is None else s.expr(a), s.expr(v)] for a, v in n[1]]
        elif k == 'paren': n[1] = s.expr(n[1])
        elif k == 'un': n[2] = s.expr(n[2])
        elif k == 'ifexp': n[1:] = [s.expr(x) for x in n[1:]]
        return n

def unbox(ast):
    infos = {}
    scan = Walker(False, infos); scan.block(ast)
    rw = Walker(True, infos); rw.block(ast)
    return rw.count, len(infos)
