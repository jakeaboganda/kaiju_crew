#!/usr/bin/env bash
# Download finished Meshy models. stdin lines: <model-id> <signed-url> [subdir]
# Saves to web/public/assets/models/<subdir|meshy>/<model-id>.glb and records the path in the manifest.
set -u
root="$(cd "$(dirname "$0")/../.." && pwd)"
while read -r id url sub; do
  [ -z "${id:-}" ] && continue
  dir="$root/web/public/assets/models/${sub:-meshy}"
  mkdir -p "$dir"
  if curl -fsSL -o "$dir/$id.glb.part" "$url" && [ "$(head -c4 "$dir/$id.glb.part")" = "glTF" ]; then
    mv "$dir/$id.glb.part" "$dir/$id.glb"
    echo "ok   $id $(du -h "$dir/$id.glb" | cut -f1)"
    echo "$id @local=${sub:-meshy}/$id.glb @source_url=${url%%\?*}" | python3 "$root/web/scripts/meshy-log.py" >/dev/null
  else
    echo "FAIL $id"; rm -f "$dir/$id.glb.part"
  fi
done
