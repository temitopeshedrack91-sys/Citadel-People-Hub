#!/usr/bin/env bash
#
# Citadel People Hub — cPanel Deployment Script
# Run this on the cPanel server (Terminal or via cron/jobs) after uploading
# the backend/ directory to the cPanel account.
#
# Assumptions:
#   - Laravel app lives at $APP_DIR (default: ~/citadel-api or ~/public_html/backend)
#   - Web document root points to $APP_DIR/public  (via cPanel Domains or .htaccess)
#   - MySQL database + user already created in cPanel
#   - .env already edited with production DB credentials (see .env.example)
#
set -euo pipefail

APP_DIR="${CITADEL_APP_DIR:-$HOME/citadel-api}"
PHP="${PHP:-/usr/local/bin/php}"
COMPOSER="${COMPOSER:-$(command -v composer || true)}"

echo "============================================================"
echo " Citadel People Hub — cPanel deployment"
echo " App dir: $APP_DIR"
echo "============================================================"

cd "$APP_DIR" || { echo "ERROR: cannot cd to $APP_DIR"; exit 1; }

# 1. Install production dependencies (no dev, optimized autoloader)
if [ -n "$COMPOSER" ] && [ -f composer.json ]; then
  echo "[1/8] composer install (production, optimized)…"
  "$COMPOSER" install --no-dev --optimize-autoloader --no-interaction --prefer-dist
else
  echo "SKIP: composer not found; ensure vendor/ is already present."
fi

# 2. Generate application key if missing
echo "[2/8] ensure APP_KEY…"
if ! grep -q '^APP_KEY=base64:' .env 2>/dev/null; then
  "$PHP" artisan key:generate --force
else
  echo "  APP_KEY already set."
fi

# 3. Cache configuration for production performance
echo "[3/8] cache config, routes, views…"
"$PHP" artisan config:cache
"$PHP" artisan route:cache
"$PHP" artisan view:cache

# 4. Run database migrations
echo "[4/8] migrate (production, force)…"
"$PHP" artisan migrate --force

# 5. Seed (optional — uncomment if you need the seeded accounts on cPanel)
# echo "[5/8] seed database…"
# "$PHP" artisan db:seed --force

# 6. Link public storage
echo "[6/8] storage:link…"
"$PHP" artisan storage:link --force 2>/dev/null || echo "  storage:link already exists or could not run."

# 7. Set writable directories (cPanel suPHP/Fcgid runs as your user)
echo "[7/8] fix permissions…"
chmod -R 755 storage bootstrap/cache
chmod -R 777 storage/framework/storage 2>/dev/null || true
chmod -R 777 storage/logs 2>/dev/null || true
chmod -R 777 bootstrap/cache 2>/dev/null || true

# 8. Final sanity check
echo "[8/8] health check…"
"$PHP" artisan tinker --execute="echo 'DB: '.(\Illuminate\Support\Facades\DB::connection()->getPdo() ? 'ok' : 'fail').PHP_EOL;" 2>/dev/null || echo "  (tinker check skipped)"

echo ""
echo "============================================================"
echo " Deployment complete."
echo " Next steps in cPanel:"
echo "  1. Domains -> set document root to: $APP_DIR/public"
echo "  2. Edit .env with your cPanel DB credentials & FRONTEND_URL"
echo "  3. Ensure PHP version >= 8.2 (Laravel 12 requirement)"
echo "  4. Set CRON for schedule:run if using scheduler"
echo "============================================================"
