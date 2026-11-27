"""Regenerate a public synthetic compressed ADCRYPT/EWF containing ext2.

Uses Python's standard library and OpenSSL, independently of Exhume's reader.
The checked-in image contains only /note.txt and no acquired evidence.
ADCRYPT/EWF encoding follows Exhume's scripts/tests/fixtures/generate_adcrypt.py.
"""

import hashlib
import hmac
from pathlib import Path
import struct
import subprocess
import zlib

PASSWORD = b" fixture password "
CONTENTS = b"Thanatology encrypted EWF filesystem fixture.\n"


def ext2():
    disk = bytearray(64 * 1024)
    sb = 1024
    for offset, value in {
        0: 16, 4: 64, 12: 55, 16: 5, 20: 1, 32: 8192,
        36: 8192, 40: 16, 76: 1, 84: 11, 96: 2,
    }.items():
        struct.pack_into("<I", disk, sb + offset, value)
    for offset, value in {56: 0xEF53, 58: 1, 60: 1, 88: 128}.items():
        struct.pack_into("<H", disk, sb + offset, value)
    disk[sb + 104:sb + 120] = bytes(range(16))
    disk[sb + 120:sb + 136] = b"EWF TEST".ljust(16, b"\0")
    struct.pack_into("<IIIHHH", disk, 2048, 3, 4, 5, 55, 5, 1)
    disk[3072:4096] = b"\xff" * 1024
    # Blocks 1..8 are allocated; bits for nonexistent blocks remain set.
    for block in range(9, 64):
        disk[3072 + (block - 1) // 8] &= ~(1 << ((block - 1) % 8))
    disk[4096:5120] = b"\xff" * 1024
    for inode in range(12, 17):
        disk[4096 + (inode - 1) // 8] &= ~(1 << ((inode - 1) % 8))

    def inode(number, mode, size, block, links):
        offset = 5120 + (number - 1) * 128
        struct.pack_into("<HHIIII", disk, offset, mode, 0, size, 1700000000, 1700000000, 1700000000)
        struct.pack_into("<H", disk, offset + 26, links)
        struct.pack_into("<I", disk, offset + 28, 2)
        struct.pack_into("<I", disk, offset + 40, block)

    inode(2, 0o40755, 1024, 7, 2)
    inode(11, 0o100644, len(CONTENTS), 8, 1)
    for offset, number, length, kind, name in [
        (0, 2, 12, 2, b"."), (12, 2, 12, 2, b".."),
        (24, 11, 1000, 1, b"note.txt"),
    ]:
        struct.pack_into("<IHBB", disk, 7168 + offset, number, length, len(name), kind)
        disk[7176 + offset:7176 + offset + len(name)] = name
    disk[8192:8192 + len(CONTENTS)] = CONTENTS
    return disk


def checksum(data):
    return data + struct.pack("<I", zlib.adler32(data))


def section(kind, offset, payload=b"", terminal=False):
    size = 76 + len(payload)
    descriptor = kind.encode().ljust(16, b"\0")
    descriptor += struct.pack("<QQ", offset if terminal else offset + size, 0 if terminal else size)
    return checksum(descriptor.ljust(72, b"\0")) + payload


def encrypt_ctr(key, data):
    counters = b"".join(block.to_bytes(16, "little") for block in range((len(data) + 15) // 16))
    stream = subprocess.run(
        ["openssl", "enc", "-aes-256-ecb", "-K", key.hex(), "-nosalt", "-nopad"],
        input=counters, capture_output=True, check=True,
    ).stdout
    return bytes(a ^ b for a, b in zip(data, stream))


def main():
    disk = ext2()
    ewf = b"EVF\x09\x0d\x0a\xff\0" + struct.pack("<BHH", 1, 1, 0)
    volume = checksum(struct.pack("<IIIIQ", 0, 1, 128, 512, 128))
    ewf += section("volume", len(ewf), volume)
    chunk_offset = len(ewf) + 76
    ewf += section("sectors", len(ewf), zlib.compress(disk))
    table = checksum(struct.pack("<IIQI", 1, 0, 0, 0))
    table += checksum(struct.pack("<I", chunk_offset | 0x80000000))
    ewf += section("table", len(ewf), table)
    ewf += section("done", len(ewf), terminal=True)

    salt, file_key, iterations = bytes(range(16)), bytes(range(32)), 1000
    wrapping = hashlib.pbkdf2_hmac("sha1", hashlib.sha256(PASSWORD).digest(), salt, iterations, 32)
    key = encrypt_ctr(wrapping, file_key)
    header = bytearray(48)
    header[:8] = b"ADCRYPT\0"
    struct.pack_into("<II", header, 8, 1, 512)
    struct.pack_into("<IIIIII", header, 24, 3, 1, iterations, 16, 32, 32)
    header = bytes(header + salt + key + hmac.digest(wrapping, key, "sha256")).ljust(512, b"\0")
    Path(__file__).with_name("encrypted-ext2.E01").write_bytes(header + encrypt_ctr(file_key, ewf))


if __name__ == "__main__":
    main()
