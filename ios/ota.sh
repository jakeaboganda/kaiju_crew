#!/bin/zsh
# Offer ios/build/ipa on the tailnet (HTTPS, never public). Needs a device registered for development.
#   ios/ota.sh serve | stop
set -euo pipefail
cd "$(dirname "$0")/build"
[ -f ../local.env ] && . ../local.env
PORT=8782 HTTPS=443 BUNDLE="${KAIJU_BUNDLE_ID:-com.example.KaijuHost}"
case "${1:-}" in
serve)
  host=$(tailscale status --self --json | python3 -c "import sys,json;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
  info=KaijuHost.xcarchive/Info.plist
  ver=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' $info)
  bld=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' $info)
  rm -rf site; mkdir site; cp ipa/*.ipa site/KaijuCrew.ipa
  cat > site/manifest.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
<key>assets</key><array><dict><key>kind</key><string>software-package</string><key>url</key><string>https://$host/KaijuCrew.ipa</string></dict></array>
<key>metadata</key><dict><key>bundle-identifier</key><string>$BUNDLE</string><key>bundle-version</key><string>$ver</string><key>kind</key><string>software</string><key>title</key><string>Kaiju Crew</string></dict>
</dict></array></dict></plist>
P
  cat > site/index.html <<P
<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Kaiju Crew</title>
<body style="font:20px -apple-system;background:#090e16;color:#fff;text-align:center;padding:12vh 24px">
<h1>KAIJU CREW</h1><p>Host app $ver ($bld)</p>
<p><a href="itms-services://?action=download-manifest&url=https://$host/manifest.plist" style="display:inline-block;background:#ff9b42;color:#000;font-weight:700;padding:16px 28px;border-radius:14px;text-decoration:none">Install</a></p>
<p style="opacity:.6;font-size:15px">Open this page in Safari on a registered device with Tailscale on.</p></body>
P
  [ -f ota.pid ] && kill "$(cat ota.pid)" 2>/dev/null && sleep 1 || true # an earlier copy of this server
  nohup python3 -m http.server $PORT --bind 127.0.0.1 --directory site >/dev/null 2>&1 &
  echo $! > ota.pid
  tailscale serve --bg --https=$HTTPS "http://127.0.0.1:$PORT" >/dev/null
  echo "https://$host/" ;;
stop) tailscale serve --https=$HTTPS off; kill "$(cat ota.pid)" 2>/dev/null || true; rm -f ota.pid ;; # other routes stay up
*) echo "usage: $0 serve|stop"; exit 1 ;;
esac
