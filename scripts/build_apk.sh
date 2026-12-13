#!/bin/bash
# ===== متروبَس APK build (no gradle: aapt2 + d8 + zipalign + apksigner) =====
set -e
SDK=/home/z/android-sdk
BT=$SDK/build-tools/34.0.0
PLATFORM=$SDK/platforms/android-34/android.jar
SRC=/home/z/my-project/tehran-router-repo/android/app/src/main
WORK=/tmp/apkbuild
OUT=/home/z/my-project/download/MetroBase.apk

rm -rf $WORK && mkdir -p $WORK/gen $WORK/obj $WORK/apk $WORK/dex $WORK/assets
cd $WORK

# 1) icon: از icon.svg اپ، 6 سایز mipmap بساز (python)
python3 - <<'EOF'
import cairosvg, os
sizes = {'mdpi':48,'hdpi':72,'xhdpi':96,'xxhdpi':144,'xxxhdpi':192}
svg = open('/home/z/my-project/audit-src/tehran-router-main/app/icon.svg','rb').read()
for d,s in sizes.items():
    p = f'/tmp/apkbuild/gen/res/mipmap-{d}'
    os.makedirs(p, exist_ok=True)
    cairosvg.svg2png(bytestring=svg, write_to=f'{p}/ic_launcher.png',
                    output_width=s, output_height=s)
    print('icon', d, s)
EOF

# 2) manifest binary + resources (aapt2 link)
$BT/aapt2 compile --dir $SRC/res -o $WORK/gen/res.zip
$BT/aapt2 link -o $WORK/gen/out.apk \
  -I $PLATFORM \
  --manifest $SRC/AndroidManifest.xml \
  --java $WORK/gen/java \
  --auto-add-overlay \
  $WORK/gen/res.zip

# 3) javac — Temurin JDK17 (سیستم JRE-only است، javac ندارد)
/tmp/jdk17/bin/javac --release 17 -nowarn -encoding UTF-8 \
  -classpath $PLATFORM \
  -d $WORK/obj \
  $SRC/java/ir/metrobase/router/MainActivity.java

# 4) dex with d8
$BT/d8 --release --lib $PLATFORM \
  --output $WORK/dex \
  $WORK/obj/ir/metrobase/router/*.class

# 5) assemble APK: unzip linked resources, add dex + assets
cd $WORK/apk
unzip -qo $WORK/gen/out.apk
mkdir -p assets
cp /home/z/my-project/audit-src/tehran-router-main/app/tehran-router.html assets/index.html
cp -f $WORK/dex/classes.dex .
# remove old signature meta-inf
rm -rf META-INF
zip -qr $WORK/unsigned.apk .

# 6) zipalign + sign (debug keystore — new one, self-signed)
$BT/zipalign -f 4 $WORK/unsigned.apk $WORK/aligned.apk
KS=/tmp/apkbuild/debug.keystore
keytool -genkeypair -keystore $KS -storepass android -keypass android \
  -alias metrobase -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=MetroBase,O=Tehran,C=IR" >/dev/null 2>&1
$BT/apksigner sign --ks $KS --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias metrobase --out $OUT $WORK/aligned.apk

# 7) verify
$BT/apksigner verify --print-certs $OUT | head -4
echo "--- built: $OUT ($(stat -c%s $OUT) bytes)"
