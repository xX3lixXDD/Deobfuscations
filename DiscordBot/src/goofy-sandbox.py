#!/usr/bin/python3
"""Fail-closed Linux sandbox for the Goofy analyzer.

Landlock restricts filesystem access to the private job and runtime libraries;
seccomp blocks network sockets, cross-process inspection and isolation bypass
syscalls. A local socketpair is permitted only for Node/libuv child-process IPC.
Restrictions are inherited by Python and every Luau child. No input is opened
or executed before both restrictions have been installed. No engine files are
modified. This is defense in depth, not protection against kernel exploits.
"""
import ctypes
import errno
import os
import platform
import resource
import sys

libc = ctypes.CDLL(None, use_errno=True)
SYS_CREATE_RULESET = 444
SYS_ADD_RULE = 445
SYS_RESTRICT_SELF = 446
PR_SET_NO_NEW_PRIVS = 38
PR_SET_SECCOMP = 22
SECCOMP_MODE_FILTER = 2

EXECUTE = 1 << 0
WRITE = 1 << 1
READ = 1 << 2
READ_DIR = 1 << 3
REMOVE_DIR = 1 << 4
REMOVE_FILE = 1 << 5
MAKE_DIR = 1 << 7
MAKE_REG = 1 << 8
MAKE_SYM = 1 << 12
REFER = 1 << 13
TRUNCATE = 1 << 14
IOCTL_DEV = 1 << 15


class Ruleset(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64)]


class PathBeneath(ctypes.Structure):
    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]


class Filter(ctypes.Structure):
    _fields_ = [('code', ctypes.c_ushort), ('jt', ctypes.c_ubyte), ('jf', ctypes.c_ubyte), ('k', ctypes.c_uint32)]


class Program(ctypes.Structure):
    _fields_ = [('length', ctypes.c_ushort), ('filters', ctypes.POINTER(Filter))]


def syscall(number, *args):
    result = libc.syscall(number, *args)
    if result < 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return result


def prctl(option, arg2, arg3=0, arg4=0, arg5=0):
    if libc.prctl(option, arg2, arg3, arg4, arg5) != 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def no_privileges():
    # Running as root or with existing effective capabilities is not supported.
    # no_new_privs alone does not discard capabilities already held.
    if os.geteuid() == 0:
        raise RuntimeError('root execution is not supported')
    with open('/proc/self/status', encoding='ascii') as f:
        fields = dict(line.split(':', 1) for line in f if ':' in line)
    if int(fields['CapEff'].strip(), 16) != 0:
        raise RuntimeError('effective capabilities are not supported')
    prctl(PR_SET_NO_NEW_PRIVS, 1)


def limit_filesystem(work, extra_executables=()):
    abi = syscall(SYS_CREATE_RULESET, 0, 0, 1)
    if abi < 2:
        raise RuntimeError('Landlock ABI 2 is required')
    handled = (1 << 14) - 1
    if abi >= 3:
        handled |= TRUNCATE
    if abi >= 5:
        handled |= IOCTL_DEV
    cfg = Ruleset(handled)
    ruleset = syscall(SYS_CREATE_RULESET, ctypes.byref(cfg), ctypes.sizeof(cfg), 0)
    try:
        def allow(location, permissions):
            fd = os.open(location, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneath(permissions, fd)
                syscall(SYS_ADD_RULE, ruleset, 1, ctypes.byref(rule), 0)
            finally:
                os.close(fd)
        # Work contains only a private engine copy, runtime and submitted input.
        rw = EXECUTE | WRITE | READ | READ_DIR | REMOVE_DIR | REMOVE_FILE | MAKE_DIR | MAKE_REG | MAKE_SYM | REFER
        if abi >= 3:
            rw |= TRUNCATE
        allow(work, rw)
        # Explicit system paths only: never grant /app, /home, /proc or /etc.
        allow('/usr/lib', EXECUTE | READ | READ_DIR)
        if os.path.exists('/usr/lib64'):
            allow('/usr/lib64', EXECUTE | READ | READ_DIR)
        allow('/usr/bin/python3.11', EXECUTE | READ)
        for executable in extra_executables:
            if not os.path.isabs(executable) or not os.path.isfile(executable) or not os.access(executable, os.X_OK):
                raise RuntimeError('invalid extra executable')
            allow(executable, EXECUTE | READ)
        dev = READ | WRITE
        if abi >= 5:
            dev |= IOCTL_DEV
        allow('/dev/null', dev)
        syscall(SYS_RESTRICT_SELF, ruleset, 0)
    finally:
        os.close(ruleset)


def limit_syscalls():
    # Exact Linux syscall numbers, not names looked up from host configuration.
    # No network socket creation or network I/O, cross-process inspection,
    # mount/namespace operations, keyrings, BPF or io_uring. socketpair remains
    # available solely for private Node/libuv worker IPC; there is no permitted
    # socket/connect path to external or host services.
    common = [424, 425, 426, 427, 428, 429, 430, 431, 432, 433, 434, 438, 440, 442]
    arch = platform.machine().lower()
    if arch in ('x86_64', 'amd64'):
        audit_arch = 0xC000003E
        # Keep socketpair(53) available for Node/libuv child-process IPC pipes.
        # All socket creation and network socket operations remain denied; a
        # Unix socketpair cannot connect to an external address.
        blocked = list(range(41, 53)) + [54, 55, 62, 101, 109, 112, 165, 166, 200, 234, 248, 249, 250, 272, 288, 298, 299, 303, 304, 307, 308, 310, 311, 312, 321, 323] + common
    elif arch in ('aarch64', 'arm64'):
        audit_arch = 0xC00000B7
        # Keep socketpair(199) available for Node/libuv child-process IPC;
        # direct socket creation and network operations remain denied.
        blocked = [198] + list(range(200, 213)) + [39, 40, 97, 117, 129, 130, 131, 154, 157, 217, 218, 219, 241, 242, 243, 264, 265, 268, 269, 270, 271, 272, 280, 282, 417] + common
    else:
        raise RuntimeError('unsupported seccomp architecture')
    # BPF_LD W ABS, BPF_JMP JEQ K, BPF_JMP JSET K, BPF_RET K.
    ins = [Filter(0x20, 0, 0, 4), Filter(0x15, 1, 0, audit_arch),
           Filter(0x06, 0, 0, 0x80000000), Filter(0x20, 0, 0, 0)]
    # x32 syscall numbers have an extra bit and must not bypass the denylist.
    if audit_arch == 0xC000003E:
        ins += [Filter(0x45, 0, 1, 0x40000000), Filter(0x06, 0, 0, 0x00050000 | errno.EPERM)]
    for nr in sorted(set(blocked)):
        ins += [Filter(0x15, 0, 1, nr), Filter(0x06, 0, 0, 0x00050000 | errno.EPERM)]
    ins.append(Filter(0x06, 0, 0, 0x7FFF0000))
    array = (Filter * len(ins))(*ins)
    program = Program(len(ins), array)
    prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, ctypes.byref(program))


def limits():
    for key, value in ((resource.RLIMIT_AS, 2 * 1024 ** 3), (resource.RLIMIT_FSIZE, 128 * 1024 ** 2),
                       (resource.RLIMIT_NOFILE, 128), (resource.RLIMIT_CPU, 145), (resource.RLIMIT_CORE, 0)):
        _, hard = resource.getrlimit(key)
        target = value if hard == resource.RLIM_INFINITY else min(value, hard)
        resource.setrlimit(key, (target, target))


STAGE = 'arguments'


def main():
    global STAGE
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != '--unconfined'):
        raise RuntimeError('invalid sandbox arguments')
    unconfined = len(sys.argv) == 3
    work = os.path.realpath(sys.argv[1])
    if not os.path.isdir(work) or not os.path.isabs(work):
        raise RuntimeError('invalid work directory')
    if not unconfined:
        STAGE = 'privileges'
        no_privileges()
    STAGE = 'limits'
    limits()
    if not unconfined:
        STAGE = 'landlock'
        limit_filesystem(work)
        STAGE = 'seccomp'
        limit_syscalls()
    STAGE = 'exec'
    os.chdir(work)
    os.environ.clear()
    os.environ.update({'PATH': '/usr/bin:/bin', 'HOME': work, 'TMPDIR': os.path.join(work, 'tmp'),
                       'LANG': 'C.UTF-8', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1',
                       'PYTHONPATH': os.path.join(work, 'deps')})
    sys.stderr.write('GOOFY_ENGINE_READY\n' if unconfined else 'GOOFY_SANDBOX_READY\n')
    sys.stderr.flush()
    os.execv('/usr/bin/python3.11', ['/usr/bin/python3.11', os.path.join(work, 'engine', 'bot_v11.py')])



if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Fixed stage and bounded errno only: never expose paths, source or secrets.
        code = error.errno if isinstance(error, OSError) and isinstance(error.errno, int) and 0 < error.errno < 256 else 0
        print('GOOFY_SANDBOX_UNAVAILABLE stage=%s errno=%d' % (STAGE, code), file=sys.stderr)
        sys.exit(125)
