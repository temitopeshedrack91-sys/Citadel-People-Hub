<?php

/**
 * Citadel People Hub — cPanel Safe Browser Deployment Script (Zero shell_exec)
 * ============================================================================
 * Designed for locked-down shared cPanel hosting where `shell_exec` / `exec`
 * are disabled in php.ini. Bootstraps Laravel in-process via Console\Kernel.
 *
 * Usage (ONLY when cPanel Terminal / SSH is disabled):
 *   1. Prefer authenticated cPanel Terminal (`php artisan migrate --force`) whenever available.
 *   2. If Terminal is disabled, ensure `DEPLOY_SECRET=<24+ char random secret>` is set in backend/.env.
 *   3. Trigger via HTTP POST with secret in the `X-Deploy-Secret` header (NEVER in URL query strings):
 *        curl -X POST "https://api.africabroadcastingacademy.com/deploy.php" \
 *          -H "X-Deploy-Secret: YOUR_SECRET" -d "action=all"
 *   4. DELETE public/deploy.php immediately after seeing DEPLOYMENT COMPLETE.
 */

declare(strict_types=1);

header('Content-Type: text/plain; charset=utf-8');
header('X-Robots-Tag: noindex, nofollow', true);
header('Cache-Control: no-store, no-cache, must-revalidate', true);

// AUD-03: Never accept deployment secrets in URL query strings (leaks into access logs & browser history)
if (isset($_GET['secret'])) {
    http_response_code(400);
    echo "400 Bad Request — Passing DEPLOY_SECRET in URL query parameters is disabled for security.\n";
    echo "Use authenticated cPanel Terminal or send an HTTP POST with header `X-Deploy-Secret`.\n";
    exit(1);
}

if (strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')) !== 'POST') {
    http_response_code(405);
    header('Allow: POST');
    echo "405 Method Not Allowed — Deployment endpoint requires HTTP POST with `X-Deploy-Secret` header.\n";
    exit(1);
}

@set_time_limit(300);
@ignore_user_abort(true);

$base = realpath(__DIR__ . '/..') ?: (__DIR__ . '/..');
$envFile = $base . '/.env';

/**
 * Minimal .env reader (avoids booting Laravel before verifying DEPLOY_SECRET).
 */
function readEnvValue(string $envPath, string $key): ?string
{
    $fromServer = $_ENV[$key] ?? $_SERVER[$key] ?? getenv($key);
    if (is_string($fromServer) && trim($fromServer) !== '') {
        return trim($fromServer);
    }
    if (! is_file($envPath) || ! is_readable($envPath)) {
        return null;
    }
    $lines = @file($envPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if (! is_array($lines)) {
        return null;
    }
    foreach ($lines as $line) {
        $trimmed = trim($line);
        if ($trimmed === '' || str_starts_with($trimmed, '#')) {
            continue;
        }
        if (! str_contains($trimmed, '=')) {
            continue;
        }
        [$k, $v] = explode('=', $trimmed, 2);
        if (trim($k) !== $key) {
            continue;
        }
        $val = trim($v);
        if (
            (str_starts_with($val, '"') && str_ends_with($val, '"')) ||
            (str_starts_with($val, "'") && str_ends_with($val, "'"))
        ) {
            $val = substr($val, 1, -1);
        }
        return $val;
    }

    return null;
}

$configuredSecret = readEnvValue($envFile, 'DEPLOY_SECRET') ?? '';
$providedSecret = (string) ($_SERVER['HTTP_X_DEPLOY_SECRET'] ?? $_POST['secret'] ?? '');

if (strlen($configuredSecret) < 24) {
    http_response_code(503);
    echo "Citadel People Hub — Deployment Guard\n";
    echo "=====================================\n";
    echo "ERROR: DEPLOY_SECRET is missing or shorter than 24 characters in {$envFile}.\n";
    echo "Add a 24+ character DEPLOY_SECRET=... line to .env, then trigger via POST with X-Deploy-Secret header.\n";
    exit(1);
}

if ($providedSecret === '' || ! hash_equals($configuredSecret, $providedSecret)) {
    http_response_code(403);
    echo "403 Forbidden — Invalid or missing X-Deploy-Secret header.\n";
    exit(1);
}

$action = strtolower(trim((string) ($_POST['action'] ?? 'all')));
$allowedActions = ['all', 'clear', 'migrate', 'cache', 'storage', 'health'];
if (! in_array($action, $allowedActions, true)) {
    $action = 'all';
}

echo "Citadel People Hub — cPanel Deployment (Pure PHP / Zero shell_exec)\n";
echo "===================================================================\n";
echo 'PHP version: ' . PHP_VERSION . "\n";
echo "Base path:   {$base}\n";
echo 'Base exists: ' . (is_dir($base) ? 'yes' : 'NO') . "\n";
echo '.env exists: ' . (is_file($envFile) ? 'yes' : 'NO') . "\n";
echo "Action:      {$action}\n";

$autoload = $base . '/vendor/autoload.php';
$bootstrap = $base . '/bootstrap/app.php';
if (! is_file($autoload) || ! is_file($bootstrap)) {
    http_response_code(500);
    echo "\nERROR: vendor/autoload.php or bootstrap/app.php not found.\n";
    echo "Ensure the full citadel-api-cpanel-release.zip was extracted into {$base}.\n";
    exit(1);
}

// --- Step 0: Delete stale route/config/event cache files BEFORE booting Laravel ---
if (in_array($action, ['all', 'clear', 'cache'], true)) {
    echo "\n=== 1. Remove Stale Bootstrap Cache Files ===\n";
    $cacheFiles = array_merge(
        glob($base . '/bootstrap/cache/config.php') ?: [],
        glob($base . '/bootstrap/cache/routes-*.php') ?: [],
        glob($base . '/bootstrap/cache/events.php') ?: []
    );
    if ($cacheFiles === []) {
        echo "(none found)\n";
    } else {
        foreach ($cacheFiles as $file) {
            $ok = @unlink($file);
            echo ($ok ? '[deleted] ' : '[failed]  ') . basename($file) . "\n";
        }
    }
}

// Ensure writable storage & cache directories exist
foreach ([
    $base . '/bootstrap/cache',
    $base . '/storage/app/public',
    $base . '/storage/framework/cache/data',
    $base . '/storage/framework/sessions',
    $base . '/storage/framework/views',
    $base . '/storage/logs',
] as $dir) {
    if (! is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
}

// --- Boot Laravel In-Process (no shell_exec required) ---
require $autoload;
$app = require $bootstrap;
$kernel = $app->make(Illuminate\Contracts\Console\Kernel::class);
$kernel->bootstrap();

function runArtisan(
    Illuminate\Contracts\Console\Kernel $kernel,
    string $title,
    string $command,
    array $params = []
): bool {
    echo "\n=== {$title} (artisan {$command}) ===\n";
    try {
        $exitCode = $kernel->call($command, $params);
        $output = trim($kernel->output());
        echo ($output !== '' ? $output : '(no output)') . "\n";
        echo "Exit code: {$exitCode}\n";
        return $exitCode === 0;
    } catch (\Throwable $e) {
        echo '[WARN/ERROR] ' . get_class($e) . ': ' . $e->getMessage() . "\n";
        return false;
    }
}

// --- Step 2: Clear Runtime Caches ---
if (in_array($action, ['all', 'clear'], true)) {
    runArtisan($kernel, '2a. Clear Config Cache', 'config:clear');
    runArtisan($kernel, '2b. Clear Route Cache', 'route:clear');
    runArtisan($kernel, '2c. Clear View Cache', 'view:clear');
    runArtisan($kernel, '2d. Clear Application Cache', 'cache:clear');
}

// --- Step 3: Run Pending Database Migrations ---
if (in_array($action, ['all', 'migrate'], true)) {
    runArtisan($kernel, '3. Run Database Migrations', 'migrate', ['--force' => true]);
}

// --- Step 4: Rebuild Production Caches ---
if (in_array($action, ['all', 'cache'], true)) {
    runArtisan($kernel, '4a. Cache Configuration', 'config:cache');
    runArtisan($kernel, '4b. Cache Views', 'view:cache');
    // Note: route:cache skips safely if any closure route (e.g. /api/v1/health) exists
    runArtisan($kernel, '4c. Cache Routes (optional)', 'route:cache');
}

// --- Step 5: Link Public Storage ---
if (in_array($action, ['all', 'storage'], true)) {
    echo "\n=== 5. Public Storage Link ===\n";
    $target = $base . '/storage/app/public';
    $link = $base . '/public/storage';
    if (is_link($link) || is_dir($link)) {
        echo "Public storage link already exists: {$link}\n";
    } elseif (function_exists('symlink')) {
        $linked = @symlink($target, $link);
        echo $linked
            ? "Symlink created: {$link} -> {$target}\n"
            : "Symlink failed (cPanel host may restrict symlink(); trying artisan storage:link)...\n";
        if (! $linked) {
            runArtisan($kernel, '5b. Artisan Storage Link', 'storage:link');
        }
    } else {
        echo "PHP symlink() is disabled on this host; skipping storage link.\n";
    }
}

// --- Step 6: In-Process Health & Schema Verification ---
if (in_array($action, ['all', 'health'], true)) {
    echo "\n=== 6. Health & Configuration Check ===\n";
    try {
        $pdo = Illuminate\Support\Facades\DB::connection()->getPdo();
        echo 'DB connection: OK (' . $pdo->getAttribute(PDO::ATTR_DRIVER_NAME) . ")\n";
        foreach (['users', 'password_reset_tokens', 'personal_access_tokens', 'payroll_runs'] as $tbl) {
            $exists = Illuminate\Support\Facades\Schema::hasTable($tbl);
            echo "  table {$tbl}: " . ($exists ? 'OK' : 'MISSING') . "\n";
        }
    } catch (\Throwable $e) {
        echo 'DB connection ERROR: ' . $e->getMessage() . "\n";
    }
    echo 'APP_ENV:            ' . (string) config('app.env') . "\n";
    echo 'APP_URL:            ' . (string) config('app.url') . "\n";
    echo 'APP_FRONTEND_URL:   ' . (string) config('app.frontend_url') . "\n";
    echo 'SANCTUM_EXPIRATION: ' . (config('sanctum.expiration') === null ? 'null (per-token 30d/12h active)' : (string) config('sanctum.expiration') . 'm') . "\n";
    echo 'MAIL_MAILER:        ' . (string) config('mail.default') . "\n";
    echo 'MAIL_HOST:          ' . (string) config('mail.mailers.smtp.host') . ':' . (string) config('mail.mailers.smtp.port') . "\n";
    echo 'MAIL_FROM_ADDRESS:  ' . (string) config('mail.from.address') . "\n";
    echo 'SENDBYTE_KEY_SET:   ' . (! empty(config('mail.mailers.smtp.password')) ? 'yes' : 'no') . "\n";
}

echo "\n=== DEPLOYMENT COMPLETE ===\n";
echo "SECURITY: Delete public/deploy.php immediately after verifying the output above.\n";
