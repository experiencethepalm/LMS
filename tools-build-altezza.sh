#!/usr/bin/env bash
# Builds the Altezza site: shared page code from site/ + Altezza's own files from site-altezza/.
# Usage: tools-build-altezza.sh <out-dir> [preview]
set -euo pipefail
OUT="$1"; MODE="${2:-live}"
rm -rf "$OUT"; mkdir -p "$OUT/assets"
cp site/app.js site/map.js site/styles.css site/privacy.html "$OUT/"
cp -r site/assets/fonts "$OUT/assets/fonts"
cp -r site-altezza/. "$OUT/"
if [ "$MODE" = "preview" ]; then
  sed -i "s#  PROJECT: 'altezza',#  PROJECT: 'altezza',\n  PREVIEW: true,#" "$OUT/config.js"
  { echo "window.PREVIEW_CONTENT = "; cat worker/content/altezza.json; echo ";"; } > "$OUT/preview-content.js"
  PV=$(md5sum "$OUT/preview-content.js" | cut -c1-8)
  sed -i "s#<script src=\"config.js?v=1\"></script>#<script src=\"config.js?v=1\"></script>\n  <script src=\"preview-content.js?v=$PV\"></script>#" "$OUT/index.html"
  # no analytics from preview visits
  sed -i '/googletagmanager.com\/gtag\/js/d' "$OUT/index.html"
  sed -i 's#<meta name="robots" content="index, follow, max-image-preview:large" />#<meta name="robots" content="noindex" />#' "$OUT/index.html"
  rm -f "$OUT/CNAME"
fi
