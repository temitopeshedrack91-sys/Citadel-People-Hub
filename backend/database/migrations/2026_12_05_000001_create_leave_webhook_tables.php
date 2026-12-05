<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('leave_webhook_endpoints', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('url')->unique();
            $table->string('secret')->nullable();
            $table->boolean('is_active')->default(true);
            $table->text('events')->nullable()->comment('JSON array of leave events to fire: approved, cancelled');
            $table->timestamp('last_fired_at')->nullable();
            $table->timestamps();
        });

        Schema::create('leave_webhook_logs', function (Blueprint $table) {
            $table->id();
            $table->foreignId('leave_webhook_endpoint_id')->constrained()->cascadeOnDelete();
            $table->string('leave_request_id');
            $table->string('event');
            $table->string('idempotency_key')->unique();
            $table->integer('http_status')->nullable();
            $table->text('response_body')->nullable();
            $table->text('error_message')->nullable();
            $table->timestamp('fired_at')->useCurrent();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('leave_webhook_logs');
        Schema::dropIfExists('leave_webhook_endpoints');
    }
};
