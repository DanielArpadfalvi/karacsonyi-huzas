#!/usr/bin/env bash
# Android app fordítása.
#   ./build.sh          → debug APK (telefonra telepíthető próbaverzió)
#   ./build.sh release  → aláírt AAB a Play Store-ba (kell hozzá a keystore.properties, lásd ANDROID.md)
# A kész APK-t a Google Drive „Mobile games” mappájába is bemásolja (DRIVE_DIR-rel felülírható).
set -euo pipefail
cd "$(dirname "$0")"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/devtools/android-sdk}"
mode="${1:-debug}"

if [ "$mode" = release ]; then
  [ -f keystore.properties ] || { echo "Hiányzik a keystore.properties (lásd ANDROID.md)." >&2; exit 1; }
  ./gradlew --no-daemon bundleRelease assembleRelease
  apk=app/build/outputs/apk/release/app-release.apk
  echo "Play Store-ba: app/build/outputs/bundle/release/app-release.aab"
  name=Ajandekhuzo.apk
else
  ./gradlew --no-daemon assembleDebug
  apk=app/build/outputs/apk/debug/app-debug.apk
  name=Ajandekhuzo-debug.apk
fi
echo "APK: $apk"

# Google Drive (a Drive asztali alkalmazás helyi meghajtója)
drive="${DRIVE_DIR:-}"
if [ -z "$drive" ]; then
  for d in G H I J K L M D E F; do
    for sub in "Saját meghajtó/Mobile games" "My Drive/Mobile games"; do
      if [ -d "/$(echo "$d" | tr 'A-Z' 'a-z')/$sub" ]; then drive="/$(echo "$d" | tr 'A-Z' 'a-z')/$sub"; break 2; fi
      if [ -d "$d:/$sub" ]; then drive="$d:/$sub"; break 2; fi
    done
  done
fi
if [ -n "$drive" ] && [ -d "$drive" ]; then
  cp -f "$apk" "$drive/$name" && echo "Feltöltve a Drive-ra: $drive/$name"
else
  echo "Figyelem: a Google Drive „Mobile games” mappája nem érhető el, az APK nem került fel." >&2
fi
