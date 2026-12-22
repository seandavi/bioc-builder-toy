#!/usr/bin/env bash
# Download a file of a fixed version and check it. Usage: download.sh URL SHA256 FILE
# Ours, not r-universe's. FILE is left only when it is the right one.
set -euo pipefail
url=$1 sha256=$2 file=$3
curl --retry 3 --max-time 900 -fsSL -o "$file.part" "$url"
if command -v sha256sum > /dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
got=$("${sum[@]}" < "$file.part")
if [ "${got%% *}" != "$sha256" ]; then
  echo "::error::$url has sha256 ${got%% *}, not $sha256"
  rm "$file.part"
  exit 1
fi
mv "$file.part" "$file"
