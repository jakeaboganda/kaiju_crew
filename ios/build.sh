#!/bin/zsh
# Builds everything the host app needs, then the Xcode project.
#   ios/build.sh          server library (device + simulator), web client, project
#   ios/build.sh ipa      …and a development-signed IPA in ios/build/ipa
set -euo pipefail
cd "$(dirname "$0")/.."
# Who signs the app is each contributor's own business: ios/local.env, never committed.
[ -f ios/local.env ] && . ios/local.env
export KAIJU_TEAM_ID="${KAIJU_TEAM_ID:-}" KAIJU_BUNDLE_ID="${KAIJU_BUNDLE_ID:-com.example.KaijuHost}"
if [ "${1:-}" = ipa ] && [ -z "$KAIJU_TEAM_ID" ]; then echo "An IPA needs your Apple team: cp ios/local.env.example ios/local.env and fill it in."; exit 1; fi
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH" IPHONEOS_DEPLOYMENT_TARGET=17.0
cargo build --release -p kaiju-ios --target aarch64-apple-ios --target aarch64-apple-ios-sim
(cd web && { [ -d node_modules ] || npm ci --no-audit --no-fund; } && npm run build)
# Only the light models go into the app: the display always asks for `?q=mobile`.
G=ios/build/game; rm -rf $G; mkdir -p $G/web $G/assets
cp -R content $G/content
cp assets/sculta-manifest.json $G/assets/
rsync -a --exclude 'assets/models/' --exclude mocap --exclude 'vision_wasm_internal*' web/dist $G/web/
(cd ios && xcodegen generate --quiet)
du -sh $G
[ "${1:-}" = ipa ] || exit 0
O=ios/build; rm -rf $O/KaijuHost.xcarchive $O/ipa
xcodebuild archive -project ios/KaijuHost.xcodeproj -scheme KaijuHost -configuration Release -destination 'generic/platform=iOS' -archivePath $O/KaijuHost.xcarchive -allowProvisioningUpdates -quiet
cat > $O/ExportOptions.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>method</key><string>debugging</string><key>destination</key><string>export</string><key>signingStyle</key><string>automatic</string><key>teamID</key><string>$KAIJU_TEAM_ID</string></dict></plist>
P
xcodebuild -exportArchive -archivePath $O/KaijuHost.xcarchive -exportPath $O/ipa -exportOptionsPlist $O/ExportOptions.plist -allowProvisioningUpdates | tail -2
ls -la $O/ipa/*.ipa
