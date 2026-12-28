#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT/build}"
APP="$OUT_DIR/TouchPill.app"
BUNDLE_ID="${TOUCHPILL_BUNDLE_ID:-com.local.TouchPill}"
SIGN_ID="${TOUCHPILL_SIGN_ID:--}"
VERSION="1.0.32"
BUILD_NUM="132"

mkdir -p "$OUT_DIR"
rm -rf "$APP"

echo "Compiling JXA application..."
osacompile -l JavaScript -s -o "$APP" "$ROOT/src/main.js"

echo "Updating Info.plist and localizations..."
PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleDisplayName -string "TouchPill" "$PLIST"
plutil -replace CFBundleName -string "TouchPill" "$PLIST"
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$PLIST"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -replace CFBundleVersion -string "$BUILD_NUM" "$PLIST"
plutil -replace LSUIElement -bool true "$PLIST"
plutil -replace OSAAppletShowStartupScreen -bool false "$PLIST"
plutil -replace OSAAppletStayOpen -bool true "$PLIST"

mkdir -p "$APP/Contents/Resources/zh_Hans.lproj"
cat >"$APP/Contents/Resources/zh_Hans.lproj/InfoPlist.strings" <<'STRINGS'
"CFBundleDisplayName" = "触摸胶囊";
"CFBundleName" = "触摸胶囊";
STRINGS

echo "Compiling DBTouchPair.bundle..."
PAIR="$APP/Contents/PlugIns/DBTouchPair.bundle"
mkdir -p "$PAIR/Contents/MacOS"
cat >"$PAIR/Contents/Info.plist" <<'INFO'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.local.TouchPill.TouchPair</string>
<key>CFBundleExecutable</key><string>DBTouchPair</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundlePackageType</key><string>BNDL</string>
</dict></plist>
INFO

clang -fobjc-arc -O2 -framework AppKit -framework IOKit -framework Carbon -bundle \
  "$ROOT/src/DBTouchPair.m" "$ROOT/src/SystemKeyboard.m" -o "$PAIR/Contents/MacOS/DBTouchPair"

echo "Signing bundle (identity: $SIGN_ID)..."
codesign --force --sign "$SIGN_ID" --timestamp=none "$PAIR"
codesign --force --sign "$SIGN_ID" --timestamp=none --identifier "$BUNDLE_ID" "$APP"

echo "Built: $APP"
