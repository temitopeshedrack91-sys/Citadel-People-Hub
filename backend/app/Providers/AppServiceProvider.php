<?php

/**
 * ============================================================
 * PROJECT: Citadel People Hub
 *
 * ORIGINAL AUTHOR: Vincent Agber
 * GITHUB: https://github.com/vincentagber
 * REPOSITORY: https://github.com/vincentagber/Citadel-People-Hub
 *
 * COPYRIGHT: © 2026 Vincent Agber
 * ALL RIGHTS RESERVED.
 *
 * This software is the intellectual property of Vincent Agber.
 *
 * Unauthorized reproduction, redistribution, or modification
 * of this software is prohibited except as expressly permitted
 * by the applicable licence or written authorization.
 *
 * For licensing and modification permissions, contact:
 * vincent.agber@citadel.org
 *
 * ============================================================
 */

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;
use RuntimeException;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        RateLimiter::for('login', function (Request $request) {
            $email = strtolower((string) $request->input('email', ''));

            return [
                Limit::perMinute(30)->by($email.'|'.$request->ip()),
                Limit::perMinute(20)->by('ip:'.$request->ip()),
            ];
        });

        RateLimiter::for('api', function (Request $request) {
            return Limit::perMinute(1000)->by((string) ($request->user()?->id ?: $request->ip()));
        });

        RateLimiter::for('realtime', function (Request $request) {
            return Limit::perMinute(600)->by((string) ($request->user()?->id ?: $request->ip()));
        });

        RateLimiter::for('mutations', function (Request $request) {
            return Limit::perMinute(180)->by((string) ($request->user()?->id ?: $request->ip()));
        });

        RateLimiter::for('payroll', function (Request $request) {
            return Limit::perMinute(120)->by((string) ($request->user()?->id ?: $request->ip()));
        });

        if (app()->runningInConsole() || ! app()->environment('production')) {
            return;
        }

        $defaultDisk = config('filesystems.default');
        if (! in_array($defaultDisk, ['local', 's3'], true)) {
            throw new RuntimeException('Production document storage must use a private disk (local or s3).');
        }

        if ($defaultDisk === 's3') {
            $disk = config('filesystems.disks.s3');
            if (blank($disk['bucket'] ?? null) || blank($disk['region'] ?? null)) {
                throw new RuntimeException('Production S3 storage requires AWS_BUCKET and AWS_DEFAULT_REGION.');
            }

            if (filled($disk['key'] ?? null) !== filled($disk['secret'] ?? null)) {
                throw new RuntimeException('Production S3 credentials must include both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or neither when using workload identity.');
            }
        }
    }
}
