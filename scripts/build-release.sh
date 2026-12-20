#!/usr/bin/env bash
# Packages one deployable release: release/site.tar.gz (+ .sha256).
#   public/   web root: Astro dist/ + /api/*.php stubs
#   server/   PHP app (api/, lib/, chat/, vendor/, pricing.json) — outside the web root
# No secrets are ever in the bundle: server/config.php lives only on the server.
# Needs: dist/ (npm run build) and server/vendor/ (composer install --no-dev).
set -euo pipefail

test -f dist/index.html || { echo "dist/ missing: run npm run build first" >&2; exit 1; }
test -f server/vendor/autoload.php || { echo "server/vendor missing: composer install --no-dev first" >&2; exit 1; }

OUT="${1:-release}"
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/public/api" "$STAGE/server" "$OUT"

cp -a dist/. "$STAGE/public/"
cp -a server/api server/lib server/chat server/vendor "$STAGE/server/"
cp server/.htaccess "$STAGE/server/.htaccess"
cp src/data/pricing.json "$STAGE/server/pricing.json"
for f in server/api/*.php; do
  printf "<?php\nrequire __DIR__ . '/../../server/api/%s';\n" "$(basename "$f")" > "$STAGE/public/api/$(basename "$f")"
done
cp server/api/.htaccess "$STAGE/public/api/.htaccess"
git rev-parse HEAD > "$STAGE/REVISION"

BAD="$(find "$STAGE" \( -name '.env*' -o -name 'config.php' -o -name '*.pem' -o -name '*.key' \
  -o -name '*.map' -o -name '*.sql' -o -name '*.zip' -o -path '*/tests/*' -o -name '*.md' \) \
  -not -path '*/vendor/*' -print)"
if [ -n "$BAD" ]; then echo "Refusing to package forbidden files:" >&2; echo "$BAD" >&2; exit 1; fi

# The server refuses bundles with links (scripts/server/pull-release.php): fail here first.
LINKS="$(find "$STAGE" ! -type f ! -type d -print)"
if [ -n "$LINKS" ]; then echo "Refusing to package links/special files:" >&2; echo "$LINKS" >&2; exit 1; fi

tar -C "$STAGE" -czf "$OUT/site.tar.gz" .
( cd "$OUT" && sha256sum site.tar.gz > site.tar.gz.sha256 )
echo "Packaged $(find "$STAGE" -type f | wc -l) files → $OUT/site.tar.gz ($(du -h "$OUT/site.tar.gz" | cut -f1))"
