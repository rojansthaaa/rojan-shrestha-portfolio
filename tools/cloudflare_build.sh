#!/usr/bin/env bash
# Builds the website on Cloudflare Pages (project "rojanshrestha", connected to the
# GitHub repository; it runs after every change to main, on Cloudflare's machines).
#
#   Build command:           bash tools/cloudflare_build.sh
#   Build output directory:  dist
#
# 1. copies the files in git (never anything private) to dist/, leaving out functions/
#    (the sign-in service, which Cloudflare runs from the repository itself);
# 2. rebuilds the pages, content/seo.json and sitemap.xml from the content (build_seo.py),
#    keeping each page's date as published until the page really changes;
# 3. writes the photographer's name, credit and copyright into the photos (photo_rights.py);
# 4. tells Bing and the other IndexNow search engines which pages changed (indexnow.py),
#    once rojanshrestha.com is served from here.
# The repository itself is not changed. Python 3 standard library only.
set -euo pipefail
cd "$(dirname "$0")/.."

LIVE="https://rojanshrestha.com"
PRODUCTION=false
[ "${CF_PAGES_BRANCH:-}" = "main" ] && PRODUCTION=true

rm -rf dist
mkdir dist
git archive HEAD -- . ':(exclude)functions' | tar -x -C dist

before=""
if $PRODUCTION; then
  tmp="$(mktemp -d)"
  # the dates of the pages as they are published now
  if curl -fsS --max-time 20 "$LIVE/content/lastmod.json" -o "$tmp/lastmod.json" \
      && python3 -c 'import json, sys; json.load(open(sys.argv[1]))' "$tmp/lastmod.json"; then
    cp "$tmp/lastmod.json" dist/content/lastmod.json
  fi
  # the published sitemap, to see which pages change (only when the domain is served here)
  if curl -fsS --max-time 20 "$LIVE/signin/" 2>/dev/null | grep -q "Sign-in" \
      && curl -fsS --max-time 20 "$LIVE/sitemap.xml" -o "$tmp/sitemap.xml"; then
    before="$tmp/sitemap.xml"
  fi
fi

python3 dist/tools/build_seo.py
python3 dist/tools/photo_rights.py

if [ -n "$before" ]; then
  python3 dist/tools/indexnow.py --before "$before" || echo "IndexNow: not sent this time"
fi
echo "Built $(find dist -type f | wc -l | tr -d ' ') files into dist/"
