"""Regression tests for the uploaded Hercules V2 ZigZag adapter path."""
from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PRIMARY = ROOT / "Hercules" / "deobfuscator" / "primary"
SAMPLES = PRIMARY / "test_samples"


def load_uploaded_renamer():
    spec = spec_from_file_location("_hercules_test_renamer", PRIMARY / "deobfhercules" / "renamer.py")
    if spec is None or spec.loader is None:
        raise ImportError("Hercules V2 Renamer is missing")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.rename_synthetic


class HerculesPrimaryDeliveryTests(unittest.TestCase):
    def test_assignment_artifact_detection_does_not_mistake_comparisons_for_bad_lvalues(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); "
            "from deobfhercules import _has_invalid_assignment_lhs as bad; "
            "print(bad('if check() == true then')); "
            "print(bad('local valid = check() == true')); "
            "print(bad('-- 1 = comment text')); "
            "print(bad('check() = true')); print(bad('1 = value'))"
        )
        process = subprocess.run(
            [sys.executable, "-B", "-s", "-E", "-c", script, str(PRIMARY)],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(process.stdout.splitlines(), ["False", "False", "False", "True", "True"])

    def test_vm_uses_v2_as_the_default_decompiler(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); "
            "from deobfhercules import deobfuscate; "
            "from pathlib import Path; "
            "r=deobfuscate(Path(sys.argv[2]).read_text(encoding='utf-8')); "
            "print(r.success); print(r.mode); print(r.output.splitlines()[0])"
        )
        process = subprocess.run(
            [sys.executable, "-B", "-s", "-E", "-c", script, str(PRIMARY),
             str(SAMPLES / "sample_calculator_maximum.lua")],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(process.stdout.splitlines(), [
            "True", "decompiled", "-- Decompiled by deobfhercules (nested VM-in-BytecodeEncoder path)"
        ])

    def test_uploaded_renamer_preserves_strings_and_comments(self):
        rename_synthetic = load_uploaded_renamer()
        source = 'local R1 = v2 + a3 -- keep R1\nlocal value = "v2"\nreturn R1, value\n'
        renamed, mapping = rename_synthetic(source)
        self.assertEqual(mapping, {"a3": "arg_3", "R1": "reg_1", "v2": "var_2"})
        self.assertIn("local reg_1 = var_2 + arg_3 -- keep R1", renamed)
        self.assertIn('local value = "v2"', renamed)

    def test_primary_cli_applies_renamer_without_a_cli_flag(self):
        fixture = SAMPLES / "sample_calculator_maximum.lua"
        cli = PRIMARY / "deobfhercules.py"
        with tempfile.TemporaryDirectory(prefix="hercules-primary-cli-test-") as directory:
            output = Path(directory) / "output.lua"
            result = subprocess.run(
                [sys.executable, "-B", "-s", "-E", str(cli), str(fixture), str(output)],
                cwd=PRIMARY,
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            recovered = output.read_text(encoding="utf-8")
            self.assertIn("Renamer: synthetic identifiers normalized", recovered)

    def test_bot_adapter_applies_renamer_without_a_cli_flag(self):
        fixture = SAMPLES / "sample_calculator_maximum.lua"
        adapter = ROOT / "Hercules" / "deobfuscator" / "bot_adapter.py"
        with tempfile.TemporaryDirectory(prefix="hercules-primary-test-") as directory:
            output = Path(directory) / "output.lua"
            result = subprocess.run(
                [sys.executable, "-B", "-s", "-E", str(adapter), str(fixture), str(output)],
                cwd=adapter.parent,
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("HERCULES_V1:MODE=decompiled", result.stdout)
            self.assertRegex(result.stdout, r"HERCULES_V1:RENAMER=automatic;names=\d+")
            recovered = output.read_text(encoding="utf-8")
            self.assertIn("Hercules VM path, v2 primary", recovered)
            self.assertRegex(recovered, r"Automatic Renamer: synthetic identifiers normalized \(\d+ names")
            self.assertIn("local var_", recovered)


if __name__ == "__main__":
    unittest.main()
