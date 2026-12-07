#!/usr/bin/env bash
# Builds the Altezza site: shared page code from site/ + Altezza's own files from site-altezza/.
# Usage: tools-build-altezza.sh <out-dir> [preview]
set -euo pipefail
OUT="$1"; MODE="${2:-live}"
rm -rf "$OUT"; mkdir -p "$OUT/assets"
cp site/app.js site/map.js site/styles.css site/privacy.html site/sso.html "$OUT/"
cp -r site/assets/fonts "$OUT/assets/fonts"
cp -r site-altezza/. "$OUT/"
sed -i -e 's/· The Palm Unity/· The Palm ALTEZZA/' -e 's#THE PALM <b>UNITY</b>#THE PALM <b>ALTEZZA</b>#' "$OUT/privacy.html"
rm -f "$OUT/.live"
if [ "$MODE" = "preview" ]; then
  sed -i "s#  PROJECT: 'altezza',#  PROJECT: 'altezza',\n  PREVIEW: true,#" "$OUT/config.js"
  { echo "window.PREVIEW_CONTENT = "; cat worker/content/altezza.json; echo ";"; } > "$OUT/preview-content.js"
  PV=$(md5sum "$OUT/preview-content.js" | cut -c1-8)
  sed -i -E "s#(<script src=\"config.js\?v=[0-9]+\"></script>)#\1\n  <script src=\"preview-content.js?v=$PV\"></script>#" "$OUT/index.html"
  # no analytics from preview visits
  sed -i '/googletagmanager.com\/gtag\/js/d' "$OUT/index.html"
  sed -i 's#<meta name="robots" content="index, follow, max-image-preview:large" />#<meta name="robots" content="noindex" />#' "$OUT/index.html"
  rm -f "$OUT/CNAME"
fi

# Speed: one minified stylesheet and minified scripts (falls back to the plain files if esbuild isn't available)
ESB="npx --yes esbuild@0.24.0"
if $ESB --version >/dev/null 2>&1; then
  cat "$OUT/styles.css" "$OUT/altezza.css" > "$OUT/site.src.css"
  $ESB "$OUT/site.src.css" --minify --log-level=error --outfile="$OUT/site.css" && rm -f "$OUT/site.src.css"
  CV=$(md5sum "$OUT/site.css" | cut -c1-8)
  sed -i -E -e "s#  <link rel=\"stylesheet\" href=\"styles.css\?v=[0-9]+\" />#  <link rel=\"stylesheet\" href=\"site.css?v=$CV\" />#" -e "/<link rel=\"stylesheet\" href=\"altezza.css\?v=[0-9]+\" \/>/d" "$OUT/index.html"
  # Inline the stylesheet: the page can paint without waiting for a separate CSS download
  python3 - "$OUT" <<'PY'
import sys, re
out = sys.argv[1]
html = open(f"{out}/index.html").read(); css = open(f"{out}/site.css").read()
html = re.sub(r'  <link rel="stylesheet" href="site\.css\?v=[0-9a-f]+" />', lambda m: "  <style>" + css + "</style>", html, count=1)
open(f"{out}/index.html", "w").write(html)
PY
  for f in app.js map.js story.js; do $ESB "$OUT/$f" --minify --target=es2020 --log-level=error --allow-overwrite --outfile="$OUT/$f"; done
fi

