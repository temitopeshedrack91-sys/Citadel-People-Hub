<?php
/**
 * Citadel People Hub — cPanel Clear Cache & Deploy
 * Visit: https://api.africabroadcastingacademy.com/deploy.php
 * Delete this file after running.
 */

define('LARAVEL_START', microtime(true));

$root = __DIR__.'/..';
$vendor = $root.'/vendor/autoload.php';
$appFile = $root.'/bootstrap/app.php';

echo '<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Citadel People Hub — Cache Cleared</title>
    <style>
        * { box-sizing: border-box; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            background: #0B1F3A;
            color: #E2E8F0;
            line-height: 1.6;
            padding: 2rem;
        }
        .container {
            max-width: 700px;
            margin: 0 auto;
            background: #102744;
            border: 1px solid #1E3A5F;
            border-radius: 12px;
            padding: 2.5rem;
            box-shadow: 0 20px 40px rgba(0,0,0,0.4);
        }
        h1 {
            color: #FFF;
            font-size: 1.5rem;
            margin: 0 0 1rem;
            display: flex;
            align-items: center;
            gap: 0.5rem;
        }
        h1 .emoji { font-size: 1.75rem; }
        .subtitle {
            color: #94A3B8;
            font-size: 0.875rem;
            margin-bottom: 2rem;
        }
        ul { list-style: none; padding: 0; margin: 0 0 1.5rem; }
        li {
            display: flex;
            align-items: center;
            gap: 0.75rem;
            padding: 0.75rem 0;
            border-bottom: 1px solid #1E3A5F;
            font-size: 0.95rem;
        }
        li:last-child { border-bottom: none; }
        .check { color: #10B981; font-weight: bold; font-size: 1.25rem; }
        .fail { color: #F87171; font-weight: bold; font-size: 1.25rem; }
        .warn { color: #FBBF24; font-weight: bold; font-size: 1.25rem; }
        .label { font-weight: 500; color: #F1F5F9; }
        .msg { color: #CBD5E1; font-size: 0.875rem; margin-left: 0.25rem; }
        .footer {
            margin-top: 2rem;
            padding-top: 1.5rem;
            border-top: 1px solid #1E3A5F;
            color: #64748B;
            font-size: 0.8rem;
        }
        .footer code {
            background: #0F1D33;
            padding: 0.15rem 0.4rem;
            border-radius: 4px;
            color: #38BDF8;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .box {
            background: #0F1D33;
            border: 1px solid #1E3A5F;
            border-radius: 8px;
            padding: 1rem;
            margin-top: 1rem;
            font-size: 0.85rem;
            color: #CBD5E1;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            white-space: pre-wrap;
            word-break: break-all;
        }
    </style>
</head>
<body>
    <div class="container">';

if (! file_exists($vendor)) {
    echo '
        <h1><span class="emoji">⚠️</span>Dependencies Not Installed</h1>
        <p class="subtitle">The <code>vendor/</code> folder is missing.</p>
        <div class="box">composer install --no-dev --optimize-autoloader --no-interaction</div>
        <p class="msg">Ask your hosting support to run the command above inside <code>~/citadel-api/</code>, then return here.</p>
        <div class="footer">
            <strong>API:</strong> https://api.africabroadcastingacademy.com<br>
            <strong>Frontend:</strong> https://citadelhr.vercel.app<br>
            ⚠️ Delete <code>public/deploy.php</code> after use.
        </div>
    </div>
</body>
</html>';
    exit;
}

require $vendor;
$app = require $appFile;
$kernel = $app->make(Illuminate\Contracts\Console\Kernel::class);
$kernel->bootstrap();

$results = [];

function shellArtisan(string $cmd): array
{
    $cwd = getcwd();
    global $root;
    chdir($root);
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];
    $proc = proc_open("php artisan {$cmd} 2>&1", $descriptors, $pipes);
    $output = stream_get_contents($pipes[1]);
    $error  = stream_get_contents($pipes[2]);
    proc_close($proc);
    chdir($cwd);
    return [
        'ok'    => empty($error),
        'output'=> trim($output),
        'error' => trim($error),
    ];
}

// 1. Config cache
$r = shellArtisan('config:cache');
$results[] = [
    'label' => 'Application & schema cache (config)',
    'ok'    => $r['ok'],
    'msg'   => $r['ok'] ? 'Config cache cleared and regenerated.' : $r['error'],
];

// 2. Route cache
$r = shellArtisan('route:cache');
$results[] = [
    'label' => 'Route cache',
    'ok'    => $r['ok'],
    'msg'   => $r['ok'] ? 'Routes cached.' : $r['error'],
];

// 3. View cache
$r = shellArtisan('view:cache');
$results[] = [
    'label' => 'View & Blade templates cache',
    'ok'    => $r['ok'],
    'msg'   => $r['ok'] ? 'Blade views compiled and cached.' : $r['error'],
];

// 4. Optimizer / compiled classes
$r = shellArtisan('optimize:clear');
$results[] = [
    'label' => 'Optimizer cache',
    'ok'    => $r['ok'],
    'msg'   => $r['ok'] ? 'Compiled services and packages cleared.' : $r['error'],
];

// 5. Migrate
$r = shellArtisan('migrate --force');
$results[] = [
    'label' => 'Database migrations',
    'ok'    => $r['ok'],
    'msg'   => $r['ok'] ? 'Migrations ran successfully.' : $r['error'],
];

// 6. Storage link
$target = $root.'/storage/app/public';
$link   = __DIR__.'/storage';
$linkOk = is_link($link);
if (! $linkOk) {
    $old = getcwd();
    chdir(__DIR__);
    @symlink($target, 'storage');
    chdir($old);
    $linkOk = is_link($link);
}
$results[] = [
    'label' => 'Public storage link',
    'ok'    => $linkOk,
    'msg'   => $linkOk ? 'storage/app/public linked to public/storage.' : 'Symlink may be disabled by host; create manually.',
];

$allOk = ! array_filter($results, fn ($r) => ! $r['ok']);

foreach ($results as $r) {
    $icon = $r['ok'] ? '✔' : '✖';
    $cls  = $r['ok'] ? 'check' : 'fail';
    echo '
        <li>
            <span class="'.$cls.'">'.$icon.'</span>
            <span class="label">'.htmlspecialchars($r['label']).'</span>
            <span class="msg">'.htmlspecialchars($r['msg']).'</span>
        </li>';
}

echo '
    </ul>
    <div class="footer">
        <strong>API:</strong> https://api.africabroadcastingacademy.com<br>
        <strong>Frontend:</strong> https://citadelhr.vercel.app<br>
        ⚠️ <strong>Security:</strong> Please delete <code>public/deploy.php</code> after use.
    </div>
</div>
</body>
</html>';
