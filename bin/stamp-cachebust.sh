#!/usr/bin/env bash
# Stamp every ?v= cache-bust token with one value: the commit SHA.
#
# The browser treats x.js?v=A and x.js?v=B as different URLs, so bumping the
# token forces a fresh fetch. Hand-maintaining per-file tokens is the bug this
# kills — commit anything and EVERY asset (html entry points + js module
# imports) busts to the new commit. No model, no bookkeeping. Dumb on purpose.
#
# Usage:
#   bin/stamp-cachebust.sh            # stamp to the current HEAD short sha
#   bin/stamp-cachebust.sh <rev>      # stamp to an explicit rev (CI passes it)
#
# In CI it runs on the checked-out artifact before upload, so the deployed
# files carry the real sha while the committed tree keeps whatever placeholder.
set -euo pipefail
cd "$(dirname "$0")/.."

REV="${1:-$(git rev-parse --short HEAD)}"

# Only touch a ?v= that has at least one token char after it, so prose or a
# comment that merely mentions "?v=" is left alone. Token charset covers the
# semver-ish values in use (v0.6.72) and plain shas.
files=$(git ls-files '*.html' 'static/js/*.js' 'static/js/**/*.js')
for f in $files; do
  perl -pi -e 's/\?v=[A-Za-z0-9._-]+/?v='"$REV"'/g' "$f"
done

echo "stamped ?v=$REV across $(printf '%s\n' $files | grep -c .) files"
