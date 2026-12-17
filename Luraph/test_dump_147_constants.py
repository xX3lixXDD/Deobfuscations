import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from dump_147_constants import (
    DumpError,
    _lua_ast_executable,
    _parse_ast_file,
    _quote_lua_bytes,
    extract_literals,
)

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "Luraph" / "dump_147_constants.py"


def string_node(value):
    return {"type": "AstExprConstantString", "value": value}


class LiteralExtractionTests(unittest.TestCase):
    def test_extracts_unique_scalars_and_skips_synthetic_diagnostics(self):
        tree = {
            "type": "AstStatBlock",
            "body": [
                string_node("hello"),
                string_node("hello"),
                {"type": "AstExprConstantNumber", "value": 17},
                {"type": "AstExprConstantNumber", "value": 17},
                {"type": "AstExprConstantBool", "value": False},
                {"type": "AstExprConstantBool", "value": False},
                {"type": "AstExprConstantNil"},
                string_node("devirt: synthetic error"),
                string_node("\\x80"),
            ],
        }
        values, counts = extract_literals(tree)
        self.assertEqual(
            [(item.kind, item.value) for item in values],
            [("string", b"hello"), ("number", 17), ("boolean", False), ("string", b"\\x80")],
        )
        self.assertEqual(counts["literal_occurrences"], 7)
        self.assertEqual(counts["duplicates"], 3)
        self.assertEqual(counts["nil"], 1)
        self.assertEqual(counts["diagnostics"], 1)

    def test_byte_safe_lua_quoting(self):
        self.assertEqual(_quote_lua_bytes(b'quote" slash\\ nul\x00 lf\n'),
                         '"quote\\" slash\\\\ nul\\000 lf\\n"')
        self.assertEqual(_quote_lua_bytes(b"\x80\xff"), '"\\128\\255"')

    def test_lifted_cli_writes_clean_sequential_scalar_table(self):
        try:
            ast_exe = _lua_ast_executable()
        except DumpError as exc:
            self.skipTest(str(exc))
        with tempfile.TemporaryDirectory(prefix="lph-constants-test-") as temp:
            source = Path(temp) / "lifted.luau"
            output = Path(temp) / "constants.lua"
            source.write_text('return "same", "same", "\\128", -42, false, nil\n', encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(TOOL), "--lifted", str(source), "-o", str(output)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            text = output.read_text(encoding="utf-8")
            self.assertEqual(
                text,
                "-- Static Luraph constants table.\n"
                "-- Unique scalar literals visible in lifted code; original pool order is unverified.\n"
                "\n"
                "local VTlua_Constant = {\n"
                '    "same",\n'
                '    "\\128",\n'
                "    -42,\n"
                "    false\n"
                "}\n\n"
                "return VTlua_Constant\n",
            )
            entries = text.split("local VTlua_Constant = {", 1)[1].split("}", 1)[0]
            self.assertNotIn("[1] =", entries)
            self.assertNotIn("--", entries)
            self.assertNotIn("-- String", text)
            self.assertNotIn("-- Number", text)
            root = _parse_ast_file(output, ast_exe)
            self.assertEqual(root.get("type"), "AstStatBlock")


class CapturedSampleTests(unittest.TestCase):
    """Optional integrations over existing captures; no protected input runs."""

    def _exercise_capture(self, sample: str, work: str, chunk: str, expected: str):
        try:
            ast_exe = _lua_ast_executable()
        except DumpError as exc:
            self.skipTest(str(exc))
        base = ROOT / "DiscordBot" / "data" / "luraph-public147" / f"job-{sample}" / "tmp" / work
        vm_source = base / "input.v147-normalized.lua"
        protos = base / "input.protos.json"
        chunk_path = base / chunk
        if not all(path.is_file() for path in (vm_source, protos, chunk_path)):
            self.skipTest("pre-existing capture artifacts are not installed")
        with tempfile.TemporaryDirectory(prefix="lph-capture-test-") as temp:
            output = Path(temp) / "constants.lua"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(TOOL),
                    "--vm-source", str(vm_source),
                    "--protos", str(protos),
                    "--chunk", str(chunk_path),
                    "--walk-seconds", "0.2",
                    "--max-seconds", "60",
                    "-o", str(output),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=90,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            table = output.read_text(encoding="utf-8")
            self.assertIn("local VTlua_Constant = {", table)
            self.assertIn(expected, table)
            entries = table.split("local VTlua_Constant = {", 1)[1].split("}", 1)[0]
            self.assertNotIn("[1] =", entries)
            self.assertNotIn("--", entries)
            self.assertNotIn("-- String", table)
            self.assertNotIn("-- Number", table)
            self.assertIn("(partial lift)", proc.stdout)
            _parse_ast_file(output, ast_exe)

    def test_capture_071ece4a4f154e4a(self):
        self._exercise_capture(
            "071ece4a4f154e4a",
            "deobf_duxkafxk",
            "input.chunk_2442_778419412.luau",
            "ReplicatedStorage",
        )

    def test_capture_28510f8fae914853(self):
        self._exercise_capture(
            "28510f8fae914853",
            "deobf_a314f3r3",
            "input.chunk_2440_1298205468.luau",
            "%02x",
        )


if __name__ == "__main__":
    unittest.main()
