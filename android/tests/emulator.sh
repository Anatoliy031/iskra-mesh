#!/usr/bin/env bash
# Optional protocol test on a dedicated Android 13 AOSP emulator. No app data,
# UI permissions, radios or other devices are touched. Use an ephemeral image.
set -euo pipefail
cd "$(dirname "$0")/../.."
export ISKRA_TEST_AVD=${1:?"Pass the serial of a disposable Android 13 emulator"}
[[ "$ISKRA_TEST_AVD" =~ ^emulator-[0-9]+$ ]]
test -e dist/Iskra.apk
bt=${BUILD_TOOLS:-"$ANDROID_HOME/build-tools/35.0.0"}
api=${ANDROID_JAR:-"$ANDROID_HOME/platforms/android-35/android.jar"}
function iskra_emulator() { adb -s "$ISKRA_TEST_AVD" "$@"; }
[[ "$(iskra_emulator shell getprop ro.kernel.qemu | tr -d '\r')" = 1 ]]
[[ "$(iskra_emulator shell getprop ro.build.version.sdk | tr -d '\r')" = 33 ]]
abi=$(iskra_emulator shell getprop ro.product.cpu.abi | tr -d '\r')
case "$abi" in x86_64|arm64-v8a) ;; *) echo 'Use a 64-bit AVD' >&2; exit 1 ;; esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/classes" "$work/dex"
# Only package the test harness in the test JAR. The JNI wrapper, native
# library and protocol are loaded directly from the signed app or its contents.
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -Xlint:-options \
  -encoding UTF-8 -d "$work/classes" android/engine/{IskraJs,HostWorker,EngineTest}.java
"$bt/d8" --min-api 33 --lib "$api" --output "$work/dex" \
  "$work/classes/org/iskra/direct/"{HostWorker,EngineTest}.class
(cd "$work/dex"; zip -q "$work/engine.jar" classes.dex)
unzip -p dist/Iskra.apk "lib/$abi/libiskrajs.so" > "$work/libiskrajs.so"
remote=$(iskra_emulator shell mktemp -d /data/local/tmp/iskra-XXXXXXXX | tr -d '\r')
[[ "$remote" =~ ^/data/local/tmp/iskra-[a-zA-Z0-9]+$ ]]
iskra_emulator push "$work/engine.jar" "$work/libiskrajs.so" dist/Iskra.apk "$remote/"
iskra_emulator shell -T "CLASSPATH=$remote/engine.jar:$remote/Iskra.apk app_process -Djava.library.path=$remote /system/bin org.iskra.direct.EngineTest"
ISKRA_REMOTE="$remote" node tests/handoff.cjs
