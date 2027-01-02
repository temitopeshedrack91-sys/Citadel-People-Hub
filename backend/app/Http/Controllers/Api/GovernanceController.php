<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLifecycleEvent;
use App\Models\Entity;
use App\Models\ProfileChangeRequest;
use App\Services\EmployeeHierarchyService;
use App\Services\EmployeeProvisioningService;
use App\Services\EmployeeUserSyncService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * Workbook Sheets 5 & 14 Governance API:
 * - Sheet 5: Staged employee profile change requests gated by mandatory HR approval.
 * - Sheet 14: Employee lifecycle transitions (Confirmation, Promotion, Transfer) with audit trail.
 */
class GovernanceController extends Controller
{
    /** @var array<int, string> */
    private const EMPLOYEE_EDITABLE_FIELDS = [
        'phone',
        'email',
        'address',
        'dateOfBirth',
        'gender',
        'maritalStatus',
        'nextOfKin',
        'nextOfKinName',
        'nextOfKinRelationship',
        'nextOfKinPhone',
        'nextOfKinAddress',
        'emergencyContact',
        'emergencyContactName',
        'emergencyContactRelationship',
        'emergencyContactPhone',
        'qualifications',
        'certifications',
        'bankName',
        'accountNumber',
        'accountName',
        'pfaName',
        'rsaPin',
        'hmoProvider',
        'hmoPlan',
        'profilePhoto',
        'profilePhotoUrl',
    ];

    /**
     * GET /api/v1/governance/profile-change-requests
     */
    public function indexProfileChanges(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot access profile change requests.');

        $query = ProfileChangeRequest::query()->latest('created_at');

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
            $query->where('employee_id', $selfEmployee !== null ? (int) $selfEmployee->id : -1);
        }

        return response()->json([
            'data' => $query->limit(200)->get()->map(fn (ProfileChangeRequest $item) => $this->presentProfileChange($item)),
        ]);
    }

    /**
     * POST /api/v1/governance/profile-change-requests
     */
    public function storeProfileChange(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot submit profile change requests.');

        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        if (! $isHr && ! $request->filled('employeeId')) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
            if ($selfEmployee !== null) {
                $request->merge(['employeeId' => $selfEmployee->id]);
            }
        } elseif (! $isHr) {
            $submittedId = $request->input('employeeId');
            if (! Employee::query()->whereKey($submittedId)->exists()) {
                $selfEmployee = RoleAuthorization::resolveEmployee($user)
                    ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
                if ($selfEmployee !== null) {
                    $request->merge(['employeeId' => $selfEmployee->id]);
                }
            }
        }

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'changes' => ['required', 'array', 'min:1'],
            'changes.*.fieldKey' => ['required', 'string', 'max:60'],
            'changes.*.fieldLabel' => ['sometimes', 'string', 'max:120'],
            'changes.*.oldValue' => ['nullable', 'string', 'max:250000'],
            'changes.*.newValue' => ['required', 'string', 'max:250000'],
            'reason' => ['required', 'string', 'min:3', 'max:2000'],
        ]);

        $employee = Employee::query()->findOrFail($data['employeeId']);
        $isSelf = ($user->staff_id !== null && $user->staff_id === $employee->staff_id)
            || (! empty($user->email) && ! empty($employee->email) && strtolower((string) $user->email) === strtolower((string) $employee->email));
        $isEntityBusinessHead = strtoupper(trim((string) $user->role)) === 'BUSINESS_HEAD'
            && ($user->entity_id ?? RoleAuthorization::resolveEmployee($user)?->entity_id) !== null
            && Entity::sameEntity($employee->entity_id, $user->entity_id ?? RoleAuthorization::resolveEmployee($user)?->entity_id);

        abort_unless($isHr || $isSelf || $isEntityBusinessHead, 403, 'You can only submit profile change requests for your own record or staff in your entity.');

        foreach ($data['changes'] as $change) {
            if (! $isHr && ! in_array($change['fieldKey'], self::EMPLOYEE_EDITABLE_FIELDS, true)) {
                abort(403, "Field '{$change['fieldKey']}' is HR-only and cannot be modified by employees (Sheet 5).");
            }
            $isPhotoField = in_array($change['fieldKey'], ['profilePhoto', 'profilePhotoUrl'], true);
            $newVal = trim((string) ($change['newValue'] ?? ''));
            if ($isPhotoField && $newVal !== '') {
                $isSafeUrl = preg_match('/^https?:\/\//i', $newVal) === 1
                    || preg_match('/^\/storage\/[^\s"\'<>]+$/i', $newVal) === 1
                    || preg_match('/^data:image\/(png|jpe?g|webp);base64,[a-z0-9+\/=\s]+$/i', $newVal) === 1;
                abort_unless($isSafeUrl, 422, 'Profile photo must be an https://, http://, /storage/, or PNG/JPEG/WebP image URL.');
            }
            if ($change['fieldKey'] === 'email' && $newVal !== '' && ! filter_var($newVal, FILTER_VALIDATE_EMAIL)) {
                abort(422, 'Please provide a valid email address.');
            }
            if (! $isPhotoField && mb_strlen((string) ($change['newValue'] ?? '')) > 1000) {
                abort(422, "Field '{$change['fieldKey']}' exceeds the maximum allowed length of 1000 characters.");
            }
        }

        $record = DB::transaction(function () use ($request, $user, $employee, $data, $isHr, $isSelf): ProfileChangeRequest {
            $autoApprove = $isHr && ! $isSelf;
            $status = $autoApprove ? 'APPROVED' : 'PENDING_HR_APPROVAL';
            $record = ProfileChangeRequest::create([
                'employee_id' => $employee->id,
                'employee_staff_id' => $employee->staff_id,
                'employee_name' => $employee->full_name,
                'requested_by_name' => $user->name,
                'requested_by_role' => strtoupper((string) $user->role),
                'changes' => $data['changes'],
                'reason' => trim($data['reason']),
                'status' => $status,
                'reviewed_by_name' => $autoApprove ? $user->name : null,
                'reviewed_at' => $autoApprove ? now() : null,
                'review_comments' => $autoApprove ? 'Applied directly by HR Super Admin.' : null,
            ]);

            if ($autoApprove) {
                $previousStaffId = $employee->staff_id;
                $previousEmail = $employee->email;
                $this->applyProfileChangesToEmployee($employee, $data['changes']);
                EmployeeUserSyncService::syncFromEmployee($employee->fresh(), $previousStaffId, $previousEmail);
            }

            AuditLogger::record(
                $request,
                'Employee Governance',
                $autoApprove ? 'Applied direct profile update' : 'Submitted staged profile change request',
                (string) $record->id,
                $employee->full_name,
                null,
                $status
            );
            RealtimeEventService::publish('profile_change_requests', 'INSERT', $record->id, [
                'employeeId' => $employee->id,
                'status' => $status,
            ], (int) $user->id);
            RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $user->id);

            return $record;
        });

        return response()->json(['data' => $this->presentProfileChange($record)], 201);
    }

    /**
     * PATCH /api/v1/governance/profile-change-requests/{profileChangeRequest}/review
     */
    public function reviewProfileChange(Request $request, ProfileChangeRequest $profileChangeRequest): JsonResponse
    {
        $user = $request->user();
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($user),
            403,
            'Only HR / Super Admin may approve or reject employee profile change requests (Sheet 5).'
        );

        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        abort_if(
            $selfEmployee !== null && (int) $selfEmployee->id === (int) $profileChangeRequest->employee_id,
            403,
            'You cannot approve or reject your own profile change request.'
        );

        $data = $request->validate([
            'decision' => ['required', Rule::in(['APPROVED', 'REJECTED'])],
            'comments' => ['nullable', 'string', 'max:2000'],
        ]);

        if ($data['decision'] === 'REJECTED' && trim((string) ($data['comments'] ?? '')) === '') {
            abort(422, 'Rejection comments are required when declining a profile change request.');
        }

        $updated = DB::transaction(function () use ($request, $profileChangeRequest, $data): ProfileChangeRequest {
            $record = ProfileChangeRequest::query()->lockForUpdate()->findOrFail($profileChangeRequest->id);
            abort_if($record->status !== 'PENDING_HR_APPROVAL', 409, 'Only pending profile change requests can be reviewed.');

            $employee = Employee::query()->lockForUpdate()->findOrFail($record->employee_id);
            $record->update([
                'status' => $data['decision'],
                'reviewed_by_name' => $request->user()->name,
                'reviewed_at' => now(),
                'review_comments' => isset($data['comments']) ? trim($data['comments']) : null,
            ]);

            if ($data['decision'] === 'APPROVED') {
                $previousStaffId = $employee->staff_id;
                $previousEmail = $employee->email;
                $this->applyProfileChangesToEmployee($employee, $record->changes ?? []);
                EmployeeUserSyncService::syncFromEmployee($employee->fresh(), $previousStaffId, $previousEmail);
            }

            AuditLogger::record(
                $request,
                'Employee Governance',
                "Profile change request {$data['decision']}",
                (string) $record->id,
                $employee->full_name,
                'PENDING_HR_APPROVAL',
                $data['decision']
            );
            RealtimeEventService::publish('profile_change_requests', 'UPDATE', $record->id, [
                'employeeId' => $employee->id,
                'status' => $data['decision'],
            ], (int) $request->user()->id);
            RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $request->user()->id);

            return $record->refresh();
        });

        return response()->json(['data' => $this->presentProfileChange($updated)]);
    }

    /**
     * GET /api/v1/governance/lifecycle-events
     */
    public function indexLifecycleEvents(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot access employee lifecycle events.');

        $query = EmployeeLifecycleEvent::query()->latest('created_at');

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $visibleIds = $this->scopedGovernanceEmployeeIds($user);
            $query->whereIn('employee_id', $visibleIds === [] ? [-1] : $visibleIds);
        }

        return response()->json([
            'data' => $query->limit(200)->get()->map(fn (EmployeeLifecycleEvent $item) => $this->presentLifecycleEvent($item)),
        ]);
    }

    /**
     * POST /api/v1/governance/lifecycle-events
     */
    public function storeLifecycleEvent(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($user) || RoleAuthorization::isSupervisor($user),
            403,
            'Only HR or authorized supervisors may initiate employee lifecycle events.'
        );

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'eventType' => ['required', Rule::in(['CONFIRMATION', 'PROMOTION', 'TRANSFER', 'SUSPENSION'])],
            'triggerReason' => ['required', 'string', 'min:3', 'max:255'],
            'details' => ['nullable', 'array'],
        ]);

        $employee = Employee::query()->findOrFail($data['employeeId']);
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            abort_if(
                $selfEmployee !== null && (int) $selfEmployee->id === (int) $employee->id,
                403,
                'Supervisors cannot initiate lifecycle events for themselves.'
            );
            $subordinateIds = $selfEmployee !== null
                ? app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id)
                : [];
            abort_unless(in_array((int) $employee->id, $subordinateIds, true), 403, 'Employee is outside your supervisory reporting line.');
        }

        $record = DB::transaction(function () use ($request, $user, $employee, $data): EmployeeLifecycleEvent {
            $record = EmployeeLifecycleEvent::create([
                'employee_id' => $employee->id,
                'employee_staff_id' => $employee->staff_id,
                'employee_name' => $employee->full_name,
                'event_type' => $data['eventType'],
                'trigger_reason' => trim($data['triggerReason']),
                'initiated_by_name' => $user->name,
                'status' => 'PENDING_HR_APPROVAL',
                'details' => $data['details'] ?? [],
            ]);

            AuditLogger::record(
                $request,
                'Employee Lifecycle',
                "Initiated {$data['eventType']} event",
                (string) $record->id,
                $employee->full_name,
                null,
                'PENDING_HR_APPROVAL'
            );
            RealtimeEventService::publish('employee_lifecycle_events', 'INSERT', $record->id, [
                'employeeId' => $employee->id,
                'status' => 'PENDING_HR_APPROVAL',
            ], (int) $user->id);

            return $record;
        });

        return response()->json(['data' => $this->presentLifecycleEvent($record)], 201);
    }

    /**
     * PATCH /api/v1/governance/lifecycle-events/{employeeLifecycleEvent}/approve
     */
    public function approveLifecycleEvent(Request $request, EmployeeLifecycleEvent $employeeLifecycleEvent): JsonResponse
    {
        $user = $request->user();
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($user),
            403,
            'Only HR / Super Admin may approve employee lifecycle transitions (Sheet 14).'
        );

        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        abort_if(
            $selfEmployee !== null && (int) $selfEmployee->id === (int) $employeeLifecycleEvent->employee_id,
            403,
            'You cannot approve a lifecycle transition for your own employee record.'
        );

        $updated = DB::transaction(function () use ($request, $employeeLifecycleEvent): EmployeeLifecycleEvent {
            $event = EmployeeLifecycleEvent::query()->lockForUpdate()->findOrFail($employeeLifecycleEvent->id);
            abort_if($event->status !== 'PENDING_HR_APPROVAL', 409, 'Only pending lifecycle events can be approved.');

            $employee = Employee::query()->lockForUpdate()->findOrFail($event->employee_id);
            $previousStaffId = $employee->staff_id;
            $previousEmail = $employee->email;
            $details = is_array($event->details) ? $event->details : [];

            if ($event->event_type === 'CONFIRMATION') {
                $employee->status = 'Confirmed';
                $employee->contract_status = 'Permanent';
                $employee->confirmation_date = ! empty($details['confirmationDate']) && is_string($details['confirmationDate'])
                    ? trim($details['confirmationDate'])
                    : now()->toDateString();

                // Keep linked onboarding journey probation_status synchronized with HR confirmation
                \App\Models\OnboardingJourney::query()
                    ->where('employee_record_id', $employee->id)
                    ->whereIn('probation_status', ['in_probation', 'pending_confirmation', 'extended'])
                    ->update([
                        'probation_status' => 'confirmed',
                        'probation_decided_at' => now(),
                        'probation_decision_by' => $request->user()->id,
                        'probation_decision_notes' => 'Confirmed via Governance Hub lifecycle event.',
                    ]);
            } elseif ($event->event_type === 'PROMOTION') {
                $promotedRole = $details['newRole'] ?? $details['jobTitle'] ?? $details['newTitle'] ?? null;
                if (is_string($promotedRole) && trim($promotedRole) !== '') {
                    $employee->job_title = trim($promotedRole);
                }
                if (! empty($details['newGrade']) && is_string($details['newGrade'])) {
                    $employee->grade_level = trim($details['newGrade']);
                }
            } elseif ($event->event_type === 'TRANSFER') {
                $targetDepartmentName = $details['newDepartment'] ?? $details['departmentName'] ?? null;
                $targetEntityInput = $details['entityId'] ?? $details['newEntity'] ?? $details['entityName'] ?? null;
                if (is_string($targetDepartmentName) && trim($targetDepartmentName) !== '') {
                    $deptQuery = Department::query()->where('name', trim($targetDepartmentName));
                    if (is_string($targetEntityInput) && trim($targetEntityInput) !== '') {
                        $entityMatches = Entity::matchingEntityIds(trim($targetEntityInput));
                        if ($entityMatches !== []) {
                            $deptQuery->whereIn('entity_id', $entityMatches);
                        } else {
                            $needle = strtolower(trim($targetEntityInput));
                            $deptQuery->whereHas('entity', function ($q) use ($needle) {
                                $q->whereRaw('LOWER(name) = ? OR LOWER(short_code) = ?', [$needle, $needle]);
                            });
                        }
                    }
                    $dept = $deptQuery->first();
                    if ($dept) {
                        $employee->department_id = $dept->id;
                        $employee->entity_id = $dept->entity_id;
                    }
                }
            } elseif ($event->event_type === 'SUSPENSION') {
                $employee->status = 'Suspended';
            }
            $employee->save();

            // EMP-01: Atomically synchronize User placement/title/status and revoke Sanctum tokens on suspension
            EmployeeUserSyncService::syncFromEmployee(
                $employee,
                $previousStaffId,
                $previousEmail,
                $event->event_type !== 'SUSPENSION'
            );

            $event->update([
                'status' => 'APPROVED',
                'approved_by_name' => $request->user()->name,
                'approved_at' => now(),
            ]);

            AuditLogger::record(
                $request,
                'Employee Lifecycle',
                "Approved {$event->event_type} event",
                (string) $event->id,
                $employee->full_name,
                'PENDING_HR_APPROVAL',
                'APPROVED'
            );
            RealtimeEventService::publish('employee_lifecycle_events', 'UPDATE', $event->id, [
                'employeeId' => $employee->id,
                'status' => 'APPROVED',
            ], (int) $request->user()->id);
            RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $request->user()->id);

            return $event->refresh();
        });

        return response()->json(['data' => $this->presentLifecycleEvent($updated)]);
    }

    /** @param array<int, array<string, mixed>> $changes */
    private function applyProfileChangesToEmployee(Employee $employee, array $changes): void
    {
        $emergencyContact = is_array($employee->emergency_contact)
            ? $employee->emergency_contact
            : ['name' => '', 'relationship' => '', 'phone' => ''];
        $nextOfKin = is_array($employee->next_of_kin)
            ? $employee->next_of_kin
            : ['name' => '', 'relationship' => '', 'phone' => '', 'address' => ''];
        $bankPayroll = is_array($employee->bank_payroll)
            ? $employee->bank_payroll
            : ['bankName' => '', 'accountNumber' => '', 'accountName' => $employee->full_name, 'salaryGrade' => $employee->grade_level ?? '', 'currency' => 'NGN'];
        $pensionHmo = is_array($employee->pension_hmo)
            ? $employee->pension_hmo
            : ['pfaName' => '', 'rsaPin' => '', 'hmoProvider' => '', 'hmoPlan' => '', 'hmoIdNumber' => ''];
        $qualifications = is_array($employee->qualifications) ? $employee->qualifications : [];
        $certifications = is_array($employee->certifications) ? $employee->certifications : [];

        $dirtyEmergency = false;
        $dirtyNok = false;
        $dirtyBank = false;
        $dirtyPension = false;
        $dirtyQualifications = false;
        $dirtyCertifications = false;
        $updates = [];

        foreach ($changes as $item) {
            $key = $item['fieldKey'] ?? null;
            $val = isset($item['newValue']) ? trim((string) $item['newValue']) : '';
            if (! is_string($key) || $val === '') {
                continue;
            }

            switch ($key) {
                case 'phone':
                    $updates['phone'] = $val;
                    break;
                case 'email':
                    $updates['email'] = $val;
                    break;
                case 'address':
                    $updates['address'] = $val;
                    break;
                case 'dateOfBirth':
                    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val) === 1) {
                        $updates['date_of_birth'] = $val;
                    }
                    break;
                case 'gender':
                    if (in_array($val, ['Male', 'Female'], true)) {
                        $updates['gender'] = $val;
                    }
                    break;
                case 'profilePhoto':
                case 'profilePhotoUrl':
                    $updates['profile_photo'] = $val;
                    break;
                case 'emergencyContact':
                    if (str_contains($val, '|')) {
                        $parts = array_map('trim', explode('|', $val));
                        if (($parts[0] ?? '') !== '') {
                            $emergencyContact['name'] = $parts[0];
                        }
                        if (($parts[1] ?? '') !== '') {
                            $emergencyContact['relationship'] = $parts[1];
                        }
                        if (($parts[2] ?? '') !== '') {
                            $emergencyContact['phone'] = $parts[2];
                        }
                    } else {
                        $emergencyContact['name'] = $val;
                    }
                    $dirtyEmergency = true;
                    break;
                case 'emergencyContactName':
                    $emergencyContact['name'] = $val;
                    $dirtyEmergency = true;
                    break;
                case 'emergencyContactRelationship':
                    $emergencyContact['relationship'] = $val;
                    $dirtyEmergency = true;
                    break;
                case 'emergencyContactPhone':
                    $emergencyContact['phone'] = $val;
                    $dirtyEmergency = true;
                    break;
                case 'nextOfKin':
                    if (str_contains($val, '|')) {
                        $parts = array_map('trim', explode('|', $val));
                        if (($parts[0] ?? '') !== '') {
                            $nextOfKin['name'] = $parts[0];
                        }
                        if (($parts[1] ?? '') !== '') {
                            $nextOfKin['relationship'] = $parts[1];
                        }
                        if (($parts[2] ?? '') !== '') {
                            $nextOfKin['phone'] = $parts[2];
                        }
                        if (($parts[3] ?? '') !== '') {
                            $nextOfKin['address'] = $parts[3];
                        }
                    } else {
                        $nextOfKin['name'] = $val;
                    }
                    $dirtyNok = true;
                    break;
                case 'nextOfKinName':
                    $nextOfKin['name'] = $val;
                    $dirtyNok = true;
                    break;
                case 'nextOfKinRelationship':
                    $nextOfKin['relationship'] = $val;
                    $dirtyNok = true;
                    break;
                case 'nextOfKinPhone':
                    $nextOfKin['phone'] = $val;
                    $dirtyNok = true;
                    break;
                case 'nextOfKinAddress':
                    $nextOfKin['address'] = $val;
                    $dirtyNok = true;
                    break;
                case 'bankName':
                    $bankPayroll['bankName'] = $val;
                    $dirtyBank = true;
                    break;
                case 'accountNumber':
                    $bankPayroll['accountNumber'] = $val;
                    $dirtyBank = true;
                    break;
                case 'accountName':
                    $bankPayroll['accountName'] = $val;
                    $dirtyBank = true;
                    break;
                case 'pfaName':
                    $pensionHmo['pfaName'] = $val;
                    $dirtyPension = true;
                    break;
                case 'rsaPin':
                    $pensionHmo['rsaPin'] = $val;
                    $dirtyPension = true;
                    break;
                case 'hmoProvider':
                    $pensionHmo['hmoProvider'] = $val;
                    $dirtyPension = true;
                    break;
                case 'hmoPlan':
                    $pensionHmo['hmoPlan'] = $val;
                    $dirtyPension = true;
                    break;
                case 'qualifications':
                    $qualifications[] = [
                        'id' => 'q-'.time(),
                        'degree' => $val,
                        'institution' => 'Submitted via Self-Service',
                        'yearCompleted' => (int) date('Y'),
                        'fieldOfStudy' => 'Verified by HR',
                    ];
                    $dirtyQualifications = true;
                    break;
                case 'certifications':
                    $certifications[] = [
                        'id' => 'c-'.time(),
                        'name' => $val,
                        'issuingBody' => 'Submitted via Self-Service',
                        'yearObtained' => (int) date('Y'),
                    ];
                    $dirtyCertifications = true;
                    break;
                case 'maritalStatus':
                    $existingNotes = trim((string) ($employee->notes ?? ''));
                    $updates['notes'] = trim($existingNotes.($existingNotes !== '' ? "\n" : '')."Marital Status: {$val}");
                    break;
                case 'fullName':
                    $updates['full_name'] = $val;
                    $parts = preg_split('/\s+/', $val, 2);
                    if (is_array($parts) && count($parts) >= 1) {
                        $updates['first_name'] = $parts[0];
                        if (isset($parts[1]) && $parts[1] !== '') {
                            $updates['last_name'] = $parts[1];
                        }
                    }
                    break;
                case 'staffId':
                    $updates['staff_id'] = $val;
                    break;
                case 'jobTitle':
                    $updates['job_title'] = $val;
                    break;
                case 'gradeLevel':
                    $updates['grade_level'] = $val;
                    break;
                case 'employmentType':
                    $updates['employment_type'] = $val;
                    break;
                case 'employmentDate':
                    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val) === 1) {
                        $updates['employment_date'] = $val;
                    }
                    break;
                case 'confirmationDate':
                    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val) === 1) {
                        $updates['confirmation_date'] = $val;
                    }
                    break;
                case 'contractStatus':
                    $updates['contract_status'] = $val;
                    break;
                case 'departmentName':
                    $matchedDept = Department::query()->whereRaw('LOWER(name) = ?', [strtolower($val)])->first();
                    if ($matchedDept !== null) {
                        $updates['department_id'] = $matchedDept->id;
                        $updates['entity_id'] = $matchedDept->entity_id;
                    }
                    break;
                case 'entityName':
                    $matchedEnt = Entity::query()
                        ->whereRaw('LOWER(name) = ? OR LOWER(short_code) = ?', [strtolower($val), strtolower($val)])
                        ->first();
                    if ($matchedEnt !== null) {
                        $updates['entity_id'] = $matchedEnt->id;
                    }
                    break;
                case 'managerName':
                    $matchedMgr = Employee::query()->whereRaw('LOWER(full_name) = ?', [strtolower($val)])->first();
                    if ($matchedMgr !== null && (int) $matchedMgr->id !== (int) $employee->id) {
                        $updates['manager_id'] = (string) $matchedMgr->id;
                        $updates['manager_name'] = $matchedMgr->full_name;
                    }
                    break;
            }
        }

        if ($dirtyEmergency) {
            $updates['emergency_contact'] = $emergencyContact;
        }
        if ($dirtyNok) {
            $updates['next_of_kin'] = $nextOfKin;
        }
        if ($dirtyBank) {
            $updates['bank_payroll'] = $bankPayroll;
        }
        if ($dirtyPension) {
            $updates['pension_hmo'] = $pensionHmo;
        }
        if ($dirtyQualifications) {
            $updates['qualifications'] = $qualifications;
        }
        if ($dirtyCertifications) {
            $updates['certifications'] = $certifications;
        }

        if ($updates !== []) {
            $employee->forceFill($updates)->save();
        }
    }

    private function presentProfileChange(ProfileChangeRequest $item): array
    {
        return [
            'id' => (string) $item->id,
            'employeeId' => (string) $item->employee_id,
            'employeeStaffId' => $item->employee_staff_id,
            'employeeName' => $item->employee_name,
            'requestedByName' => $item->requested_by_name,
            'requestedByRole' => $item->requested_by_role,
            'requestedAt' => $item->created_at?->toISOString(),
            'changes' => $item->changes ?? [],
            'reason' => $item->reason,
            'status' => $item->status,
            'reviewedByName' => $item->reviewed_by_name,
            'reviewedAt' => $item->reviewed_at?->toISOString(),
            'reviewComments' => $item->review_comments,
        ];
    }

    private function presentLifecycleEvent(EmployeeLifecycleEvent $item): array
    {
        return [
            'id' => (string) $item->id,
            'employeeId' => (string) $item->employee_id,
            'employeeStaffId' => $item->employee_staff_id,
            'employeeName' => $item->employee_name,
            'eventType' => $item->event_type,
            'triggerReason' => $item->trigger_reason,
            'initiatedByName' => $item->initiated_by_name,
            'initiatedAt' => $item->created_at?->toISOString(),
            'status' => $item->status,
            'details' => $item->details ?? [],
            'approvedByName' => $item->approved_by_name,
            'approvedAt' => $item->approved_at?->toISOString(),
        ];
    }

    /** @return array<int, int> */
    private function scopedGovernanceEmployeeIds($user): array
    {
        if (RoleAuthorization::isSupervisor($user)) {
            return RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
        }

        $selfEmployee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);

        return $selfEmployee !== null ? [(int) $selfEmployee->id] : [];
    }
}
