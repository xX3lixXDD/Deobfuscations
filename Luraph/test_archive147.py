"""General, synthetic v14.7 adapter regressions (never run protected input)."""
import lzma
import ctypes
from unittest.mock import patch
import random
import os
import platform
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / 'archive147' / 'engine'
RUNTIME = HERE / 'archive147' / 'runtime'
sys.path.insert(0, str(ENGINE))
from obfuscators.luraph_v147 import normalize_loops, repeat_terminator, encoding_cache
from obfuscators.luraph_v147.unpack import ascii85, decode_blob, decode_zstd_frame, unpack
import importlib
unpack_module = importlib.import_module("obfuscators.luraph_v147.unpack")
from obfuscators.luraph_v15 import vmmap
import harness


def encoded_words(data):
    data += b'\0' * (-len(data) % 4)
    words = []
    for offset in range(0, len(data), 4):
        number = int.from_bytes(data[offset:offset + 4], 'little')
        group = ['!'] * 5
        for i in range(4, -1, -1):
            group[i] = chr(number % 85 + 33)
            number //= 85
        words.extend(group)
    return 'LPH!' + ''.join(words)


def zstd_compress(data, content_size=True):
    try:
        lib = ctypes.CDLL('libzstd.so.1')
    except OSError as error:
        raise unittest.SkipTest('system libzstd unavailable') from error
    lib.ZSTD_createCCtx.restype = ctypes.c_void_p
    lib.ZSTD_freeCCtx.argtypes = [ctypes.c_void_p]
    lib.ZSTD_CCtx_setParameter.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    lib.ZSTD_CCtx_setParameter.restype = ctypes.c_size_t
    lib.ZSTD_compressBound.argtypes = [ctypes.c_size_t]
    lib.ZSTD_compressBound.restype = ctypes.c_size_t
    lib.ZSTD_compress2.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
    lib.ZSTD_compress2.restype = ctypes.c_size_t
    lib.ZSTD_isError.argtypes = [ctypes.c_size_t]; lib.ZSTD_isError.restype = ctypes.c_uint
    ctx = lib.ZSTD_createCCtx()
    if not ctx: raise RuntimeError('cannot create compressor')
    try:
        result = lib.ZSTD_CCtx_setParameter(ctx, 200, int(content_size)) # ZSTD_c_contentSizeFlag
        if lib.ZSTD_isError(result): raise RuntimeError('cannot configure compressor')
        src = ctypes.create_string_buffer(data)
        capacity = lib.ZSTD_compressBound(len(data)); dest = ctypes.create_string_buffer(capacity)
        size = lib.ZSTD_compress2(ctx, dest, capacity, src, len(data))
        if lib.ZSTD_isError(size): raise RuntimeError('compression failed')
        return dest.raw[:size]
    finally:
        lib.ZSTD_freeCCtx(ctx)


class TestArchive147(unittest.TestCase):
    @unittest.skipUnless((RUNTIME / 'luau').is_file(), 'bundled Luau runtime required')
    def test_player_name_space_and_hyphen_guards_use_a_roblox_valid_name(self):
        source = (
            'local name = game:GetService("Players").LocalPlayer.Name\n'
            'if name:find(" ") or name:find("-") then error("player-name guard hit") end\n'
            'print("NAME_GUARD_PASSED")\n'
        )
        with tempfile.TemporaryDirectory() as tmp:
            trace, error = harness.run_once(
                str(RUNTIME / 'luau'), source,
                {'player_name':'ArenaPlayer', 'time_budget':3},
                str(Path(tmp) / 'guard.harness.luau'), 5, False)
        self.assertIsNone(error)
        self.assertIn('-- run status: finished', trace)
        self.assertIn('print("NAME_GUARD_PASSED")', trace)
        self.assertNotIn('player-name guard hit', trace)

    def test_ascii85_requires_complete_groups_and_valid_marker(self):
        self.assertEqual(ascii85('LPH!z!!!!!'), bytes(8))
        for value in ('', 'ABCD!!!!!', 'LPH!', 'LPH!a', 'LPH!!!!!!x', 'LPH!~~~~~', 'LPH!uuuuu'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                ascii85(value)

    def test_ascii85_roundtrips_many_arbitrary_words(self):
        rng = random.Random(147)
        for count in range(1, 201):
            data = bytes(rng.randrange(256) for _ in range(count * 4))
            pieces = []
            for offset in range(0, len(data), 4):
                number = int.from_bytes(data[offset:offset + 4], 'little')
                digits = ['!'] * 5
                for i in range(4, -1, -1):
                    digits[i] = chr(number % 85 + 33)
                    number //= 85
                pieces.extend(digits)
            self.assertEqual(ascii85('LPH!' + ''.join(pieces)), data)

    def test_lzma_payload_roundtrips_independent_fixture(self):
        for source in (b'hello', b'example' * 2000, bytes(range(256)) * 16):
            compressor = lzma.compress(source, format=lzma.FORMAT_RAW, filters=[{
                'id': lzma.FILTER_LZMA1, 'dict_size': 8 * 1024 * 1024,
                'lc': 3, 'lp': 0, 'pb': 0,
            }])
            compressor += b'\0' * (-len(compressor) % 4)
            words = []
            for offset in range(0, len(compressor), 4):
                number = int.from_bytes(compressor[offset:offset + 4], 'little')
                group = ['!'] * 5
                for i in range(4, -1, -1):
                    group[i] = chr(number % 85 + 33)
                    number //= 85
                words.extend(group)
            self.assertEqual(decode_blob('LPH!' + ''.join(words)), source)

    def test_zstd_frame_bounded_and_exact_for_known_and_unknown_sizes(self):
        for known in (True, False):
            for data in (b'', b'hello', b'repeated test data' * 2000):
                frame = zstd_compress(data, known)
                padded = frame + b'\0' * (-len(frame) % 4)
                with self.subTest(known=known, size=len(data)):
                    self.assertEqual(decode_zstd_frame(padded), (data, len(frame)))
                    self.assertEqual(decode_blob(encoded_words(frame)), data)
                    with patch.object(unpack_module, 'MAX_DECODED', max(0,len(data)-1)):
                        if data:
                            with self.assertRaises(ValueError): decode_zstd_frame(padded)
        frame = zstd_compress(b'example')
        for invalid in (frame[:-1], frame + b'\0'*4, frame + b'X', frame + zstd_compress(b'another')):
            with self.subTest(invalid=len(invalid)), self.assertRaises(ValueError): decode_zstd_frame(invalid)

    def test_encoding_cache_skips_invalid_and_caches_exact_frame_and_padding(self):
        frame = zstd_compress(b'body')
        padded = frame + b'\0' * (-len(frame) % 4)
        valid = encoded_words(frame)
        malformed = encoded_words(b'\x28\xb5\x2f\xfdinvalid')
        root = [{'type':'AstExprConstantString','value':malformed}, {'type':'AstExprConstantString','value':valid}]
        got = encoding_cache(root)
        self.assertIn((padded, b'body'),got)
        if len(frame) != len(padded): self.assertIn((frame,b'body'),got)

    def test_two_stream_unpack_handles_either_order_and_rejects_ambiguity(self):
        def encode_lzma(data):
            return encoded_words(lzma.compress(data,format=lzma.FORMAT_RAW,filters=[{
                'id':lzma.FILTER_LZMA1,'dict_size':8*1024*1024,'lc':3,'lp':0,'pb':0}]))
        vm = b'local x=...;return x'; data = b'\x00\xffdata'
        a,b=encode_lzma(vm),encode_lzma(data)
        for first,second in ((a,b),(b,a)):
            self.assertEqual(unpack('[=['+first+']=] [=['+second+']=]'), (vm.decode(),data))
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            unpack('[=['+a+']=] [=['+a+']=]')
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            unpack('[=['+b+']=] [=['+b+']=]')

    def test_terminator_ignores_comments_and_rejects_missing_token(self):
        fragment = '-- until in comment\nuntil --[=[ until in long comment ]=] \n'
        self.assertEqual(repeat_terminator(fragment, 0, len(fragment)), fragment.index('until', fragment.index('\n')))
        for fragment in ('-- until only comment\n', 'until --[=[ unfinished', 'foo until '):
            with self.subTest(fragment=fragment), self.assertRaises(ValueError):
                repeat_terminator(fragment, 0, len(fragment))

    @unittest.skipUnless(sys.platform == 'linux' and platform.machine() in ('x86_64', 'amd64') and (RUNTIME / 'luau-ast').is_file() and (RUNTIME / 'luau').is_file(), 'bundled Linux x86-64 Luau binaries required')
    def test_normalization_preserves_behavior_and_comments_for_synthetic_programs(self):
        fixtures = [
            'local i=0\nrepeat i+=1; if i==3 then break end\nuntil -- until fake\n (false)\nprint(i)\n',
            'local i=0\nrepeat i+=1; if i==2 then break end\nuntil --[=[ until fake ]=] false\nprint(i)\n',
            'local n=0\nrepeat repeat n+=1; break until false; if n==2 then break end until false\nprint(n)\n',
            'local n=0\nrepeat n+=1 until n==2\nprint(n)\n',
            'local x=0; repeat x+=1; if x<3 then continue end; break until -- comment until\n false; print(x)\n',
        ]
        # vmmap locates luau-ast at ROOT/bin; override only for these trusted fixtures.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / 'bin').mkdir()
            os.symlink(RUNTIME / 'luau-ast', root / 'bin' / 'luau-ast')
            original_root = vmmap.ROOT; vmmap.ROOT = str(root)
            try:
                for i, source in enumerate(fixtures):
                    with self.subTest(i=i):
                        path = root / f'input-{i}.luau'; path.write_text(source, encoding='latin-1')
                        output = normalize_loops(source, str(path))
                        normalized = root / f'output-{i}.luau'; normalized.write_text(output, encoding='latin-1')
                        vmmap.load_ast(str(normalized))
                        self.assertEqual(normalize_loops(output, str(normalized)), output)
                        for keyword in ('until fake',):
                            if keyword in source: self.assertIn(keyword, output)
                        a = subprocess.run([str(RUNTIME / 'luau'), str(path)], capture_output=True, timeout=5)
                        b = subprocess.run([str(RUNTIME / 'luau'), str(normalized)], capture_output=True, timeout=5)
                        self.assertEqual((a.returncode,a.stdout,a.stderr), (b.returncode,b.stdout,b.stderr))
            finally:
                vmmap.ROOT = original_root

if __name__ == '__main__':
    unittest.main()
