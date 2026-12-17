"""Static and isolated synthetic regressions. Never executes untrusted input."""
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deobfuscator'))
from deobfhercules import deobfuscate, _emit
from deobfhercules.deserializer import Chunk, Instruction, deserialize
from deobfhercules.hercules_opcode import OPNAMES
from deobfhercules.lua54_bytecode import decode_instruction, parse as parse54
from deobfhercules.payload import decode_payload, decode_bytecode_encoder, find_bytecode_encoder_payload
from deobfhercules.vm_analysis import analyse_proto
from deobfhercules.vm_reconstruction import reconstruct

LUA = os.environ.get('HERCULES_TEST_LUA51')


def ins(name, **kw):
    return Instruction(S=OPNAMES.index(name), **kw)


def abc(name, a=0, b=0, c=0, mb=0, mc=0, raw=0):
    return struct.pack('<IBBHBBHH', raw, OPNAMES.index(name), 1, a, mb, mc, b, c)


def abx(name, a=0, bx=0, mb=0, raw=0):
    return struct.pack('<IBBHBBI', raw, OPNAMES.index(name), 2, a, mb, 0, bx)


def chunk_bytes(instructions, consts=(), children=(), up=0, params=0, stack=4, declared=None):
    parts = [bytes([up, params, stack]), struct.pack('<I', len(instructions)), *instructions,
             struct.pack('<I', len(consts) if declared is None else declared)]
    for c in consts:
        if isinstance(c, bool): parts.append(bytes([1, int(c)]))
        elif isinstance(c, (int, float)): parts.append(b'\x03' + struct.pack('<d', c))
        elif isinstance(c, bytes): parts.append(b'\x04' + struct.pack('<I', len(c)) + c)
        else: raise TypeError(c)
    parts.extend([struct.pack('<I', len(children)), *children])
    return b''.join(parts)


def candidate(c):
    r = reconstruct(analyse_proto(c, 'main'))
    if not r.source:
        raise AssertionError(r.reason)
    return r.source


def run_lua(script):
    if not LUA:
        raise unittest.SkipTest('set HERCULES_TEST_LUA51 to test trusted synthetic programs')
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'fixture.lua'
        path.write_text(script, encoding='utf-8')
        result = subprocess.run([LUA, str(path)], text=True, capture_output=True, timeout=5)
        if result.returncode:
            raise AssertionError(result.stderr)
        return result.stdout


class DecoderTests(unittest.TestCase):
    def test_records_false_zero_empty_and_nested_proto(self):
        child = chunk_bytes([abc('RETURN', b=1)], up=0, params=0, stack=1)
        blob = chunk_bytes([abx('LOADK', bx=0, mb=1, raw=0x12345678), abc('RETURN', b=2)],
                           [False, 0, b''], [child])
        root = deserialize(blob)
        self.assertIs(root.Constants[0], False)
        self.assertEqual(root.Constants[1], 0)
        self.assertEqual(root.Constants[2], '')
        self.assertIs(root.Instructions[0].D, False)
        self.assertEqual(root.Instructions[0].raw, 0x12345678)
        self.assertIs(root.Protos[0].Parent, root)
        self.assertEqual(root.Protos[0].Index, 0)

    def test_empty_wire_constant_is_preserved_but_not_guessed_in_candidate(self):
        blob = chunk_bytes([abx('LOADK', bx=0, mb=1), abc('RETURN', b=2)], [b''], stack=1)
        root = deserialize(blob)
        self.assertEqual(root.Constants, [''])
        result = reconstruct(analyse_proto(root, 'main'))
        self.assertFalse(result.source)
        self.assertIn('empty string constant semantics', result.reason)
        self.assertFalse(_emit(root, blob, 'decompiled', 'VM').success)

    def test_bad_records_never_return_empty_chunk(self):
        blob = chunk_bytes([abc('RETURN', b=1)], children=[chunk_bytes([abc('RETURN', b=1)])])
        for damaged in (b'', blob[:-1], blob + b'\x00', blob[:4], b'\x00\x00\x01\xff\xff\xff\xff'):
            with self.subTest(size=len(damaged)), self.assertRaises((ValueError, IndexError)):
                deserialize(damaged)
        invalid_type = bytearray(chunk_bytes([abc('RETURN', b=1)]))
        invalid_type[12] = 99
        with self.assertRaisesRegex(ValueError, 'instruction type'):
            deserialize(bytes(invalid_type))

    def test_inferred_boundary_and_unresolved_ref_reported(self):
        # Last constant omitted, but referenced: it must not be substituted by nil.
        root = deserialize(chunk_bytes([abx('LOADK', bx=1, mb=1), abc('RETURN', b=2)],
                                       [False], declared=2))
        self.assertEqual(root.Constants, [False])
        self.assertTrue(root.wire_warnings)
        self.assertTrue(root.Instructions[0].unresolved)
        self.assertIn('constant index 1', root.Instructions[0].unresolved[0])

    def test_large_bounded_proto_and_bad_constant_tag(self):
        blob = chunk_bytes([abc('MOVE', a=0, b=0)] * 4096 + [abc('RETURN', b=1)])
        self.assertEqual(len(deserialize(blob).Instructions), 4097)
        bad = bytearray(chunk_bytes([abc('RETURN', b=1)], [True, False]))
        bad[7 + 14 + 4] = 0xfe  # first constant tag, not a candidate trailing field
        with self.assertRaisesRegex(ValueError, 'constant tag'):
            deserialize(bytes(bad))

    def test_lua54_full_c_k_ax_and_signed_jump(self):
        raw = 16 | (3 << 7) | (1 << 15) | (255 << 16) | (255 << 24)
        op = decode_instruction(raw)
        self.assertEqual((op.A, op.B, op.C, op.k, op.raw), (3, 255, 255, 1, raw))
        ax = 0x123456
        extra = decode_instruction(82 | (ax << 7))
        self.assertEqual(extra.Ax, ax)
        jump = decode_instruction(56 | (((1 << 24) - 1 - 17) << 7))
        self.assertEqual(jump.f, -17)

    def test_payload_rejects_invalid_charset_and_separators(self):
        for encoded, charset in [('1_0', '00'), ('1_0', '_a'), ('1_0', '01'), ('1', '01')]:
            with self.subTest(encoded=encoded, charset=charset), self.assertRaises(ValueError):
                decode_payload(encoded, charset)

    @unittest.skipUnless(os.environ.get('HERCULES_TEST_LUA54'), 'Lua 5.4 compiler not configured')
    def test_lua54_real_chunk_and_truncation(self):
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / 'trusted.lua', Path(d) / 'trusted.luac'
            src.write_text('local n=3; return function(x) return x+n end\n')
            compiler = Path(d) / 'compile.lua'
            compiler.write_text('local f=assert(loadfile(arg[1])); local o=assert(io.open(arg[2],"wb")); o:write(string.dump(f)); o:close()\n')
            result = subprocess.run([os.environ['HERCULES_TEST_LUA54'], str(compiler), str(src), str(out)], capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            blob = out.read_bytes()
            root = parse54(blob)
            self.assertEqual(len(root.Protos), 1)
            self.assertIs(root.Protos[0].Parent, root)
            result = _emit(root, blob, 'decompiled', 'BytecodeEncoder')
            self.assertFalse(result.success)
            self.assertEqual(result.status, 'RECONSTRUCTION_ERROR')
            self.assertGreater(result.stats['total_instructions'], 0)
            self.assertIn('raw=0x', result.output)
            with self.assertRaises((ValueError, IndexError, struct.error)):
                parse54(blob[:-3])
            src.write_text('return "\\255\\195\\169"\n')
            result = subprocess.run([os.environ['HERCULES_TEST_LUA54'], str(compiler), str(src), str(out)], capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            binary = parse54(out.read_bytes())
            self.assertIn(b'\xff\xc3\xa9'.decode('latin1'), binary.Constants)


class FlowTests(unittest.TestCase):
    def test_profile_dependent_operators_fail_closed_without_proof(self):
        for name in ('LEN', 'NOT', 'POW'):
            with self.subTest(op=name):
                c = Chunk(Parameters=2, MaxStack=3, Instructions=[
                    ins(name, A=2, B=0, C=1), ins('RETURN', A=2, B=2)])
                a = analyse_proto(c, 'main')
                result = reconstruct(a)
                self.assertFalse(result.source)
                self.assertIn('requires a verified VM semantics profile', result.reason)
                self.assertTrue(reconstruct(a, native_len_not_pow=True).source)

    def test_explicit_native_operator_profile_synthetic_behavior(self):
        operators = []
        for name in ('LEN', 'NOT', 'POW'):
            c = Chunk(Parameters=2, MaxStack=3, Instructions=[
                ins(name, A=2, B=0, C=1), ins('RETURN', A=2, B=2)])
            result = reconstruct(analyse_proto(c, 'main'), native_len_not_pow=True)
            self.assertTrue(result.source, result.reason)
            operators.append(result.source)
        script = """
local len = %s
local neg = %s
local pow = %s
assert(len('hello')==5 and len({1,2,3})==3)
assert(neg(nil)==true and neg(false)==true and neg(0)==false and neg('')==false)
assert(pow(2,3)==8 and pow(-2,3)==-8 and pow(3,0)==1)
print('native profile operators match')
""" % tuple(operators)
        self.assertEqual(run_lua(script).strip(), 'native profile operators match')

    def test_join_explosion_falls_back_to_dispatch_and_preserves_open_results(self):
        # Each branch rejoins the next: naive tree expansion is exponential.
        instructions = []
        for _ in range(16):
            instructions += [ins('TEST', A=0, C=1), ins('JMP', f=1), ins('MOVE', A=3, B=1)]
        instructions += [ins('CALL', A=2, B=1, C=0), ins('RETURN', A=2, B=0)]
        c = Chunk(Parameters=3, MaxStack=4, Instructions=instructions)
        a = analyse_proto(c, 'main')
        result = reconstruct(a)
        self.assertTrue(result.source, result.reason)
        self.assertIn('local __herc_pc = 0', result.source)
        self.assertEqual(result.loop_edges, 0)
        self.assertEqual(result.translated, set(range(len(instructions))))
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local generated = %s
local count = 0
local function producer() count=count+1; return false, nil, 9, nil end
local function snap(...) local t={n=select('#',...),...};local s=tostring(t.n);for i=1,t.n do s=s..'|'..type(t[i])..':'..tostring(t[i]) end;return s end
local function reference(flag, value, f) return f() end
assert(snap(generated(true, 1, producer))==snap(reference(true, 1, producer)))
assert(snap(generated(false, nil, producer))==snap(reference(false, nil, producer)))
assert(count == 4)
print('joined branches and open results match')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'joined branches and open results match')

    def test_dispatch_fallback_still_rejects_unresolved_values(self):
        instructions = []
        for _ in range(16):
            instructions += [ins('TEST', A=0, C=1), ins('JMP', f=1), ins('MOVE', A=1, B=0)]
        instructions += [ins('LOADK', A=1, F=0, g=True), ins('RETURN', A=1, B=2)]
        c = Chunk(Parameters=1, MaxStack=2, Instructions=instructions)
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertFalse(result.source)
        self.assertIn('unresolved LOADK', result.reason)

    def test_upvalue_only_candidates_do_not_emit_unused_closure_helpers(self):
        c = Chunk(Parameters=1, Upvals=1, MaxStack=2, Instructions=[
            ins('SETUPVAL', A=0, B=0), ins('GETUPVAL', A=1, B=0), ins('RETURN', A=1, B=2)])
        r = reconstruct(analyse_proto(c, 'main'), connect_closures=True)
        self.assertTrue(r.source, r.reason)
        self.assertIn('__herc_up[0].set', r.source)
        self.assertNotIn('__herc_close', r.source)
        script = """
local value = 0
local __herc_up = {[0] = {get=function() return value end, set=function(x) value=x end}}
local f = %s
assert(f(false)==false and value==false)
assert(f(7)==7 and value==7)
print('shared cell matches')
""" % r.source
        self.assertEqual(run_lua(script).strip(), 'shared cell matches')

    def test_if_else_and_reachable_return_paths(self):
        c = Chunk(Parameters=1, MaxStack=2, Constants=[0, False], Instructions=[
            ins('TEST', A=0, C=1), ins('JMP', f=2),
            ins('LOADK', A=1, F=0, g=True), ins('RETURN', A=1, B=2),
            ins('LOADK', A=1, F=1, g=True), ins('RETURN', A=1, B=2)])
        a = analyse_proto(c, 'main')
        self.assertEqual(a.edges[0], (4, 2))
        r = reconstruct(a)
        self.assertTrue(r.source, r.reason)
        self.assertEqual(r.branches, 1)
        output = run_lua('local f = ' + r.source + '\nprint(f(true), f(false), f(nil))\n')
        self.assertEqual(output.strip().split(), ['false', '0', '0'])

    def test_testset_assignment_only_on_taken_branch(self):
        c = Chunk(Parameters=1, MaxStack=2, Constants=[42], Instructions=[
            ins('TESTSET', A=1, B=0, C=1), ins('JMP', f=2),
            ins('LOADK', A=1, F=0, g=True), ins('RETURN', A=1, B=2),
            ins('RETURN', A=1, B=2)])
        source = candidate(c)
        output = run_lua('local f = ' + source + '\nprint(f(7), f(false))\n')
        self.assertEqual(output.strip().split(), ['7', '42'])

    def test_calls_multiple_returns_and_evaluation_once(self):
        c = Chunk(Parameters=1, MaxStack=3, Instructions=[ins('CALL', A=0, B=1, C=3), ins('RETURN', A=0, B=3)])
        source = candidate(c)
        script = ('local count=0\nlocal function producer() count=count+1; return false,0 end\nlocal f = '
                  + source + '\nlocal a,b=f(producer); print(a,b,count)\n')
        self.assertEqual(run_lua(script).strip().split(), ['false', '0', '1'])

    def test_table_order_metatable_and_setlist(self):
        c = Chunk(Parameters=3, MaxStack=4, Instructions=[
            ins('SETLIST', A=0, B=2, C=1), ins('LOADK', A=3, F=0, g=True),
            ins('GETTABLE', A=3, B=0, C=3), ins('RETURN', A=3, B=2)], Constants=[1])
        source = candidate(c)
        script = ('local log={}\nlocal t=setmetatable({}, {__newindex=function(t,k,v) log[#log+1]=k..":"..tostring(v); rawset(t,k,v) end})\n'
                  'local f = ' + source + '\nprint(f(t, false, 0), table.concat(log, ","))\n')
        self.assertEqual(run_lua(script).strip().split(), ['false', '1:false,2:0'])

    def test_upvalues_are_explicit_mutable_bindings(self):
        c = Chunk(Upvals=1, Parameters=1, MaxStack=2, Instructions=[
            ins('GETUPVAL', A=1, B=0), ins('SETUPVAL', A=0, B=0), ins('RETURN', A=1, B=2)])
        source = candidate(c)
        script = 'local __herc_u0=9\nlocal f=' + source + '\nprint(f(12), f(false), __herc_u0)\n'
        self.assertEqual(run_lua(script).strip().split(), ['9', '12', 'false'])

    def test_arithmetic_and_debug_access(self):
        c = Chunk(Parameters=2, MaxStack=3, Instructions=[ins('ADD', A=2, B=0, C=1), ins('RETURN', A=2, B=2)])
        self.assertEqual(run_lua('local f=' + candidate(c) + '\nprint(f(2,3))\n').strip(), '5')
        d = Chunk(Parameters=1, MaxStack=4, Constants=['debug', 'getinfo', 'S', 'what'], Instructions=[
            ins('GETGLOBAL', A=1, F=0, g=True), ins('GETTABLE', A=1, B=1, C=257, a=True),
            ins('MOVE', A=2, B=0), ins('LOADK', A=3, F=2, g=True), ins('CALL', A=1, B=3, C=2),
            ins('GETTABLE', A=1, B=1, C=259, a=True), ins('RETURN', A=1, B=2)])
        script = 'local f=' + candidate(d) + '\nlocal function target() end\nprint(f(target))\n'
        self.assertEqual(run_lua(script).strip(), 'Lua')

    def test_rejects_unknown_open_return_invalid_jump_and_uninitialized_registers(self):
        cases = [
            Chunk(MaxStack=1, Instructions=[Instruction(S=99)]),
            Chunk(MaxStack=1, Instructions=[ins('RETURN', A=0, B=0)]),
            Chunk(MaxStack=1, Instructions=[ins('JMP', f=100)]),
            Chunk(MaxStack=1, Instructions=[ins('MOVE', A=0, B=0), ins('RETURN', A=0, B=2)]),
        ]
        for c in cases:
            r = reconstruct(analyse_proto(c, 'main'))
            self.assertFalse(r.source)
            self.assertTrue(r.reason)

    def test_identical_comparison_is_not_constant_folded(self):
        c = Chunk(Parameters=1, MaxStack=2, Instructions=[
            ins('EQ', A=1, B=0, C=0), ins('JMP', f=2),
            ins('LOADBOOL', A=1, B=0, C=0), ins('RETURN', A=1, B=2),
            ins('LOADBOOL', A=1, B=1, C=0), ins('RETURN', A=1, B=2)])
        src = candidate(c)
        self.assertIn('==', src)
        self.assertEqual(run_lua('local f=' + src + '\nprint(f(3), f(0/0))\n').strip().split(), ['true', 'false'])

    def test_concat_candidate_uses_vm_conversions_and_order(self):
        c = Chunk(Parameters=3, MaxStack=3, Instructions=[
            ins('CONCAT', A=0, B=0, C=2), ins('RETURN', A=0, B=2)])
        r = reconstruct(analyse_proto(c, 'main'))
        self.assertEqual(r.runtime_bindings, {'__herc_vm_type', '__herc_vm_tostring', '__herc_vm_format'})
        result = _emit(c, b'fixture', 'decompiled', 'VM')
        self.assertFalse(result.success)
        self.assertIn('requires original VM wrapper function bindings', result.output)
        self.assertIn('__herc_vm_format', result.output)
        script = """
local __herc_vm_type, __herc_vm_tostring, __herc_vm_format = type, tostring, string.format
local f = %s
local log = ''
local function value(label)
  return setmetatable({}, {__tostring = function() log = log .. label; return label end})
end
print(f(12, 1.5, false))
print(f(value('A'), value('B'), nil), log)
""" % r.source
        self.assertEqual(run_lua(script).strip().splitlines(), ['121.5false', 'ABnil\tAB'])
        bad = Chunk(Parameters=1, MaxStack=1, Instructions=[ins('CONCAT', A=0, B=1, C=0), ins('RETURN', A=0, B=2)])
        self.assertIn('invalid CONCAT range', reconstruct(analyse_proto(bad, 'main')).reason)

    def test_numeric_forprep_and_forloop_use_vm_semantics(self):
        c = Chunk(Parameters=4, MaxStack=5, Instructions=[
            ins('MOVE', A=4, B=3), ins('FORPREP', A=0, f=1),
            ins('ADD', A=4, B=4, C=3), ins('FORLOOP', A=0, f=-2), ins('RETURN', A=4, B=2)])
        flow = analyse_proto(c, 'main')
        self.assertEqual(flow.edges[1], (3,))
        self.assertEqual(flow.edges[3], (2, 4))
        result = reconstruct(flow)
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.loop_edges, 1)
        self.assertEqual(result.runtime_bindings, {'__herc_vm_tonumber', '__herc_vm_abs'})
        script = """
local calls = 0
local __herc_vm_tonumber = tonumber
local __herc_vm_abs = function(x) calls = calls + 1; return math.abs(x) end
local f = %s
print(f('1', '3', '1', 0), calls)
calls = 0; print(f(3, 1, -1, 0), calls)
calls = 0; print(f(2, 1, 1, 0), calls)
print(pcall(f, 'bad', 3, 1, 0))
""" % result.source
        output = run_lua(script).strip().splitlines()
        self.assertEqual([x.split() for x in output[:3]], [['6', '4'], ['6', '4'], ['0', '1']])
        self.assertEqual(output[3].split()[0], 'false')
        self.assertFalse(_emit(c, b'fixture', 'decompiled', 'VM').success)

    def test_forloop_reads_limit_before_calling_vm_abs(self):
        setter = Chunk(Upvals=1, Parameters=1, MaxStack=1, Instructions=[
            ins('SETUPVAL', A=0, B=0), ins('RETURN', B=1)])
        root = Chunk(Parameters=4, MaxStack=6, Protos=[setter], Constants=[0], Instructions=[
            ins('CLOSURE', A=4, F=0), ins('MOVE', B=1), ins('CALL', A=3, B=2, C=1),
            ins('LOADK', A=5, F=0, g=True), ins('FORPREP', A=0, f=1),
            ins('ADD', A=5, B=5, C=3), ins('FORLOOP', A=0, f=-2), ins('RETURN', A=5, B=2)])
        result = reconstruct(analyse_proto(root, 'main'), connect_closures=True)
        self.assertTrue(result.source, result.reason)
        script = """
local setter
local __herc_vm_tonumber = tonumber
local __herc_vm_abs = function(x) setter(0); return math.abs(x) end
local f = %s
print(f(1, 1, 1, function(s) setter = s end))
""" % result.source
        self.assertEqual(run_lua(script).strip(), '1')

    def test_tforloop_iterator_values_and_control(self):
        c = Chunk(Parameters=4, MaxStack=5, Instructions=[
            ins('JMP', f=1), ins('ADD', A=0, B=0, C=4),
            ins('TFORLOOP', A=1, C=1), ins('JMP', f=-3), ins('RETURN', A=0, B=2)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.loop_edges, 1)
        script = """
local f = %s
local calls = 0
local function iter(limit, control)
  calls = calls + 1
  if control < limit then return control + 1 end
end
print(f(0, iter, 3, 0), calls)
print(f(9, iter, 0, 0), calls)
""" % result.source
        self.assertEqual([line.split() for line in run_lua(script).strip().splitlines()], [['6', '4'], ['9', '5']])

    def test_loop_dataflow_intersects_paths_and_keeps_nontermination(self):
        loop = Chunk(MaxStack=1, Instructions=[ins('JMP', f=-1)])
        result = reconstruct(analyse_proto(loop, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.loop_edges, 1)
        # Do not execute the deliberately infinite fixture.
        self.assertFalse(_emit(loop, b'fixture', 'decompiled', 'VM').success)
        invalid = Chunk(Parameters=1, MaxStack=2, Instructions=[
            ins('TESTSET', A=1, B=0, C=1), ins('JMP', f=1),
            ins('RETURN', A=1, B=2), ins('JMP', f=-4)])
        self.assertIn('unresolved register R1', reconstruct(analyse_proto(invalid, 'main')).reason)

    def test_nested_loops_branch_and_join_match_reference(self):
        c = Chunk(Parameters=1, MaxStack=9, Constants=[1, 2, 0], Instructions=[
            ins('MOVE', A=1, B=0), ins('LOADK', A=0, F=0, g=True), ins('LOADK', A=2, F=0, g=True),
            ins('LOADK', A=4, F=2, g=True), ins('FORPREP', A=0, f=10),
            ins('LOADK', A=5, F=0, g=True), ins('LOADK', A=6, F=1, g=True), ins('LOADK', A=7, F=0, g=True),
            ins('FORPREP', A=5, f=4), ins('EQ', A=1, B=3, C=8), ins('JMP', f=1),
            ins('JMP', f=1), ins('ADD', A=4, B=4, C=3), ins('FORLOOP', A=5, f=-5),
            ins('JMP', f=0), ins('FORLOOP', A=0, f=-11), ins('RETURN', A=4, B=2)])
        r = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(r.source, r.reason)
        self.assertGreaterEqual(r.loop_edges, 2)
        script = """
local __herc_vm_tonumber, __herc_vm_abs = tonumber, math.abs
local generated = %s
local function reference(n) local total=0; for i=1,n do for j=1,2 do if i==j then total=total+i end end end; return total end
for _, n in ipairs({-1,0,1,2,3,6}) do assert(generated(n)==reference(n)) end
print('nested loops match')
""" % r.source
        self.assertEqual(run_lua(script).strip(), 'nested loops match')

    def test_close_only_separates_selected_upvalue_registers(self):
        get = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        root = Chunk(Parameters=2, MaxStack=4, Protos=[get], Instructions=[
            ins('CLOSURE', A=2, F=0), ins('MOVE', B=0),
            ins('CLOSURE', A=3, F=0), ins('MOVE', B=1), ins('CLOSE', A=1),
            ins('LOADBOOL', A=0, B=1, C=0), ins('LOADBOOL', A=1, B=0, C=0), ins('RETURN', A=2, B=3)])
        r = reconstruct(analyse_proto(root, 'main'), connect_closures=True)
        self.assertTrue(r.source, r.reason)
        script = """
local generated = %s
local a,b = generated(false, 42)
assert(a()==true and b()==42)
local c,d = generated(nil, 'other')
assert(c()==true and d()=='other' and a()==true and b()==42)
print('selective close matches')
""" % r.source
        self.assertEqual(run_lua(script).strip(), 'selective close matches')

    def test_closures_share_mutable_cells_and_close_splits_register_reuse(self):
        get = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        put = Chunk(Upvals=1, Parameters=1, MaxStack=1, Instructions=[ins('SETUPVAL', A=0, B=0), ins('RETURN', A=0, B=1)])
        root = Chunk(Parameters=1, MaxStack=4, Protos=[get, put], Instructions=[
            ins('CLOSURE', A=1, F=0), ins('MOVE', B=0),
            ins('CLOSURE', A=2, F=1), ins('MOVE', B=0), ins('CLOSE', A=0),
            ins('LOADBOOL', A=0, B=0, C=0),
            ins('CLOSURE', A=3, F=0), ins('MOVE', B=0), ins('RETURN', A=1, B=4)])
        r = reconstruct(analyse_proto(root, 'main'), connect_closures=True)
        self.assertTrue(r.source, r.reason)
        self.assertEqual(r.translated, set(range(9)))
        result = _emit(root, b'fixture', 'decompiled', 'VM')
        self.assertFalse(result.success)
        self.assertIn('STATIC PARTIAL ANALYSIS ONLY', result.output)
        script = """
local f = %s
local get, put, second = f(7)
print(get(), second())
put(33)
print(get(), second())
local get2, put2, second2 = f(9)
put2(12)
print(get(), get2(), second2())
""" % r.source
        self.assertEqual([x.split() for x in run_lua(script).strip().splitlines()],
                         [['7', 'false'], ['33', 'false'], ['33', '12', 'false']])

    def test_nested_closure_inherits_upvalue_cell_from_parent(self):
        get = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        middle = Chunk(Upvals=1, MaxStack=1, Protos=[get], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('GETUPVAL', B=0), ins('RETURN', A=0, B=2)])
        put = Chunk(Upvals=1, Parameters=1, MaxStack=1, Instructions=[ins('SETUPVAL', A=0, B=0), ins('RETURN', B=1)])
        root = Chunk(Parameters=1, MaxStack=3, Protos=[middle, put], Instructions=[
            ins('CLOSURE', A=1, F=0), ins('MOVE', B=0),
            ins('CLOSURE', A=2, F=1), ins('MOVE', B=0), ins('RETURN', A=1, B=3)])
        r = reconstruct(analyse_proto(root, 'main'), connect_closures=True)
        self.assertTrue(r.source, r.reason)
        script = """
local f = %s
local make, put = f(10)
local get = make()
print(get())
put(40)
print(get(), make()())
""" % r.source
        self.assertEqual([x.split() for x in run_lua(script).strip().splitlines()], [['10'], ['40', '40']])

    def test_closures_in_numeric_loop_close_each_iteration(self):
        get = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        root = Chunk(Parameters=3, MaxStack=6, Protos=[get], Instructions=[
            ins('NEWTABLE', A=4), ins('FORPREP', A=0, f=4),
            ins('CLOSURE', A=5, F=0), ins('MOVE', B=3),
            ins('SETTABLE', A=4, B=3, C=5), ins('CLOSE', A=3),
            ins('FORLOOP', A=0, f=-5), ins('RETURN', A=4, B=2)])
        r = reconstruct(analyse_proto(root, 'main'), connect_closures=True)
        self.assertTrue(r.source, r.reason)
        script = """
local __herc_vm_tonumber, __herc_vm_abs = tonumber, math.abs
local f = %s
local table_ = f(1, 3, 1)
print(table_[1](), table_[2](), table_[3]())
""" % r.source
        self.assertEqual(run_lua(script).strip().split(), ['1', '2', '3'])

    def test_self_capturing_closure_candidate_and_other_unknown_capture(self):
        child = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        root = Chunk(MaxStack=1, Protos=[child], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('MOVE', B=0), ins('RETURN', A=0, B=2)])
        for compact in (False, True):
            candidate = reconstruct(analyse_proto(root, 'main'), connect_closures=True, compact_dispatch=compact)
            self.assertTrue(candidate.source, candidate.reason)
            self.assertFalse(_emit(root, b'fixture', 'decompiled', 'VM').success)
            # Execute only a hand-built synthetic model, never a submitted input.
            if LUA:
                script = 'local factory = ' + candidate.source + "\nlocal f = factory()\nassert(f() == f)\nprint('self capture matches')\n"
                self.assertEqual(run_lua(script).strip(), 'self capture matches')
        bad = Chunk(MaxStack=2, Protos=[child], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('MOVE', B=1), ins('RETURN', A=0, B=2)])
        self.assertIn('unresolved register R1', reconstruct(analyse_proto(bad, 'main'), connect_closures=True).reason)

    def test_self_captures_share_updates_until_close(self):
        child = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        root = Chunk(MaxStack=2, Protos=[child], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('MOVE', B=0), ins('MOVE', A=1, B=0),
            ins('CLOSURE', A=0, F=0), ins('MOVE', B=0), ins('CLOSE', A=0),
            ins('RETURN', A=0, B=3)])
        for compact in (False, True):
            candidate = reconstruct(analyse_proto(root, 'main'), connect_closures=True, compact_dispatch=compact)
            self.assertTrue(candidate.source, candidate.reason)
            if LUA:
                script = 'local factory = ' + candidate.source + "\nlocal newest, oldest = factory()\nassert(newest() == newest and oldest() == newest)\nprint('self cells share')\n"
                self.assertEqual(run_lua(script).strip(), 'self cells share')

    def test_closure_rejects_uninitialized_or_invalid_captures(self):
        child = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('GETUPVAL', A=0, B=0), ins('RETURN', A=0, B=2)])
        root = Chunk(MaxStack=2, Protos=[child], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('MOVE', B=1), ins('RETURN', A=0, B=2)])
        self.assertIn('unresolved register R1', reconstruct(analyse_proto(root, 'main'), connect_closures=True).reason)
        root.Instructions[1] = ins('GETUPVAL', B=0)
        self.assertIn('invalid enclosing upvalue', reconstruct(analyse_proto(root, 'main'), connect_closures=True).reason)

    def test_fixed_vararg_counts_match_vm_with_missing_and_nil_arguments(self):
        # This Hercules VM profile copies B values, not Lua 5.1's B-1 convention.
        c = Chunk(Parameters=1, MaxStack=4, Instructions=[
            ins('VARARG', A=1, B=3), ins('RETURN', A=0, B=5)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.translated, {0, 1})
        self.assertIn('__herc_vm_select', result.runtime_bindings)
        script = """
local __herc_vm_select = select
local generated = %s
local function reference(first, ...) local a,b,c = ...; return first,a,b,c end
local function snap(...)
  local result = {n = select('#', ...), ...}; local parts = {tostring(result.n)}
  for i=1,result.n do parts[#parts+1] = type(result[i])..':'..tostring(result[i]) end
  return table.concat(parts, '|')
end
local function check(...) assert(snap(generated(...)) == snap(reference(...))) end
check(); check('x'); check('x', 0); check('x', false, nil, 7); check('x', false, nil, 7, 'ignored')
print('fixed varargs match')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'fixed varargs match')

    def test_open_vararg_return_preserves_all_values_and_trailing_nil(self):
        c = Chunk(Parameters=1, MaxStack=2, Instructions=[
            ins('VARARG', A=1, B=0), ins('RETURN', A=0, B=0)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.translated, {0, 1})
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local generated = %s
local function reference(first, ...) return first, ... end
local function snap(...) local t={n=select('#',...),...}; local s=tostring(t.n); for i=1,t.n do s=s..'|'..type(t[i])..':'..tostring(t[i]) end; return s end
local function check(...) assert(snap(generated(...)) == snap(reference(...))) end
check('x'); check('x', nil); check('x', 0, false, nil, 9, nil)
print('open vararg return matches')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'open vararg return matches')

    def test_open_vararg_call_chain_preserves_order_counts_and_results(self):
        c = Chunk(Parameters=4, MaxStack=5, Instructions=[
            ins('VARARG', A=4, B=0), ins('CALL', A=2, B=0, C=0),
            ins('CALL', A=0, B=0, C=0), ins('RETURN', A=0, B=0)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.translated, {0, 1, 2, 3})
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local generated = %s
local function reference(final, a, middle, b, ...) return final(a, middle(b, ...)) end
local log = ''
local function middle(...) log=log..'M'; return select('#', ...), ... end
local function final(...) log=log..'F'; return select('#', ...), ... end
local function snap(...) local t={n=select('#',...),...}; local s=tostring(t.n); for i=1,t.n do s=s..'|'..type(t[i])..':'..tostring(t[i]) end; return s end
local function check(...) log=''; local a=snap(reference(final,'a',middle,'b',...)); local l=log; log=''; local b=snap(generated(final,'a',middle,'b',...)); assert(a==b and log==l and log=='MF') end
check(); check(nil); check(0, false, nil, 9, nil)
print('open call chain matches')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'open call chain matches')

    def test_open_call_chain_matches_original_and_preserves_nil(self):
        c = Chunk(Parameters=3, MaxStack=3, Instructions=[
            ins('CALL', A=2, B=1, C=0), ins('CALL', A=1, B=0, C=0), ins('TAILCALL', A=0, B=0)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local generated = %s
local function reference(final, middle, producer) return final(middle(producer())) end
local log=''
local function middle(...) log=log..'M'; return select('#', ...), ... end
local function final(...) log=log..'F'; return select('#', ...), ... end
local function some() log=log..'P'; return false,nil,0,nil end
local function none() log=log..'P' end
local function snap(...) local t={n=select('#',...),...};local s=tostring(t.n);for i=1,t.n do s=s..'|'..type(t[i])..':'..tostring(t[i]) end;return s end
for _, producer in ipairs({some,none}) do
  log=''; local a=snap(reference(final,middle,producer)); local l=log
  log=''; local b=snap(generated(final,middle,producer)); assert(a==b and log==l and log=='PMF')
end
print('open call chain matches reference')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'open call chain matches reference')

    def test_open_vararg_tailcall_preserves_nil_and_argument_count(self):
        c = Chunk(Parameters=1, MaxStack=2, Instructions=[
            ins('VARARG', A=1, B=0), ins('TAILCALL', A=0, B=0)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local generated = %s
local function reference(f, ...) return f(...) end
local function sink(...) return select('#', ...), select(2, ...) end
local function snap(...) local t={n=select('#',...),...}; local s=tostring(t.n); for i=1,t.n do s=s..'|'..type(t[i])..':'..tostring(t[i]) end; return s end
assert(snap(generated(sink))==snap(reference(sink)))
assert(snap(generated(sink, false, nil, 0, nil))==snap(reference(sink, false, nil, 0, nil)))
print('open vararg tailcall matches')
""" % result.source
        self.assertEqual(run_lua(script).strip(), 'open vararg tailcall matches')

    def test_vararg_and_open_chains_reject_invalid_or_multi_entry_inputs(self):
        invalid = Chunk(Parameters=0, MaxStack=2, Instructions=[ins('VARARG', A=1, B=2), ins('RETURN', B=1)])
        self.assertIn('invalid register', reconstruct(analyse_proto(invalid, 'main')).reason)
        unpaired = Chunk(MaxStack=2, Instructions=[ins('VARARG', A=0, B=0), ins('LOADBOOL', A=1, B=1, C=0), ins('RETURN', A=0, B=0)])
        self.assertIn('open vararg results', reconstruct(analyse_proto(unpaired, 'main')).reason)
        branch = Chunk(Parameters=2, MaxStack=3, Instructions=[
            ins('TEST', A=1, C=1), ins('JMP', f=1), ins('VARARG', A=2, B=0),
            ins('CALL', A=0, B=0, C=1), ins('RETURN', B=1)])
        self.assertFalse(reconstruct(analyse_proto(branch, 'main')).source)

    def test_open_call_pair_preserves_nil_counts_and_fixed_prefix(self):
        c = Chunk(Parameters=3, MaxStack=5, Instructions=[
            ins('CALL', A=2, B=1, C=0), ins('CALL', A=0, B=0, C=2), ins('RETURN', A=0, B=2)])
        result = reconstruct(analyse_proto(c, 'main'))
        self.assertTrue(result.source, result.reason)
        self.assertEqual(result.translated, {0, 1, 2})
        self.assertEqual(result.runtime_bindings, {'__herc_vm_select', '__herc_vm_unpack'})
        script = """
local __herc_vm_select = select
local __herc_vm_unpack = unpack or table.unpack
local f = %s
local function consume(...) return select('#', ...) .. ':' .. tostring((select(2, ...))) .. ':' .. tostring((select(5, ...))) end
local function many() return nil, false, 9, nil end
local function none() end
print(f(consume, 'prefix', many))
print(f(consume, 'prefix', none))
""" % result.source
        self.assertEqual(run_lua(script).strip().splitlines(), ['5:nil:nil', '1:nil:nil'])

    def test_open_results_can_feed_return_and_tailcall(self):
        c = Chunk(Parameters=2, MaxStack=4, Instructions=[
            ins('CALL', A=1, B=1, C=0), ins('RETURN', A=0, B=0)])
        t = Chunk(Parameters=2, MaxStack=4, Instructions=[
            ins('CALL', A=1, B=1, C=0), ins('TAILCALL', A=0, B=0)])
        ret, tail = reconstruct(analyse_proto(c, 'main')), reconstruct(analyse_proto(t, 'main'))
        self.assertTrue(ret.source, ret.reason); self.assertTrue(tail.source, tail.reason)
        script = """
local __herc_vm_select, __herc_vm_unpack = select, unpack or table.unpack
local ret = %s
local tail = %s
local function produce() return 4, nil, false end
local function count(...) return select('#', ...), select(3, ...) end
print(count(ret('prefix', produce)))
print(tail(count, produce))
""" % (ret.source, tail.source)
        self.assertEqual([x.split() for x in run_lua(script).strip().splitlines()], [['4', 'nil', 'false'], ['3', 'false']])

    def test_open_pair_with_other_incoming_edge_is_not_assumed(self):
        c = Chunk(Parameters=3, MaxStack=3, Instructions=[
            ins('TEST', A=1, C=1), ins('JMP', f=1), ins('CALL', A=2, B=1, C=0),
            ins('CALL', A=0, B=0, C=1), ins('RETURN', B=1)])
        r = reconstruct(analyse_proto(c, 'main'))
        self.assertFalse(r.source)
        self.assertIn('open call', r.reason)

    def test_loadnil_uses_inclusive_destination_range(self):
        c = Chunk(Parameters=3, MaxStack=3, Instructions=[ins('LOADNIL', A=1, B=2), ins('RETURN', A=0, B=4)])
        src = candidate(c)
        self.assertEqual(run_lua('local f=' + src + '\nprint(f(false, 4, 5))\n').strip().split(), ['false', 'nil', 'nil'])

    def test_metatable_reads_execute_once_in_order(self):
        c = Chunk(Parameters=1, MaxStack=2, Constants=['x'], Instructions=[
            ins('GETTABLE', A=1, B=0, C=256, a=True),
            ins('RETURN', A=1, B=2)])
        src = candidate(c)
        script = ('local n=0; local t=setmetatable({}, {__index=function() n=n+1; return 42 end})\n'
                  'local f=' + src + '\nprint(f(t),n)\n')
        self.assertEqual(run_lua(script).strip().split(), ['42', '1'])

    def test_closure_capture_records_and_no_jump_into_them(self):
        child = Chunk(Upvals=1, MaxStack=1, Instructions=[ins('RETURN', B=1)])
        c = Chunk(MaxStack=2, Protos=[child], Instructions=[
            ins('CLOSURE', A=0, F=0), ins('MOVE', A=0, B=1), ins('RETURN', B=1)])
        a = analyse_proto(c, 'main')
        self.assertEqual(a.data, {1})
        self.assertEqual(a.edges[0], (2,))
        c.Instructions[2] = ins('JMP', f=-2)
        self.assertTrue(any('data record' in x for x in analyse_proto(c, 'main').issues))


class IntegrationTests(unittest.TestCase):
    def test_small_vm_remains_partial_without_verified_dispatch(self):
        blob = chunk_bytes([abc('LOADBOOL', a=0, b=0), abc('RETURN', a=0, b=2)], stack=1)
        c = deserialize(blob)
        r = _emit(c, blob, 'decompiled', 'VM')
        self.assertFalse(r.success)
        self.assertEqual(r.status, 'PARTIAL_SUCCESS')
        self.assertEqual(r.stats['translated_instructions'], 2)
        self.assertEqual(r.stats['vm_dispatch_profile'], 'unverified')
        self.assertIn('opcode binding is not verified', r.output)
        # Synthetic reconstructed candidate is tested only as a model, not as
        # a claim about an unknown input wrapper.
        candidate = reconstruct(analyse_proto(c, 'main'))
        self.assertEqual(run_lua('local f=' + candidate.source + '\nprint(f())\n').strip(), 'false')

    def test_source_only_sample_rejected_and_be_kept(self):
        base = Path(__file__).resolve().parents[1] / 'Samples'
        self.assertFalse(deobfuscate((base / 'sample_LIGHT.lua').read_text()).success)
        source = (base / 'sample_BE.lua').read_text()
        r = deobfuscate(source)
        self.assertTrue(r.success, r.error)
        self.assertEqual(r.mode, 'source')
        encoded, offset, _ = find_bytecode_encoder_payload(source)
        embedded = parse54(decode_bytecode_encoder(encoded, offset)).source
        self.assertTrue(r.output.endswith(embedded))

    def test_complex_bundled_vm_is_reconstructed_by_primary_adapter(self):
        base = Path(__file__).resolve().parents[1]
        sample = base / 'Samples' / 'sample_calculator_maximum.lua'
        result = deobfuscate(sample.read_text())
        self.assertEqual(result.status, 'PARTIAL_SUCCESS')
        self.assertFalse(result.success)
        self.assertEqual(result.stats['payload_kind'], 'VM-in-BytecodeEncoder')
        with tempfile.TemporaryDirectory() as d:
            output = Path(d) / 'out.lua'
            process = subprocess.run([sys.executable, str(base / 'deobfuscator' / 'bot_adapter.py'), str(sample), str(output)],
                                     capture_output=True, text=True, timeout=10)
            self.assertEqual(process.returncode, 0, process.stderr)
            self.assertIn('HERCULES_V1:MODE=decompiled', process.stdout)
            self.assertIn('HERCULES_V1:RENAMER=automatic;', process.stdout)
            self.assertTrue(output.exists())
            self.assertIn('Hercules VM path,', output.read_text())
            report = Path(d) / 'analysis.txt'
            report.write_text('stale report')
            process = subprocess.run([sys.executable, str(base / 'deobfuscator' / 'bot_adapter.py'), str(sample), str(output),
                                      '--partial-report', str(report)], capture_output=True, text=True, timeout=10)
            self.assertEqual(process.returncode, 0, process.stderr)
            self.assertIn('HERCULES_V1:MODE=decompiled', process.stdout)
            self.assertFalse(report.exists())

    def test_vm_never_claims_success_on_extraction_alone(self):
        sample = os.environ.get('HERCULES_0122_SAMPLE')
        if not sample: self.skipTest('HERCULES_0122_SAMPLE not configured')
        r = deobfuscate(Path(sample).read_text())
        self.assertFalse(r.success)
        self.assertEqual(r.status, 'PARTIAL_SUCCESS')
        self.assertEqual((r.stats['top_instrs'], r.stats['top_consts'], r.stats['top_protos'], r.stats['raw_bytes']), (923, 188, 21, 34561))
        self.assertEqual(r.stats['total_instructions'], 2027)
        coverage = r.stats['opcode_coverage']
        self.assertEqual(sum(x['records'] for x in coverage.values()), r.stats['total_instructions'])
        self.assertEqual(sum(x['translated_candidate_records'] for x in coverage.values()), r.stats['translated_instructions'])
        self.assertGreater(sum(x['data_records'] for x in coverage.values()), 0)
        self.assertGreater(r.stats['recovered_functions'], 0)
        self.assertGreater(r.stats['recovered_branches'], 0)
        self.assertIn('STATIC PARTIAL ANALYSIS ONLY', r.output)
        self.assertIn('main.P20:', r.output)
        self.assertIn('Tamper Detected', r.output)


if __name__ == '__main__':
    unittest.main()
