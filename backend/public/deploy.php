<?php
/**
 * Citadel People Hub — cPanel Browser Deployment Script
 * Upload this to backend/public/deploy.php, then visit:
 * https://api.africabroadcastingacademy.com/deploy.php
 * DELETE this file after successful deployment.
 */

header('Content-Type: text/plain; charset=utf-8');
set_time_limit(600);
ignore_user_abort(true);

$base = __DIR__ . '/..'; // Laravel root (parent of public/)
$phpBinary = null;
$composerBinary = null;

function step($title, $cmd, $php = null) {
    global $base;
    echo "\n=== " . $title . " ===\n";
    if ($php) {
        $full = "cd {$base} && {$php} {$cmd}";
    } else {
        $full = "cd {$base} && {$cmd}";
    }
    echo "CMD: " . $full . "\n";
    $out = shell_exec($full . " 2>&1");
    echo ($out ?: '(no output)') . "\n";
    return $out;
}

echo "Citadel People Hub — cPanel Deployment\n";
echo "=======================================\n";
echo "Base path: {$base}\n";
echo "Base exists: " . (is_dir($base) ? 'yes' : 'NO') . "\n";

// --- Find PHP 8.4 binary ---
$phpCandidates = [
    '/opt/cpanel/ea-php84/root/usr/bin/php',
    '/opt/cpanel/ea-php83/root/usr/bin/php',
    '/usr/local/bin/php',
    '/usr/bin/php',
    'php',
];

foreach ($phpCandidates as $candidate) {
    $test = shell_exec("{$candidate} -v 2>&1");
    if ($test && strpos($test, 'PHP 8.') !== false) {
        $phpBinary = $candidate;
        echo "PHP binary found: {$candidate}\n";
        echo trim(explode("\n", $test)[0]) . "\n";
        break;
    }
}

if (!$phpBinary) {
    echo "ERROR: No PHP 8.x binary found!\n";
    die(1);
}

// --- Find composer ---
$composerCandidates = [
    '/usr/local/bin/composer',
    '/usr/bin/composer',
    'composer',
];

foreach ($composerCandidates as $candidate) {
    $test = shell_exec("{$phpBinary} {$candidate} --version 2>&1");
    if ($test && strpos($test, 'Composer') !== false) {
        $composerBinary = $candidate;
        echo "Composer found: {$candidate}\n";
        echo trim($test) . "\n";
        break;
    }
}

if (!$composerBinary) {
    echo "WARNING: Composer binary not found. Skipping composer install.\n";
    echo "You may need to run 'composer install' via cPanel Software interface.\n";
}

// --- Step 1: Composer Install ---
if ($composerBinary) {
    step('Composer Install', "{$composerBinary} install --no-dev --optimize-autoloader --no-interaction --prefer-dist", $phpBinary);
}

// --- Step 2: Key Generate ---
step('Key Generate', "artisan key:generate --force", $phpBinary);

// --- Step 3: Clear Caches ---
step('Clear Config Cache', "artisan config:clear", $phpBinary);
step('Clear Route Cache', "artisan route:clear", $phpBinary);
step('Clear View Cache', "artisan view:clear", $phpBinary);
step('Clear App Cache', "artisan cache:clear", $phpBinary);

// --- Step 4: Cache Config ---
step('Cache Config', "artisan config:cache", $phpBinary);
step('Cache Routes', "artisan route:cache", $phpBinary);
step('Cache Views', "artisan view:cache", $phpBinary);

// --- Step 5: Migrate ---
step('Migrate Database', "artisan migrate --force", $phpBinary);

// --- Step 6: Storage Link ---
step('Storage Link', "artisan storage:link --force", $phpBinary);

// --- Step 7: Permissions ---
echo "\n=== Fix Permissions ===\n";
$permCmds = [
    "chmod -R 755 {$base}/storage",
    "chmod -R 755 {$base}/bootstrap/cache",
    "chmod -R 777 {$base}/storage/framework/storage 2>/dev/null || true",
    "chmod -R 777 {$base}/storage/logs 2>/dev/null || true",
    "chmod -R 777 {$base}/bootstrap/cache 2>/dev/null || true",
];
foreach ($permCmds as $cmd) {
    $out = shell_exec($cmd . " 2>&1");
    echo "CMD: {$cmd}\n";
    echo ($out ?: '(done)') . "\n";
}

// --- Step 8: Health Check ---
echo "\n=== Health Check ===\n";
$health = shell_exec("{$phpBinary} {$base}/artisan tinker --execute=\"echo 'DB: '.(\\Illuminate\\Support\\Facades\\DB::connection()->getPdo() ? 'ok' : 'fail').PHP_EOL;\" 2>&1");
echo ($health ?: '(tinker unavailable)') . "\n";

echo "\n=== DEPLOYMENT COMPLETE ===\n";
echo "IMPORTANT: Delete this file (deploy.php) immediately for security.\n";
