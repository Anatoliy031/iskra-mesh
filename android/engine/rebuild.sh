#!/usr/bin/env bash
# Tested on Linux x86_64, Android NDK r28c. No online dependencies.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
version=2026-06-04
echo "b376e839b322978313d929fd20663b11ba58b75df5a46c126dd19ea2fa70ad2a  quickjs-$version.tar.xz" | sha256sum -c -
tar xf "quickjs-$version.tar.xz" -C "$work"
q="$work/quickjs-$version"
flags=("-ffile-prefix-map=$q=quickjs-$version" -std=gnu11 -fwrapv -fPIC -fvisibility=hidden -shared -D_GNU_SOURCE "-DCONFIG_VERSION=\"$version\"" -I"$q" -Wl,-z,defs,-z,noexecstack,-z,relro,-z,now,-soname,libiskrajs.so)
sources=(bridge.c "$q/quickjs.c" "$q/dtoa.c" "$q/libregexp.c" "$q/libunicode.c" "$q/cutils.c")
ndk=${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}
llvm="$ndk/toolchains/llvm/prebuilt/linux-x86_64"

if [[ "${1:-}" == host ]]; then
    out=${2:-/tmp/iskra-jvm}
    mkdir -p "$out"
    jdk=${JAVA_HOME:-/usr/lib/jvm/default-java}
    if [[ -f "$jdk/include/jni.h" ]]; then
        jni=(-I"$jdk/include" -I"$jdk/include/linux")
    else
        # The NDK JNI interface is also ABI compatible with OpenJDK.
        cp "$llvm/sysroot/usr/include/jni.h" "$work/"
        jni=(-I"$work")
    fi
    "${CC:-cc}" -O1 "${flags[@]}" "${jni[@]}" "${sources[@]}" -lm -pthread -o "$out/libiskrajs.so"
    exit 0
fi
if [[ ! -x "$llvm/bin/clang" ]]; then
    echo "Set ANDROID_NDK_HOME to an unpacked Android NDK r28c." >&2
    exit 1
fi

compile_target() {
    local abi="$1" triple="$2"
    local out="$work/$abi"
    mkdir -p "$out"
    "$llvm/bin/clang" --target="${triple}26" -Os -fstack-protector-strong -ffunction-sections -fdata-sections \
      -Wl,--gc-sections,-z,max-page-size=16384,--build-id=sha1 -Wl,-s "${flags[@]}" "${sources[@]}" \
      -lm -latomic -o "$out/libiskrajs.so"
    "$llvm/bin/llvm-readelf" -lW "$out/libiskrajs.so" | awk '/ LOAD / { if ($NF != "0x4000") exit 1; count++ } END { if (!count) exit 1 }'
    echo "$abi verified"
}
pids=()
compile_target arm64-v8a aarch64-linux-android & pids+=("$!")
compile_target armeabi-v7a armv7a-linux-androideabi & pids+=("$!")
compile_target x86 i686-linux-android & pids+=("$!")
compile_target x86_64 x86_64-linux-android & pids+=("$!")
rc=0
for pid in "${pids[@]}"; do wait "$pid" || rc=1; done
if [[ "$rc" != "0" ]]; then exit "$rc"; fi
for abi in arm64-v8a armeabi-v7a x86 x86_64; do
    mkdir -p "lib/$abi"
    cp "$work/$abi/libiskrajs.so" "lib/$abi/"
done
sha256sum lib/*/libiskrajs.so > SHA256SUMS
