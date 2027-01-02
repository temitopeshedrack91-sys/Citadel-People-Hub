<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Candidate;
use App\Models\CandidateHistory;
use App\Models\CandidateInterview;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\JobVacancy;
use App\Models\RecruitmentRequisition;
use App\Models\User;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Services\SendByteEmailService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Manages Applicant Tracking System (ATS), Job Vacancies, Candidate Pipelines, and Interviews.
 * Replicates the Candidate state transitions and Interview scheduling of OrangeHRM Recruitment Plugin.
 */
class RecruitmentPipelineController extends Controller
{
    public const VALID_STATUSES = [
        'Application Initiated',
        'Shortlisted',
        'Interview Scheduled',
        'Interview Passed',
        'Interview Failed',
        'Job Offered',
        'Offer Accepted',
        'Offer Declined',
        'Rejected',
        'Hired',
    ];

    private const POST_INTERVIEW_LOCKED_STATUSES = [
        'Job Offered',
        'Offer Accepted',
        'Offer Declined',
        'Hired',
        'Rejected',
    ];

    // ==========================================
    // Job Vacancies
    // ==========================================

    public function vacancies(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::canonical($user->role) !== 'VIEWER', 403, 'View-only users cannot access recruitment vacancies.');

        $query = $this->scopedVacanciesQuery($user)
            ->with(['jobTitle', 'department.entity', 'hiringManager'])
            ->withCount('candidates');

        if ($request->boolean('activeOnly', true)) {
            $query->whereIn('status', ['Active', 'ACTIVE']);
        }
        if ($request->filled('departmentId')) {
            $query->where('department_id', $request->input('departmentId'));
        }

        return response()->json([
            'data' => $query->latest()->get()->map(fn (JobVacancy $v) => $this->presentVacancy($v)),
        ]);
    }

    public function storeVacancy(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'requisitionId' => ['nullable', 'exists:recruitment_requisitions,id'],
            'title' => ['required', 'string', 'max:180'],
            'jobTitleId' => ['nullable', 'exists:job_titles,id'],
            'departmentId' => ['nullable', 'exists:departments,id'],
            'hiringManagerId' => ['nullable', 'exists:employees,id'],
            'positionsCount' => ['sometimes', 'integer', 'min:1', 'max:100'],
            'description' => ['nullable', 'string', 'max:4000'],
            'status' => ['sometimes', Rule::in(['Active', 'Closed', 'On Hold'])],
            'executiveWaiverReason' => ['nullable', 'string', 'min:10', 'max:1000'],
        ]);

        $targetStatus = $data['status'] ?? 'Active';
        if ($targetStatus === 'Active' && ! empty($data['requisitionId'])) {
            $this->assertRequisitionApprovedForPublication($data['requisitionId'], $data['executiveWaiverReason'] ?? null);
        }

        $vacancy = DB::transaction(function () use ($request, $data, $targetStatus) {
            $vacancy = JobVacancy::create([
                'requisition_id' => $data['requisitionId'] ?? null,
                'title' => $data['title'],
                'job_title_id' => $data['jobTitleId'] ?? null,
                'department_id' => $data['departmentId'] ?? null,
                'hiring_manager_id' => $data['hiringManagerId'] ?? null,
                'positions_count' => $data['positionsCount'] ?? 1,
                'description' => $data['description'] ?? null,
                'status' => $targetStatus,
                'executive_waiver_reason' => ! empty($data['executiveWaiverReason']) ? trim($data['executiveWaiverReason']) : null,
                'executive_waiver_by' => ! empty($data['executiveWaiverReason']) ? $request->user()->id : null,
            ]);

            AuditLogger::record($request, 'Recruitment', 'Created Job Vacancy', (string) $vacancy->id, $vacancy->title, null, $vacancy->status);

            return $vacancy;
        });

        return response()->json(['data' => $this->presentVacancy($vacancy->load(['jobTitle', 'department.entity', 'hiringManager'])->loadCount('candidates'))], 201);
    }

    public function updateVacancy(Request $request, JobVacancy $jobVacancy): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'title' => ['sometimes', 'string', 'max:180'],
            'jobTitleId' => ['nullable', 'exists:job_titles,id'],
            'departmentId' => ['nullable', 'exists:departments,id'],
            'hiringManagerId' => ['nullable', 'exists:employees,id'],
            'positionsCount' => ['sometimes', 'integer', 'min:1', 'max:100'],
            'description' => ['nullable', 'string', 'max:4000'],
            'status' => ['sometimes', Rule::in(['Active', 'Closed', 'On Hold'])],
            'executiveWaiverReason' => ['nullable', 'string', 'min:10', 'max:1000'],
        ]);

        $targetStatus = $data['status'] ?? $jobVacancy->status;
        if ($targetStatus === 'Active' && ! empty($jobVacancy->requisition_id)) {
            $this->assertRequisitionApprovedForPublication($jobVacancy->requisition_id, $data['executiveWaiverReason'] ?? $jobVacancy->executive_waiver_reason);
        }

        $jobVacancy = DB::transaction(function () use ($request, $jobVacancy, $data, $targetStatus) {
            $previousStatus = $jobVacancy->status;
            $jobVacancy->update([
                'title' => $data['title'] ?? $jobVacancy->title,
                'job_title_id' => array_key_exists('jobTitleId', $data) ? $data['jobTitleId'] : $jobVacancy->job_title_id,
                'department_id' => array_key_exists('departmentId', $data) ? $data['departmentId'] : $jobVacancy->department_id,
                'hiring_manager_id' => array_key_exists('hiringManagerId', $data) ? $data['hiringManagerId'] : $jobVacancy->hiring_manager_id,
                'positions_count' => $data['positionsCount'] ?? $jobVacancy->positions_count,
                'description' => array_key_exists('description', $data) ? $data['description'] : $jobVacancy->description,
                'status' => $targetStatus,
                'executive_waiver_reason' => array_key_exists('executiveWaiverReason', $data) ? $data['executiveWaiverReason'] : $jobVacancy->executive_waiver_reason,
            ]);

            AuditLogger::record($request, 'Recruitment', 'Updated Job Vacancy', (string) $jobVacancy->id, $jobVacancy->title, $previousStatus, $jobVacancy->status);

            return $jobVacancy;
        });

        return response()->json(['data' => $this->presentVacancy($jobVacancy->load(['jobTitle', 'department.entity', 'hiringManager'])->loadCount('candidates'))]);
    }

    // ==========================================
    // Candidates & Pipeline (REC-02 Scoped RBAC)
    // ==========================================

    public function candidates(Request $request): JsonResponse
    {
        $user = $request->user();
        $this->authorizeRecruitmentAccess($user);

        $query = $this->scopedCandidatesQuery($user)
            ->with(['vacancy.department.entity', 'interviews.interviewer']);

        if ($request->filled('vacancyId')) {
            $query->where('vacancy_id', $request->input('vacancyId'));
        }
        if ($request->filled('status')) {
            $query->where('status', $this->normalizeCandidateStatus((string) $request->input('status')));
        }

        return response()->json([
            'data' => $query->latest('applied_date')->limit(300)->get()->map(fn (Candidate $c) => $this->presentCandidate($c)),
        ]);
    }

    public function showCandidate(Request $request, Candidate $candidate): JsonResponse
    {
        $user = $request->user();
        $this->authorizeRecruitmentAccess($user);
        abort_unless($this->canAccessCandidate($user, $candidate), 403, 'You are not authorized to access this candidate dossier.');

        return response()->json([
            'data' => $this->presentCandidate($candidate->load(['vacancy.department.entity', 'interviews.interviewer', 'histories.performer'])),
        ]);
    }

    public function storeCandidate(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'vacancyId' => ['required', 'exists:job_vacancies,id'],
            'firstName' => ['required', 'string', 'max:80'],
            'lastName' => ['required', 'string', 'max:80'],
            'email' => ['required', 'email', 'max:180'],
            'phone' => ['nullable', 'string', 'max:40'],
            'resumeUrl' => ['nullable', 'string', 'max:1000'],
            'notes' => ['nullable', 'string', 'max:2000'],
            'appliedDate' => ['sometimes', 'date_format:Y-m-d'],
        ]);

        $candidate = DB::transaction(function () use ($request, $data) {
            $user = $request->user();
            $candidate = Candidate::create([
                'vacancy_id' => $data['vacancyId'],
                'first_name' => $data['firstName'],
                'last_name' => $data['lastName'],
                'email' => $data['email'],
                'phone' => $data['phone'] ?? null,
                'resume_url' => $data['resumeUrl'] ?? null,
                'notes' => $data['notes'] ?? null,
                'status' => 'Application Initiated',
                'applied_date' => $data['appliedDate'] ?? now()->format('Y-m-d'),
            ]);

            CandidateHistory::create([
                'candidate_id' => $candidate->id,
                'action' => 'APPLICATION INITIATED',
                'performed_by' => $user->id,
                'notes' => 'Candidate application registered in system.',
            ]);

            AuditLogger::record($request, 'Recruitment', 'Added Candidate', (string) $candidate->id, $candidate->full_name, null, 'Application Initiated');

            return $candidate;
        });

        return response()->json(['data' => $this->presentCandidate($candidate->load(['vacancy.department', 'interviews.interviewer']))], 201);
    }

    public function updateCandidateStatus(Request $request, Candidate $candidate): JsonResponse
    {
        $user = $request->user();
        $this->authorizeRecruitmentAccess($user);
        abort_unless($this->canAccessCandidate($user, $candidate), 403, 'You are not authorized to update this candidate.');

        $data = $request->validate([
            'status' => ['required', Rule::in(self::VALID_STATUSES)],
            'notes' => ['nullable', 'string', 'max:1000'],
            'interviewWaiverReason' => ['nullable', 'string', 'min:10', 'max:1000'],
        ]);

        $newStatus = $data['status'];

        // REC-02: Offer issuance and final hiring authorization are restricted strictly to HR/Admin
        if (in_array($newStatus, ['Job Offered', 'Offer Accepted', 'Offer Declined', 'Hired'], true)) {
            $this->authorizeAdminOrHr($request);
        } elseif (! RoleAuthorization::isGlobalHrOrAdmin($user) && ! $this->canManageCandidateWorkflow($user, $candidate)) {
            abort(403, 'Only HR/Admin, assigned Hiring Managers, or scoped Department/Business Heads can change candidate pipeline status.');
        }

        $provisioned = ['employeeId' => null, 'journeyId' => null, 'invitationToken' => null];

        $candidate = DB::transaction(function () use ($request, $candidate, $newStatus, $data, &$provisioned) {
            $user = $request->user();
            $lockedCandidate = Candidate::query()->with(['vacancy.department.entity', 'vacancy.hiringManager', 'interviews'])->lockForUpdate()->findOrFail($candidate->id);
            $currentStatus = $this->normalizeCandidateStatus($lockedCandidate->status);
            $allowedTransitions = [
                'Application Initiated' => ['Shortlisted', 'Rejected'],
                'Shortlisted' => ['Interview Scheduled', 'Rejected'],
                'Interview Scheduled' => ['Interview Passed', 'Interview Failed', 'Rejected'],
                'Interview Passed' => ['Job Offered', 'Interview Scheduled', 'Rejected'],
                'Interview Failed' => ['Rejected', 'Interview Scheduled'],
                'Job Offered' => ['Offer Accepted', 'Offer Declined', 'Rejected'],
                'Offer Accepted' => ['Hired', 'Rejected'],
                'Offer Declined' => ['Rejected'],
                'Rejected' => ['Application Initiated', 'Shortlisted'],
                'Hired' => [],
            ];
            if (! in_array($newStatus, $allowedTransitions[$currentStatus] ?? [], true)) {
                abort(422, "Cannot transition candidate from '{$currentStatus}' to '{$newStatus}'.");
            }

            // REC-03: Block bypassing recorded interview evaluations
            if ($newStatus === 'Interview Passed') {
                $hasAnyPassed = $lockedCandidate->interviews->contains(fn (CandidateInterview $i) => $i->result === 'Passed');
                if (! $hasAnyPassed) {
                    abort(422, 'Cannot manually mark candidate as Interview Passed without a recorded Passed interview evaluation.');
                }
            }

            if ($newStatus === 'Job Offered') {
                $stage1Passed = $lockedCandidate->interviews->contains(
                    fn (CandidateInterview $i) => (int) ($i->interview_stage ?? 1) === 1 && $i->result === 'Passed'
                );
                $stage2Passed = $lockedCandidate->interviews->contains(
                    fn (CandidateInterview $i) => (int) ($i->interview_stage ?? 1) === 2 && $i->result === 'Passed'
                );
                $hasWaiver = ! empty($data['interviewWaiverReason']) && RoleAuthorization::isGlobalHrOrAdmin($user);
                if ((! $stage1Passed || ! $stage2Passed) && ! $hasWaiver) {
                    $missing = [];
                    if (! $stage1Passed) {
                        $missing[] = 'Stage 1 (Physical Technical Interview)';
                    }
                    if (! $stage2Passed) {
                        $missing[] = 'Stage 2 (Virtual Competency Assessment)';
                    }
                    abort(422, 'Citadel Recruitment SOP requires passing both interview stages before Job Offered. Missing: '.implode(' and ', $missing).'.');
                }
            }

            $lockedCandidate->update([
                'status' => $newStatus,
            ]);

            CandidateHistory::create([
                'candidate_id' => $lockedCandidate->id,
                'action' => strtoupper($newStatus),
                'performed_by' => $user->id,
                'notes' => $data['notes'] ?? ($data['interviewWaiverReason'] ?? null),
            ]);

            AuditLogger::record($request, 'Recruitment', "Candidate {$newStatus}", (string) $lockedCandidate->id, $lockedCandidate->full_name, $currentStatus, $newStatus);

            if ($newStatus === 'Hired') {
                // REC-01: Delegate to unified EmployeeProvisioningService
                $result = EmployeeProvisioningService::provisionFromCandidateHire($lockedCandidate, $user);
                $provisioned = [
                    'employeeId' => $result['employee']->id,
                    'journeyId' => $result['journey']?->id,
                    'invitationToken' => $result['invitationToken'],
                ];
                AuditLogger::record($request, 'Employees', 'Provisioned Employee from Hire', (string) $result['employee']->id, $result['employee']->full_name, null, 'Probation');
                RealtimeEventService::publish('employees', 'INSERT', (string) $result['employee']->id, [
                    'employeeId' => $result['employee']->id,
                    'fullName' => $result['employee']->full_name,
                ], (int) $user->id);
                if ($result['journey'] !== null) {
                    RealtimeEventService::publish('onboarding_journeys', 'INSERT', $result['journey']->id, [
                        'employeeId' => $result['employee']->id,
                        'employeeName' => $result['employee']->full_name,
                    ], (int) $user->id);
                }
            }

            return $lockedCandidate;
        });

        $payload = $this->presentCandidate($candidate->load(['vacancy.department.entity', 'histories.performer', 'interviews.interviewer']));
        if ($provisioned['employeeId'] !== null) {
            $payload['provisionedEmployeeId'] = $provisioned['employeeId'];
        }
        if ($provisioned['journeyId'] !== null) {
            $payload['provisionedJourneyId'] = $provisioned['journeyId'];
        }
        if ($provisioned['invitationToken'] !== null) {
            $payload['invitationToken'] = $provisioned['invitationToken'];
            // Non-blocking welcome invitation dispatch after transaction commit
            if (! empty($candidate->email)) {
                try {
                    $frontendUrl = rtrim((string) config('app.frontend_url', env('APP_FRONTEND_URL', 'https://citadelhr.vercel.app')), '/');
                    $inviteLink = "{$frontendUrl}/?invite={$provisioned['invitationToken']}";
                    app(SendByteEmailService::class)->sendCustomEmail(
                        toEmail: $candidate->email,
                        subject: 'Welcome to Citadel People Hub — Activate Your Staff Account',
                        body: "Congratulations {$candidate->full_name}! You have been hired and onboarded into Citadel People Hub.\n\nUse your invitation token ({$provisioned['invitationToken']}) or open the link below to activate your workspace account:\n{$inviteLink}",
                        toName: $candidate->full_name,
                    );
                } catch (\Throwable $e) {
                    Log::warning('Hired candidate welcome invite email dispatch failed.', [
                        'candidate_id' => $candidate->id,
                        'error' => $e->getMessage(),
                    ]);
                }
            }
        }

        return response()->json(['data' => $payload]);
    }

    public function scheduleInterview(Request $request, Candidate $candidate): JsonResponse
    {
        $user = $request->user();
        $this->authorizeRecruitmentAccess($user);
        abort_unless($this->canManageCandidateWorkflow($user, $candidate), 403, 'You are not authorized to schedule interviews for this candidate.');

        if (! $request->filled('interviewTitle') && $request->filled('title')) {
            $request->merge(['interviewTitle' => $request->input('title')]);
        }

        $data = $request->validate([
            'interviewTitle' => ['required', 'string', 'max:180'],
            'interviewStage' => ['sometimes', 'integer', Rule::in([1, 2])],
            'interviewMode' => ['sometimes', 'nullable', 'string', 'max:40'],
            'interviewerId' => ['nullable', 'exists:employees,id'],
            'scheduledDate' => ['required', 'date_format:Y-m-d'],
            'scheduledTime' => ['nullable', 'string', 'max:20'],
            'isHistorical' => ['sometimes', 'boolean'],
            'result' => ['sometimes', Rule::in(['Pending', 'Passed', 'Failed'])],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        // REC-04: Validate scheduled date against the entity's configured timezone, distinguishing future scheduling vs historical/completed records
        $candidate->loadMissing('vacancy.department.entity');
        $entityTz = $candidate->vacancy?->department?->entity?->timezone ?: 'Africa/Lagos';
        $entityToday = Carbon::now($entityTz)->toDateString();
        $isHistorical = (bool) ($data['isHistorical'] ?? false);
        $initialResult = $data['result'] ?? 'Pending';

        if (! $isHistorical && $initialResult === 'Pending' && $data['scheduledDate'] < $entityToday) {
            throw ValidationException::withMessages([
                'scheduledDate' => ["The scheduled date must be today ({$entityToday} {$entityTz}) or later for upcoming interviews. Set isHistorical=true to backfill a past completed interview."],
            ]);
        }
        if ($isHistorical && $data['scheduledDate'] > $entityToday) {
            throw ValidationException::withMessages([
                'scheduledDate' => ["Historical interview records cannot be dated in the future (entity today: {$entityToday} {$entityTz})."],
            ]);
        }

        $stage = (int) ($data['interviewStage'] ?? 1);
        $mode = $data['interviewMode'] ?? ($stage === 2 ? 'Virtual Competency' : 'Physical Technical');

        $interview = DB::transaction(function () use ($request, $candidate, $data, $stage, $mode, $isHistorical, $initialResult) {
            $user = $request->user();
            $lockedCandidate = Candidate::query()->lockForUpdate()->findOrFail($candidate->id);
            $normalizedStatus = $this->normalizeCandidateStatus($lockedCandidate->status);
            abort_if(
                in_array($normalizedStatus, self::POST_INTERVIEW_LOCKED_STATUSES, true),
                409,
                "Candidates in '{$normalizedStatus}' status cannot be scheduled for another interview."
            );

            $interview = CandidateInterview::create([
                'candidate_id' => $lockedCandidate->id,
                'interview_title' => $data['interviewTitle'],
                'interview_stage' => $stage,
                'interview_mode' => $mode,
                'interviewer_id' => $data['interviewerId'] ?? null,
                'scheduled_date' => $data['scheduledDate'],
                'scheduled_time' => $data['scheduledTime'] ?? null,
                'notes' => $data['notes'] ?? null,
                'result' => $initialResult,
                'is_historical' => $isHistorical,
            ]);

            $nextStatus = match ($initialResult) {
                'Passed' => 'Interview Passed',
                'Failed' => 'Interview Failed',
                default => 'Interview Scheduled',
            };
            $lockedCandidate->update(['status' => $nextStatus]);

            CandidateHistory::create([
                'candidate_id' => $lockedCandidate->id,
                'action' => $isHistorical ? 'HISTORICAL INTERVIEW RECORDED' : 'INTERVIEW SCHEDULED',
                'performed_by' => $user->id,
                'notes' => "Stage {$stage} ({$mode}) on {$data['scheduledDate']}: {$data['interviewTitle']}",
            ]);

            AuditLogger::record($request, 'Recruitment', 'Scheduled Interview', (string) $interview->id, "Stage {$stage} {$data['interviewTitle']} for {$candidate->full_name}", null, $initialResult);

            return $interview;
        });

        return response()->json(['data' => $this->presentInterview($interview->load('interviewer'))], 201);
    }

    public function updateInterviewResult(Request $request, CandidateInterview $candidateInterview): JsonResponse
    {
        $user = $request->user();
        $this->authorizeRecruitmentAccess($user);

        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $isAssignedInterviewer = $selfEmployee !== null
            && $candidateInterview->interviewer_id !== null
            && (int) $candidateInterview->interviewer_id === (int) $selfEmployee->id;
        $canManage = $this->canManageCandidateWorkflow($user, $candidateInterview->candidate);

        abort_unless(
            $isAssignedInterviewer || $canManage,
            403,
            'Only HR/Admin, the assigned interviewer, or the scoped Hiring Manager may record this interview result.'
        );

        $data = $request->validate([
            'result' => ['required', Rule::in(['Passed', 'Failed'])],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $updated = DB::transaction(function () use ($request, $candidateInterview, $data) {
            $user = $request->user();
            $lockedInterview = CandidateInterview::query()->lockForUpdate()->findOrFail($candidateInterview->id);
            $candidate = Candidate::query()->lockForUpdate()->findOrFail($lockedInterview->candidate_id);
            $normalizedStatus = $this->normalizeCandidateStatus($candidate->status);
            abort_if(
                in_array($normalizedStatus, self::POST_INTERVIEW_LOCKED_STATUSES, true),
                409,
                "Candidate outcomes in '{$normalizedStatus}' status cannot be overwritten."
            );
            $lockedInterview->update([
                'result' => $data['result'],
                'notes' => $data['notes'] ?? $lockedInterview->notes,
            ]);

            $newStatus = $data['result'] === 'Passed' ? 'Interview Passed' : 'Interview Failed';
            $candidate->update(['status' => $newStatus]);

            CandidateHistory::create([
                'candidate_id' => $candidate->id,
                'action' => strtoupper($newStatus),
                'performed_by' => $user->id,
                'notes' => "Stage {$lockedInterview->interview_stage} interview '{$lockedInterview->interview_title}' marked as {$data['result']}.",
            ]);

            AuditLogger::record($request, 'Recruitment', "Interview {$data['result']}", (string) $lockedInterview->id, $lockedInterview->interview_title, 'Pending', $data['result']);

            return $lockedInterview;
        });

        return response()->json(['data' => $this->presentInterview($updated->load('interviewer'))]);
    }

    private function assertRequisitionApprovedForPublication(string $requisitionId, ?string $waiverReason = null): void
    {
        $req = RecruitmentRequisition::query()->findOrFail($requisitionId);
        $status = strtolower(trim((string) ($req->requisition_data['status'] ?? 'draft')));
        if (in_array($status, ['approved', 'open', 'interviewing'], true)) {
            return;
        }
        if ($waiverReason !== null && mb_strlen(trim($waiverReason)) >= 10) {
            return;
        }

        throw ValidationException::withMessages([
            'requisitionId' => [
                "Manpower requisition {$req->requisition_code} has status '{$status}' and must be Approved before activating a job vacancy (or supply an authorized executiveWaiverReason).",
            ],
        ]);
    }

    private function authorizeRecruitmentAccess(User $user): void
    {
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'View-only users cannot access recruitment pipelines.');
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return;
        }
        $rawRole = strtoupper(trim((string) $user->role));
        if (in_array($rawRole, ['DEPARTMENT_HEAD', 'BUSINESS_HEAD'], true)) {
            return;
        }
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        if ($selfEmployee !== null) {
            $isHiringManagerOrInterviewer = JobVacancy::query()->where('hiring_manager_id', $selfEmployee->id)->exists()
                || CandidateInterview::query()->where('interviewer_id', $selfEmployee->id)->exists();
            if ($isHiringManagerOrInterviewer) {
                return;
            }
        }
        abort(403, 'Unauthorized recruitment access.');
    }

    /** @return Builder<JobVacancy> */
    private function scopedVacanciesQuery(User $user): Builder
    {
        $query = JobVacancy::query();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return $query;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $selfEmployee = RoleAuthorization::resolveEmployee($user);

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            $aliases = Entity::matchingEntityIds($user->entity_id);

            return $query->where(function (Builder $q) use ($aliases, $selfEmployee): void {
                $q->whereHas('department', fn (Builder $dq) => $dq->whereIn('entity_id', $aliases));
                if ($selfEmployee !== null) {
                    $q->orWhere('hiring_manager_id', $selfEmployee->id);
                }
            });
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return $query->where(function (Builder $q) use ($user, $selfEmployee): void {
                $q->where('department_id', $user->department_id);
                if ($selfEmployee !== null) {
                    $q->orWhere('hiring_manager_id', $selfEmployee->id);
                }
            });
        }

        if ($selfEmployee !== null) {
            return $query->where(function (Builder $q) use ($selfEmployee): void {
                $q->where('hiring_manager_id', $selfEmployee->id)
                    ->orWhereHas('candidates.interviews', fn (Builder $iq) => $iq->where('interviewer_id', $selfEmployee->id));
            });
        }

        return $query->whereRaw('1 = 0');
    }

    /** @return Builder<Candidate> */
    private function scopedCandidatesQuery(User $user): Builder
    {
        $query = Candidate::query();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return $query;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $selfEmployee = RoleAuthorization::resolveEmployee($user);

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            $aliases = Entity::matchingEntityIds($user->entity_id);

            return $query->where(function (Builder $q) use ($aliases, $selfEmployee): void {
                $q->whereHas('vacancy.department', fn (Builder $dq) => $dq->whereIn('entity_id', $aliases));
                if ($selfEmployee !== null) {
                    $q->orWhereHas('vacancy', fn (Builder $vq) => $vq->where('hiring_manager_id', $selfEmployee->id))
                        ->orWhereHas('interviews', fn (Builder $iq) => $iq->where('interviewer_id', $selfEmployee->id));
                }
            });
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return $query->where(function (Builder $q) use ($user, $selfEmployee): void {
                $q->whereHas('vacancy', fn (Builder $vq) => $vq->where('department_id', $user->department_id));
                if ($selfEmployee !== null) {
                    $q->orWhereHas('vacancy', fn (Builder $vq) => $vq->where('hiring_manager_id', $selfEmployee->id))
                        ->orWhereHas('interviews', fn (Builder $iq) => $iq->where('interviewer_id', $selfEmployee->id));
                }
            });
        }

        if ($selfEmployee !== null) {
            return $query->where(function (Builder $q) use ($selfEmployee): void {
                $q->whereHas('vacancy', fn (Builder $vq) => $vq->where('hiring_manager_id', $selfEmployee->id))
                    ->orWhereHas('interviews', fn (Builder $iq) => $iq->where('interviewer_id', $selfEmployee->id));
            });
        }

        return $query->whereRaw('1 = 0');
    }

    private function canAccessCandidate(User $user, Candidate $candidate): bool
    {
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        return $this->scopedCandidatesQuery($user)->whereKey($candidate->id)->exists();
    }

    private function canManageCandidateWorkflow(User $user, Candidate $candidate): bool
    {
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        $candidate->loadMissing('vacancy.department');
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        if ($selfEmployee !== null && $candidate->vacancy && (int) $candidate->vacancy->hiring_manager_id === (int) $selfEmployee->id) {
            return true;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null && $candidate->vacancy) {
            return (int) $candidate->vacancy->department_id === (int) $user->department_id;
        }
        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null && $candidate->vacancy?->department) {
            return Entity::sameEntity((string) $candidate->vacancy->department->entity_id, (string) $user->entity_id);
        }

        return false;
    }

    private function normalizeVacancyStatus(?string $status): string
    {
        return match (strtoupper(trim((string) $status))) {
            'ACTIVE' => 'Active',
            'CLOSED' => 'Closed',
            'ON HOLD', 'ON_HOLD' => 'On Hold',
            default => $status ?: 'Active',
        };
    }

    private function normalizeCandidateStatus(?string $status): string
    {
        $raw = trim((string) $status);
        $map = [
            'APPLICATION_INITIATED' => 'Application Initiated',
            'SHORTLISTED' => 'Shortlisted',
            'INTERVIEW_SCHEDULED' => 'Interview Scheduled',
            'INTERVIEW_PASSED' => 'Interview Passed',
            'INTERVIEW_FAILED' => 'Interview Failed',
            'JOB_OFFERED' => 'Job Offered',
            'OFFER_ACCEPTED' => 'Offer Accepted',
            'OFFER_DECLINED' => 'Offer Declined',
            'REJECTED' => 'Rejected',
            'HIRED' => 'Hired',
        ];
        $upper = strtoupper(str_replace(' ', '_', $raw));

        return $map[$upper] ?? $raw;
    }

    private function authorizeAdminOrHr(Request $request): void
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Unauthorized.');
    }

    private function presentVacancy(JobVacancy $v): array
    {
        return [
            'id' => $v->id,
            'requisitionId' => $v->requisition_id,
            'title' => $v->title,
            'jobTitleId' => $v->job_title_id,
            'jobTitleName' => $v->jobTitle?->title,
            'departmentId' => $v->department_id,
            'departmentName' => $v->department?->name,
            'hiringManagerId' => $v->hiring_manager_id,
            'hiringManagerName' => $v->hiringManager?->full_name,
            'positionsCount' => $v->positions_count,
            'description' => $v->description,
            'status' => $this->normalizeVacancyStatus($v->status),
            'candidateCount' => $v->candidates_count ?? 0,
            'createdAt' => $v->created_at?->toISOString(),
        ];
    }

    private function presentInterview(CandidateInterview $i): array
    {
        return [
            'id' => $i->id,
            'candidateId' => $i->candidate_id,
            'title' => $i->interview_title,
            'interviewTitle' => $i->interview_title,
            'interviewStage' => (int) ($i->interview_stage ?? 1),
            'interviewMode' => $i->interview_mode ?: ((int) ($i->interview_stage ?? 1) === 2 ? 'Virtual Competency' : 'Physical Technical'),
            'interviewerId' => $i->interviewer_id,
            'interviewerName' => $i->interviewer?->full_name,
            'scheduledDate' => $i->scheduled_date?->format('Y-m-d'),
            'scheduledTime' => $i->scheduled_time,
            'result' => $i->result,
            'isHistorical' => (bool) ($i->is_historical ?? false),
            'notes' => $i->notes,
        ];
    }

    private function presentCandidate(Candidate $c): array
    {
        return [
            'id' => $c->id,
            'vacancyId' => $c->vacancy_id,
            'vacancyTitle' => $c->vacancy?->title,
            'departmentName' => $c->vacancy?->department?->name,
            'firstName' => $c->first_name,
            'lastName' => $c->last_name,
            'fullName' => $c->full_name,
            'email' => $c->email,
            'phone' => $c->phone,
            'resumeUrl' => $c->resume_url,
            'status' => $this->normalizeCandidateStatus($c->status),
            'notes' => $c->notes,
            'appliedDate' => $c->applied_date->format('Y-m-d'),
            'interviews' => $c->relationLoaded('interviews') ? $c->interviews->map(fn (CandidateInterview $i) => $this->presentInterview($i)) : [],
            'histories' => $c->relationLoaded('histories') ? $c->histories->map(fn (CandidateHistory $h) => [
                'id' => $h->id,
                'action' => $h->action,
                'performer' => $h->performer?->name,
                'notes' => $h->notes,
                'timestamp' => $h->created_at->toISOString(),
            ]) : [],
        ];
    }
}
