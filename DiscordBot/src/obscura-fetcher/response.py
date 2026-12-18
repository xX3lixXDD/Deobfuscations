"""Decode Obscura's NMC transport response without running downloaded Lua."""

from dataclasses import dataclass
import math
import re
import struct


@dataclass(frozen=True)
class TransportBundle:
    session_key: str
    split_blob: bytes
    page_count: int
    magnitude: float
    challenge: tuple[float, float, float]


def float32(value: float) -> float:
    """Match Vector3's single-precision component and result storage."""
    try:
        rounded = struct.unpack("<f", struct.pack("<f", value))[0]
    except (OverflowError, struct.error) as error:
        raise ValueError("NMC vector exceeds single-precision range") from error
    if not math.isfinite(rounded):
        raise ValueError("NMC vector must have finite components")
    return rounded


def subtract_rc4(ciphertext: bytes, key: bytes) -> bytes:
    """Use the VM's RC4 stream with subtraction in place of XOR."""
    if not key:
        raise ValueError("RC4 key cannot be empty")
    state = list(range(256))
    j = 0
    for i in range(256):
        j = (j + state[i] + key[i % len(key)]) % 256
        state[i], state[j] = state[j], state[i]
    i = j = 0
    output = bytearray()
    for byte in ciphertext:
        i = (i + 1) % 256
        j = (j + state[i]) % 256
        state[i], state[j] = state[j], state[i]
        stream = state[(state[i] + state[j]) % 256]
        output.append((byte - stream) % 256)
    return bytes(output)


def vector_magnitudes(vector: list[float]) -> list[float]:
    """Account for single-precision dot products used by Vector3 backends."""
    candidates = [float32(math.sqrt(sum(value * value for value in vector)))]
    squares = [float32(value * value) for value in vector]
    for first, second, third in ((0, 1, 2), (0, 2, 1), (1, 2, 0)):
        squared_length = float32(
            float32(squares[first] + squares[second]) + squares[third]
        )
        candidates.append(float32(math.sqrt(squared_length)))
    return list(dict.fromkeys(candidates))


def validate_split_pages(blob: bytes) -> int:
    """Validate the complete big-endian identifier/length page framing."""
    offset = 0
    identifiers = set()
    while offset < len(blob):
        if len(blob) - offset < 6:
            raise ValueError("Truncated split-page header")
        identifier = int.from_bytes(blob[offset : offset + 3], "big")
        size = int.from_bytes(blob[offset + 3 : offset + 6], "big")
        offset += 6
        if identifier in identifiers:
            raise ValueError("Duplicate split-page identifier")
        if size == 0 or size > len(blob) - offset:
            raise ValueError("Invalid split-page length")
        identifiers.add(identifier)
        offset += size
    if not identifiers:
        raise ValueError("Split-page response is empty")
    return len(identifiers)


def decode_response(
    response: str | bytes, *, nonce: str | None = None, source: str | None = None
) -> TransportBundle:
    """Recover the session key and instruction pages from an NMC response.

    The bootstrap first rounds each NMC value through pack/unpack('<f'),
    computes a Vector3 magnitude, and packs that magnitude as '<d' for the
    subtractive RC4 key. The plaintext is a 48-character hexadecimal key.
    New keyed builds authenticate an outer envelope with their page-request
    nonce and static bootstrap parameters; those require ``nonce``/``source``.
    """
    if isinstance(response, bytes):
        try:
            response = response.decode("ascii")
        except UnicodeDecodeError as error:
            raise ValueError("NMC transport response must be ASCII") from error
    header, newline, body = response.strip().partition("\n")
    if not newline or not header.startswith("NMC:"):
        raise ValueError("Expected an NMC transport response")
    components = header.strip().split(":")[1:]
    if len(components) != 3:
        raise ValueError("NMC header must contain three vector components")
    try:
        vector = [float32(float(value)) for value in components]
    except ValueError as error:
        raise ValueError("Invalid NMC vector") from error
    encrypted_hex, separator, pages_hex = body.strip().partition("||")
    if not separator:
        raise ValueError("Transport response has no split-page separator")
    if re.fullmatch(r"[0-9a-fA-F]{224}", encrypted_hex):
        from nmc_envelope import unwrap_envelope

        encrypted_hex = unwrap_envelope(encrypted_hex, nonce, source)
    if not re.fullmatch(r"[0-9a-fA-F]{96}", encrypted_hex):
        raise ValueError("Expected a 48-byte encrypted session key")
    if not re.fullmatch(r"(?:[0-9a-fA-F]{2})+", pages_hex):
        raise ValueError("Invalid split-page hexadecimal data")
    ciphertext = bytes.fromhex(encrypted_hex)
    decoded = []
    for magnitude in vector_magnitudes(vector):
        plaintext = subtract_rc4(ciphertext, struct.pack("<d", magnitude))
        if re.fullmatch(rb"[0-9a-fA-F]{48}", plaintext):
            decoded.append((magnitude, plaintext))
    if len(decoded) != 1:
        raise ValueError("NMC key validation failed")
    magnitude, plaintext = decoded[0]
    blob = bytes.fromhex(pages_hex)
    return TransportBundle(
        session_key=plaintext.decode("ascii"),
        split_blob=blob,
        page_count=validate_split_pages(blob),
        magnitude=magnitude,
        challenge=tuple(vector),
    )
