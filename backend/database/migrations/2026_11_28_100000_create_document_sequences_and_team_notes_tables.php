<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('document_sequences')) {
            Schema::create('document_sequences', function (Blueprint $table) {
                $table->id();
                $table->string('prefix', 30);
                $table->string('period_key', 20);
                $table->unsignedBigInteger('current_value')->default(0);
                $table->timestamps();

                $table->unique(['prefix', 'period_key'], 'document_sequences_prefix_period_unique');
            });
        }

        if (! Schema::hasTable('team_notes')) {
            Schema::create('team_notes', function (Blueprint $table) {
                $table->id();
                $table->string('title', 180);
                $table->string('category', 40)->default('Incoming');
                $table->text('description');
                $table->string('collaborators', 500)->nullable();
                $table->foreignId('author_user_id')->nullable()->constrained('users')->nullOnDelete();
                $table->string('author_name', 180);
                $table->string('entity_id', 60)->nullable()->index();
                $table->unsignedBigInteger('department_id')->nullable()->index();
                $table->json('avatars')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('team_notes');
        Schema::dropIfExists('document_sequences');
    }
};
