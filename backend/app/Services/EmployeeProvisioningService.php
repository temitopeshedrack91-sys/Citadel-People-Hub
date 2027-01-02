<?php

namespace App\Services;

use App\Models\Candidate;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\IdentityLink;
use App\Models\LeavePolicy;
use App\Models\OnboardingChecklistTemplate;
use App\Models\OnboardingJourney;
use App\Models\RegistrationInvitation;
use App\Models\User;
use App\Repositories\LeaveRepository;
use App\Support\RoleAuthorization;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Guarantees every self-registered workspace user has an authoritative Employee
 * dossier, default entity/department placement, staff code, and leave balances
 * so self-service modules (Profile, Avatar, Claims, Leave, Attendance) work immediately.
 */
class EmployeeProvisioningService
{
    /**
     * Ensure an Employee record exists for a user registering an account.
     * Links to an existing Employee by email if present; otherwise provisions one.
     */
    public static function ensureForRegisteredUser(
        User $user,
        bool $createIdentityLink = true,
        ?string $preferredEntityId = null,
        ?int $preferredDepartmentId = null,
        ?string $preferredJobTitle = null,
    ): Employee {
        return DB::transaction(function () use ($user, $createIdentityLink, $preferredEntityId, $preferredDepartmentId, $preferredJobTitle): Employee {
            $email = strtolower(trim((string) $user->email));
            $employee = RoleAuthorization::resolveEmployee($user);

            if ($employee === null) {
                $entity = null;
                if (! empty($preferredEntityId)) {
                    $resolvedEntityId = Entity::resolveStoredEntityId($preferredEntityId);
                    $entity = $resolvedEntityId ? Entity::query()->whereKey($resolvedEntityId)->first() : null;
                }
                if ($entity === null) {
                    $entity = Entity::query()
                        ->where('is_active', true)
                        ->orderByRaw("CASE WHEN UPPER(short_code) = 'CGCC' THEN 0 ELSE 1 END")
                        ->orderBy('name')
                        ->first();
                }

                if ($entity === null) {
                    $entity = Entity::create([
                        'id' => 'entity-cgcc',
                        'name' => 'Citadel Global Community Church (CGCC)',
                        'short_code' => 'CGCC',
                        'is_active' => true,
                    ]);
                }

                $department = null;
                if ($preferredDepartmentId !== null) {
                    $department = Department::query()
                        ->whereKey($preferredDepartmentId)
                        ->whereIn('entity_id', Entity::matchingEntityIds($entity->id))
                        ->first();
                }
                if ($department === null) {
                    $department = Department::query()
                        ->whereIn('entity_id', Entity::matchingEntityIds($entity->id))
                        ->where('is_active', true)
                        ->orderBy('name')
                        ->first();
                }

                if ($department === null) {
                    $department = Department::create([
                        'entity_id' => $entity->id,
                        'name' => 'General Operations',
                        'code' => strtoupper((string) $entity->short_code).'-GEN',
                        'is_active' => true,
                    ]);
                }

                $requestedStaffId = trim((string) ($user->staff_id ?? ''));
                $staffId = ($requestedStaffId !== '' && ! Employee::query()->where('staff_id', $requestedStaffId)->exists())
                    ? $requestedStaffId
                    : self::generateUniqueStaffId((string) ($entity->short_code ?: 'CGCC'), (int) $user->id);
                [$firstName, $lastName] = self::splitFullName((string) $user->name);

                $employee = Employee::create([
                    'staff_id' => $staffId,
                    'full_name' => trim((string) $user->name) ?: 'Citadel Staff',
                    'first_name' => $firstName,
                    'last_name' => $lastName,
                    'email' => $email,
                    'entity_id' => $entity->id,
                    'department_id' => $department->id,
                    'job_title' => $preferredJobTitle ?: ($user->job_title ?: 'Staff Member'),
                    'employment_type' => 'Full-Time',
                    'employment_date' => now()->toDateString(),
                    'contract_status' => 'Probation',
                    'status' => 'Active',
                ]);
            }

            $userUpdates = [];
            if (empty($user->staff_id)) {
                $userUpdates['staff_id'] = $employee->staff_id;
            }
            if (empty($user->entity_id) && ! empty($employee->entity_id)) {
                $userUpdates['entity_id'] = $employee->entity_id;
            }
            if (empty($user->department_id) && ! empty($employee->department_id)) {
                $userUpdates['department_id'] = $employee->department_id;
            }
            if (empty($user->job_title) && ! empty($employee->job_title)) {
                $userUpdates['job_title'] = $employee->job_title;
            }
            if ($userUpdates !== []) {
                $user->forceFill($userUpdates)->save();
            }

            if ($createIdentityLink) {
                IdentityLink::query()->firstOrCreate(
                    [
                        'user_id' => $user->id,
                        'provider' => 'local',
                    ],
                    [
                        'employee_id' => $employee->id,
                        'provider_user_id' => (string) $user->id,
                        'status' => IdentityLink::STATUS_VERIFIED,
                        'verification_method' => 'corporate_email_match',
                        'verification_evidence' => $email,
                        'verified_at' => now(),
                        'last_verified_at' => now(),
                    ]
                );
            }

            self::seedDefaultLeaveBalances($employee);

            return $employee;
        });
    }

    /**
     * Self-heals already-registered EMPLOYEE accounts that have no staff_id and no linked
     * Employee dossier (e.g. accounts registered prior to auto-provisioning) without touching
     * intentionally unlinked SYSTEM_ADMIN accounts or pre-linked IdentityLink fixtures.
     */
    public static function ensureForEmployeeUserIfMissing(User $user): ?Employee
    {
        $existing = RoleAuthorization::resolveEmployee($user);
        if ($existing !== null) {
            return $existing;
        }

        if (
            strtoupper(trim((string) $user->role)) === 'EMPLOYEE'
            && empty($user->staff_id)
            && $user->is_active
            && ($user->registration_status ?? 'active') === 'active'
        ) {
            return self::ensureForRegisteredUser($user, true);
        }

        return null;
    }

    private static function generateUniqueStaffId(string $prefix, int $userId): string
    {
        $cleanPrefix = preg_replace('/[^A-Z0-9]/', '', strtoupper($prefix)) ?: 'CGCC';
        $candidate = sprintf('%s-USR-%03d', $cleanPrefix, max(1, $userId));
        $suffix = 1;
        while (Employee::query()->where('staff_id', $candidate)->exists()) {
            $candidate = sprintf('%s-USR-%03d-%d', $cleanPrefix, max(1, $userId), $suffix);
            $suffix++;
        }

        return $candidate;
    }

    /**
     * @return array{0: string, 1: string}
     */
    private static function splitFullName(string $fullName): array
    {
        $clean = trim(preg_replace('/\s+/', ' ', $fullName) ?? '');
        if ($clean === '') {
            return ['Citadel', 'Staff'];
        }
        $parts = explode(' ', $clean, 2);
        $first = $parts[0];
        $last = isset($parts[1]) && trim($parts[1]) !== '' ? trim($parts[1]) : 'Staff';

        return [$first, $last];
    }

    /**
     * REC-01: Unified hiring provisioning pipeline for ATS Candidates transitioned to Hired.
     *
     * Provisions an authoritative Employee dossier (with entity-specific staff ID, leave balances,
     * optional HR registration invitation & welcome email) plus a complete 90-day OnboardingJourney
     * with entity/category-matched template, 7 compliance documents, 4 orientation checks,
     * explicit Employee self-service tasks (ONB-03), and stable teamRosterIds (ONB-02).
     *
     * @return array{employee: Employee, journey: ?OnboardingJourney, invitationToken: ?string}
     */
    public static function provisionFromCandidateHire(Candidate $candidate, User $actor): array
    {
        return DB::transaction(function () use ($candidate, $actor): array {
            $candidate->loadMissing(['vacancy.department.entity', 'vacancy.hiringManager']);

            $department = $candidate->vacancy?->department
                ?? Department::query()->where('is_active', true)->orderBy('id')->first();
            $entity = $department?->entity
                ?? Entity::query()->where('is_active', true)->orderBy('id')->first();
            $manager = $candidate->vacancy?->hiringManager;

            $email = strtolower(trim((string) $candidate->email));
            $employee = Employee::query()
                ->whereRaw('LOWER(email) = ?', [$email])
                ->first();

            if ($employee === null) {
                $prefix = preg_replace('/[^A-Z0-9]/', '', strtoupper((string) ($entity?->short_code ?: 'CIT'))) ?: 'CIT';
                $sequence = Employee::query()->where('staff_id', 'like', "{$prefix}-HIRE-%")->count() + 1;
                $staffId = sprintf('%s-HIRE-%04d', $prefix, $sequence);
                while (Employee::query()->where('staff_id', $staffId)->exists()) {
                    $sequence++;
                    $staffId = sprintf('%s-HIRE-%04d', $prefix, $sequence);
                }

                $employee = Employee::create([
                    'staff_id' => $staffId,
                    'full_name' => trim($candidate->first_name.' '.$candidate->last_name),
                    'first_name' => $candidate->first_name,
                    'last_name' => $candidate->last_name,
                    'email' => $email,
                    'phone' => $candidate->phone ?? '',
                    'entity_id' => $entity?->id,
                    'department_id' => $department?->id,
                    'work_country' => $entity?->country_code ?: 'NG',
                    'payroll_currency' => $entity?->currency ?: 'NGN',
                    'job_title' => $candidate->vacancy?->title ?? 'New Hire',
                    'employment_type' => 'Full-Time',
                    'employment_date' => now()->toDateString(),
                    'manager_id' => $manager?->id ? (string) $manager->id : null,
                    'manager_name' => $manager?->full_name,
                    'contract_status' => 'Probation',
                    'status' => 'Probation',
                    'notes' => "Provisioned from ATS Candidate #{$candidate->id}.",
                ]);
            }

            // Seed entity/country leave balances via authoritative policy resolver
            self::seedDefaultLeaveBalances($employee);

            // Issue single-use HR registration invitation if no User account exists yet
            $invitationToken = null;
            $existingUser = User::query()->whereRaw('LOWER(email) = ?', [$email])->first();
            if ($existingUser === null && $email !== '') {
                $invitationToken = Str::random(48);
                RegistrationInvitation::create([
                    'email' => $email,
                    'token_hash' => hash('sha256', $invitationToken),
                    'entity_id' => $employee->entity_id,
                    'department_id' => $employee->department_id,
                    'role' => 'EMPLOYEE',
                    'job_title' => $employee->job_title,
                    'invited_by' => $actor->id,
                    'expires_at' => now()->addHours((int) config('auth.registration.invite_ttl_hours', 72)),
                ]);
            }

            // Provision complete OnboardingJourney with 7 docs, 4 orientation checks, and Employee self-service tasks
            $journey = null;
            $hasActiveJourney = OnboardingJourney::query()
                ->where('employee_record_id', $employee->id)
                ->get()
                ->contains(fn (OnboardingJourney $j) => in_array(
                    strtolower((string) ($j->journey_data['status'] ?? '')),
                    ['in progress', 'pre-onboarding'],
                    true
                ));

            if (! $hasActiveJourney) {
                $template = self::resolveBestOnboardingTemplate($entity, $department);
                $rawTasks = $template ? array_values($template->task_data ?? []) : [];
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

                $tasks = self::ensureEmployeeSelfServiceTasks($tasks);
                $managerName = $employee->supervisor?->full_name ?? $employee->manager_name ?? '';
                $probationMonths = max(1, (int) ($entity?->probation_months ?? 3));

                $journey = OnboardingJourney::create([
                    'employee_record_id' => $employee->id,
                    'probation_status' => 'in_probation',
                    'probation_end_date' => now()->addMonthsNoOverflow($probationMonths)->toDateString(),
                    'journey_data' => [
                        'employeeId' => (string) $employee->id,
                        'employeeName' => $employee->full_name,
                        'staffId' => $employee->staff_id,
                        'jobTitle' => $employee->job_title,
                        'entityId' => $entity?->id,
                        'entityName' => $entity?->name ?? '',
                        'departmentName' => $department?->name ?? '',
                        'startDate' => now()->toDateString(),
                        'probationMonths' => $probationMonths,
                        'checklistId' => $template?->id,
                        'checklistTitle' => $template?->title ?? 'Standard Citadel Onboarding',
                        'avatarUrl' => $employee->profile_photo,
                        'mentorName' => $managerName,
                        'mentorBuddyName' => '',
                        'overallProgressPercent' => 0,
                        'status' => 'Pre-Onboarding',
                        'tasks' => $tasks,
                        'requiredDocuments' => self::defaultRequiredDocuments(),
                        'orientationItems' => self::defaultOrientationItems(),
                        'teamRoster' => [
                            'managerName' => $managerName,
                            'pccmOfficerName' => $actor->name,
                            'itLeadName' => '',
                            'financeLeadName' => '',
                            'mentorBuddyName' => '',
                        ],
                        'teamRosterIds' => [
                            'managerEmployeeId' => $manager?->id ? (int) $manager->id : null,
                            'pccmOfficerUserId' => (int) $actor->id,
                            'itLeadEmployeeId' => null,
                            'financeLeadEmployeeId' => null,
                            'mentorBuddyEmployeeId' => null,
                        ],
                    ],
                    'version' => 1,
                ]);
            }

            return [
                'employee' => $employee,
                'journey' => $journey,
                'invitationToken' => $invitationToken,
            ];
        });
    }

    /**
     * Match the best onboarding template for an entity/department rather than picking an arbitrary global row.
     */
    public static function resolveBestOnboardingTemplate(?Entity $entity, ?Department $department): ?OnboardingChecklistTemplate
    {
        $templates = OnboardingChecklistTemplate::query()->latest()->get();
        if ($templates->isEmpty()) {
            return null;
        }

        $deptName = strtolower(trim((string) ($department?->name ?? '')));
        $entityCode = strtolower(trim((string) ($entity?->short_code ?? '')));

        // 1. Match department category (ICT, Operations, Pastoral, Legal)
        foreach ($templates as $tpl) {
            $cat = strtolower((string) $tpl->category);
            if ($deptName !== '' && (
                (str_contains($deptName, 'ict') && str_contains($cat, 'ict')) ||
                (str_contains($deptName, 'facilit') && str_contains($cat, 'operations')) ||
                (str_contains($deptName, 'legal') && str_contains($cat, 'legal')) ||
                (str_contains($deptName, 'ministry') && str_contains($cat, 'pastoral'))
            )) {
                return $tpl;
            }
        }

        // 2. Match entity short code in title/audience
        if ($entityCode !== '') {
            foreach ($templates as $tpl) {
                if (str_contains(strtolower($tpl->title.' '.$tpl->target_audience), $entityCode)) {
                    return $tpl;
                }
            }
        }

        // 3. Fallback to General template, then latest
        return $templates->first(fn (OnboardingChecklistTemplate $t) => strtolower((string) $t->category) === 'general')
            ?? $templates->first();
    }

    /**
     * ONB-03: Ensure every onboarding journey includes explicit Employee self-service tasks.
     *
     * @param  array<int, array<string, mixed>>  $tasks
     * @return array<int, array<string, mixed>>
     */
    public static function ensureEmployeeSelfServiceTasks(array $tasks): array
    {
        $hasEmployeeTask = collect($tasks)->contains(
            fn (array $t) => strtolower((string) ($t['assignedRole'] ?? '')) === 'employee'
        );
        if ($hasEmployeeTask) {
            return $tasks;
        }

        $order = count($tasks);
        $selfServiceTasks = [
            [
                'id' => (string) Str::uuid(),
                'order' => ++$order,
                'title' => 'Acknowledge Staff Handbook & Code of Conduct',
                'description' => 'Read and acknowledge the Citadel Employee Handbook and workplace conduct guidelines.',
                'department' => 'PCCM',
                'timeline' => 'Day 1',
                'assignedRole' => 'Employee',
                'responsibleRole' => 'New Hire',
                'dueDate' => 'Day 1',
                'dependsOnTaskIds' => [],
                'isCompleted' => false,
                'completedAt' => null,
            ],
            [
                'id' => (string) Str::uuid(),
                'order' => ++$order,
                'title' => 'Complete Personal Bio-Data & Emergency Contact Profile',
                'description' => 'Verify personal address, next of kin, emergency contact, and bank/pension details in Self-Service.',
                'department' => 'PCCM',
                'timeline' => 'Week 1',
                'assignedRole' => 'Employee',
                'responsibleRole' => 'New Hire',
                'dueDate' => 'Week 1',
                'dependsOnTaskIds' => [],
                'isCompleted' => false,
                'completedAt' => null,
            ],
            [
                'id' => (string) Str::uuid(),
                'order' => ++$order,
                'title' => 'Submit Personal Compliance Documents',
                'description' => 'Upload signed guarantor forms, academic credentials, and identification documents for HR verification.',
                'department' => 'PCCM',
                'timeline' => 'Week 1',
                'assignedRole' => 'Employee',
                'responsibleRole' => 'New Hire',
                'dueDate' => 'Week 1',
                'dependsOnTaskIds' => [],
                'isCompleted' => false,
                'completedAt' => null,
            ],
        ];

        return array_merge($tasks, $selfServiceTasks);
    }

    /** @return array<int, array<string, mixed>> */
    public static function defaultRequiredDocuments(): array
    {
        return [
            ['id' => 'doc-bio', 'name' => 'Employee Bio-Data Form', 'isSubmitted' => false],
            ['id' => 'doc-emg', 'name' => 'Emergency Contact Information', 'isSubmitted' => false],
            ['id' => 'doc-ben', 'name' => 'Benefits Enrollment Paperwork (HMO / Pension)', 'isSubmitted' => false],
            ['id' => 'doc-pay', 'name' => 'Payroll & Bank Account Details', 'isSubmitted' => false],
            ['id' => 'doc-hbk', 'name' => 'Employee Handbook featuring all company policies', 'isSubmitted' => false],
            ['id' => 'doc-sop', 'name' => 'Standard Operating Procedure (SOP) manual', 'isSubmitted' => false],
            [
                'id' => 'doc-nda',
                'name' => 'Non-disclosure agreement, non-compete, or confidentiality agreement',
                'isSubmitted' => false,
                'isConditional' => true,
                'conditionNote' => 'Conditional (if applicable): Required for roles with access to confidential, proprietary, or financial data.',
            ],
        ];
    }

    /** @return array<int, array<string, mixed>> */
    public static function defaultOrientationItems(): array
    {
        return [
            ['id' => 'ori-tour', 'name' => 'Show new hires office space, parking spots & break room', 'isCompleted' => false],
            ['id' => 'ori-id', 'name' => 'Create Employee ID & Biometric Access Pass', 'isCompleted' => false],
            ['id' => 'ori-desk', 'name' => 'Set up work space, computer, phone, and supplies', 'isCompleted' => false],
            ['id' => 'ori-gift', 'name' => 'Place Citadel Welcome Gift (Swag Mug, T-Shirt, Stationery) on desk', 'isCompleted' => false],
        ];
    }

    private static function seedDefaultLeaveBalances(Employee $employee): void
    {
        $year = (int) now()->year;
        $employee->loadMissing('entity');
        $country = $employee->work_country ?: $employee->entity?->country_code;
        $leaveRepo = app(LeaveRepository::class);
        $categoryIds = LeavePolicy::query()->where('is_active', true)->distinct()->pluck('leave_category_id');
        foreach ($categoryIds as $categoryId) {
            $policy = $leaveRepo->resolveEffectivePolicy((int) $categoryId, $employee->entity_id, $country, "{$year}-01-01");
            if ($policy === null) {
                continue;
            }
            EmployeeLeaveBalance::query()->firstOrCreate(
                [
                    'employee_id' => $employee->id,
                    'leave_category_id' => (int) $categoryId,
                    'year' => $year,
                ],
                [
                    'total_days' => (float) $policy->days_allowed,
                    'used_days' => 0,
                    'pending_days' => 0,
                    'remaining_days' => (float) $policy->days_allowed,
                ]
            );
        }
    }
}
