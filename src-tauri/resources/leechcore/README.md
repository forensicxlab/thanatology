# LeechCore runtime resources

The macOS FT601 wrapper comes from the official LeechCore 2.23.5 macOS
bundle dated 2026-11-02. The remaining files come from the LeechCore 2.23.3
binary bundles dated 2026-08-20. Thanatology packages only the native DMA runtime libraries needed
by `memflow-pcileech`; the LeechCore core is linked into the application and is
therefore not duplicated here.

Windows and Linux configurations map their target-specific libraries to the installed
`leechcore-runtime` directory. macOS libraries are listed in `bundle.macOS.frameworks`
and installed in `Contents/Frameworks`, so Tauri signs the packaged copies with
the app's signing identity before signing the enclosing app. The source files
retain their pinned upstream bytes and signatures. The corresponding `LICENSE.txt` and
`license_info_all.txt` files are included in every bundle. The Windows bundle
also includes the Microsoft runtime redistribution notice.

Linux FT601 support requires the system `libusb-1.0` runtime. Hardened macOS builds
require the app and loaded libraries to share a signing team. Packaging does not
disable library validation. CI checks both nested libraries and the enclosing app
against the selected identity. An ad-hoc QA build is not a substitute for the
Developer ID and hardware validation required for distribution.

The previous macOS FT601 wrapper was rejected for a revoked certificate.
The validator continues to reject its SHA-256
`19c14732faf6c574365bcc58ee3a54e947ba030147f954f797b687118d510116`
before CI signing.

The replacement is extracted unchanged from
[LeechCore_files_and_binaries_v2.23.5-macOS-20261102.zip](https://github.com/ufrisk/LeechCore/releases/download/v2.23/LeechCore_files_and_binaries_v2.23.5-macOS-20261102.zip).
Archive SHA-256: `0fb730f10a966e26a3590a1996eabe4bc907cdf483e7242af2cfb1f71e77b222`.
The accompanying license files and FTDI library match the existing copies.

On 2026-11-27, strict code-signature verification passed for the replacement.
Both ARM64 and x86_64 use the same Developer ID Application certificate for
Ulf Frisk (`QJ9N9A7N8B`). macOS code-signing trust evaluation with required
positive OCSP revocation checking succeeded. The certificate expires on
2027-02-01; trust must be checked again when preparing a distribution build.
A matching artifact hash establishes byte identity, not ongoing certificate trust.

## SHA-256

| Target | File | SHA-256 |
| --- | --- | --- |
| macOS arm64 | `leechcore_ft601_driver_macos.dylib` | `146cd2c3bc4025588926ae20438e44cb073f1c04ce772cbdfcb623abe8c98b75` |
| macOS arm64 | `libftd3xx.dylib` | `70eb91d10524a5a750b5653407c3d955ac1c37f32389a2bb0ec41aeb23cf2b4d` |
| Linux x86_64 | `leechcore_driver.so` | `2bfdbaaec4ee72ab43b08b958ab64738ac29aa3545cb60cf5f366acecde0975e` |
| Linux x86_64 | `leechcore_ft601_driver_linux.so` | `9c56297663ef5330a22761936c8ae29f332efe9791990446169eca03e10e915d` |
| Windows x86_64 | `leechcore_driver.dll` | `18a0125f71ac1a37127207c364024739f134f9bdedc77c68db9e51dcb0736c70` |
| Windows x86_64 | `FTD3XXWU.dll` | `c507cb40f188740c4a7ba3aae4f848a305192b9b7c9e8e9264b1d66335824bfa` |
| Windows x86_64 | `FTD3XX.dll` | `3c0fc158fd4aa604c526d58ed8274ae830d53e69e01210cc5b5fa54ec5a9b7c0` |
| Windows x86_64 | `vcruntime140.dll` | `e4d5a1842d65e99581e52225e0af6455e078e95b3ea3d3b49f673e4d5168b82d` |
