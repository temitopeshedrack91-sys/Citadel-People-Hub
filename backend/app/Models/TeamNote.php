<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class TeamNote extends Model
{
    protected $table = 'team_notes';

    protected $fillable = [
        'title',
        'category',
        'description',
        'collaborators',
        'author_user_id',
        'author_name',
        'entity_id',
        'department_id',
        'avatars',
    ];

    protected $casts = [
        'avatars' => 'array',
    ];

    public function author(): BelongsTo
    {
        return $this->belongsTo(User::class, 'author_user_id');
    }
}
