<?php

use App\Console\Commands\ProvisionLeaveBalances;
use App\Console\Commands\ReconcileLeaveBalances;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Leave balance automation
Schedule::command('leave:provision-balances --next-year')
    ->monthlyOn(1, '03:00')
    ->name('leave:provision-balances')
    ->description('Provision leave balances for all active employees for the current and next year.');

Schedule::command('leave:reconcile-balances --year=' . date('Y') . ' --fix')
    ->weekly()->sundays()->at('02:00')
    ->name('leave:reconcile-balances')
    ->description('Reconcile leave balances against approved leave requests weekly and correct drift.');
