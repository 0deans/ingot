# Bundled Android binaries

These bundled binaries are copied into the Android project by
`scripts/prepare-android.cjs`. Android 10+ restricts executing writable binaries,
so the packaged PRoot libraries run the downloaded Linux tools inside their sandbox.
Horizon uses a separate path: the APK contains a small native bootstrap, while the
versioned Horizon library is downloaded from Ingot's GitHub release, checksum-verified,
stored read-only in app-private storage, and loaded by that bootstrap. This runtime
delivery path is for Ingot's sideloaded Android distribution; Google Play has separate
restrictions on downloading executable code.

Android only unpacks files named `lib*.so`, hence the renames.

| File                   | From (Termux, aarch64)                        | License      |
| ---------------------- | --------------------------------------------- | ------------ |
| `libproot.so`          | `proot` 5.1.107.95: `bin/proot`               | GPL-2.0      |
| `libproot-loader.so`   | `proot` 5.1.107.95: `libexec/proot/loader`    | GPL-2.0      |
| `libproot-loader32.so` | `proot` 5.1.107.95: `libexec/proot/loader32`  | GPL-2.0      |
| `libtalloc.so`         | `libtalloc` 2.4.3: `lib/libtalloc.so.2.4.3`   | LGPL-3.0-or-later (Termux's metadata says GPL-3.0) |
| `libandroid-shmem.so`  | `libandroid-shmem` 0.7: `lib/libandroid-shmem.so` | BSD-3-Clause |

Packages: https://packages.termux.dev/apt/termux-main (`pool/main/p/proot`,
`pool/main/libt/libtalloc`, `pool/main/liba/libandroid-shmem`).
Sources: https://github.com/termux/proot, https://talloc.samba.org,
https://github.com/termux/libandroid-shmem, with Termux's build scripts at
https://github.com/termux/termux-packages.

To update, download the newer `.deb`s from the Termux repository above, extract the
files listed, rename them as shown and replace them here.
