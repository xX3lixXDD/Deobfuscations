#!/usr/bin/python3
"""Launch Luraph analysis engines, some of which execute uploaded Lua.

The selected larpcorrupt v14.7 path requires Landlock/seccomp and fails
closed; the legacy v14 archive path has a separate unconfined caller.
"""
import importlib.util
import os
import resource
import re
import subprocess
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('isolation', os.path.join(os.path.dirname(__file__), 'goofy-sandbox.py'))
isolation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(isolation)
stage = 'arguments'
try:
    flags = sys.argv[3:]
    # --debug keeps the capture intermediates (result.protos.json) in the work
    # directory for the ZigZag constants renderer; it adds no privileges.
    if len(sys.argv) < 3 or sys.argv[2] not in ('14.3', '14.3-trace', '14.7', '14.8', '14.7-larpcorrupt') or len(flags) != len(set(flags)) or any(flag not in ('--unconfined', '--bounded-lift', '--debug') for flag in flags) or ('--bounded-lift' in flags and sys.argv[2] != '14.7'):
        raise RuntimeError('invalid arguments')
    work, version = os.path.realpath(sys.argv[1]), sys.argv[2]
    if not os.path.isabs(work) or not os.path.isdir(work):
        raise RuntimeError('invalid work directory')
    unconfined = '--unconfined' in flags
    if not unconfined:
        stage = 'privileges'
        isolation.no_privileges()
    stage = 'limits'
    isolation.limits()
    # Linux applies NPROC per real UID, so contention fails closed instead of
    # allowing a runaway tree. The outer runner also kills the process group.
    _, hard = resource.getrlimit(resource.RLIMIT_NPROC)
    limit = 128 if hard == resource.RLIM_INFINITY else min(128, hard)
    resource.setrlimit(resource.RLIMIT_NPROC, (limit, limit))
    if not unconfined:
        stage = 'landlock'
        isolation.limit_filesystem(work)
        stage = 'seccomp'
        isolation.limit_syscalls()
    stage = 'exec'
    os.chdir(work)
    os.environ.clear()
    os.environ.update({'PATH': '/usr/bin:/bin', 'HOME': work, 'TMPDIR': os.path.join(work, 'tmp'),
                       'LANG': 'C.UTF-8', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1',
                       'DEOB_NO_SERVE': '1'})
    if '--bounded-lift' in flags:
        os.environ['ARENA_LURAPH_BOUNDED_LIFT'] = '1'
        # The bounded retry can use a synchronized live session to decode lazy
        # constants more quickly. It remains partial analysis and the caller
        # still enforces the overall worker timeout.
        os.environ.pop('DEOB_NO_SERVE', None)
    if version == '14.8':
        sys.stderr.write('LURAPH_SANDBOX_READY\n')
        sys.stderr.flush()
        command = ['/usr/bin/python3.11', os.path.join(work, 'engine', 'deob.py'),
                   os.path.join(work, 'input.lua'), '-o', os.path.join(work, 'result.luau'),
                   '--obfuscator', 'luraph_v14_8', '--no-pypy', '--timeout', '70', '--budget', '20', '--trace-fallback']
        completed = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, timeout=85, check=False)
        sys.stdout.buffer.write(completed.stdout[:1024*1024])
        sys.stderr.buffer.write(completed.stderr[:1024*1024])
        result_path = os.path.join(work, 'result.luau')
        if completed.returncode == 0 and os.path.isfile(result_path):
            with open(result_path, 'rb') as result_file:
                prefix = result_file.read(4096).decode('utf-8', errors='replace')
            result_kind = 'trace' if re.search(r'^-- [1-9]\d* statements? recorded\b', prefix, re.M) else 'devirt'
            sys.stderr.write('\nLURAPH_RESULT_KIND=' + result_kind + '\n')
            sys.exit(0)
        sys.exit(completed.returncode or 1)
    if version == '14.7-larpcorrupt':
        sys.stderr.write('LURAPH_ALT_SANDBOX_READY\n')
        sys.stderr.flush()
        os.execv('/usr/bin/python3.11', ['/usr/bin/python3.11', os.path.join(work, 'engine', 'cli.py'),
                                        os.path.join(work, 'input.lua'), '-o', os.path.join(work, 'result.luau'),
                                        '--engine', '14.7', '--timeout', '120', '--budget', '20', '--trace-fallback'])
    sys.stderr.write('LURAPH_ENGINE_READY\n' if unconfined else 'LURAPH_SANDBOX_READY\n')
    sys.stderr.flush()
    if version == '14.3':
        os.execv('/usr/bin/python3.11', ['/usr/bin/python3.11', os.path.join(work, 'engine', 'bot_adapter.py'),
                                        os.path.join(work, 'input.lua'), os.path.join(work, 'result.luau')])
    deob_args = [os.path.join(work, 'engine', 'deob.py'),
                 os.path.join(work, 'input.lua'), '-o', os.path.join(work, 'result.luau'),
                 '--obfuscator', 'luraph_v147', '--no-pypy', '--timeout', '60', '--budget', '15']
    if '--debug' in flags:
        deob_args.append('--debug')
    os.execv('/usr/bin/python3.11', ['/usr/bin/python3.11', *deob_args])
except Exception as error:
    code = error.errno if isinstance(error, OSError) and isinstance(error.errno, int) and 0 < error.errno < 256 else 0
    print('LURAPH_SANDBOX_UNAVAILABLE stage=%s errno=%d' % (stage, code), file=sys.stderr)
    sys.exit(125)
