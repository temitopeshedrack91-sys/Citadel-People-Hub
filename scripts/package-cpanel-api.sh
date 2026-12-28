#!/usr/bin/env bash
# ==============================================================================
# CITADEL PEOPLE HUB — CPANEL SHARED HOSTING PACKAGING SCRIPT (NO SSH REQUIRED)
# ==============================================================================
# Builds a clean, production-only Laravel 12 API release archive at:
#   dist/citadel-api-cpanel-release.zip
#
# Key guarantees:
#  - Never modifies local backend/vendor (builds --no-dev vendor inside staging)
#  - Never bundles .env, local SQLite DBs, logs, caches, tests, or debug scripts
#  - Never overwrites a cPanel root .htaccess (--exclude='/.htaccess')
#  - Pre-builds PHP 8.3 optimized autoloader for shared hosting without Composer
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="${ROOT_DIR}/backend"
STAGE_DIR="${ROOT_DIR}/dist/citadel-api-stage"
ARCHIVE_PATH="${ROOT_DIR}/dist/citadel-api-cpanel-release.zip"

echo "==> Checking PHP & Composer on build machine..."
php -v
composer --version

echo "==> Preparing clean staging directory..."
rm -rf "${STAGE_DIR}" "${ARCHIVE_PATH}"
mkdir -p "${STAGE_DIR}"

rsync -a \
  --exclude='/.htaccess' \
  --exclude='/.env' \
  --exclude='/.env.local' \
  --exclude='/.env.testing' \
  --exclude='/.git' \
  --exclude='/.mcp.json' \
  --exclude='/boost.json' \
  --exclude='/opencode.json' \
  --exclude='/phpunit.xml' \
  --exclude='/.phpunit.result.cache' \
  --exclude='/package.json' \
  --exclude='/package-lock.json' \
  --exclude='/vite.config.js' \
  --exclude='/node_modules' \
  --exclude='/tests' \
  --exclude='/vendor' \
  --exclude='/database/database.sqlite' \
  --exclude='/public/storage' \
  --exclude='/public/test-env.php' \
  --exclude='/bootstrap/cache/*.php' \
  --exclude='/storage/logs/*.log' \
  --exclude='/storage/framework/cache/data/*' \
  --exclude='/storage/framework/sessions/*' \
  --exclude='/storage/framework/views/*.php' \
  --exclude='/storage/app/private/leave-attachments/*' \
  --exclude='*.DS_Store' \
  "${BACKEND_DIR}/" "${STAGE_DIR}/"

# Ensure required writable storage & bootstrap cache directories exist
mkdir -p \
  "${STAGE_DIR}/bootstrap/cache" \
  "${STAGE_DIR}/storage/app/public" \
  "${STAGE_DIR}/storage/app/private/leave-attachments" \
  "${STAGE_DIR}/storage/framework/cache/data" \
  "${STAGE_DIR}/storage/framework/sessions" \
  "${STAGE_DIR}/storage/framework/views" \
  "${STAGE_DIR}/storage/logs"

echo "==> Installing production-only Composer dependencies inside staging (PHP 8.3 platform)..."
cd "${STAGE_DIR}"
composer install \
  --no-dev \
  --prefer-dist \
  --no-interaction \
  --no-progress \
  --optimize-autoloader \
  --classmap-authoritative \
  --no-scripts

echo "==> Clearing any residual bootstrap cache files before packaging..."
rm -f \
  "${STAGE_DIR}/bootstrap/cache/config.php" \
  "${STAGE_DIR}/bootstrap/cache/routes-"*.php \
  "${STAGE_DIR}/bootstrap/cache/events.php" \
  "${STAGE_DIR}/bootstrap/cache/packages.php" \
  "${STAGE_DIR}/bootstrap/cache/services.php"

echo "==> Verifying staged production Laravel bootstrap & payroll routes (no .env created)..."
APP_ENV=production \
APP_KEY="base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" \
DB_CONNECTION=sqlite \
DB_DATABASE=":memory:" \
CACHE_STORE=array \
SESSION_DRIVER=array \
  php "${STAGE_DIR}/artisan" package:discover --ansi

APP_ENV=production \
APP_KEY="base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" \
DB_CONNECTION=sqlite \
DB_DATABASE=":memory:" \
CACHE_STORE=array \
SESSION_DRIVER=array \
  php "${STAGE_DIR}/artisan" route:list --path=api/v1/payroll

# Remove build-machine absolute paths from package discovery cache so cPanel generates clean caches on boot
rm -f "${STAGE_DIR}/bootstrap/cache/packages.php" "${STAGE_DIR}/bootstrap/cache/services.php"

echo "==> Creating ZIP archive: ${ARCHIVE_PATH}"
cd "${STAGE_DIR}"
zip -rq "${ARCHIVE_PATH}" . -x "*.DS_Store"

echo "==> Cleaning temporary staging directory..."
rm -rf "${STAGE_DIR}"

echo "==> Verifying archive integrity & security exclusions..."
unzip -tq "${ARCHIVE_PATH}"
if unzip -Z1 "${ARCHIVE_PATH}" | grep -E '(^\.env$|^public/test-env\.php$|^tests/|^node_modules/|^vendor/phpunit/)'; then
  echo "ERROR: Forbidden development or secret files detected in release archive!" >&2
  exit 1
fi

ARCHIVE_SIZE="$(du -h "${ARCHIVE_PATH}" | awk '{print $1}')"
echo "==> Done! Production cPanel archive ready: ${ARCHIVE_PATH} (${ARCHIVE_SIZE})"
