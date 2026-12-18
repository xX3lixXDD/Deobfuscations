"""Read the authenticated NMC envelope using only isolated static readers.

The nested bootstrap supplies a ChaCha20 key and nonce. Its interpreter,
network code, and recovered source are never executed. Only the existing
bounded arithmetic/constant readers and prototype literal are evaluated.
"""

from functools import lru_cache
import hmac
import re
import struct


_MASK = 0xFFFFFFFF
_SIGMA = (1634760805, 857760878, 2036477234, 1797285236)


def chacha_block(key: bytes, counter: int, nonce: bytes) -> bytes:
    """Return an RFC 8439 ChaCha20 block (32-byte key, 12-byte nonce)."""
    if len(key) != 32 or len(nonce) != 12 or not 0 <= counter <= _MASK:
        raise ValueError("Invalid ChaCha20 key, nonce, or counter")
    state = list(_SIGMA + struct.unpack("<8I", key) + (counter,)
                 + struct.unpack("<3I", nonce))
    words = state.copy()

    def rotate(value, count):
        return ((value << count) | (value >> (32 - count))) & _MASK

    def quarter(a, b, c, d):
        words[a] = (words[a] + words[b]) & _MASK
        words[d] = rotate(words[d] ^ words[a], 16)
        words[c] = (words[c] + words[d]) & _MASK
        words[b] = rotate(words[b] ^ words[c], 12)
        words[a] = (words[a] + words[b]) & _MASK
        words[d] = rotate(words[d] ^ words[a], 8)
        words[c] = (words[c] + words[d]) & _MASK
        words[b] = rotate(words[b] ^ words[c], 7)

    for _ in range(10):
        for indices in ((0, 4, 8, 12), (1, 5, 9, 13), (2, 6, 10, 14),
                        (3, 7, 11, 15), (0, 5, 10, 15), (1, 6, 11, 12),
                        (2, 7, 8, 13), (3, 4, 9, 14)):
            quarter(*indices)
    return struct.pack("<16I", *((word + original) & _MASK
                                for word, original in zip(words, state)))


def derive_key(key: bytes, message: bytes) -> bytes:
    """Match the bootstrap's 12-byte, zero-padded ChaCha chaining."""
    padded = message or b"\0"
    padded += b"\0" * (-len(padded) % 12)
    for offset in range(0, len(padded), 12):
        key = chacha_block(key, offset // 12 + 1,
                           padded[offset:offset + 12])[:32]
    return key


def xor_stream(data: bytes, key: bytes, nonce: bytes) -> bytes:
    result = bytearray()
    for offset in range(0, len(data), 64):
        stream = chacha_block(key, offset // 64 + 1, nonce)
        result.extend(a ^ b for a, b in zip(data[offset:offset + 64], stream))
    return bytes(result)


@lru_cache(maxsize=4)
def _bootstrap_parameters(bootstrap: str) -> tuple[bytes, bytes]:
    from standalone_reader import decode_vm

    document = decode_vm(bootstrap, bootstrap=True)
    candidates = []
    for function in document["functions"]:
        constants = [row["constant"] for row in function["instructions"]
                     if "constant" in row]
        numbers = {constant["lua"] for constant in constants
                   if "text" not in constant}
        if not {str(value) for value in _SIGMA} <= numbers:
            continue
        strings = [constant["text"] for constant in constants
                   if "text" in constant]
        keys = {value for value in strings if re.fullmatch(r"[0-9a-fA-F]{64}", value)}
        nonces = {value for value in strings if re.fullmatch(r"[0-9a-fA-F]{24}", value)}
        if len(keys) == len(nonces) == 1:
            candidates.append((bytes.fromhex(next(iter(keys))),
                               bytes.fromhex(next(iter(nonces)))))
    if len(candidates) != 1:
        raise ValueError("Missing or ambiguous NMC envelope parameters")
    return candidates[0]


def envelope_parameters(source: str) -> tuple[bytes, bytes]:
    if not isinstance(source, str):
        raise ValueError("NMC envelope requires matching VM source")
    key_start = source.find("local _SKRAW")
    segment = source.rfind("return(function(...)", 0, key_start)
    if key_start < 0 or not 0 < segment <= 512 * 1024:
        raise ValueError("NMC envelope has no supported nested bootstrap")
    bootstrap = source[:segment]
    # Keep this optional profile confined to the nested bootstrap; the regular
    # standalone detector deliberately continues to reject it.
    return _bootstrap_parameters(bootstrap)


def unwrap_envelope(encoded: str, nonce: str | None, source: str | None) -> str:
    if not isinstance(nonce, str) or not re.fullmatch(r"[0-9a-fA-F]{32}", nonce):
        raise ValueError("Authenticated NMC response requires its page nonce")
    if not re.fullmatch(r"[0-9a-fA-F]{224}", encoded):
        raise ValueError("Expected a 112-byte authenticated NMC key envelope")
    key, stream_nonce = envelope_parameters(source)
    raw = bytes.fromhex(encoded)
    ciphertext, tag = raw[:-16], raw[-16:]
    derived = derive_key(key, nonce.encode("ascii"))
    expected = derive_key(derived, b"mac|" + ciphertext)[:16]
    if not hmac.compare_digest(tag, expected):
        raise ValueError("NMC envelope authentication failed")
    plaintext = xor_stream(ciphertext, derived, stream_nonce)
    if not re.fullmatch(rb"[0-9a-fA-F]{96}", plaintext):
        raise ValueError("Invalid decrypted NMC key envelope")
    return plaintext.decode("ascii")
