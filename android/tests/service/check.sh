#!/usr/bin/env bash
# Installs a test-only package signed with your own local build key on an
# explicitly selected, disposable API 33 emulator. Never use on a personal device.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
base=$PWD
serial=${1:?"Pass emulator-XXXX for a fresh, disposable Android 13 AVD"}
[[ "$serial" =~ ^emulator-[0-9]+$ ]]
function service_test_adb() { adb -s "$serial" "$@"; }
bt=${BUILD_TOOLS:-"$ANDROID_HOME/build-tools/35.0.0"}
api=${ANDROID_JAR:-"$ANDROID_HOME/platforms/android-35/android.jar"}
key=${ISKRA_KEY:-$HOME/.android/iskra-debug.p12}
export ISKRA_PASS=${ISKRA_PASS:-android}
test -f "$key"
test -f dist/Iskra.apk
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
mkdir code dex data
src="$base/android/tests/service"
node "$src/dataGen.cjs"
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -Xlint:-options -encoding UTF-8 \
    -d code -cp "$api" "$base"/android/src/org/iskra/direct/*.java \
    "$base"/android/engine/IskraJs.java "$src/Exercise.java"
"$bt/d8" --min-api 33 --lib "$api" --output dex code/org/iskra/direct/Exercise.class
"$bt/aapt2" link -I "$api" --manifest "$src/AndroidManifest.xml" -A data -o temp.apk
(cd dex && zip -q ../temp.apk classes.dex)
"$bt/zipalign" -f 4 temp.apk unsigned.apk
"$bt/apksigner" sign --ks "$key" --ks-pass env:ISKRA_PASS --out test.apk unsigned.apk
[[ "${2:-}" = --build-only ]] && exit 0
[[ "$(service_test_adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1 ]]
[[ "$(service_test_adb shell getprop ro.build.version.sdk | tr -d '\r')" = 33 ]]
service_test_adb install -r -g --no-streaming "$base/dist/Iskra.apk"
service_test_adb install -r --no-streaming test.apk
service_test_adb shell input keyevent KEYCODE_SLEEP
service_test_adb shell am instrument -w org.iskra.deliverytest/org.iskra.direct.Exercise | tee results
grep -q 'PASS full service integration.*screenOff=true keyguard=true' results
