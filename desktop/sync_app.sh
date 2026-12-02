#!/bin/sh
# Copy the Aura web files into ./app. Usage: sh sync_app.sh /path/to/unzipped/aura-pc-zip   (default: ../split)
SRC="${1:-$(dirname "$0")/../split}"
[ -f "$SRC/index.html" ] || { echo "index.html not found in $SRC"; exit 1; }
cd "$(dirname "$0")" && rm -rf app && mkdir app
cp "$SRC"/*.js "$SRC"/*.css "$SRC"/index.html "$SRC"/manifest.json "$SRC"/icon.svg app/
cp -r "$SRC/packs" app/packs
cp "$SRC"/README.md "$SRC"/GUIDE-ar.md "$SRC"/SKILLPACK-FORMAT.md app/ 2>/dev/null
echo "app/ ready: $(ls app | wc -l) entries"
