import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

VENDOR = Path(__file__).resolve().parents[1] / "vendor"
sys.path.insert(0, str(VENDOR))

from wYnFuscate_Constant_Dumper import cli  # noqa: E402
from wYnFuscate_Constant_Dumper.cli import _lua_quote  # noqa: E402
from wYnFuscate_Constant_Dumper.core import find_x6  # noqa: E402


class LuaQuoteTests(unittest.TestCase):
    def test_uses_lua_51_compatible_decimal_escapes_for_bytes(self):
        self.assertEqual(_lua_quote("\x00\x1f\x7f\x80\xff"), '"\\000\\031\\127\\128\\255"')

    def test_three_digit_escape_does_not_consume_following_digits(self):
        self.assertEqual(_lua_quote("\x01" + "7"), '"\\0017"')

    def test_quotes_backslashes_and_common_controls(self):
        slash = chr(92)
        source = '"' + slash + '\n\r\t'
        expected = '"' + slash + '"' + slash * 2 + slash + 'n' + slash + 'r' + slash + 't' + '"'
        self.assertEqual(_lua_quote(source), expected)

    def test_x6_parameter_parser_accepts_bounded_values_and_rejects_oversized_seed(self):
        data = ",".join(["1"] * 12)
        source = (
            f"local A={{{data}}};local S=123;"
            "for i=1,#A do S=((S*1664525)+1013904223+(i*4))%2147483647"
        )
        self.assertEqual(find_x6(source), ([1] * 12, 123, 1664525, 1013904223, 4))
        self.assertIsNone(find_x6(source.replace("S=123;", "S=4294967296;")))

    def test_cli_writes_a_lua_file_from_reconstructed_constant_bytes(self):
        constant = b'quote" slash\\ controls\n\x01\xff'
        pool = SimpleNamespace(offsets=[1], buffer=b"")
        with tempfile.TemporaryDirectory() as temporary:
            input_path = Path(temporary) / "fixture.lua"
            output_path = Path(temporary) / "fixture-dump.lua"
            input_path.write_text("-- synthetic static-analysis fixture\n", encoding="utf-8")
            with patch.object(cli, "parse", return_value=pool), \
                    patch.object(cli, "solve_qe", return_value=(123, 6)), \
                    patch.object(cli, "record", return_value=(len(constant), constant)), \
                    patch.object(cli, "stream", return_value=constant), \
                    redirect_stdout(io.StringIO()):
                result = cli.run([str(input_path), str(output_path)])

            self.assertEqual(result, 0)
            expected = (
                "-- Constant pool reconstructed by the static wYnFuscate dumper.\n"
                "-- The submitted sample was parsed as data and never executed.\n\n"
                "local VTlua_Constant = {\n"
                f"    {_lua_quote(constant.decode('latin-1'))}\n"
                "}\n\nreturn VTlua_Constant\n"
            )
            self.assertEqual(output_path.read_text(encoding="utf-8"), expected)


if __name__ == "__main__":
    unittest.main()
