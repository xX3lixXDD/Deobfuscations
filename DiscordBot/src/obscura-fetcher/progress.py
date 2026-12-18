"""Small, opt-in progress reporting for the deobfuscation pipeline."""

from contextlib import contextmanager
from contextvars import ContextVar
import sys
from time import perf_counter


# Keep output independent of source contents, keys, constants, and URLs.
STAGE_LABELS = {
    "seed": "Deriving the VM seed",
    "decode": "Decoding the VM, instructions and constants",
    "prototypes": "Decoding VM prototypes",
    "integrity": "Checking VM integrity",
    "constants": "Decoding VM constants",
    "opcodes": "Normalizing VM instructions",
    "functions": "Processing decoded functions",
    "boundary": "Finding the user-code boundary",
    "dependencies": "Extracting user-code dependencies",
    "source": "Emitting recovered source",
    "mixed_source": "Checking mixed-source recovery",
    "save": "Saving recovered output",
    "complete": "Deobfuscation complete",
}

_reporter = ContextVar("obscura_progress_reporter", default=None)


def _validate(stage, current, total):
    if not isinstance(stage, str) or stage not in STAGE_LABELS:
        raise ValueError("Unknown progress stage")
    for count in (current, total):
        if count is not None and (type(count) is not int or count < 0):
            raise ValueError("Progress counts must be nonnegative integers")


def emit(stage, current=None, total=None):
    """Emit a fixed stage ID and optional counts to the current reporter.

    Reporters receive three positional arguments: ``stage, current, total``.
    No reporter is installed by default, so ordinary library use is silent.
    """
    _validate(stage, current, total)
    callback = _reporter.get()
    if callback is not None:
        callback(stage, current, total)


@contextmanager
def progress_scope(callback):
    """Install a reporter for this context, restoring it even after errors.

    Use ``progress_scope(None)`` to silence a nested operation. A scope never emits a
    completion event; only the successful caller can determine completion.
    """
    token = _reporter.set(callback)
    try:
        yield
    finally:
        _reporter.reset(token)


def console_reporter(*, stream=None, min_interval=2.0, clock=None):
    """Return a flushed console reporter with elapsed time and throttling.

    A new stage and a counted stage's final update print immediately. Repeated
    identical statuses are omitted; other updates within the same stage print
    at most once per ``min_interval`` seconds. ``clock`` is injectable for tests.
    """
    if min_interval < 0:
        raise ValueError("Progress interval must be nonnegative")
    if stream is None:
        stream = sys.stdout
    if clock is None:
        clock = perf_counter
    started = clock()
    last_status = None
    last_printed = None

    def report(stage, current=None, total=None):
        nonlocal last_status, last_printed
        _validate(stage, current, total)
        status = (stage, current, total)
        if status == last_status:
            return
        now = clock()
        changed_stage = last_status is None or stage != last_status[0]
        finished = current is not None and total is not None and current >= total
        if (not changed_stage and not finished
                and now - last_printed < min_interval):
            return
        if current is not None and total is not None:
            counts = f" ({current}/{total})"
        elif current is not None:
            counts = f" ({current})"
        elif total is not None:
            counts = f" ({total} total)"
        else:
            counts = ""
        elapsed = max(0.0, now - started)
        print(f"{STAGE_LABELS[stage]}{counts} [{elapsed:.1f}s]",
              file=stream, flush=True)
        last_status = status
        last_printed = now

    return report
