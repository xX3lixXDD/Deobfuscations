import re
def long_strings(s):
    for m in re.finditer(r'\[(\d+)\]=\[(=*)\[(.*?)\]\2\]',s,re.S):
        yield m.group(1),m.group(3)
def b85(text,alpha):
    d={c:i for i,c in enumerate(alpha)}
    out=bytearray()
    for i in range(0,len(text),5):
        g=text[i:i+5]
        if len(g)==1: raise ValueError('truncated base85')
        v=0
        for c in g: v=v*85+d[c]
        for _ in range(5-len(g)): v=v*85+84
        out+=(v&0xffffffff).to_bytes(4,'big')[:len(g)-1]
    return bytes(out)
def lz4_block(src,size):
    o=bytearray(); c=0
    def ext(n):
        nonlocal c
        if n==15:
            while True:
                x=src[c]; c+=1; n+=x
                if x<255: break
        return n
    while c<len(src):
        t=src[c]; c+=1
        L=ext(t>>4); o+=src[c:c+L]; c+=L
        if c==len(src): break
        off=src[c]|src[c+1]<<8; c+=2
        M=ext(t&15)+4
        if not 0<off<=len(o): raise ValueError('bad match offset')
        for _ in range(M): o.append(o[-off])
    if len(o)!=size: raise ValueError('block size mismatch')
    return bytes(o)
def ld2(v):
    if v[:3]!=b'LD2': raise ValueError('not LD2')
    u=lambda p:int.from_bytes(v[p:p+2],'little')
    total=u(3)|u(5)<<16; c=7; out=bytearray()
    while len(out)<total:
        kind=v[c]; raw,comp=u(c+1),u(c+3); c+=5
        blk=v[c:c+comp]; c+=comp
        out+= blk if kind==0 else lz4_block(blk,raw)
    if c!=len(v) or len(out)!=total: raise ValueError('LD2 length mismatch')
    return bytes(out)
