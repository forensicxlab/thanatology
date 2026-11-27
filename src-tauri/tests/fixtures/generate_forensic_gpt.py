"""Generate synthetic GPT images for local Tauri MCP verification (no acquired data).

Usage: python3 generate_forensic_gpt.py /private/tmp/thanatology-gpt-fixtures
Uses the public ext2 generator in this directory; no encryption or network access.
"""

from pathlib import Path
import struct
import sys
import zlib

from generate_encrypted_ext2 import ext2


def generate(variant="malformed"):
    sector, sectors, count, entry_size = 512, 512, 16, 128
    disk = bytearray(sector * sectors)
    disk[510:512] = b"\x55\xaa"
    disk[450] = 0xEE
    struct.pack_into("<II", disk, 454, 1, sectors - 1)
    table = bytearray(count * entry_size)
    for slot, start, end, guid, name in [
        (0, 0, 1, 1, "Excluded metadata overlap"),
        (3, 40, 167, 3, "Readable ext2"),
        (7, 200, 207, 7, "Unsupported content"),
    ]:
        if slot == 0 and variant == "clean":
            continue
        at = slot * entry_size
        table[at:at + 16] = bytes.fromhex("a2a0d0ebe5b9334487c068b6b72699c7")
        table[at + 16:at + 32] = bytes([guid]) * 16
        struct.pack_into("<QQ", table, at + 32, start, end)
        encoded = name.encode("utf-16le")
        table[at + 56:at + 56 + len(encoded)] = encoded
    for lba, alternate, array_lba in [(1, 511, 2), (511, 1, 507)]:
        copy = bytearray(table)
        if variant == "conflict" and lba == 511:
            copy[3 * entry_size + 56] ^= 1
        disk[array_lba * sector:array_lba * sector + len(copy)] = copy
        header = bytearray(92)
        header[:8] = b"EFI PART"
        struct.pack_into("<II", header, 8, 0x10000, 92)
        struct.pack_into("<QQQQ", header, 24, lba, alternate, 6, 506)
        header[56:72] = b"\x42" * 16
        struct.pack_into("<QIII", header, 72, array_lba, count, entry_size, zlib.crc32(copy))
        struct.pack_into("<I", header, 16, zlib.crc32(header))
        disk[lba * sector:lba * sector + 92] = header
    disk[40 * sector:168 * sector] = ext2()
    if variant == "backup":
        disk[sector + 16] ^= 1
    return disk


if __name__ == "__main__":
    destination = Path(sys.argv[1])
    destination.mkdir(parents=True, exist_ok=True)
    for variant in ["malformed", "clean", "backup", "conflict"]:
        path = destination / f"{variant}.img"
        with path.open("xb") as output:
            output.write(generate(variant))
        print(path)
