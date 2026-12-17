"""Static synthetic pipeline tests; never execute any submitted or corpus Lua."""
import contextlib
import io
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_reconstruction import abc, abx, chunk_bytes
from deobfhercules import deobfuscate
from deobfhercules.deserializer import deserialize, TruncatedBytecode


def wrap_vm(raw):
    interleaved = b''.join(bytes((b, 92)) for b in raw)
    encoded = '_'.join(format(b, 'b') for b in interleaved)
    return "wrap(deser('" + encoded + "','01'),(getfenv and getfenv(0)) or _ENV)()"


def wrap_be(raw, offset=3):
    data = ''.join(f'{(b + offset) % 256:02x}' for b in raw)
    return f'local e,o,d="{data}",{offset},{{}}; tonumber(e:sub(i, i + 1),16)'


def lua54_blob(source=b'(function() return 42 end)()'):
    # Synthetic, structurally valid Lua 5.4 chunk with embedded source; only
    # parsed as bytes, never executed. Zero-length vectors use varint 0x80.
    size = len(source) + 1
    digits = [size & 0x7f]
    size >>= 7
    while size:
        digits.append(size & 0x7f)
        size >>= 7
    digits.reverse()
    digits[-1] |= 0x80
    header = b'\x1bLua\x54\0\x19\x93\r\n\x1a\n\x04\x08\x08' + struct.pack('<qd', 0x5678, 370.5)
    return (header + b'\0' + bytes(digits) + source +
            b'\x80\x80\0\x01\x02\x81' + struct.pack('<I', 71) + b'\x80' * 7)


class PayloadPipelineTests(unittest.TestCase):
    def test_supported_synthetic_vm_and_bytecode_encoder(self):
        blob = chunk_bytes([abc('LOADBOOL', b=0), abc('RETURN', b=2)], stack=1)
        vm = deobfuscate(wrap_vm(blob))
        self.assertEqual((vm.status, vm.mode, vm.stats['payload_kind']), ('PARTIAL_SUCCESS', 'partial', 'VM'))
        self.assertFalse(vm.success)
        self.assertEqual(vm.stats['vm_dispatch_profile'], 'unverified')
        be = deobfuscate(wrap_be(lua54_blob()))
        self.assertEqual((be.status, be.mode, be.stats['payload_kind']), ('SUCCESS', 'source', 'BytecodeEncoder'))
        self.assertTrue(be.output.endswith('(function() return 42 end)()'))

    def test_same_wire_under_different_or_fake_vms_never_becomes_verified_source(self):
        blob = chunk_bytes([abc('LOADBOOL', a=0, b=0), abc('RETURN', a=0, b=2)], stack=1)
        # These wrappers are deliberately different and lack a verified VM.
        # Never execute them: each contains the same recognizable wire payload.
        bodies = [
            'local function deser() return {} end; local function wrap() return function() return true end end; ',
            'local function deser() return {} end; local function wrap() return function() return false end end; ',
            '-- forged marker without any verified dispatcher\n',
        ]
        for prefix in bodies:
            with self.subTest(prefix=prefix):
                result = deobfuscate(prefix + wrap_vm(blob))
                self.assertFalse(result.success)
                self.assertEqual(result.status, 'PARTIAL_SUCCESS')
                self.assertEqual(result.mode, 'partial')
                self.assertEqual(result.stats['vm_dispatch_profile'], 'unverified')
                self.assertIn('opcode binding is not verified', result.output)
        disassembly = deobfuscate(wrap_vm(blob), prefer='disassembly')
        self.assertIn('OPCODE NAMES ARE UNVERIFIED', disassembly.output)
        self.assertEqual(disassembly.stats['vm_dispatch_profile'], 'unverified')
        self.assertEqual(deobfuscate(disassembly.output).status, 'ANALYSIS_REPORT')

    def test_nested_vm_is_also_partial(self):
        blob = chunk_bytes([abc('LOADBOOL', b=0), abc('RETURN', b=2)], stack=1)
        nested = deobfuscate(wrap_be(lua54_blob(('local function wrapper() end; ' + wrap_vm(blob)).encode('ascii'))))
        self.assertEqual((nested.status, nested.mode, nested.stats['payload_kind']),
                         ('PARTIAL_SUCCESS', 'partial', 'VM-in-BytecodeEncoder'))
        self.assertFalse(nested.success)
        self.assertEqual(nested.stats['vm_dispatch_profile'], 'unverified')
        self.assertIn('opcode binding is not verified', nested.output)

    def test_cli_and_adapter_publish_v2_reconstruction_for_supported_vm(self):
        root = Path(__file__).resolve().parents[1] / 'deobfuscator'
        blob = chunk_bytes([abc('LOADBOOL', b=0), abc('RETURN', b=2)], stack=1)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'input.lua'
            source.write_text('local function deser() return {} end; local function wrap() return function() return true end end; ' + wrap_vm(blob))
            report = Path(tmp) / 'report.txt'
            output = Path(tmp) / 'output.lua'
            cli = subprocess.run([sys.executable, str(root / 'deobfhercules.py'), str(source), str(report)],
                                 capture_output=True, text=True, timeout=10)
            self.assertEqual(cli.returncode, 2, cli.stdout + cli.stderr)
            self.assertIn('PARTIAL_SUCCESS', cli.stdout)
            lines = report.read_text().splitlines()
            self.assertTrue(lines and all(not line or line.startswith('--') for line in lines))
            self.assertIn('opcode binding is not verified', report.read_text())
            adapter = subprocess.run([sys.executable, str(root / 'bot_adapter.py'), str(source), str(output),
                                      '--partial-report', str(report)], capture_output=True, text=True, timeout=10)
            self.assertEqual(adapter.returncode, 0, adapter.stderr)
            self.assertIn('HERCULES_V1:MODE=decompiled', adapter.stdout)
            self.assertIn('HERCULES_V1:RENAMER=automatic;', adapter.stdout)
            self.assertTrue(output.exists())
            self.assertIn('Automatic Renamer:', output.read_text())
            self.assertFalse(report.exists())

    def test_report_input_never_runs_detection_even_if_wrapper_quoted(self):
        source = wrap_vm(chunk_bytes([abc('RETURN', b=1)]))
        for header in ('STATIC ANALYSIS ONLY — NOT A DECOMPILED PROGRAM\nStatus: PARTIAL_SUCCESS\n\n',
                       '-- STATIC PARTIAL ANALYSIS ONLY — not a reconstructed executable program\n'):
            with patch('deobfhercules.find_payload', side_effect=AssertionError('detector called')):
                self.assertEqual(deobfuscate(header + source).status, 'ANALYSIS_REPORT')

    def test_unsupported_source_only_and_malformed(self):
        self.assertEqual(deobfuscate('return 7').status, 'UNSUPPORTED_FORMAT')
        self.assertEqual(deobfuscate('-- Obfuscated by Hercules\nreturn 7').status, 'NO_PAYLOAD')
        self.assertEqual(deobfuscate("wrap(deser('1','00'),(getfenv and getfenv(0)) or _ENV)()").status, 'MALFORMED_VM')
        self.assertEqual(deobfuscate(wrap_be(b'bad')).status, 'MALFORMED_BYTECODE')
        self.assertEqual(deobfuscate('local e,o,d="123",1,{}; tonumber(e:sub(i, i + 1),16)').status, 'MALFORMED_BYTECODE')

    def test_truncated_vm_and_bytecode(self):
        raw = chunk_bytes([abc('RETURN', b=1)], [True])
        self.assertEqual(deobfuscate(wrap_vm(raw[:8])).status, 'TRUNCATED_PAYLOAD')
        child = chunk_bytes([abc('RETURN', b=1)], children=[chunk_bytes([abc('RETURN', b=1)])])
        self.assertEqual(deobfuscate(wrap_vm(child[:-5])).status, 'TRUNCATED_PAYLOAD')
        for size in (1, 4, 5, 8, 12, 13, 16, 24, len(lua54_blob()) - 1):
            with self.subTest(size=size):
                self.assertEqual(deobfuscate(wrap_be(lua54_blob()[:size])).status, 'TRUNCATED_PAYLOAD')

    def test_constant_boundary_validation_and_no_fabrication(self):
        instructions = [abc('LOADBOOL', a=0, b=0)] * 920 + [abx('LOADK', bx=188, mb=1), abc('RETURN', b=2)]
        consts = [False, 0, b''] + [True] * 185
        raw = chunk_bytes(instructions, consts, declared=189)
        parsed = deserialize(raw)
        self.assertEqual(parsed.declared_constant_count, 189)
        self.assertEqual(len(parsed.Constants), 188)
        self.assertIs(parsed.Constants[0], False)
        self.assertEqual(parsed.Constants[1:3], [0, ''])
        self.assertEqual(parsed.Instructions[920].unresolved, ['constant index 188 outside table of 188'])
        self.assertIsNone(parsed.Instructions[920].D)
        self.assertTrue(parsed.wire_warnings)
        with self.assertRaises(ValueError): deserialize(raw, strict=True)
        result = deobfuscate(wrap_vm(raw))
        self.assertFalse(result.success)
        self.assertIn('main:920 LOADK', result.output)
        self.assertIn('constant index 188 outside table of 188', result.output)
        self.assertIn('inferred off-by-one', result.output)
        normal = chunk_bytes([abx('LOADK', bx=1, mb=1), abc('RETURN', b=2)], [False])
        self.assertTrue(deserialize(normal).Instructions[0].unresolved)
        with self.assertRaisesRegex(ValueError, 'unresolved constant reference at PC 0'):
            deserialize(normal, strict=True)
        good = chunk_bytes([abx('LOADK', bx=187, mb=1), abc('RETURN', b=2)], consts)
        self.assertIs(deserialize(good, strict=True).Instructions[0].D, True)
        good_false = chunk_bytes([abx('LOADK', bx=0, mb=1), abc('RETURN', b=2)], [False])
        self.assertIs(deserialize(good_false, strict=True).Instructions[0].D, False)

    def test_internal_exception_is_not_unsupported_or_echoed(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deobfuscator'))
        import bot_adapter
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / 'in.lua'; source.write_text('return 1')
            output, report = Path(d) / 'out.lua', Path(d) / 'report.txt'
            stderr = io.StringIO()
            with patch.object(bot_adapter, 'is_hercules', return_value=True), \
                 patch.object(bot_adapter, 'deobfuscate', side_effect=RuntimeError('secret raw input')), contextlib.redirect_stderr(stderr):
                code = bot_adapter.main([str(source), str(output), '--partial-report', str(report)])
            self.assertEqual(code, 2)
            self.assertEqual(stderr.getvalue(), 'HERCULES_V1:ERROR=INTERNAL_ERROR\n')
            self.assertFalse(output.exists()); self.assertFalse(report.exists())

class TraceTests(unittest.TestCase):
    @unittest.skipUnless(__import__('os').environ.get('HERCULES_0122_SAMPLE'), 'pinned sample not configured')
    def test_pinned_sample_static_links_and_inferences(self):
        import hashlib
        import os
        from deobfhercules.vm_trace import trace_vm
        data = Path(os.environ['HERCULES_0122_SAMPLE']).read_bytes()
        self.assertEqual(hashlib.sha256(data).hexdigest(), '8e63a2c4aba12de1814ed75853b30f73622796cc4add60fa5af1dd06901db509')
        result = deobfuscate(data.decode('utf8'))
        trace = trace_vm(result.chunk)
        protos = trace['prototypes']
        self.assertEqual(result.status, 'PARTIAL_SUCCESS')
        self.assertEqual(len(protos), 29)
        self.assertEqual(sum(len(p['closure_records']) for p in protos), 28)
        self.assertEqual(sum(len(c['captures']) for p in protos for c in p['closure_records']), 103)
        self.assertEqual(sum(len(p['upvalue_accesses']) for p in protos), 156)
        self.assertEqual(len(trace['wire_warnings']), 4)
        unresolved = [(p['prototype'], r['pc'], r['index']) for p in protos for r in p['constant_references'] if not r['resolved']]
        self.assertEqual(unresolved, [('main', 920, 188), ('main.P11', 132, 41), ('main.P11.P0', 79, 23), ('main.P15', 53, 10)])
        self.assertEqual((protos[0]['declared_constants'], protos[0]['decoded_constants']), (189, 188))
        self.assertFalse(protos[0]['candidate_generated'])
        self.assertEqual(sum(p['candidate_generated'] for p in protos), 25)
        p3 = next(p for p in protos if p['prototype'] == 'main.P11.P3')
        self.assertTrue(p3['candidate_generated'])
        self.assertEqual(p3['candidate_records'], 143)

    def test_proto_links_constants_and_capture_slots(self):
        from deobfhercules.vm_trace import trace_vm
        from deobfhercules.deserializer import Chunk
        from test_reconstruction import ins
        child = Chunk(Upvals=2, MaxStack=1, Instructions=[
            ins('GETUPVAL', A=0, B=0), ins('SETUPVAL', A=0, B=1), ins('RETURN', A=0, B=2)])
        root = Chunk(Upvals=1, Parameters=1, MaxStack=2, Constants=[False], Protos=[child], Instructions=[
            ins('CLOSURE', A=1, F=0), ins('MOVE', B=0), ins('GETUPVAL', B=0),
            ins('LOADK', A=0, F=1, g=True), ins('RETURN', A=1, B=2)])
        trace = trace_vm(root)
        self.assertEqual(len(trace['prototypes']), 2)
        main, sub = trace['prototypes']
        self.assertEqual(main['children'], ['main.P0'])
        self.assertEqual(main['closure_records'][0]['captures'], [
            {'slot': 0, 'pc': 1, 'kind': 'register', 'index': 0, 'valid': True},
            {'slot': 1, 'pc': 2, 'kind': 'parent_upvalue', 'index': 0, 'valid': True}])
        self.assertEqual(main['constant_references'][0]['index'], 1)
        self.assertFalse(main['constant_references'][0]['resolved'])
        self.assertEqual([x['index'] for x in sub['upvalue_accesses']], [0, 1])
        self.assertTrue(all(x['valid'] for x in sub['upvalue_accesses']))


if __name__ == '__main__':
    unittest.main()
