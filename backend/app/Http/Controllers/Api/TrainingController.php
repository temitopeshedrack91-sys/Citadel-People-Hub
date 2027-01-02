<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\EmployeeTraining;
use App\Models\TrainingCourse;
use App\Models\TrainingSession;
use App\Services\EmployeeHierarchyService;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * Manages corporate training courses, training sessions, and employee learning completions.
 */
class TrainingController extends Controller
{
    // ==========================================
    // Training Courses
    // ==========================================

    public function courses(Request $request): JsonResponse
    {
        $role = RoleAuthorization::canonical($request->user()->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'Unauthorized access to training courses.');

        $query = TrainingCourse::query()->withCount('sessions')->orderBy('title');
        if ($request->boolean('activeOnly', true)) {
            $query->where('is_active', true);
        }

        return response()->json(['data' => $query->get()]);
    }

    public function storeCourse(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'title' => ['required', 'string', 'max:180'],
            'code' => ['required', 'string', 'max:40', 'unique:training_courses,code'],
            'description' => ['nullable', 'string', 'max:3000'],
            'trainerProvider' => ['nullable', 'string', 'max:180'],
            'durationHours' => ['sometimes', 'numeric', 'min:0.5', 'max:500'],
            'isActive' => ['sometimes', 'boolean'],
        ]);

        $course = DB::transaction(function () use ($request, $data) {
            $course = TrainingCourse::create([
                'title' => $data['title'],
                'code' => strtoupper($data['code']),
                'description' => $data['description'] ?? null,
                'trainer_provider' => $data['trainerProvider'] ?? null,
                'duration_hours' => $data['durationHours'] ?? 0,
                'is_active' => $data['isActive'] ?? true,
            ]);

            AuditLogger::record($request, 'Training', 'Created Course', (string) $course->id, $course->title, null, 'Active');
            RealtimeEventService::publish('training_courses', 'INSERT', $course->id, ['title' => $course->title], (int) $request->user()->id);

            return $course;
        });

        return response()->json(['data' => $course], 201);
    }

    public function updateCourse(Request $request, TrainingCourse $trainingCourse): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'title' => ['sometimes', 'string', 'max:180'],
            'code' => ['sometimes', 'string', 'max:40', Rule::unique('training_courses', 'code')->ignore($trainingCourse->id)],
            'description' => ['nullable', 'string', 'max:3000'],
            'trainerProvider' => ['nullable', 'string', 'max:180'],
            'durationHours' => ['sometimes', 'numeric', 'min:0.5', 'max:500'],
            'isActive' => ['sometimes', 'boolean'],
        ]);

        $updated = DB::transaction(function () use ($request, $trainingCourse, $data) {
            $trainingCourse->update([
                'title' => $data['title'] ?? $trainingCourse->title,
                'code' => isset($data['code']) ? strtoupper($data['code']) : $trainingCourse->code,
                'description' => array_key_exists('description', $data) ? $data['description'] : $trainingCourse->description,
                'trainer_provider' => array_key_exists('trainerProvider', $data) ? $data['trainerProvider'] : $trainingCourse->trainer_provider,
                'duration_hours' => $data['durationHours'] ?? $trainingCourse->duration_hours,
                'is_active' => $data['isActive'] ?? $trainingCourse->is_active,
            ]);

            AuditLogger::record($request, 'Training', 'Updated Course', (string) $trainingCourse->id, $trainingCourse->title, null, 'Updated');
            RealtimeEventService::publish('training_courses', 'UPDATE', $trainingCourse->id, ['title' => $trainingCourse->title], (int) $request->user()->id);

            return $trainingCourse;
        });

        return response()->json(['data' => $updated]);
    }

    // ==========================================
    // Training Sessions
    // ==========================================

    public function sessions(Request $request): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'Unauthorized access to training sessions.');

        $isHrOrAdmin = RoleAuthorization::isGlobalHrOrAdmin($user);
        $selfEmployee = ! $isHrOrAdmin
            ? (RoleAuthorization::resolveEmployee($user) ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user))
            : null;
        $visibleEmployeeIds = null;
        if (! $isHrOrAdmin) {
            if ($selfEmployee === null) {
                $visibleEmployeeIds = [];
            } elseif (RoleAuthorization::isSupervisor($user)) {
                $teamIds = app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id);
                $visibleEmployeeIds = array_values(array_unique(array_merge([(int) $selfEmployee->id], $teamIds)));
            } else {
                $visibleEmployeeIds = [(int) $selfEmployee->id];
            }
        }

        $query = TrainingSession::query()->with(['course', 'enrollments.employee:id,staff_id,full_name']);
        if ($request->filled('courseId')) {
            $query->where('course_id', $request->input('courseId'));
        }
        if ($request->filled('status')) {
            $query->where('status', $request->input('status'));
        }

        return response()->json([
            'data' => $query->latest('start_date')->get()->map(
                fn (TrainingSession $s) => $this->presentSession($s, $isHrOrAdmin, $visibleEmployeeIds)
            ),
        ]);
    }

    public function storeSession(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'courseId' => ['required', 'exists:training_courses,id'],
            'sessionName' => ['required', 'string', 'max:180'],
            'startDate' => ['required', 'date_format:Y-m-d'],
            'endDate' => ['required', 'date_format:Y-m-d', 'after_or_equal:startDate'],
            'deliveryMethod' => ['sometimes', Rule::in(['In-Person', 'Online', 'Hybrid'])],
            'locationOrUrl' => ['nullable', 'string', 'max:255'],
            'maxCapacity' => ['sometimes', 'integer', 'min:1', 'max:500'],
            'status' => ['sometimes', Rule::in(['Scheduled', 'In Progress', 'Completed', 'Cancelled'])],
        ]);

        $session = DB::transaction(function () use ($request, $data) {
            $session = TrainingSession::create([
                'course_id' => $data['courseId'],
                'session_name' => $data['sessionName'],
                'start_date' => $data['startDate'],
                'end_date' => $data['endDate'],
                'delivery_method' => $data['deliveryMethod'] ?? 'In-Person',
                'location_or_url' => $data['locationOrUrl'] ?? null,
                'max_capacity' => $data['maxCapacity'] ?? 25,
                'status' => $data['status'] ?? 'Scheduled',
            ]);

            AuditLogger::record($request, 'Training', 'Scheduled Session', (string) $session->id, $session->session_name, null, 'Scheduled');
            RealtimeEventService::publish('training_sessions', 'INSERT', $session->id, ['status' => $session->status], (int) $request->user()->id);

            return $session;
        });

        return response()->json(['data' => $this->presentSession($session->load(['course', 'enrollments.employee:id,staff_id,full_name']), true, null)], 201);
    }

    public function updateSession(Request $request, TrainingSession $trainingSession): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'sessionName' => ['sometimes', 'string', 'max:180'],
            'startDate' => ['sometimes', 'date_format:Y-m-d'],
            'endDate' => ['sometimes', 'date_format:Y-m-d'],
            'deliveryMethod' => ['sometimes', Rule::in(['In-Person', 'Online', 'Hybrid'])],
            'locationOrUrl' => ['sometimes', 'nullable', 'string', 'max:255'],
            'maxCapacity' => ['sometimes', 'integer', 'min:1', 'max:500'],
            'status' => ['sometimes', Rule::in(['Scheduled', 'In Progress', 'Completed', 'Cancelled'])],
        ]);

        $updated = DB::transaction(function () use ($request, $trainingSession, $data) {
            $locked = TrainingSession::query()->lockForUpdate()->findOrFail($trainingSession->id);
            $startDate = $data['startDate'] ?? $locked->start_date->format('Y-m-d');
            $endDate = $data['endDate'] ?? $locked->end_date->format('Y-m-d');
            abort_if($endDate < $startDate, 422, 'Session end date must be on or after start date.');

            $locked->update([
                'session_name' => $data['sessionName'] ?? $locked->session_name,
                'start_date' => $startDate,
                'end_date' => $endDate,
                'delivery_method' => $data['deliveryMethod'] ?? $locked->delivery_method,
                'location_or_url' => array_key_exists('locationOrUrl', $data) ? $data['locationOrUrl'] : $locked->location_or_url,
                'max_capacity' => $data['maxCapacity'] ?? $locked->max_capacity,
                'status' => $data['status'] ?? $locked->status,
            ]);

            AuditLogger::record($request, 'Training', 'Updated Session', (string) $locked->id, $locked->session_name, null, $locked->status);
            RealtimeEventService::publish('training_sessions', 'UPDATE', $locked->id, ['status' => $locked->status], (int) $request->user()->id);

            return $locked;
        });

        return response()->json(['data' => $this->presentSession($updated->load(['course', 'enrollments.employee:id,staff_id,full_name']), true, null)]);
    }

    public function destroySession(Request $request, TrainingSession $trainingSession): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        DB::transaction(function () use ($request, $trainingSession) {
            $locked = TrainingSession::query()->lockForUpdate()->findOrFail($trainingSession->id);
            $locked->update(['status' => 'Cancelled']);
            AuditLogger::record($request, 'Training', 'Cancelled Session', (string) $locked->id, $locked->session_name, null, 'Cancelled');
            RealtimeEventService::publish('training_sessions', 'UPDATE', $locked->id, ['status' => 'Cancelled'], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Training session cancelled successfully.']);
    }

    // ==========================================
    // Employee Enrollments
    // ==========================================

    public function enrollEmployee(Request $request, TrainingSession $trainingSession): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot enroll in training sessions.');

        $isHrOrAdmin = RoleAuthorization::isGlobalHrOrAdmin($user);
        $selfEmployee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);

        if (! $isHrOrAdmin && ! $request->filled('employeeId') && $selfEmployee !== null) {
            $request->merge(['employeeId' => $selfEmployee->id]);
        }

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
        ]);

        $targetEmployeeId = (int) $data['employeeId'];

        // PERF-03: Employees may self-request enrollment; Managers may request for direct reports; HR/Admin enrolls directly
        if (! $isHrOrAdmin) {
            $isSelf = $selfEmployee !== null && (int) $selfEmployee->id === $targetEmployeeId;
            $isSubordinate = false;
            if (! $isSelf && $selfEmployee !== null && RoleAuthorization::isSupervisor($user)) {
                $subtree = app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id);
                $isSubordinate = in_array($targetEmployeeId, $subtree, true);
            }
            abort_unless(
                $isSelf || $isSubordinate,
                403,
                'You can only request training enrollment for yourself or your direct reporting team.'
            );
        }

        $initialStatus = $isHrOrAdmin ? 'Enrolled' : 'Pending Approval';

        $enrollment = DB::transaction(function () use ($request, $trainingSession, $targetEmployeeId, $initialStatus) {
            $lockedSession = TrainingSession::query()->with('course')->lockForUpdate()->findOrFail($trainingSession->id);
            abort_if(
                in_array($lockedSession->status, ['Completed', 'Cancelled'], true),
                422,
                "Cannot enroll employees in a {$lockedSession->status} training session."
            );
            abort_if(
                $lockedSession->course !== null && ! $lockedSession->course->is_active,
                422,
                'Cannot enroll employees in an inactive training course.'
            );

            $employee = Employee::query()->findOrFail($targetEmployeeId);
            abort_if(
                in_array($employee->status, ['Inactive', 'Resigned', 'Terminated', 'Offboarded', 'Suspended', 'Retired'], true),
                422,
                'Inactive or separated employees cannot be enrolled in training sessions.'
            );

            $activeCount = $lockedSession->enrollments()->where('status', '!=', 'Rejected')->count();
            if ($activeCount >= $lockedSession->max_capacity) {
                abort(422, 'This training session has reached maximum attendee capacity.');
            }

            $existingEnrollment = EmployeeTraining::query()
                ->where('session_id', $lockedSession->id)
                ->where('employee_id', $targetEmployeeId)
                ->lockForUpdate()
                ->first();

            if ($existingEnrollment !== null && $existingEnrollment->status !== 'Rejected') {
                abort(409, 'Employee is already enrolled or has a pending enrollment request in this training session.');
            }

            if ($existingEnrollment !== null && $existingEnrollment->status === 'Rejected') {
                // Reactivate previously rejected row instead of colliding with (session_id, employee_id) unique constraint
                $existingEnrollment->update([
                    'status' => $initialStatus,
                    'completion_date' => null,
                    'score' => null,
                    'feedback' => null,
                ]);
                $enrollment = $existingEnrollment->fresh();
            } else {
                $enrollment = EmployeeTraining::create([
                    'session_id' => $lockedSession->id,
                    'employee_id' => $targetEmployeeId,
                    'status' => $initialStatus,
                ]);
            }

            AuditLogger::record(
                $request,
                'Training',
                $initialStatus === 'Enrolled' ? 'Enrolled Employee' : 'Requested Training Enrollment',
                (string) $enrollment->id,
                "{$employee->full_name} in {$lockedSession->session_name}",
                null,
                $initialStatus
            );
            RealtimeEventService::publish('training_sessions', 'UPDATE', $lockedSession->id, ['employeeId' => $targetEmployeeId, 'status' => $initialStatus], (int) $request->user()->id);

            return $enrollment;
        });

        return response()->json(['data' => $enrollment->load(['session.course', 'employee'])], 201);
    }

    public function updateEmployeeTraining(Request $request, EmployeeTraining $employeeTraining): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'status' => ['required', Rule::in(['Pending Approval', 'Enrolled', 'Rejected', 'Attended', 'Completed', 'Incomplete'])],
            'completionDate' => ['nullable', 'date_format:Y-m-d'],
            'score' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'feedback' => ['nullable', 'string', 'max:1000'],
        ]);

        $updated = DB::transaction(function () use ($request, $employeeTraining, $data) {
            $locked = EmployeeTraining::query()->lockForUpdate()->findOrFail($employeeTraining->id);
            $previousStatus = $locked->status;

            $completionDate = array_key_exists('completionDate', $data) && $data['completionDate'] !== null
                ? $data['completionDate']
                : ($data['status'] === 'Completed'
                    ? ($locked->completion_date?->format('Y-m-d') ?? now()->format('Y-m-d'))
                    : null);

            $locked->update([
                'status' => $data['status'],
                'completion_date' => $completionDate,
                'score' => array_key_exists('score', $data) ? $data['score'] : $locked->score,
                'feedback' => array_key_exists('feedback', $data) ? $data['feedback'] : $locked->feedback,
            ]);

            AuditLogger::record($request, 'Training', "Training {$data['status']}", (string) $locked->id, "Record #{$locked->id}", $previousStatus, $data['status']);
            RealtimeEventService::publish('training_sessions', 'UPDATE', $locked->session_id, ['employeeId' => $locked->employee_id, 'status' => $data['status']], (int) $request->user()->id);

            return $locked;
        });

        return response()->json(['data' => $updated->load(['session.course', 'employee'])]);
    }

    /**
     * @param  array<int, int>|null  $visibleEmployeeIds
     */
    private function presentSession(TrainingSession $s, bool $isHrOrAdmin, ?array $visibleEmployeeIds): array
    {
        $allEnrollments = $s->relationLoaded('enrollments') ? $s->enrollments : collect();
        $visibleEnrollments = $isHrOrAdmin
            ? $allEnrollments
            : $allEnrollments->filter(fn (EmployeeTraining $e) => in_array((int) $e->employee_id, $visibleEmployeeIds ?? [], true))->values();

        return [
            'id' => $s->id,
            'courseId' => $s->course_id,
            'courseTitle' => $s->course?->title,
            'sessionName' => $s->session_name,
            'startDate' => $s->start_date->format('Y-m-d'),
            'endDate' => $s->end_date->format('Y-m-d'),
            'deliveryMethod' => $s->delivery_method,
            'locationOrUrl' => $s->location_or_url,
            'maxCapacity' => $s->max_capacity,
            'enrolledCount' => $allEnrollments->where('status', '!=', 'Rejected')->count(),
            'status' => $s->status,
            'enrollments' => $visibleEnrollments->map(fn (EmployeeTraining $e) => [
                'id' => $e->id,
                'employeeId' => $e->employee_id,
                'employeeName' => $e->employee?->full_name,
                'employeeStaffId' => $e->employee?->staff_id,
                'status' => $e->status,
                'completionDate' => $e->completion_date?->format('Y-m-d'),
                'score' => $e->score !== null ? (float) $e->score : null,
                'feedback' => $e->feedback,
            ]),
        ];
    }

    private function authorizeAdminOrHr(Request $request): void
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Unauthorized.');
    }
}
