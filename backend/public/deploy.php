<?php

declare(strict_types=1);

/**
 * Citadel People Hub — Browser Deployment & Maintenance Console for cPanel (No-SSH)
 *
 * Place at: backend/public/deploy.php  (file permission: 0644)
 * URL:      https://api.africabroadcastingacademy.com/deploy.php
 *
 * Security model:
 * - Requires DEPLOY_SECRET (minimum 24 characters) in backend/.env.
 * - Fails closed (HTTP 503) if DEPLOY_SECRET is unset or too short.
 * - All state-changing actions require HTTP POST + verified secret/HMAC session + CSRF token.
 * - Zero shell/exec calls: runs Laravel Artisan commands in-process via Console Kernel.
 * - Delete this file or clear DEPLOY_SECRET in .env once deployment is verified.
 */

@set_time_limit(120);
@ini_set('display_errors', '0');

// Security headers on every response
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('X-Robots-Tag: noindex, nofollow');
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

$basePath = realpath(dirname(__DIR__));
if ($basePath === false || ! is_dir($basePath)) {
    http_response_code(500);
    echo 'Unable to resolve Laravel application base directory.';
    exit;
}

const CITADEL_DEPLOY_MIN_SECRET_LENGTH = 24;
const CITADEL_DEPLOY_COOKIE_NAME = 'citadel_deploy_auth';
const CITADEL_DEPLOY_SESSION_TTL = 900; // 15 minutes
const CITADEL_DEPLOY_MAX_ATTEMPTS = 5;
const CITADEL_DEPLOY_LOCKOUT_SECONDS = 900; // 15 minutes

/**
 * Escape text safely for HTML output.
 */
function h(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/**
 * Detect whether the current request arrived over HTTPS (including reverse proxies/Cloudflare).
 */
function isHttpsRequest(): bool
{
    if (! empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    if (isset($_SERVER['SERVER_PORT']) && (int) $_SERVER['SERVER_PORT'] === 443) {
        return true;
    }
    if (! empty($_SERVER['HTTP_X_FORWARDED_PROTO']) && strtolower((string) $_SERVER['HTTP_X_FORWARDED_PROTO']) === 'https') {
        return true;
    }

    return false;
}

/**
 * Read a single key from backend/.env without booting Laravel (works even if caches are corrupt).
 */
function readEnvValue(string $envFile, string $key): ?string
{
    if (is_file($envFile) && is_readable($envFile)) {
        $lines = @file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        if (is_array($lines)) {
            foreach ($lines as $rawLine) {
                $line = trim($rawLine);
                if ($line === '' || str_starts_with($line, '#')) {
                    continue;
                }
                if (str_starts_with($line, 'export ')) {
                    $line = trim(substr($line, 7));
                }
                $eqPos = strpos($line, '=');
                if ($eqPos === false) {
                    continue;
                }
                $lineKey = trim(substr($line, 0, $eqPos));
                if ($lineKey !== $key) {
                    continue;
                }
                $val = trim(substr($line, $eqPos + 1));
                if ($val === '') {
                    return '';
                }
                $first = $val[0];
                if (($first === '"' || $first === "'") && str_ends_with($val, $first) && strlen($val) >= 2) {
                    return substr($val, 1, -1);
                }
                $commentPos = strpos($val, ' #');
                if ($commentPos !== false) {
                    $val = trim(substr($val, 0, $commentPos));
                }

                return $val;
            }
        }
    }

    $serverVal = $_SERVER[$key] ?? $_ENV[$key] ?? getenv($key);
    if (is_string($serverVal) && $serverVal !== '') {
        return trim($serverVal);
    }

    return null;
}

/**
 * File-backed IP rate limiter to prevent brute-force attempts on DEPLOY_SECRET.
 */
function rateLimitPath(string $basePath): string
{
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $hash = hash('sha256', $ip);
    $cacheDir = $basePath . '/storage/framework/cache';
    if (! is_dir($cacheDir) || ! is_writable($cacheDir)) {
        $cacheDir = sys_get_temp_dir();
    }

    return rtrim($cacheDir, '/\\') . '/citadel_deploy_rl_' . $hash . '.json';
}

/**
 * @return array{locked: bool, remainingSeconds: int, attempts: int}
 */
function checkRateLimit(string $basePath): array
{
    $file = rateLimitPath($basePath);
    if (! is_file($file)) {
        return ['locked' => false, 'remainingSeconds' => 0, 'attempts' => 0];
    }
    $data = json_decode((string) @file_get_contents($file), true);
    if (! is_array($data)) {
        return ['locked' => false, 'remainingSeconds' => 0, 'attempts' => 0];
    }
    $now = time();
    $windowStart = (int) ($data['windowStart'] ?? 0);
    $attempts = (int) ($data['attempts'] ?? 0);
    if ($now - $windowStart > CITADEL_DEPLOY_LOCKOUT_SECONDS) {
        @unlink($file);

        return ['locked' => false, 'remainingSeconds' => 0, 'attempts' => 0];
    }
    if ($attempts >= CITADEL_DEPLOY_MAX_ATTEMPTS) {
        $remaining = max(1, CITADEL_DEPLOY_LOCKOUT_SECONDS - ($now - $windowStart));

        return ['locked' => true, 'remainingSeconds' => $remaining, 'attempts' => $attempts];
    }

    return ['locked' => false, 'remainingSeconds' => 0, 'attempts' => $attempts];
}

function recordFailedAttempt(string $basePath): void
{
    $file = rateLimitPath($basePath);
    $now = time();
    $data = is_file($file) ? json_decode((string) @file_get_contents($file), true) : null;
    if (! is_array($data) || ($now - (int) ($data['windowStart'] ?? 0)) > CITADEL_DEPLOY_LOCKOUT_SECONDS) {
        $data = ['windowStart' => $now, 'attempts' => 1];
    } else {
        $data['attempts'] = ((int) ($data['attempts'] ?? 0)) + 1;
    }
    @file_put_contents($file, json_encode($data), LOCK_EX);
}

function clearRateLimit(string $basePath): void
{
    $file = rateLimitPath($basePath);
    if (is_file($file)) {
        @unlink($file);
    }
}

/**
 * Stateless HMAC-signed cookie helpers (works even when cPanel PHP session.save_path is misconfigured).
 *
 * @return array{valid: bool, csrf: string, expires: int}
 */
function verifySessionCookie(string $secret): array
{
    $raw = (string) ($_COOKIE[CITADEL_DEPLOY_COOKIE_NAME] ?? '');
    if ($raw === '' || substr_count($raw, '.') !== 2) {
        return ['valid' => false, 'csrf' => '', 'expires' => 0];
    }
    [$expiresStr, $csrf, $sig] = explode('.', $raw, 3);
    if (! ctype_digit($expiresStr) || $csrf === '' || $sig === '') {
        return ['valid' => false, 'csrf' => '', 'expires' => 0];
    }
    $expires = (int) $expiresStr;
    if ($expires < time()) {
        return ['valid' => false, 'csrf' => '', 'expires' => 0];
    }
    $expectedSig = hash_hmac('sha256', $expiresStr . '.' . $csrf, $secret);
    if (! hash_equals($expectedSig, $sig)) {
        return ['valid' => false, 'csrf' => '', 'expires' => 0];
    }

    return ['valid' => true, 'csrf' => $csrf, 'expires' => $expires];
}

function issueSessionCookie(string $secret): string
{
    $expires = time() + CITADEL_DEPLOY_SESSION_TTL;
    $csrf = bin2hex(random_bytes(24));
    $payload = $expires . '.' . $csrf;
    $sig = hash_hmac('sha256', $payload, $secret);
    $cookieValue = $payload . '.' . $sig;

    setcookie(CITADEL_DEPLOY_COOKIE_NAME, $cookieValue, [
        'expires' => $expires,
        'path' => '/deploy.php',
        'secure' => isHttpsRequest(),
        'httponly' => true,
        'samesite' => 'Strict',
    ]);

    return $csrf;
}

function clearSessionCookie(): void
{
    setcookie(CITADEL_DEPLOY_COOKIE_NAME, '', [
        'expires' => time() - 3600,
        'path' => '/deploy.php',
        'secure' => isHttpsRequest(),
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
}

/**
 * Clear stale bootstrap/cache/*.php files BEFORE booting Laravel so corrupted/local caches never block recovery.
 *
 * @return array{ok: bool, output: string}
 */
function clearBootstrapCacheFiles(string $basePath): array
{
    $files = [
        'bootstrap/cache/config.php',
        'bootstrap/cache/routes-v7.php',
        'bootstrap/cache/events.php',
        'bootstrap/cache/services.php',
        'bootstrap/cache/packages.php',
    ];
    $removed = [];
    $errors = [];

    foreach ($files as $rel) {
        $full = $basePath . '/' . $rel;
        if (is_file($full)) {
            if (@unlink($full)) {
                $removed[] = 'Removed ' . $rel;
            } else {
                $errors[] = 'Failed to remove ' . $rel . ' (check file permissions)';
            }
        }
    }

    clearstatcache(true);
    if (function_exists('opcache_reset')) {
        @opcache_reset();
    }

    $lines = $removed !== [] ? $removed : ['No stale bootstrap/cache/*.php files present.'];
    if ($errors !== []) {
        $lines = array_merge($lines, $errors);
    }

    return [
        'ok' => $errors === [],
        'output' => implode("\n", $lines),
    ];
}

/**
 * Ensure required Laravel storage & cache directories exist with safe cPanel permissions (0755).
 *
 * @return array{ok: bool, output: string}
 */
function ensureWritableDirectories(string $basePath): array
{
    $dirs = [
        'storage',
        'storage/app',
        'storage/app/public',
        'storage/framework',
        'storage/framework/cache',
        'storage/framework/cache/data',
        'storage/framework/sessions',
        'storage/framework/testing',
        'storage/framework/views',
        'storage/logs',
        'bootstrap/cache',
    ];

    $lines = [];
    $ok = true;

    foreach ($dirs as $rel) {
        $full = $basePath . '/' . $rel;
        if (! is_dir($full)) {
            if (@mkdir($full, 0755, true)) {
                $lines[] = "Created {$rel} (0755)";
            } else {
                $lines[] = "ERROR: Could not create {$rel}";
                $ok = false;
                continue;
            }
        }
        @chmod($full, 0755);
        if (! is_writable($full)) {
            $lines[] = "WARNING: {$rel} is not writable by PHP (" . substr(sprintf('%o', @fileperms($full) ?: 0), -4) . ')';
            $ok = false;
        } else {
            $lines[] = "OK: {$rel} writable";
        }
    }

    return ['ok' => $ok, 'output' => implode("\n", $lines)];
}

/**
 * Create public/storage symlink in pure PHP (fallback when Artisan storage:link or exec is restricted).
 *
 * @return array{ok: bool, output: string}
 */
function ensureStorageLink(string $basePath): array
{
    $link = $basePath . '/public/storage';
    $target = $basePath . '/storage/app/public';

    if (! is_dir($target)) {
        @mkdir($target, 0755, true);
    }

    if (is_link($link)) {
        $existingTarget = @readlink($link);
        return [
            'ok' => true,
            'output' => 'Storage symlink already exists: public/storage -> ' . ($existingTarget ?: 'storage/app/public'),
        ];
    }

    if (file_exists($link)) {
        return [
            'ok' => false,
            'output' => 'public/storage already exists as a regular file or folder (not a symlink). Remove or rename it in cPanel File Manager first.',
        ];
    }

    if (! function_exists('symlink')) {
        return [
            'ok' => false,
            'output' => 'PHP symlink() is disabled by this hosting server. Create the symlink via cPanel cron job: ln -s ~/citadel-api/storage/app/public ~/citadel-api/public/storage',
        ];
    }

    if (@symlink($target, $link)) {
        return [
            'ok' => true,
            'output' => 'Created symlink: public/storage -> storage/app/public',
        ];
    }

    $err = error_get_last();
    return [
        'ok' => false,
        'output' => 'Failed to create public/storage symlink: ' . ($err['message'] ?? 'unknown error'),
    ];
}

/**
 * Scrub sensitive credential values (such as DB_PASSWORD) from diagnostic output.
 */
function scrubSensitiveOutput(string $basePath, string $output): string
{
    $envFile = $basePath . '/.env';
    $sensitiveKeys = ['DB_PASSWORD', 'APP_KEY', 'DEPLOY_SECRET', 'MAIL_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'REDIS_PASSWORD'];
    foreach ($sensitiveKeys as $key) {
        $val = readEnvValue($envFile, $key);
        if ($val !== null && strlen($val) >= 6) {
            $output = str_replace($val, '[REDACTED]', $output);
        }
    }

    return $output;
}

/**
 * Boot Laravel Console Kernel and run an allowlisted Artisan command in-process.
 *
 * @param  array<string, mixed>  $parameters
 * @return array{ok: bool, exitCode: int, output: string}
 */
function runArtisanCommand(string $basePath, string $command, array $parameters = [], bool $freshKernel = false): array
{
    static $kernel = null;

    if ($freshKernel) {
        $kernel = null;
    }

    $autoload = $basePath . '/vendor/autoload.php';
    if (! is_file($autoload)) {
        return [
            'ok' => false,
            'exitCode' => 1,
            'output' => 'Missing vendor/autoload.php. Upload the production vendor/ folder (built locally with composer install --no-dev --optimize-autoloader) to the backend root first.',
        ];
    }

    try {
        if ($kernel === null) {
            if (! defined('LARAVEL_START')) {
                define('LARAVEL_START', microtime(true));
            }
            require_once $autoload;
            $app = require $basePath . '/bootstrap/app.php';
            $kernel = $app->make(\Illuminate\Contracts\Console\Kernel::class);
        }

        $buffer = new \Symfony\Component\Console\Output\BufferedOutput();
        $exitCode = $kernel->call($command, $parameters, $buffer);
        $text = trim($buffer->fetch());
        $safeText = scrubSensitiveOutput($basePath, $text);

        return [
            'ok' => $exitCode === 0,
            'exitCode' => (int) $exitCode,
            'output' => $safeText !== '' ? $safeText : ($exitCode === 0 ? 'Completed successfully.' : "Exited with code {$exitCode}."),
        ];
    } catch (\Throwable $e) {
        return [
            'ok' => false,
            'exitCode' => 1,
            'output' => scrubSensitiveOutput($basePath, get_class($e) . ': ' . $e->getMessage()),
        ];
    }
}

/**
 * Sync newly generated APP_KEY into current PHP process environment so subsequent config:cache reads it cleanly.
 */
function syncAppKeyIntoProcessEnv(string $envFile): void
{
    $newKey = readEnvValue($envFile, 'APP_KEY');
    if ($newKey !== null && $newKey !== '') {
        $_ENV['APP_KEY'] = $newKey;
        $_SERVER['APP_KEY'] = $newKey;
        @putenv('APP_KEY=' . $newKey);
    }
}

/**
 * Run non-destructive environment, PHP extension, vendor, and PostgreSQL connectivity diagnostics.
 *
 * @return array{ok: bool, output: string}
 */
function runHealthCheck(string $basePath): array
{
    $lines = [];
    $allOk = true;

    $phpOk = version_compare(PHP_VERSION, '8.2.0', '>=');
    $lines[] = ($phpOk ? '[OK] ' : '[FAIL] ') . 'PHP Version: ' . PHP_VERSION . ' (requires >= 8.2, recommended 8.3)';
    $allOk = $allOk && $phpOk;

    $requiredExt = ['pdo', 'pdo_pgsql', 'pgsql', 'mbstring', 'openssl', 'fileinfo', 'xml', 'ctype', 'json', 'tokenizer'];
    $missingExt = array_values(array_filter($requiredExt, static fn (string $ext): bool => ! extension_loaded($ext)));
    if ($missingExt === []) {
        $lines[] = '[OK] Required PHP extensions loaded (' . implode(', ', $requiredExt) . ')';
    } else {
        $lines[] = '[WARN] Missing PHP extensions: ' . implode(', ', $missingExt);
        if (in_array('pdo_pgsql', $missingExt, true)) {
            $allOk = false;
        }
    }

    $vendorExists = is_file($basePath . '/vendor/autoload.php');
    $lines[] = ($vendorExists ? '[OK] ' : '[FAIL] ') . 'vendor/autoload.php ' . ($vendorExists ? 'present' : 'MISSING — upload vendor/ directory');
    $allOk = $allOk && $vendorExists;

    $envFile = $basePath . '/.env';
    $envExists = is_file($envFile);
    $lines[] = ($envExists ? '[OK] ' : '[FAIL] ') . '.env file ' . ($envExists ? 'present' : 'MISSING');
    $allOk = $allOk && $envExists;

    $appKey = readEnvValue($envFile, 'APP_KEY') ?? '';
    $appKeyOk = str_starts_with($appKey, 'base64:') && strlen($appKey) >= 40;
    $lines[] = ($appKeyOk ? '[OK] ' : '[WARN] ') . 'APP_KEY ' . ($appKeyOk ? 'configured' : 'missing or invalid');

    $dbConn = readEnvValue($envFile, 'DB_CONNECTION') ?? '(unset)';
    $lines[] = '[INFO] DB_CONNECTION: ' . $dbConn;

    $storageWritable = is_writable($basePath . '/storage') && is_writable($basePath . '/bootstrap/cache');
    $lines[] = ($storageWritable ? '[OK] ' : '[FAIL] ') . 'storage/ & bootstrap/cache writable';
    $allOk = $allOk && $storageWritable;

    $linkExists = is_link($basePath . '/public/storage');
    $lines[] = ($linkExists ? '[OK] ' : '[WARN] ') . 'public/storage symlink ' . ($linkExists ? 'linked' : 'not linked');

    if ($vendorExists) {
        try {
            $res = runArtisanCommand($basePath, 'migrate:status');
            if ($res['ok']) {
                $lines[] = '[OK] Database connection verified via migrate:status';
            } else {
                $lines[] = '[FAIL] Database connection / migrate:status failed: ' . $res['output'];
                $allOk = false;
            }
        } catch (\Throwable $e) {
            $lines[] = '[FAIL] Database check threw ' . get_class($e);
            $allOk = false;
        }
    }

    return ['ok' => $allOk, 'output' => implode("\n", $lines)];
}

/**
 * Execute an allowlisted deployment action and return structured step results.
 *
 * @return array<int, array{step: string, ok: bool, output: string}>
 */
function executeAction(string $basePath, string $action): array
{
    $steps = [];
    $envFile = $basePath . '/.env';

    $add = static function (string $step, array $res) use (&$steps): bool {
        $steps[] = [
            'step' => $step,
            'ok' => (bool) ($res['ok'] ?? false),
            'output' => (string) ($res['output'] ?? ''),
        ];

        return (bool) ($res['ok'] ?? false);
    };

    switch ($action) {
        case 'full_deploy':
            $add('1. Ensure writable storage & cache directories (0755)', ensureWritableDirectories($basePath));
            $add('2. Remove stale bootstrap/cache/*.php files', clearBootstrapCacheFiles($basePath));

            $appKey = readEnvValue($envFile, 'APP_KEY') ?? '';
            $regeneratedKey = false;
            if (! str_starts_with($appKey, 'base64:') || strlen($appKey) < 40) {
                $regeneratedKey = $add('3. Generate missing APP_KEY (key:generate --force)', runArtisanCommand($basePath, 'key:generate', ['--force' => true]));
                if ($regeneratedKey) {
                    syncAppKeyIntoProcessEnv($envFile);
                }
            } else {
                $add('3. Verify APP_KEY', ['ok' => true, 'output' => 'APP_KEY is already configured (preserved).']);
            }

            $add('4. Clear Laravel caches (optimize:clear)', runArtisanCommand($basePath, 'optimize:clear', [], $regeneratedKey));
            $add('5. Discover packages (package:discover)', runArtisanCommand($basePath, 'package:discover'));
            $add('6. Cache configuration (config:cache)', runArtisanCommand($basePath, 'config:cache'));
            $add('7. Cache routes (route:cache)', runArtisanCommand($basePath, 'route:cache'));
            $add('8. Cache views (view:cache)', runArtisanCommand($basePath, 'view:cache'));
            $add('9. Run database migrations (migrate --force)', runArtisanCommand($basePath, 'migrate', ['--force' => true]));
            $add('10. Link public storage (public/storage)', ensureStorageLink($basePath));
            if (function_exists('opcache_reset')) {
                $resetOk = @opcache_reset();
                $add('11. Reset PHP OPcache', ['ok' => $resetOk, 'output' => $resetOk ? 'OPcache cleared.' : 'OPcache reset returned false (may be disabled).']);
            }
            break;

        case 'clear_cache':
            $add('1. Remove stale bootstrap/cache/*.php files', clearBootstrapCacheFiles($basePath));
            $add('2. Clear Laravel caches (optimize:clear)', runArtisanCommand($basePath, 'optimize:clear'));
            if (function_exists('opcache_reset')) {
                $resetOk = @opcache_reset();
                $add('3. Reset PHP OPcache', ['ok' => $resetOk, 'output' => $resetOk ? 'OPcache cleared.' : 'OPcache reset returned false (may be disabled).']);
            }
            break;

        case 'rebuild_cache':
            $add('1. Remove stale bootstrap/cache/*.php files', clearBootstrapCacheFiles($basePath));
            $add('2. Discover packages (package:discover)', runArtisanCommand($basePath, 'package:discover'));
            $add('3. Cache configuration (config:cache)', runArtisanCommand($basePath, 'config:cache'));
            $add('4. Cache routes (route:cache)', runArtisanCommand($basePath, 'route:cache'));
            $add('5. Cache views (view:cache)', runArtisanCommand($basePath, 'view:cache'));
            if (function_exists('opcache_reset')) {
                @opcache_reset();
            }
            break;

        case 'migrate':
            $add('Run database migrations (migrate --force)', runArtisanCommand($basePath, 'migrate', ['--force' => true]));
            break;

        case 'migrate_status':
            $add('Migration status (migrate:status)', runArtisanCommand($basePath, 'migrate:status'));
            break;

        case 'storage_link':
            $add('Link public storage', ensureStorageLink($basePath));
            break;

        case 'fix_permissions':
            $add('Ensure writable storage & cache directories (0755)', ensureWritableDirectories($basePath));
            break;

        case 'ensure_key':
            $appKey = readEnvValue($envFile, 'APP_KEY') ?? '';
            if (str_starts_with($appKey, 'base64:') && strlen($appKey) >= 40) {
                $add('Verify APP_KEY', ['ok' => true, 'output' => 'APP_KEY is already set. Refusing to overwrite an existing production key.']);
            } else {
                $ok = $add('Generate APP_KEY (key:generate --force)', runArtisanCommand($basePath, 'key:generate', ['--force' => true]));
                if ($ok) {
                    syncAppKeyIntoProcessEnv($envFile);
                }
            }
            break;

        case 'health_check':
            $add('Environment & PostgreSQL health check', runHealthCheck($basePath));
            break;

        default:
            $add('Invalid action', ['ok' => false, 'output' => 'Unsupported action requested.']);
            break;
    }

    return $steps;
}

// -----------------------------------------------------------------------------
// Request handling
// -----------------------------------------------------------------------------

$envFile = $basePath . '/.env';
$deploySecret = readEnvValue($envFile, 'DEPLOY_SECRET') ?? '';
$wantsJson = isset($_SERVER['HTTP_ACCEPT']) && str_contains(strtolower((string) $_SERVER['HTTP_ACCEPT']), 'application/json');

if (strlen($deploySecret) < CITADEL_DEPLOY_MIN_SECRET_LENGTH) {
    http_response_code(503);
    $message = 'Deployment console is disabled. Set DEPLOY_SECRET (at least 24 random characters) in backend/.env via cPanel File Manager, then reload this page.';
    if ($wantsJson) {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => false, 'error' => $message], JSON_PRETTY_PRINT);
        exit;
    }
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Citadel Deployment Console — Disabled</title>'
        . '<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:40px 16px}.card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:28px}h1{margin:0 0 12px;font-size:18px}p{margin:0 0 12px;line-height:1.55;color:#334155;font-size:14px}code{background:#f1f5f9;padding:2px 6px;border-radius:4px;font-size:13px}</style>'
        . '</head><body><div class="card"><h1>Deployment Console Disabled</h1><p>' . h($message) . '</p>'
        . '<p>Example line in <code>.env</code>:<br><code>DEPLOY_SECRET=replace-with-32-character-random-secret-value</code></p></div></body></html>';
    exit;
}

$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$session = verifySessionCookie($deploySecret);
$isAuthenticated = $session['valid'];
$csrfToken = $session['csrf'];
$authError = null;
$actionResults = null;
$lastAction = null;

// Support non-browser automation via X-Deploy-Secret header on POST
$headerSecret = (string) ($_SERVER['HTTP_X_DEPLOY_SECRET'] ?? '');
$authenticatedViaHeader = false;
if ($method === 'POST' && $headerSecret !== '') {
    $rl = checkRateLimit($basePath);
    if ($rl['locked']) {
        http_response_code(429);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => false, 'error' => "Too many failed attempts. Retry in {$rl['remainingSeconds']} seconds."]);
        exit;
    }
    if (hash_equals($deploySecret, $headerSecret)) {
        clearRateLimit($basePath);
        $isAuthenticated = true;
        $authenticatedViaHeader = true;
    } else {
        recordFailedAttempt($basePath);
        http_response_code(403);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => false, 'error' => 'Invalid deployment secret.']);
        exit;
    }
}

if ($method === 'POST') {
    $postAction = (string) ($_POST['action'] ?? '');

    if ($postAction === 'login' && ! $authenticatedViaHeader) {
        $rl = checkRateLimit($basePath);
        if ($rl['locked']) {
            $authError = "Too many failed attempts. Locked for {$rl['remainingSeconds']} seconds.";
            http_response_code(429);
        } else {
            $submittedSecret = (string) ($_POST['secret'] ?? '');
            if ($submittedSecret !== '' && hash_equals($deploySecret, $submittedSecret)) {
                clearRateLimit($basePath);
                $csrfToken = issueSessionCookie($deploySecret);
                $isAuthenticated = true;
            } else {
                recordFailedAttempt($basePath);
                $authError = 'Invalid deployment secret.';
                http_response_code(403);
            }
        }
    } elseif ($postAction === 'logout') {
        $postedCsrf = (string) ($_POST['_csrf'] ?? '');
        if ($authenticatedViaHeader || ($isAuthenticated && $postedCsrf !== '' && hash_equals($csrfToken, $postedCsrf))) {
            clearSessionCookie();
            $isAuthenticated = false;
            $csrfToken = '';
        } else {
            http_response_code(403);
            $authError = 'Invalid session security token.';
        }
    } elseif ($isAuthenticated && $postAction !== '') {
        if (! $authenticatedViaHeader) {
            $postedCsrf = (string) ($_POST['_csrf'] ?? '');
            if ($postedCsrf === '' || ! hash_equals($csrfToken, $postedCsrf)) {
                http_response_code(403);
                $authError = 'Session security token expired. Please refresh and try again.';
                $isAuthenticated = false;
                clearSessionCookie();
            }
        }

        if ($isAuthenticated) {
            $lastAction = $postAction;
            $actionResults = executeAction($basePath, $postAction);
            if ($wantsJson || $authenticatedViaHeader) {
                $allPassed = ! in_array(false, array_column($actionResults, 'ok'), true);
                http_response_code($allPassed ? 200 : 500);
                header('Content-Type: application/json; charset=utf-8');
                echo json_encode([
                    'ok' => $allPassed,
                    'action' => $postAction,
                    'timestamp' => gmdate('c'),
                    'steps' => $actionResults,
                ], JSON_PRETTY_PRINT);
                exit;
            }
        }
    }
}

// Render clean, restrained HTML UI
?><!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Citadel People Hub — cPanel Deployment Console</title>
    <style>
        * { box-sizing: border-box; }
        body {
            margin: 0;
            padding: 32px 16px;
            background: #f8fafc;
            color: #0f172a;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            font-size: 14px;
            line-height: 1.5;
        }
        .container { max-width: 820px; margin: 0 auto; }
        .card {
            background: #ffffff;
            border: 1px solid #e2e8f0;
            border-radius: 8px;
            padding: 24px;
            margin-bottom: 16px;
        }
        .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
            border-bottom: 1px solid #e2e8f0;
            padding-bottom: 16px;
            margin-bottom: 20px;
        }
        h1 { margin: 0; font-size: 18px; font-weight: 600; color: #0f172a; }
        .subtitle { margin: 4px 0 0; font-size: 13px; color: #64748b; }
        label { display: block; font-weight: 600; margin-bottom: 6px; color: #1e293b; }
        input[type="password"] {
            width: 100%;
            padding: 10px 12px;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            font-size: 14px;
            margin-bottom: 12px;
        }
        input[type="password"]:focus { outline: 2px solid #1e3a8a; outline-offset: 1px; border-color: #1e3a8a; }
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 9px 14px;
            border-radius: 6px;
            border: 1px solid #cbd5e1;
            background: #ffffff;
            color: #0f172a;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
        }
        .btn:hover { background: #f1f5f9; }
        .btn-primary {
            background: #1e3a8a;
            border-color: #1e3a8a;
            color: #ffffff;
        }
        .btn-primary:hover { background: #172554; }
        .btn-danger {
            border-color: #fecaca;
            color: #991b1b;
            background: #fef2f2;
        }
        .btn-danger:hover { background: #fee2e2; }
        .grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
            gap: 10px;
        }
        .action-form { margin: 0; }
        .action-form .btn { width: 100%; justify-content: flex-start; text-align: left; padding: 11px 14px; }
        .alert {
            padding: 12px 14px;
            border-radius: 6px;
            margin-bottom: 16px;
            font-size: 13px;
        }
        .alert-error { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
        .alert-warn { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; }
        .step {
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            margin-bottom: 10px;
            overflow: hidden;
        }
        .step-head {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 10px 14px;
            background: #f8fafc;
            border-bottom: 1px solid #e2e8f0;
            font-weight: 600;
            font-size: 13px;
        }
        .badge-ok { color: #166534; background: #dcfce7; padding: 2px 8px; border-radius: 4px; font-size: 12px; }
        .badge-fail { color: #991b1b; background: #fee2e2; padding: 2px 8px; border-radius: 4px; font-size: 12px; }
        pre {
            margin: 0;
            padding: 12px 14px;
            background: #0f172a;
            color: #e2e8f0;
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 12px;
            white-space: pre-wrap;
            word-break: break-word;
            overflow-x: auto;
        }
        .note { font-size: 12px; color: #64748b; margin-top: 12px; }
    </style>
</head>
<body>
<div class="container">
    <div class="card">
        <div class="header">
            <div>
                <h1>Citadel People Hub — Deployment Console</h1>
                <p class="subtitle">cPanel browser maintenance utility (in-process Laravel Artisan, no SSH required)</p>
            </div>
            <?php if ($isAuthenticated): ?>
                <form method="post" action="/deploy.php" style="margin:0;">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="logout">
                    <button type="submit" class="btn btn-danger">Lock Session</button>
                </form>
            <?php endif; ?>
        </div>

        <?php if ($authError !== null): ?>
            <div class="alert alert-error" role="alert"><?= h($authError) ?></div>
        <?php endif; ?>

        <?php if (! $isAuthenticated): ?>
            <form method="post" action="/deploy.php" autocomplete="off">
                <input type="hidden" name="action" value="login">
                <label for="secret">Deployment Secret (from backend/.env <code>DEPLOY_SECRET</code>)</label>
                <input id="secret" name="secret" type="password" required minlength="24" placeholder="Enter your DEPLOY_SECRET">
                <button type="submit" class="btn btn-primary">Unlock Deployment Console</button>
            </form>
            <p class="note">Sessions expire automatically after 15 minutes. After deployment, clear <code>DEPLOY_SECRET</code> in <code>.env</code> or remove <code>public/deploy.php</code>.</p>
        <?php else: ?>
            <div class="alert alert-warn">
                <strong>Composer note:</strong> Shared cPanel without SSH cannot run <code>composer install</code> in a browser request. Ensure the production <code>vendor/</code> directory (built locally with <code>composer install --no-dev --optimize-autoloader</code>) is uploaded before running deployment steps.
            </div>

            <form method="post" action="/deploy.php" style="margin-bottom: 14px;">
                <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                <input type="hidden" name="action" value="full_deploy">
                <button type="submit" class="btn btn-primary" style="width:100%; padding:12px 16px;">
                    Run Full Deployment (Permissions + Clear Caches + Key Check + Rebuild Caches + Migrate + Storage Link)
                </button>
            </form>

            <div class="grid">
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="clear_cache">
                    <button type="submit" class="btn">Clear All Caches + OPcache</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="rebuild_cache">
                    <button type="submit" class="btn">Rebuild Config / Route / View Cache</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="migrate">
                    <button type="submit" class="btn">Run Migrations (--force)</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="migrate_status">
                    <button type="submit" class="btn">Check Migration Status</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="storage_link">
                    <button type="submit" class="btn">Link Public Storage</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="fix_permissions">
                    <button type="submit" class="btn">Verify / Fix Storage Permissions</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="ensure_key">
                    <button type="submit" class="btn">Generate APP_KEY (if missing)</button>
                </form>
                <form class="action-form" method="post" action="/deploy.php">
                    <input type="hidden" name="_csrf" value="<?= h($csrfToken) ?>">
                    <input type="hidden" name="action" value="health_check">
                    <button type="submit" class="btn">Run Environment &amp; DB Health Check</button>
                </form>
            </div>
        <?php endif; ?>
    </div>

    <?php if (is_array($actionResults)): ?>
        <div class="card">
            <h1 style="margin-bottom: 14px;">Execution Output — <?= h((string) $lastAction) ?></h1>
            <?php foreach ($actionResults as $step): ?>
                <div class="step">
                    <div class="step-head">
                        <span><?= h($step['step']) ?></span>
                        <span class="<?= $step['ok'] ? 'badge-ok' : 'badge-fail' ?>">
                            <?= $step['ok'] ? 'OK' : 'FAILED' ?>
                        </span>
                    </div>
                    <pre><?= h($step['output']) ?></pre>
                </div>
            <?php endforeach; ?>
        </div>
    <?php endif; ?>
</div>
</body>
</html>
