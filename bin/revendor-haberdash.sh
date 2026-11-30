#!/usr/bin/env bash
#
# Re-vendor the Haberdash bundle into Line One.
#
# Line One ships a LOCAL copy of the Haberdash bundle (static/css/haberdash.local.css)
# so the public app has zero CDN dependency and always matches the components it
# was built against. This rebuilds Haberdash from source and copies the fresh
# bundle in. Run it whenever the Haberdash components change.
#
# Dumb by design: rebuild, copy, report. Fails loud if either repo is missing.
#
#   ./bin/revendor-haberdash.sh
#   HABERDASH_REPO=/path/to/haberdash ./bin/revendor-haberdash.sh   # override source
#
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
HBD="${HABERDASH_REPO:-$HERE/../own-opensource-haberdash}"
DEST="$HERE/static/css/haberdash.local.css"

if [ ! -f "$HBD/build.py" ]; then
  echo "error: Haberdash repo not found at $HBD (set HABERDASH_REPO to override)" >&2
  exit 1
fi

echo "building Haberdash  ($HBD)"
python3 "$HBD/build.py" >/dev/null

cp "$HBD/haberdash.css" "$DEST"
echo "re-vendored $(wc -l < "$DEST" | tr -d ' ') lines → static/css/haberdash.local.css"
echo "components: $(grep -c 'COMPONENT:' "$DEST")"
echo "remember to bump the ?v= on the haberdash.local.css <link> in index.html so the public cache refreshes."
