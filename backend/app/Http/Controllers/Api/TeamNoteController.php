<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Entity;
use App\Models\TeamNote;
use App\Models\User;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class TeamNoteController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $query = TeamNote::query();
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            [$entityId, $departmentId] = $this->resolveScope($user);

            $query->where(function ($q) use ($user, $entityId, $departmentId) {
                $q->where('author_user_id', $user->id);

                if ($entityId !== null && $entityId !== '' && $departmentId !== null) {
                    $entityMatches = Entity::matchingEntityIds($entityId);
                    $q->orWhere(function ($scope) use ($entityMatches, $entityId, $departmentId) {
                        $scope->whereIn('entity_id', $entityMatches !== [] ? $entityMatches : [$entityId])
                            ->where('department_id', $departmentId);
                    });
                }
            });
        }
        $notes = $query
            ->orderByDesc('created_at')
            ->limit(100)
            ->get();

        return response()->json([
            'data' => $notes->map(fn (TeamNote $note) => $this->present($note)),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(
            RoleAuthorization::canonical($user->role) === 'VIEWER',
            403,
            'Read-only users cannot create or modify team notes.'
        );

        $data = $request->validate([
            'title' => ['required', 'string', 'min:1', 'max:180'],
            'category' => ['required', Rule::in(['Incoming', 'Ongoing', 'In Progress'])],
            'description' => ['required', 'string', 'min:1', 'max:5000'],
            'collaborators' => ['nullable', 'string', 'max:500'],
            'avatars' => ['nullable', 'array', 'max:6'],
            'avatars.*.initials' => ['required_with:avatars', 'string', 'max:4'],
            'avatars.*.bg' => ['required_with:avatars', 'string', 'max:40'],
            'avatars.*.name' => ['required_with:avatars', 'string', 'max:180'],
        ]);

        [$entityId, $departmentId] = $this->resolveScope($user);

        $note = TeamNote::create([
            'title' => trim($data['title']),
            'category' => $data['category'],
            'description' => trim($data['description']),
            'collaborators' => ! empty($data['collaborators'])
                ? trim($data['collaborators'])
                : "Created by {$user->name}",
            'author_user_id' => $user->id,
            'author_name' => $user->name,
            'entity_id' => $entityId,
            'department_id' => $departmentId,
            'avatars' => $data['avatars'] ?? [],
        ]);

        AuditLogger::record(
            $request,
            'Team Notes',
            'Created Team Note',
            (string) $note->id,
            $note->title,
            null,
            $note->category
        );

        RealtimeEventService::publish('team_notes', 'INSERT', $note->id, [
            'id' => $note->id,
            'category' => $note->category,
        ], (int) $user->id);

        return response()->json(['data' => $this->present($note)], 201);
    }

    public function destroy(Request $request, TeamNote $teamNote): JsonResponse
    {
        $user = $request->user();
        abort_if(
            RoleAuthorization::canonical($user->role) === 'VIEWER',
            403,
            'Read-only users cannot delete team notes.'
        );

        $isOwner = $teamNote->author_user_id && (int) $teamNote->author_user_id === (int) $user->id;
        abort_unless(
            $isOwner || RoleAuthorization::isGlobalHrOrAdmin($user),
            403,
            'Only the note author or HR/Admin can delete this team note.'
        );

        $id = $teamNote->id;
        $title = $teamNote->title;
        $teamNote->delete();

        AuditLogger::record($request, 'Team Notes', 'Deleted Team Note', (string) $id, $title, 'Active', 'Deleted');
        RealtimeEventService::publish('team_notes', 'DELETE', $id, ['id' => $id], (int) $user->id);

        return response()->json(['data' => ['deleted' => true, 'id' => (string) $id]]);
    }

    private function resolveScope(User $user): array
    {
        $employee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);

        if ($employee !== null) {
            $user->refresh();
        }

        $entityId = $user->entity_id ?: $employee?->entity_id;
        $departmentId = $user->department_id ?: $employee?->department_id;

        return [$entityId, $departmentId];
    }

    private function present(TeamNote $note): array
    {
        return [
            'id' => (string) $note->id,
            'title' => $note->title,
            'category' => $note->category,
            'description' => $note->description,
            'collaborators' => $note->collaborators ?? "Created by {$note->author_name}",
            'date' => $note->created_at ? $note->created_at->format('M d, Y h:i A') : 'Just now',
            'avatars' => is_array($note->avatars) ? $note->avatars : [],
        ];
    }
}
