# Exhume compatibility fixtures

`encrypted.E01` and `encrypted.E02` are synthetic, two-segment ADCRYPT/EWF
fixtures copied from Exhume `toolkit-2026.10.26`
(`96fcb12834a241974bd85f89ca7888202615a1a5`, `scripts/tests/fixtures/`).
They contain generated disk bytes, not acquired evidence. The fixture password
is ` fixture password ` (including the leading and trailing spaces).

Thanatology uses them to verify that image detection returns the library's
password-required error for either segment, preserves the source bytes, and
never misidentifies an encrypted container as a raw disk.

`encrypted-ext2.E01` is a compressed, single-segment ADCRYPT/EWF containing a
synthetic 64 KiB ext2 filesystem with `/note.txt` (inode 11). It uses the same
public password. `generate_encrypted_ext2.py` reproduces it using Python's
standard library and OpenSSL; tests use the checked-in bytes. Its content is
`Thanatology encrypted EWF filesystem fixture.` followed by a newline.

The password tests cover validation, whitespace, multi-segment reads, source
replacement, session-only retention, unsupported/damaged headers, indexing,
agent extraction, and directory export without disclosing credentials in the
manifest. They also verify that opening/exporting preserves the source bytes.

`generate_forensic_gpt.py /private/tmp/thanatology-gpt-fixtures` creates four
synthetic 256 KiB raw GPT images for Tauri MCP checks. They embed the same public
ext2 filesystem, an unsupported-content partition, and (except for `clean.img`)
an excluded sector-zero entry. `backup.img` has a damaged primary header;
`conflict.img` has integrity-valid, disagreeing GPT copies. The generator refuses
to overwrite existing output files. These are generated test bytes, not evidence.
