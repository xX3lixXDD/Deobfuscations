"""Isolated entry point for the vendored, static wYnFuscate constant dumper."""
from pathlib import Path
import sys

VENDOR = Path(__file__).resolve().parent.parent / "vendor"
sys.path.insert(0, str(VENDOR))

from wYnFuscate_Constant_Dumper.cli import run  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(run(sys.argv[1:]))
