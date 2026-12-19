#!/usr/bin/env bash
# Atomic release deploy to Hostinger over SSH (run by CI; by hand only in an emergency).
#
# Server layout under ~/domains/onestepfixit.ae/ (Hostinger puts the subdomain's
# folder inside the main public_html, so both targets live here):
#   _prod/ or _staging/       BASE for that target
#     releases/<id>/public/   web root: Astro dist/ + /api/*.php stubs
#     releases/<id>/server/   PHP app (api/, lib/, chat/, vendor/, pricing.json) — NOT web-reachable
#     releases/<id>/server/config.php -> BASE/shared/config.php
#     shared/config.php       secrets (0600), written by this script from env vars
#     shared/data/            private writable dir (rate limits, webhook ids, chat usage)
#   public_html          -> _prod/releases/<current>/public     (production, from launch day)
#   public_html/staging  -> _staging/releases/<current>/public  (staging subdomain)
#
# Required env: SSH_HOST SSH_PORT SSH_USER SSH_KEY_FILE SSH_KNOWN_HOSTS_FILE DOMAIN
# Optional env: RELEASE_ID, KEEP_RELEASES (5), DRY_RUN=1, HEALTH_PATH (/)
# Config env (missing secrets become "change-me" → endpoints answer 503, the site still works):
#   STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET SMTP_USER SMTP_PASSWORD ANTHROPIC_API_KEY
#   MAIL_TO MAIL_TO_BOOKINGS MAIL_FROM CHAT_ENABLED CHAT_DAILY_LIMIT
set -euo pipefail

: "${SSH_HOST:?}" "${SSH_PORT:?}" "${SSH_USER:?}" "${SSH_KEY_FILE:?}" "${SSH_KNOWN_HOSTS_FILE:?}" "${DOMAIN:?}"
RELEASE_ID="${RELEASE_ID:-$(date -u +%Y%m%d%H%M%S)-$(git rev-parse --short HEAD)}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
HEALTH_PATH="${HEALTH_PATH:-/}"

case "$DOMAIN" in
  onestepfixit.ae|staging.onestepfixit.ae) ;;
  *) echo "Refusing to deploy to unexpected domain: $DOMAIN" >&2; exit 1 ;;
esac
case "$RELEASE_ID" in *[!A-Za-z0-9._-]*) echo "Bad RELEASE_ID" >&2; exit 1 ;; esac

SSH_OPTS=(-i "$SSH_KEY_FILE" -p "$SSH_PORT" -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS_FILE")
remote() { ssh "${SSH_OPTS[@]}" "$SSH_USER@$SSH_HOST" "$@"; }
if [ "$DOMAIN" = "staging.onestepfixit.ae" ]; then
  BASE="domains/onestepfixit.ae/_staging"; LINK="domains/onestepfixit.ae/public_html/staging"
else
  BASE="domains/onestepfixit.ae/_prod";    LINK="domains/onestepfixit.ae/public_html"
fi

# ── 1. Assemble the release locally ────────────────────────────────────────────
test -f dist/index.html || { echo "dist/ missing: run npm run build first" >&2; exit 1; }
test -f server/vendor/autoload.php || { echo "server/vendor missing: composer install --no-dev first" >&2; exit 1; }
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/public/api" "$STAGE/server"
cp -a dist/. "$STAGE/public/"
cp -a server/api server/lib server/chat server/vendor "$STAGE/server/"
cp server/.htaccess "$STAGE/server/.htaccess"
cp src/data/pricing.json "$STAGE/server/pricing.json"
# Web-facing stubs: the real endpoint code stays outside the web root.
for f in server/api/*.php; do
  name="$(basename "$f")"
  printf "<?php\nrequire __DIR__ . '/../../server/api/%s';\n" "$name" > "$STAGE/public/api/$name"
done
cp server/api/.htaccess "$STAGE/public/api/.htaccess"

if [ "$DOMAIN" = "staging.onestepfixit.ae" ]; then
  # Staging: never indexed, and redirects stay on staging.
  sed -i 's#https://onestepfixit\.ae#https://staging.onestepfixit.ae#g' "$STAGE/public/.htaccess"
  printf '\n<IfModule mod_headers.c>\n  Header always set X-Robots-Tag "noindex, nofollow"\n</IfModule>\n' >> "$STAGE/public/.htaccess"
  printf 'User-agent: *\nDisallow: /\n' > "$STAGE/public/robots.txt"
fi

BAD="$(find "$STAGE" \( -name '.env*' -o -name 'config.php' -o -name '*.pem' -o -name '*.key' \
  -o -name '*.map' -o -name '*.sql' -o -name '*.zip' -o -path '*/tests/*' -o -name '*.md' \) \
  -not -path '*/vendor/*' -print)"
if [ -n "$BAD" ]; then echo "Refusing to deploy forbidden files:" >&2; echo "$BAD" >&2; exit 1; fi

echo "Release $RELEASE_ID → $DOMAIN ($(find "$STAGE" -type f | wc -l) files)"
if [ "${DRY_RUN:-}" = "1" ]; then echo "DRY_RUN=1: stopping before upload"; exit 0; fi

# ── 2. Shared config (written every deploy from env; secrets never touch the release dir) ──
REMOTE_HOME="$(remote 'printf %s "$HOME"')"
remote "set -e; mkdir -p $BASE/releases $BASE/shared/data; chmod 700 $BASE/shared $BASE/shared/data"
SITE_URL="https://$DOMAIN" DATA_DIR="$REMOTE_HOME/$BASE/shared/data" node scripts/write-config.mjs \
  | remote "umask 077; cat > $BASE/shared/config.php.new && mv -f $BASE/shared/config.php.new $BASE/shared/config.php && chmod 600 $BASE/shared/config.php"

# ── 3. Upload (hard-link unchanged files from the current release) ─────────────
PREV="$(remote "readlink $LINK 2>/dev/null || true")"
LINK_DEST=()
case "$PREV" in */releases/*/public) LINK_DEST=(--link-dest="${PREV%/public}/") ;; esac
if command -v rsync >/dev/null 2>&1; then
  rsync -az --delete "${LINK_DEST[@]}" -e "ssh ${SSH_OPTS[*]}" \
    "$STAGE/" "$SSH_USER@$SSH_HOST:$BASE/releases/$RELEASE_ID/"
else
  # Fallback (e.g. Git Bash on Windows): stream a tarball over SSH.
  tar -C "$STAGE" -czf - . | remote "set -e; mkdir -p $BASE/releases/$RELEASE_ID && tar -xzf - -C $BASE/releases/$RELEASE_ID"
fi

# ── 4. Link config, switch atomically, prune ───────────────────────────────────
remote bash -s -- "$BASE" "$RELEASE_ID" "$KEEP_RELEASES" "$LINK" <<'REMOTE'
set -euo pipefail
BASE="$1"; ID="$2"; KEEP="$3"; LINK="$HOME/$4"
cd "$HOME/$BASE"
REL="$HOME/$BASE/releases/$ID"
ln -sfn "$HOME/$BASE/shared/config.php" "$REL/server/config.php"
find "$REL" -type d -exec chmod 755 {} +
find "$REL" -type f -exec chmod 644 {} +
if [ -e "$LINK" ] && [ ! -L "$LINK" ]; then
  echo "$LINK is a real directory (old site). Move it aside by hand at launch, then re-run." >&2
  exit 3
fi
PREV="$(readlink "$LINK" 2>/dev/null || true)"
printf '%s\n' "$PREV" > shared/previous-release
ln -sfn "$REL/public" "$LINK.new" && mv -Tf "$LINK.new" "$LINK"
echo "Switched: ${PREV:-none} → $REL/public"
CUR="$(basename "$REL")"
ls -1dt releases/*/ | grep -v "/$CUR/$" | tail -n +"$KEEP" | xargs -r rm -rf
REMOTE

# ── 5. Health check, roll back on failure ──────────────────────────────────────
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://$DOMAIN$HEALTH_PATH" || true)"
if [ "$code" != "200" ]; then
  echo "Health check failed (https://$DOMAIN$HEALTH_PATH → $code). Rolling back." >&2
  remote "cd $BASE && P=\$(cat shared/previous-release) && [ -n \"\$P\" ] && ln -sfn \"\$P\" \$HOME/$LINK.new && mv -Tf \$HOME/$LINK.new \$HOME/$LINK && echo rolled back to \$P"
  exit 1
fi
echo "Deployed $RELEASE_ID to $DOMAIN — health $code"
