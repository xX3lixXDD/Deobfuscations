#!/usr/bin/python3
"""Fail-closed sandbox launcher for the vendored Luraph v15 analyzer.

The input is executed only after dropping privileges, applying resource limits,
restricting filesystem access to the private job, and blocking network/process
syscalls. Sandbox failures stop the run; there is no unconfined fallback.
"""
import importlib.util
import os
import resource
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.realpath(__file__))
spec = importlib.util.spec_from_file_location('isolation', os.path.join(HERE, 'goofy-sandbox.py'))
isolation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(isolation)
STAGE = 'arguments'


def main():
    global STAGE
    if len(sys.argv) != 4 or sys.argv[3] not in ('full', 'trace'):
        raise RuntimeError('invalid arguments')
    work = os.path.realpath(sys.argv[1])
    node = os.path.realpath(sys.argv[2])
    trace_only = sys.argv[3] == 'trace'
    if not os.path.isabs(work) or not os.path.isdir(work) or not os.path.isabs(node):
        raise RuntimeError('invalid work directory or runtime')
    for name in ('deob.js', 'input.lua', 'bin/luau', 'bin/luau-ast'):
        candidate = os.path.realpath(os.path.join(work, name))
        if os.path.commonpath((work, candidate)) != work or not os.path.isfile(candidate):
            raise RuntimeError('incomplete private job')
    output = os.path.realpath(os.path.join(work, 'result.luau'))
    if os.path.commonpath((work, output)) != work:
        raise RuntimeError('invalid output path')

    STAGE = 'privileges'
    isolation.no_privileges()
    STAGE = 'limits'
    isolation.limits()
    _, hard = resource.getrlimit(resource.RLIMIT_NPROC)
    process_limit = 128 if hard == resource.RLIM_INFINITY else min(128, hard)
    resource.setrlimit(resource.RLIMIT_NPROC, (process_limit, process_limit))
    STAGE = 'landlock'
    isolation.limit_filesystem(work, (node,))
    STAGE = 'seccomp'
    isolation.limit_syscalls()
    STAGE = 'exec'
    os.chdir(work)
    os.environ.clear()
    os.environ.update({
        'PATH': '/usr/local/bin:/usr/bin:/bin',
        'HOME': work,
        'TMPDIR': os.path.join(work, 'tmp'),
        'LANG': 'C.UTF-8',
        'PYTHONDONTWRITEBYTECODE': '1',
        'PYTHONNOUSERSITE': '1',
        'PYTHON_BIN': '/usr/bin/python3.11',
        # RLIMIT_AS is already set by this launcher; avoid the upstream helper's
        # shell-based ulimit command so the worker tree stays minimal.
        'DEOB_LUAU_MEM_KB': '0',
        'OPENSSL_CONF': '/dev/null',
    })
    os.makedirs(os.path.join(work, 'tmp'), mode=0o700, exist_ok=True)
    sys.stderr.write('LURAPH_V15_SANDBOX_READY\n')
    sys.stderr.flush()
    script = os.path.join(work, 'deob.js')
    flags = ['--timeout', '15', '--budget', '3', '--max-runs', '1', '--no-devirt'] if trace_only else [
        '--timeout', '45', '--budget', '15', '--max-runs', '2', '--devirt-rounds', '100',
    ]
    os.execv(node, [node, script, 'input.lua', '-o', 'result.luau', *flags])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = error.errno if isinstance(error, OSError) and isinstance(error.errno, int) and 0 < error.errno < 256 else 0
        print('LURAPH_V15_SANDBOX_UNAVAILABLE stage=%s errno=%d' % (STAGE, code), file=sys.stderr)
        sys.exit(125)
