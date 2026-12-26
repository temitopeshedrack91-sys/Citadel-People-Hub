<?php
/**
 * Citadel People Hub — cPanel Environment Test
 * Visit: https://api.africabroadcastingacademy.com/test-env.php
 * DELETE after debugging.
 */

header('Content-Type: text/plain; charset=utf-8');

echo "Citadel Environment Test\n";
echo "========================\n\n";

echo "PHP Version: " . phpversion() . "\n";
echo "PHP Binary: " . (function_exists('php_binary') ? php_binary() : 'n/a') . "\n";
echo "safe_mode: " . (ini_get('safe_mode') ? 'on' : 'off') . "\n";
echo "disable_functions: " . (ini_get('disable_functions') ?: 'none') . "\n";
echo "shell_exec available: " . (function_exists('shell_exec') ? 'yes' : 'no') . "\n";
echo "exec available: " . (function_exists('exec') ? 'yes' : 'no') . "\n";
echo "passthru available: " . (function_exists('passthru') ? 'yes' : 'no') . "\n";
echo "system available: " . (function_exists('system') ? 'yes' : 'no') . "\n";
echo "proc_open available: " . (function_exists('proc_open') ? 'yes' : 'no') . "\n\n";

// Test common PHP binary paths
$paths = [
    '/opt/cpanel/ea-php84/root/usr/bin/php',
    '/opt/cpanel/ea-php83/root/usr/bin/php',
    '/usr/local/bin/php',
    '/usr/bin/php',
];

echo "PHP Binary Path Tests:\n";
foreach ($paths as $p) {
    $exists = file_exists($p) ? 'YES' : 'NO';
    $out = shell_exec("{$p} -v 2>&1");
    $version = $out ? trim(explode("\n", $out)[0]) : 'FAILED';
    echo "  {$p}: exists={$exists} => {$version}\n";
}

// Test composer
echo "\nComposer Tests:\n";
$composerPaths = ['/usr/local/bin/composer', '/usr/bin/composer', 'composer'];
foreach ($composerPaths as $c) {
    $out = shell_exec("php {$c} --version 2>&1");
    echo "  {$c}: " . ($out ? trim($out) : 'FAILED') . "\n";
}

// Check Laravel files
echo "\nLaravel Files:\n";
$base = dirname(__DIR__);
$files = ['artisan', 'composer.json', '.env', 'config/app.php'];
foreach ($files as $f) {
    $path = $base . '/' . $f;
    echo "  {$f}: " . (file_exists($path) ? 'EXISTS' : 'MISSING') . "\n";
}

// Check writable dirs
echo "\nWritable Directories:\n";
$dirs = ['storage', 'bootstrap/cache', 'storage/framework/storage', 'storage/logs'];
foreach ($dirs as $d) {
    $path = $base . '/' . $d;
    echo "  {$d}: " . (is_dir($path) ? (is_writable($path) ? 'WRITABLE' : 'READ-ONLY') : 'MISSING') . "\n";
}

echo "\nDone.\n";
