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
use App\Models\OnboardingChecklistTemplate;
use App\Models\OnboardingJourney;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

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
        abort_unless(RoleAuthorization::canonical($request->user()->role) !== 'VIEWER', 403, 'View-only users cannot access recruitment vacancies.');
        $query = JobVacancy::query()->with(['jobTitle', 'department', 'hiringManager'])->withCount('candidates');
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
        ]);

        $vacancy = DB::transaction(function () use ($request, $data) {
            $vacancy = JobVacancy::create([
                'requisition_id' => $data['requisitionId'] ?? null,
                'title' => $data['title'],
                'job_title_id' => $data['jobTitleId'] ?? null,
                'department_id' => $data['departmentId'] ?? null,
                'hiring_manager_id' => $data['hiringManagerId'] ?? null,
                'positions_count' => $data['positionsCount'] ?? 1,
                'description' => $data['description'] ?? null,
                'status' => $data['status'] ?? 'Active',
            ]);

            AuditLogger::record($request, 'Recruitment', 'Created Job Vacancy', (string) $vacancy->id, $vacancy->title, null, $vacancy->status);

            return $vacancy;
        });

        return response()->json(['data' => $this->presentVacancy($vacancy->load(['jobTitle', 'department', 'hiringManager'])->loadCount('candidates'))], 201);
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
        ]);

        $jobVacancy = DB::transaction(function () use ($request, $jobVacancy, $data) {
            $previousStatus = $jobVacancy->status;
            $jobVacancy->update([
                'title' => $data['title'] ?? $jobVacancy->title,
                'job_title_id' => array_key_exists('jobTitleId', $data) ? $data['jobTitleId'] : $jobVacancy->job_title_id,
                'department_id' => array_key_exists('departmentId', $data) ? $data['departmentId'] : $jobVacancy->department_id,
                'hiring_manager_id' => array_key_exists('hiringManagerId', $data) ? $data['hiringManagerId'] : $jobVacancy->hiring_manager_id,
                'positions_count' => $data['positionsCount'] ?? $jobVacancy->positions_count,
                'description' => array_key_exists('description', $data) ? $data['description'] : $jobVacancy->description,
                'status' => $data['status'] ?? $jobVacancy->status,
            ]);

            AuditLogger::record($request, 'Recruitment', 'Updated Job Vacancy', (string) $jobVacancy->id, $jobVacancy->title, $previousStatus, $jobVacancy->status);

            return $jobVacancy;
        });

        return response()->json(['data' => $this->presentVacancy($jobVacancy->load(['jobTitle', 'department', 'hiringManager'])->loadCount('candidates'))]);
    }

    // ==========================================
    // Candidates & Pipeline
    // ==========================================

    public function candidates(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $query = Candidate::query()->with(['vacancy.department', 'interviews.interviewer']);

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
        $this->authorizeAdminOrHr($request);

        return response()->json([
            'data' => $this->presentCandidate($candidate->load(['vacancy.department', 'interviews.interviewer', 'histories.performer'])),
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
        $this->authorizeAdminOrHr($request);

        $data = $request->validate([
            'status' => ['required', Rule::in(self::VALID_STATUSES)],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $newStatus = $data['status'];
        $provisioned = ['employeeId' => null, 'journeyId' => null];

        $candidate = DB::transaction(function () use ($request, $candidate, $newStatus, $data, &$provisioned) {
            $user = $request->user();
            $lockedCandidate = Candidate::query()->with(['vacancy.department', 'vacancy.hiringManager'])->lockForUpdate()->findOrFail($candidate->id);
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

            $lockedCandidate->update([
                'status' => $newStatus,
            ]);

            CandidateHistory::create([
                'candidate_id' => $lockedCandidate->id,
                'action' => strtoupper($newStatus),
                'performed_by' => $user->id,
                'notes' => $data['notes'] ?? null,
            ]);

            AuditLogger::record($request, 'Recruitment', "Candidate {$newStatus}", (string) $lockedCandidate->id, $lockedCandidate->full_name, $currentStatus, $newStatus);

            if ($newStatus === 'Hired') {
                $provisioned = $this->provisionEmployeeAndOnboarding($request, $lockedCandidate);
            }

            return $lockedCandidate;
        });

        $payload = $this->presentCandidate($candidate->load(['vacancy.department', 'histories.performer', 'interviews.interviewer']));
        if ($provisioned['employeeId'] !== null) {
            $payload['provisionedEmployeeId'] = $provisioned['employeeId'];
        }
        if ($provisioned['journeyId'] !== null) {
            $payload['provisionedJourneyId'] = $provisioned['journeyId'];
        }

        return response()->json(['data' => $payload]);
    }

    public function scheduleInterview(Request $request, Candidate $candidate): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        if (! $request->filled('interviewTitle') && $request->filled('title')) {
            $request->merge(['interviewTitle' => $request->input('title')]);
        }

        $data = $request->validate([
            'interviewTitle' => ['required', 'string', 'max:180'],
            'interviewerId' => ['nullable', 'exists:employees,id'],
            'scheduledDate' => ['required', 'date_format:Y-m-d', 'after_or_equal:today'],
            'scheduledTime' => ['nullable', 'string', 'max:20'],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $interview = DB::transaction(function () use ($request, $candidate, $data) {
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
                'interviewer_id' => $data['interviewerId'] ?? null,
                'scheduled_date' => $data['scheduledDate'],
                'scheduled_time' => $data['scheduledTime'] ?? null,
                'notes' => $data['notes'] ?? null,
                'result' => 'Pending',
            ]);

            $lockedCandidate->update(['status' => 'Interview Scheduled']);

            CandidateHistory::create([
                'candidate_id' => $lockedCandidate->id,
                'action' => 'INTERVIEW SCHEDULED',
                'performed_by' => $user->id,
                'notes' => "Interview scheduled for {$data['scheduledDate']}: {$data['interviewTitle']}",
            ]);

            AuditLogger::record($request, 'Recruitment', 'Scheduled Interview', (string) $interview->id, "{$data['interviewTitle']} for {$candidate->full_name}", null, 'Pending');

            return $interview;
        });

        return response()->json(['data' => $this->presentInterview($interview->load('interviewer'))], 201);
    }

    public function updateInterviewResult(Request $request, CandidateInterview $candidateInterview): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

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
                'notes' => "Interview '{$candidateInterview->interview_title}' marked as {$data['result']}.",
            ]);

            AuditLogger::record($request, 'Recruitment', "Interview {$data['result']}", (string) $lockedInterview->id, $lockedInterview->interview_title, 'Pending', $data['result']);

            return $lockedInterview;
        });

        return response()->json(['data' => $this->presentInterview($updated->load('interviewer'))]);
    }

    private function provisionEmployeeAndOnboarding(Request $request, Candidate $candidate): array
    {
        $existingEmployee = Employee::query()
            ->whereRaw('LOWER(email) = ?', [strtolower($candidate->email)])
            ->first();

        $department = $candidate->vacancy?->department ?? Department::query()->first();
        $entity = $department?->entity ?? Entity::query()->first();
        $manager = $candidate->vacancy?->hiringManager;

        if ($existingEmployee === null) {
            $sequence = Employee::query()->count() + 1;
            $staffId = 'CGCC-HIRE-'.str_pad((string) $sequence, 4, '0', STR_PAD_LEFT);
            while (Employee::query()->where('staff_id', $staffId)->exists()) {
                $sequence++;
                $staffId = 'CGCC-HIRE-'.str_pad((string) $sequence, 4, '0', STR_PAD_LEFT);
            }

            $existingEmployee = Employee::create([
                'staff_id' => $staffId,
                'full_name' => trim($candidate->first_name.' '.$candidate->last_name),
                'first_name' => $candidate->first_name,
                'last_name' => $candidate->last_name,
                'email' => $candidate->email,
                'phone' => $candidate->phone ?? '',
                'entity_id' => $entity?->id,
                'department_id' => $department?->id,
                'job_title' => $candidate->vacancy?->title ?? 'New Hire',
                'employment_type' => 'Full-time',
                'employment_date' => now()->toDateString(),
                'manager_id' => $manager?->id,
                'manager_name' => $manager?->full_name,
                'contract_status' => 'Probation',
                'status' => 'Probation',
                'notes' => "Provisioned from ATS Candidate #{$candidate->id}.",
            ]);

            AuditLogger::record($request, 'Employees', 'Provisioned Employee from Hire', (string) $existingEmployee->id, $existingEmployee->full_name, null, 'Probation');
            RealtimeEventService::publish('employees', 'INSERT', (string) $existingEmployee->id, [
                'employeeId' => $existingEmployee->id,
                'fullName' => $existingEmployee->full_name,
            ], (int) $request->user()->id);
        }

        $journeyId = null;
        $hasActiveJourney = OnboardingJourney::query()
            ->where('employee_record_id', $existingEmployee->id)
            ->get()
            ->contains(fn (OnboardingJourney $j) => in_array(strtolower((string) ($j->journey_data['status'] ?? '')), ['in progress', 'pre-onboarding'], true));

        if (! $hasActiveJourney) {
            $template = OnboardingChecklistTemplate::query()->latest()->first();
            if ($template !== null) {
                $rawTasks = array_values($template->task_data ?? []);
                $idMap = [];
                foreach ($rawTasks as $index => $task) {
                    $oldId = (string) ($task['id'] ?? "idx-{$index}");
                    $idMap[$oldId] = (string) Str::uuid();
                }

                $tasks = collect($rawTasks)->map(function (array $task, int $index) use ($idMap): array {
                    $oldId = (string) ($task['id'] ?? "idx-{$index}");
                    $deps = [];
                    foreach ($task['dependsOnTaskIds'] ?? [] as $depId) {
                        $depKey = (string) $depId;
                        if (isset($idMap[$depKey]) && $idMap[$depKey] !== $idMap[$oldId]) {
                            $deps[] = $idMap[$depKey];
                        }
                    }

                    return [
                        ...$task,
                        'id' => $idMap[$oldId],
                        'order' => $index + 1,
                        'dependsOnTaskIds' => array_values(array_unique($deps)),
                        'isCompleted' => false,
                        'completedAt' => null,
                    ];
                })->all();

                $managerName = $existingEmployee->supervisor?->full_name ?? $existingEmployee->manager_name ?? '';
                $journey = OnboardingJourney::create([
                    'employee_record_id' => $existingEmployee->id,
                    'journey_data' => [
                        'employeeId' => (string) $existingEmployee->id,
                        'employeeName' => $existingEmployee->full_name,
                        'staffId' => $existingEmployee->staff_id,
                        'jobTitle' => $existingEmployee->job_title,
                        'entityName' => $entity?->name ?? '',
                        'departmentName' => $department?->name ?? '',
                        'startDate' => now()->toDateString(),
                        'checklistId' => $template->id,
                        'checklistTitle' => $template->title,
                        'avatarUrl' => $existingEmployee->profile_photo,
                        'mentorName' => $managerName,
                        'mentorBuddyName' => '',
                        'overallProgressPercent' => 0,
                        'status' => 'Pre-Onboarding',
                        'tasks' => $tasks,
                        'requiredDocuments' => [],
                        'orientationItems' => [],
                        'teamRoster' => [
                            'managerName' => $managerName,
                            'pccmOfficerName' => $request->user()->name,
                            'itLeadName' => '',
                            'financeLeadName' => '',
                            'mentorBuddyName' => '',
                        ],
                    ],
                    'version' => 1,
                ]);
                $journeyId = $journey->id;
                AuditLogger::record($request, 'Talent & Onboarding', 'Auto-created onboarding journey from Hire', $journey->id, $existingEmployee->full_name, null, 'Pre-Onboarding');
                RealtimeEventService::publish('onboarding_journeys', 'INSERT', $journey->id, [
                    'employeeId' => $existingEmployee->id,
                    'employeeName' => $existingEmployee->full_name,
                ], (int) $request->user()->id);
            }
        }

        return [
            'employeeId' => $existingEmployee->id,
            'journeyId' => $journeyId,
        ];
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
            'interviewerId' => $i->interviewer_id,
            'interviewerName' => $i->interviewer?->full_name,
            'scheduledDate' => $i->scheduled_date?->format('Y-m-d'),
            'scheduledTime' => $i->scheduled_time,
            'result' => $i->result,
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
