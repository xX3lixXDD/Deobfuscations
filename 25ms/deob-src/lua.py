"""Small Lua/Luau parser and pretty printer. AST nodes are lists: [kind, ...]."""
import re
KW=set("and break do else elseif end false for function if in local nil not or repeat return then true until while".split())
TOK=re.compile(r'''(?P<ws>\s+)|(?P<com>--(?:\[(?P<ce>=*)\[.*?\](?P=ce)\]|[^\n]*))|(?P<long>\[(?P<le>=*)\[.*?\](?P=le)\])
|(?P<num>0[xX][0-9a-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)
|(?P<name>[A-Za-z_]\w*)|(?P<str>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)
|(?P<op>\.\.\.|\.\.=|//=|\.\.|==|~=|<=|>=|\+=|-=|\*=|/=|%=|\^=|::|//|<<|>>|[-+*/%^#<>=(){}\[\];:,.@&|~?])''',re.S|re.X)
ESC={'a':7,'b':8,'f':12,'n':10,'r':13,'t':9,'v':11,'\\':92,'"':34,"'":39,'`':96,'\n':10,'{':123}
def unescape(s):
    def f(m):
        e=m.group(1)
        if e[0].isdigit(): return chr(int(e))
        if e[0]=='x': return chr(int(e[1:],16))
        if e[0]=='z': return ''
        if e[0]=='u': return chr(int(e[2:-1],16)).encode().decode('latin-1')
        return chr(ESC.get(e,ord(e)))
    return re.sub(r'\\(\d{1,3}|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|z\s*|.)',f,s,flags=re.S)
def lex(src):
    p=0; out=[]
    while p<len(src):
        m=TOK.match(src,p)
        if not m: raise SyntaxError(f'bad character at {p}: {src[p:p+40]!r}')
        p=m.end(); k=m.lastgroup; v=m.group()
        if m.group('ws') or m.group('com'): continue
        if m.group('long') is not None:
            n=len(m.group('le'))+2; b=v[n:-n]; out.append(('str',b[1:] if b[:1]=='\n' else b))
        elif k=='str':
            if v[0]=='`' and re.search(r'(?<!\\)\{',v): raise SyntaxError('interpolated string not supported')
            out.append(('str',unescape(v[1:-1])))
        elif k=='num': out.append(('num',v))
        elif k=='name': out.append(('kw' if v in KW else 'name',v))
        else: out.append(('op',v))
    out.append(('eof','')); return out
PREC={'or':(1,1),'and':(2,2),'<':(3,3),'>':(3,3),'<=':(3,3),'>=':(3,3),'~=':(3,3),'==':(3,3),'..':(9,8),'+':(10,10),'-':(10,10),'*':(11,11),'/':(11,11),'//':(11,11),'%':(11,11),'^':(14,13)}
UN=12
class Parser:
    def __init__(s,src): s.t=lex(src); s.i=0
    def peek(s,o=0): return s.t[s.i+o]
    def next(s): x=s.t[s.i]; s.i+=1; return x
    def isv(s,*v): k,x=s.t[s.i]; return k in('op','kw') and x in v
    def accept(s,v):
        if s.isv(v): s.i+=1; return True
        return False
    def expect(s,v):
        if not s.accept(v): raise SyntaxError(f'expected {v} got {s.t[s.i-5:s.i+5]}')
    def name(s):
        k,v=s.next()
        if k!='name': raise SyntaxError(f'name expected near {s.t[s.i-5:s.i+3]}')
        return v
    def chunk(s):
        b=s.block()
        if s.peek()[0]!='eof': raise SyntaxError(f'trailing {s.t[s.i-3:s.i+5]}')
        return b
    def block(s):
        out=[]
        while not (s.peek()[0]=='eof' or s.isv('end','else','elseif','until')):
            st=s.stat()
            if st: out.append(st)
        return out
    def typeann(s):
        if s.accept(':'):
            s.name()
            while s.accept('.'): s.name()
            s.accept('?')
    def body(s,method=False):
        s.expect('('); ps=['self'] if method else []
        while not s.isv(')'):
            if s.accept('...'): ps.append('...')
            else: ps.append(s.name()); s.typeann()
            if not s.accept(','): break
        s.expect(')'); b=s.block(); s.expect('end'); return ['func',ps,b]
    def stat(s):
        if s.accept(';'): return None
        attr=''
        if s.accept('@'): attr=s.name()
        if s.accept('local'):
            if s.accept('function'):
                n=s.name(); return ['localfunc',n,s.body()]
            ns=[]
            while True:
                ns.append(s.name()); s.typeann()
                if not s.accept(','): break
            return ['local',ns,s.explist() if s.accept('=') else []]
        if s.accept('function'):
            t=['name',s.name()]; m=False
            while s.isv('.',':'):
                m=s.next()[1]==':'; t=['index',t,['str',s.name()]]
                if m: break
            return ['assign',[t],[s.body(m)]]
        if s.accept('if'):
            arms=[]
            while True:
                c=s.expr(); s.expect('then'); arms.append([c,s.block()])
                if not s.accept('elseif'): break
            e=s.block() if s.accept('else') else None
            s.expect('end'); return ['if',arms,e]
        if s.accept('while'):
            c=s.expr(); s.expect('do'); b=s.block(); s.expect('end'); return ['while',c,b]
        if s.accept('do'):
            b=s.block(); s.expect('end'); return ['do',b]
        if s.accept('repeat'):
            b=s.block(); s.expect('until'); return ['repeat',b,s.expr()]
        if s.accept('for'):
            ns=[]
            while True:
                ns.append(s.name()); s.typeann()
                if not s.accept(','): break
            if s.accept('='):
                es=s.explist(); s.expect('do'); b=s.block(); s.expect('end'); return ['fornum',ns[0],es,b]
            s.expect('in'); es=s.explist(); s.expect('do'); b=s.block(); s.expect('end'); return ['forin',ns,es,b]
        if s.accept('return'):
            es=[] if s.peek()[0]=='eof' or s.isv('end','else','elseif','until',';') else s.explist()
            s.accept(';'); return ['return',es]
        if s.accept('break'): return ['break']
        if s.peek()==('name','continue') and not (s.peek(1)[0]=='str' or s.peek(1)[1] in('(','=','.','[',':',',','{')):
            s.next(); return ['continue']
        e=s.suffixed()
        if s.isv('+=','-=','*=','/=','%=','^=','..=','//='):
            op=s.next()[1]; return ['compound',op,e,s.expr()]
        if s.isv('=',','):
            ts=[e]
            while s.accept(','): ts.append(s.suffixed())
            s.expect('='); return ['assign',ts,s.explist()]
        if e[0] not in('call','method'): raise SyntaxError(f'bad statement near {s.t[s.i-8:s.i+3]}')
        return ['callstat',e]
    def explist(s):
        l=[s.expr()]
        while s.accept(','): l.append(s.expr())
        return l
    def expr(s,limit=0):
        if s.isv('not','-','#'):
            o=s.next()[1]; e=['un',o,s.expr(UN)]
        else: e=s.simple()
        while s.peek()[0] in('op','kw') and s.peek()[1] in PREC and PREC[s.peek()[1]][0]>limit:
            o=s.next()[1]; e=['bin',o,e,s.expr(PREC[o][1])]
        if s.accept('::'): s.name()
        return e
    def simple(s):
        k,v=s.peek()
        if k=='num': s.next(); return ['num',v]
        if k=='str': s.next(); return ['str',v]
        if s.accept('nil'): return ['const','nil']
        if s.accept('true'): return ['const','true']
        if s.accept('false'): return ['const','false']
        if s.accept('...'): return ['const','...']
        if s.accept('function'): return s.body()
        if s.accept('@'): s.name(); s.expect('function'); return s.body()
        if s.isv('{'): return s.table()
        if s.accept('if'):
            c=s.expr(); s.expect('then'); a=s.expr(); s.expect('else'); return ['ifexp',c,a,s.expr()]
        return s.suffixed()
    def table(s):
        s.expect('{'); f=[]
        while not s.isv('}'):
            if s.accept('['):
                k=s.expr(); s.expect(']'); s.expect('='); f.append([k,s.expr()])
            elif s.peek()[0]=='name' and s.peek(1)==('op','='):
                k=['str',s.name()]; s.next(); f.append([k,s.expr()])
            else: f.append([None,s.expr()])
            if not (s.accept(',') or s.accept(';')): break
        s.expect('}'); return ['table',f]
    def args(s):
        if s.accept('('):
            a=[] if s.isv(')') else s.explist(); s.expect(')'); return a
        if s.isv('{'): return [s.table()]
        return [['str',s.next()[1]]]
    def suffixed(s):
        if s.accept('('):
            e=['paren',s.expr()]; s.expect(')')
        else: e=['name',s.name()]
        while True:
            if s.accept('.'): e=['index',e,['str',s.name()]]
            elif s.accept('['):
                k=s.expr(); s.expect(']'); e=['index',e,k]
            elif s.accept(':'):
                n=s.name(); e=['method',e,n,s.args()]
            elif s.isv('(','{') or s.peek()[0]=='str': e=['call',e,s.args()]
            else: return e

def quote(v):
    r={'\\':'\\\\','"':'\\"','\n':'\\n','\r':'\\r','\t':'\\t'}
    return '"'+''.join(r.get(c,c if 32<=ord(c)<127 else '\\%03d'%ord(c)) for c in v)+'"'
def isid(v): return re.fullmatch(r'[A-Za-z_]\w*',v) and v not in KW and v!='continue'
class Printer:
    def block(s,b,d):
        out=[]
        for st in b:
            t=s.stat(st,d)
            if t.startswith('(') and out: t=';'+t
            out.append('\t'*d+t)
        return '\n'.join(out)
    def inner(s,b,d): return ('\n'+s.block(b,d+1) if b else '')+'\n'+'\t'*d
    def el(s,l,d): return ', '.join(s.e(x,d) for x in l)
    def fn(s,f,d): return '('+', '.join(f[1])+')'+s.inner(f[2],d)+'end'
    def stat(s,n,d):
        k=n[0]
        if k=='local': return 'local '+', '.join(n[1])+(' = '+s.el(n[2],d) if n[2] else '')
        if k=='localfunc': return 'local function '+n[1]+s.fn(n[2],d)
        if k=='assign': return s.el(n[1],d)+' = '+s.el(n[2],d)
        if k=='compound':
            # Expand Luau compound assignment (x += y -> x = x + y) so the
            # recovered source stays Lua 5.1-compatible for every consumer.
            lhs = s.e(n[2], d)
            return f'{lhs} = {lhs} {n[1][:-1]} {s.e(n[3], d)}'
        if k=='callstat': return s.e(n[1],d)
        if k=='if':
            out=''
            for i,(c,b) in enumerate(n[1]): out+=('if ' if not i else 'elseif ')+s.e(c,d)+' then'+s.inner(b,d)
            e=n[2]
            while e is not None and len(e)==1 and e[0][0]=='if':
                for c,b in e[0][1]: out+='elseif '+s.e(c,d)+' then'+s.inner(b,d)
                e=e[0][2]
            if e is not None: out+='else'+s.inner(e,d)
            return out+'end'
        if k=='while': return f'while {s.e(n[1],d)} do{s.inner(n[2],d)}end'
        if k=='do': return 'do'+s.inner(n[1],d)+'end'
        if k=='repeat': return 'repeat'+s.inner(n[1],d)+'until '+s.e(n[2],d)
        if k=='fornum': return f'for {n[1]} = {s.el(n[2],d)} do{s.inner(n[3],d)}end'
        if k=='forin': return f'for {", ".join(n[1])} in {s.el(n[2],d)} do{s.inner(n[3],d)}end'
        if k=='return': return 'return '+s.el(n[1],d) if n[1] else 'return'
        return k
    def prefix(s,x,d):
        t=s.e(x,d)
        return t if x[0] in('name','index','call','method','paren') else '('+t+')'
    def e(s,n,d):
        k=n[0]
        if k in('name','num','const'): return n[1]
        if k=='str': return quote(n[1])
        if k=='paren': return t if (t:=s.e(n[1],d)) and n[1][0] in('name','num','str') and False else '('+t+')'
        if k=='index':
            if n[2][0]=='str' and isid(n[2][1]): return s.prefix(n[1],d)+'.'+n[2][1]
            i=s.e(n[2],d); return s.prefix(n[1],d)+'['+(' '+i+' ' if i.startswith('[') else i)+']'
        if k=='call': return s.prefix(n[1],d)+'('+s.el(n[2],d)+')'
        if k=='method': return s.prefix(n[1],d)+':'+n[2]+'('+s.el(n[3],d)+')'
        if k=='func': return 'function'+s.fn(n,d)
        if k=='table':
            f=[]
            for key,v in n[1]:
                if key is None: f.append(s.e(v,d))
                elif key[0]=='str' and isid(key[1]): f.append(key[1]+' = '+s.e(v,d))
                else: f.append('['+s.e(key,d)+'] = '+s.e(v,d))
            return '{'+', '.join(f)+'}'
        if k=='ifexp': return f'if {s.e(n[1],d)} then {s.e(n[2],d)} else {s.e(n[3],d)}'
        if k=='un':
            c=n[2]; t=s.e(c,d)
            if c[0]=='ifexp' or (c[0]=='bin' and PREC[c[1]][0]<=UN): t='('+t+')'
            sep=' ' if n[1]=='not' or t.startswith('-') else ''
            return n[1]+sep+t
        if k=='bin':
            o=n[1]; L,R=PREC[o]
            a=s.e(n[2],d); b=s.e(n[3],d)
            x=n[2]
            if x[0]=='ifexp' or (x[0]=='bin' and PREC[x[1]][1]<L) or (x[0]=='un' and UN<L) or (o=='^' and a.startswith('-')): a='('+a+')'
            y=n[3]
            if y[0]=='ifexp' or (y[0]=='bin' and PREC[y[1]][0]<=R): b='('+b+')'
            return f'{a} {o} {b}'
        raise ValueError(k)
def dump(block): return Printer().block(block,0)+'\n'
