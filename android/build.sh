#!/usr/bin/env bash
# Standalone offline Android build. Requires JDK 17+, Android SDK 35, Python 3, zip.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
SDK=${ANDROID_HOME:-"$HOME/Android/Sdk"}
BT=${BUILD_TOOLS:-"$SDK/build-tools/35.0.0"}
API=${ANDROID_JAR:-"$SDK/platforms/android-35/android.jar"}
KEY=${ISKRA_KEY:-"$HOME/.android/iskra-debug.p12"}
export ISKRA_PASS=${ISKRA_PASS:-android}

test -f web/index.html
test -f android/res/drawable-nodpi/icon.png
mkdir -p dist "$(dirname "$KEY")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/classes" "$tmp/dex" "$tmp/assets"
python3 bundle.py
(cd android/engine; sha256sum -c SHA256SUMS)
mkdir -p "$tmp/assets/engine/vendor"
cp web/{runtime,protocol,mesh,worker}.js "$tmp/assets/engine/"
cp web/vendor/nacl.js "$tmp/assets/engine/vendor/"
cp android/engine/QuickJS.LICENSE "$tmp/assets/engine/"
cp dist/Iskra.html "$tmp/assets/index.html"
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -Xlint:-options -encoding UTF-8 \
    -cp "$API" -d "$tmp/classes" android/src/org/iskra/direct/*.java android/engine/IskraJs.java
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -Xlint:-options -encoding UTF-8 \
    -cp "$API:$tmp/classes" -d "$tmp/tests" android/tests/*.java
java -ea -cp "$API:$tmp/classes:$tmp/tests" org.iskra.direct.BleFramesTest
java -ea -cp "$API:$tmp/classes:$tmp/tests" org.iskra.direct.LanFramesTest
java -ea -cp "$API:$tmp/classes:$tmp/tests" org.iskra.direct.NfcTagsTest
"$BT/aapt2" compile --dir android/res -o "$tmp/res.zip"
"$BT/aapt2" link -I "$API" --manifest android/AndroidManifest.xml -A "$tmp/assets" -o "$tmp/app.apk" "$tmp/res.zip"
(cd "$tmp/classes"; zip -qr "$tmp/classes.jar" .)
"$BT/d8" --min-api 26 --lib "$API" --output "$tmp/dex" "$tmp/classes.jar"
(cd "$tmp/dex"; zip -q "$tmp/app.apk" classes*.dex)
(cd android/engine; zip -q -0 "$tmp/app.apk" lib/*/libiskrajs.so)
"$BT/zipalign" -P 16 -f 4 "$tmp/app.apk" "$tmp/aligned.apk"
if [[ ! -f "$KEY" ]]; then
  keytool -genkeypair -keystore "$KEY" -storetype PKCS12 -alias iskra -keyalg RSA -keysize 3072 \
    -validity 3650 -storepass:env ISKRA_PASS -dname "CN=Iskra Prototype"
fi
"$BT/apksigner" sign --ks "$KEY" --ks-pass env:ISKRA_PASS --out "$tmp/Iskra.apk" "$tmp/aligned.apk"
"$BT/apksigner" verify --verbose "$tmp/Iskra.apk"
"$BT/zipalign" -c -P 16 4 "$tmp/Iskra.apk"
"$BT/aapt" dump badging "$tmp/Iskra.apk" | grep -E '^package:|^sdkVersion:|^targetSdkVersion:|^launchable-activity:'
mv "$tmp/Iskra.apk" dist/Iskra.apk
