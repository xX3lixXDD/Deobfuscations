"""Constants output tests: static analysis only, no unknown Lua execution."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_reconstruction import abc, abx, chunk_bytes
from test_payload_pipeline import wrap_vm
from deobfhercules import deobfuscate
from deobfhercules.constants_output import HEADER, constants_output
from deobfhercules.deserializer import Chunk, Instruction


class ConstantsOutputTests(unittest.TestCase):
    def test_tree_values_dedup_escaped_and_no_instruction_text(self):
        child = Chunk(Constants=['alpha', 'child', b'unknown', '\xff', '\xc3\xa9'])
        chunk = Chunk(Constants=['alpha', False, 0, '', 'line\nbreak', None], Protos=[child],
                      Instructions=[Instruction(S=0, unresolved=['constant not available'])])
        chunk.wire_warnings = ('one inferred boundary',)
        out = constants_output(chunk, 'PARTIAL_SUCCESS')
        self.assertTrue(out.startswith(HEADER + '\nStatus: PARTIAL_SUCCESS\n'))
        self.assertIn('1 unresolved references; 1 inferred boundaries', out)
        self.assertIn('empty wire string can represent nil', out)
        self.assertEqual(out.count('"alpha"'), 1)
        self.assertIn('false\n0\n""\n"line\\nbreak"\nnil', out)
        self.assertIn('"child"', out)
        self.assertIn('"\\u00ff"', out)
        self.assertIn('"é"', out)
        self.assertIn('Some constants were omitted', out)
        self.assertNotIn('constant not available', out)

    def test_limits_and_bytecode_empty_string(self):
        chunk = Chunk(Constants=['first', 'second', '', 'abcde'])
        with patch('deobfhercules.constants_output.MAX_STRING_CHARS', 4):
            out = constants_output(chunk, 'RECONSTRUCTION_ERROR', 'BytecodeEncoder')
        self.assertNotIn('empty wire string can represent nil', out)
        self.assertIn('""', out)
        self.assertIn('omitted', out)
        with patch('deobfhercules.constants_output.MAX_OUTPUT_BYTES', 200):
            out = constants_output(Chunk(Constants=['a' * 1000]), 'PARTIAL_SUCCESS')
        self.assertIn('omitted', out)
        self.assertLessEqual(len(out.encode()), 200)

    def test_primary_adapter_does_not_emit_legacy_partial_reports(self):
        import bot_adapter
        raw = chunk_bytes([abx('LOADK', bx=1, mb=1), abc('RETURN', b=2)], [b'hello'])
        with tempfile.TemporaryDirectory() as d:
            inp, out, report = [Path(d) / name for name in ('input.lua', 'out.lua', 'result.txt')]
            inp.write_text(wrap_vm(raw))
            report.write_text('stale report')
            with patch('sys.stderr'):
                code = bot_adapter.main([str(inp), str(out), '--constants-report', str(report)])
            self.assertEqual(code, 2)
            self.assertFalse(out.exists())
            self.assertFalse(report.exists())

    def test_primary_adapter_rejects_incomplete_results_and_cleans_stale_reports(self):
        import bot_adapter
        from types import SimpleNamespace
        partial = SimpleNamespace(success=False, mode='partial', output='diagnostic',
                                  error='incomplete reconstruction')
        with tempfile.TemporaryDirectory() as d, \
             patch('bot_adapter.is_hercules', return_value=True), \
             patch('bot_adapter.deobfuscate', return_value=partial), patch('sys.stderr'):
            inp, out, report = [Path(d) / x for x in ('in.lua', 'out.lua', 'partial.txt')]
            isolated = Path(str(report) + '.isolated.txt')
            inp.write_text('input as data')
            report.write_text('stale report')
            isolated.write_text('stale isolated report')
            self.assertEqual(bot_adapter.main([str(inp), str(out), '--candidate-or-constants', str(report)]), 2)
            self.assertFalse(out.exists())
            self.assertFalse(report.exists())
            self.assertFalse(isolated.exists())

    @unittest.skipUnless(os.environ.get('HERCULES_0122_SAMPLE'), 'pinned sample not configured')
    def test_pinned_sample_values_and_warnings_without_execution(self):
        import hashlib
        sample = Path(os.environ['HERCULES_0122_SAMPLE']).read_bytes()
        self.assertEqual(hashlib.sha256(sample).hexdigest(), '8e63a2c4aba12de1814ed75853b30f73622796cc4add60fa5af1dd06901db509')
        result = deobfuscate(sample.decode('utf-8'))
        out = constants_output(result.chunk, result.status)
        self.assertIn('4 unresolved references; 4 inferred boundaries', out)
        self.assertIn('"debug"', out)
        self.assertNotIn('-- |', out)
        self.assertNotIn('pc 920', out)


if __name__ == '__main__':
    unittest.main()
