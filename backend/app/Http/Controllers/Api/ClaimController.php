<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ClaimEvent;
use App\Models\ClaimExpense;
use App\Models\ClaimRequest;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\ExpenseType;
use App\Services\ClaimService;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Manages Employee Expense Claims, Claim Events, Expense Types, and Settlement Actions.
 * Replicates OrangeHRM Claim Management workflow with full audit logging and RBAC enforcement.
 */
class ClaimController extends Controller
{
    public function __construct(
        private readonly ClaimService $claimService
    ) {}

    // ==========================================
    // Claim Events & Expense Types Configuration
    // ==========================================

    public function events(Request $request): JsonResponse
    {
        $events = ClaimEvent::query()
            ->when($request->boolean('activeOnly', true), fn ($q) => $q->where('is_active', true))
            ->orderBy('name')
            ->get();

        return response()->json(['data' => $events]);
    }

    public function storeEvent(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:120', 'unique:claim_events,name'],
            'code' => ['nullable', 'string', 'max:40', 'unique:claim_events,code'],
            'description' => ['nullable', 'string', 'max:1000'],
            'status' => ['sometimes', 'string', Rule::in(['Active', 'Inactive'])],
        ]);

        $event = ClaimEvent::create([
            'name' => $validated['name'],
            'code' => $validated['code'] ?? null,
            'description' => $validated['description'] ?? null,
            'status' => $validated['status'] ?? 'Active',
            'is_active' => ($validated['status'] ?? 'Active') === 'Active',
        ]);

        AuditLogger::record($request, 'Claims', 'Created Claim Event', (string) $event->id, $event->name, null, 'Active');

        return response()->json(['data' => $event], 201);
    }

    public function expenseTypes(Request $request): JsonResponse
    {
        $types = ExpenseType::query()
            ->when($request->boolean('activeOnly', true), fn ($q) => $q->where('is_active', true))
            ->orderBy('name')
            ->get();

        return response()->json(['data' => $types]);
    }

    public function storeExpenseType(Request $request): JsonResponse
    {
        $this->authorizeAdminOrHr($request);

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:120', 'unique:expense_types,name'],
            'code' => ['nullable', 'string', 'max:40', 'unique:expense_types,code'],
            'description' => ['nullable', 'string', 'max:1000'],
            'status' => ['sometimes', 'string', Rule::in(['Active', 'Inactive'])],
        ]);

        $type = ExpenseType::create([
            'name' => $validated['name'],
            'code' => $validated['code'] ?? null,
            'description' => $validated['description'] ?? null,
            'status' => $validated['status'] ?? 'Active',
            'is_active' => ($validated['status'] ?? 'Active') === 'Active',
        ]);

        AuditLogger::record($request, 'Claims', 'Created Expense Type', (string) $type->id, $type->name, null, 'Active');

        return response()->json(['data' => $type], 201);
    }

    // ==========================================
    // Claim Requests & Line Items
    // ==========================================

    public function requests(Request $request): JsonResponse
    {
        $user = $request->user();
        $canonicalRole = RoleAuthorization::canonical($user->role);

        $query = ClaimRequest::query()
            ->with(['employee', 'claimEvent', 'expenses.expenseType', 'approver', 'payer'])
            ->orderByDesc('created_at');

        $rawRole = strtoupper(trim((string) $user->role));

        // RBAC Scoping: HR/Admin see all; Business Head sees entity; Dept Head sees dept; Manager sees team+own; Employee/Viewer see own only
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $linkedEmp = $this->resolveUserEmployee($user);

            if ($canonicalRole === 'VIEWER' || $canonicalRole === 'EMPLOYEE') {
                if ($linkedEmp) {
                    $query->where('employee_id', $linkedEmp->id);
                } else {
                    $query->whereRaw('1 = 0');
                }
            } elseif ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
                $entityMatches = Entity::matchingEntityIds($user->entity_id);
                $query->where(function ($q) use ($entityMatches, $linkedEmp) {
                    if ($entityMatches !== []) {
                        $q->whereHas('employee', fn ($eq) => $eq->whereIn('entity_id', $entityMatches));
                    } else {
                        $q->whereRaw('1 = 0');
                    }
                    if ($linkedEmp) {
                        $q->orWhere('employee_id', $linkedEmp->id);
                    }
                });
            } elseif ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
                $query->where(function ($q) use ($user, $linkedEmp) {
                    $q->whereHas('employee', fn ($eq) => $eq->where('department_id', $user->department_id));
                    if ($linkedEmp) {
                        $q->orWhere('employee_id', $linkedEmp->id);
                    }
                });
            } else {
                $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                if ($linkedEmp && ! in_array((int) $linkedEmp->id, $allowedIds, true)) {
                    $allowedIds[] = (int) $linkedEmp->id;
                }
                $allowedIds === [] ? $query->whereRaw('1 = 0') : $query->whereIn('employee_id', $allowedIds);
            }
        }

        if ($request->filled('employee_id')) {
            $query->where('employee_id', $request->input('employee_id'));
        }

        if ($request->filled('status') && $request->input('status') !== 'all') {
            $query->where('status', strtoupper($request->input('status')));
        }

        if ($request->filled('claim_event_id')) {
            $query->where('claim_event_id', $request->input('claim_event_id'));
        }

        if ($request->filled('search')) {
            $search = '%'.$request->input('search').'%';
            $query->where(function ($q) use ($search) {
                $q->where('claim_number', 'like', $search)
                    ->orWhere('description', 'like', $search)
                    ->orWhereHas('employee', fn ($eq) => $eq->where('full_name', 'like', $search)->orWhere('staff_id', 'like', $search));
            });
        }

        return response()->json(['data' => $query->get()]);
    }

    public function show(Request $request, ClaimRequest $claimRequest): JsonResponse
    {
        $this->authorizeClaimAccess($request, $claimRequest);

        return response()->json([
            'data' => $claimRequest->load(['employee', 'claimEvent', 'expenses.expenseType', 'approver', 'payer']),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        $canonicalRole = RoleAuthorization::canonical($user->role);
        abort_if($canonicalRole === 'VIEWER', 403, 'View-only accounts cannot create claim requests.');

        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        if (! $isHr || ! $request->filled('employee_id')) {
            $emp = $this->resolveUserEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
            abort_unless($emp !== null, 422, 'Your user account is not linked to an employee profile.');
            $request->merge(['employee_id' => $emp->id]);
        }

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'claim_event_id' => ['required', 'integer', 'exists:claim_events,id'],
            'currency' => ['sometimes', 'string', 'max:10'],
            'description' => ['nullable', 'string', 'max:2000'],
            'remarks' => ['nullable', 'string', 'max:1000'],
            'status' => ['sometimes', Rule::in(['INITIATED', 'SUBMITTED'])],
            'expenses' => ['sometimes', 'array'],
            'expenses.*.expense_type_id' => ['required_with:expenses', 'integer', 'exists:expense_types,id'],
            'expenses.*.expense_date' => ['required_with:expenses', 'date'],
            'expenses.*.amount' => ['required_with:expenses', 'numeric', 'min:0.01'],
            'expenses.*.note' => ['nullable', 'string', 'max:1000'],
            'expenses.*.receipt_url' => ['nullable', 'string', 'max:2000'],
        ]);

        $claim = $this->claimService->createClaimRequest($validated, $user);

        AuditLogger::record(
            $request,
            'Claims',
            'Created Claim Request',
            (string) $claim->id,
            "{$claim->claim_number} ({$claim->claimEvent?->name})",
            null,
            $claim->status
        );

        RealtimeEventService::publish('claim_requests', 'INSERT', $claim->id, [
            'status' => $claim->status,
            'employeeId' => $claim->employee_id,
        ], (int) $user->id);

        return response()->json(['data' => $claim], 201);
    }

    public function addExpense(Request $request, ClaimRequest $claimRequest): JsonResponse
    {
        abort_if(RoleAuthorization::canonical($request->user()->role) === 'VIEWER', 403, 'View-only accounts cannot modify claims.');
        $this->authorizeClaimOwnershipOrHr($request, $claimRequest);

        $validated = $request->validate([
            'expense_type_id' => ['required', 'integer', 'exists:expense_types,id'],
            'expense_date' => ['required', 'date'],
            'amount' => ['required', 'numeric', 'min:0.01'],
            'currency' => ['sometimes', 'string', 'max:10'],
            'note' => ['nullable', 'string', 'max:1000'],
            'receipt_url' => ['nullable', 'string', 'max:2000'],
        ]);

        try {
            $expense = $this->claimService->addExpenseItem($claimRequest, $validated);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage(), 'error' => 'Bad Request'], 400);
        }

        AuditLogger::record(
            $request,
            'Claims',
            'Added Expense Line Item',
            (string) $expense->id,
            "Claim {$claimRequest->claim_number}: ₦".number_format($expense->amount, 2),
            null,
            'Added'
        );

        RealtimeEventService::publish('claim_requests', 'UPDATE', $claimRequest->id, [
            'expenseAdded' => true,
            'employeeId' => $claimRequest->employee_id,
        ], (int) $request->user()->id);

        return response()->json(['data' => $claimRequest->fresh(['employee', 'claimEvent', 'expenses.expenseType'])], 201);
    }

    public function deleteExpense(Request $request, mixed $first, mixed $second = null): JsonResponse
    {
        $claimExpense = $second instanceof ClaimExpense
            ? $second
            : ($first instanceof ClaimExpense ? $first : ClaimExpense::findOrFail($second ?? $first));

        abort_if(RoleAuthorization::canonical($request->user()->role) === 'VIEWER', 403, 'View-only accounts cannot modify claims.');
        $claim = $claimExpense->claimRequest;
        $this->authorizeClaimOwnershipOrHr($request, $claim);

        try {
            $this->claimService->removeExpenseItem($claimExpense);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage(), 'error' => 'Bad Request'], 400);
        }

        AuditLogger::record(
            $request,
            'Claims',
            'Deleted Expense Line Item',
            (string) $claimExpense->id,
            "Claim {$claim->claim_number}",
            'Active',
            'Deleted'
        );

        RealtimeEventService::publish('claim_requests', 'UPDATE', $claim->id, [
            'expenseDeleted' => true,
            'employeeId' => $claim->employee_id,
        ], (int) $request->user()->id);

        return response()->json(['data' => $claim->fresh(['employee', 'claimEvent', 'expenses.expenseType'])]);
    }

    public function action(Request $request, ClaimRequest $claimRequest): JsonResponse
    {
        $validated = $request->validate([
            'action' => ['required', 'string', Rule::in(['SUBMIT', 'APPROVE', 'REJECT', 'CANCEL', 'PAY'])],
            'reason' => ['nullable', 'string', 'max:1000'],
        ]);

        $action = strtoupper($validated['action']);
        $user = $request->user();
        $canonicalRole = RoleAuthorization::canonical($user->role);
        abort_if($canonicalRole === 'VIEWER', 403, 'View-only accounts cannot perform claim workflow actions.');

        $linkedEmp = $this->resolveUserEmployee($user);
        $isOwner = $linkedEmp !== null && (int) $claimRequest->employee_id === (int) $linkedEmp->id;
        $isHrOrAdmin = RoleAuthorization::isGlobalHrOrAdmin($user);

        if (in_array($action, ['SUBMIT', 'CANCEL'], true)) {
            abort_unless(
                $isOwner || $isHrOrAdmin,
                403,
                'Only the claimant or HR/Admin can submit or cancel this claim request.'
            );
        } elseif ($action === 'PAY') {
            abort_unless(
                $isHrOrAdmin,
                403,
                'Only HR or Admin personnel can mark a claim as paid/settled.'
            );
            abort_if($isOwner, 403, 'You cannot disburse settlement for your own claim.');
        } elseif (in_array($action, ['APPROVE', 'REJECT'], true)) {
            $canApprove = $isHrOrAdmin || in_array(strtoupper(trim((string) $user->role)), ['BUSINESS_HEAD', 'DEPARTMENT_HEAD', 'MANAGER'], true);
            abort_unless($canApprove, 403, 'Unauthorized to approve or reject claim requests.');
            abort_if($isOwner, 403, 'You cannot approve or reject your own claim request.');
            if (! $isHrOrAdmin) {
                $this->authorizeClaimAccess($request, $claimRequest);
            }
        }

        $prevStatus = $claimRequest->status;

        try {
            $updated = $this->claimService->performAction($claimRequest, $action, $user, $validated['reason'] ?? null);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage(), 'error' => 'Bad Request'], 400);
        }

        AuditLogger::record(
            $request,
            'Claims',
            "Claim Action: {$action}",
            (string) $updated->id,
            $updated->claim_number,
            $prevStatus,
            $updated->status
        );

        RealtimeEventService::publish('claim_requests', 'UPDATE', $updated->id, [
            'status' => $updated->status,
            'employeeId' => $updated->employee_id,
        ], (int) $user->id);

        return response()->json(['data' => $updated]);
    }

    // ==========================================
    // Internal Authorization Helpers
    // ==========================================

    private function authorizeAdminOrHr(Request $request): void
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Unauthorized.');
    }

    private function resolveUserEmployee(\App\Models\User $user): ?Employee
    {
        return RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
    }

    private function authorizeClaimOwnershipOrHr(Request $request, ClaimRequest $claim): void
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return;
        }
        $linkedEmp = $this->resolveUserEmployee($user);
        if ($linkedEmp && (int) $claim->employee_id === (int) $linkedEmp->id) {
            return;
        }
        abort(403, 'Only the claim owner or HR/Admin can modify this claim.');
    }

    private function authorizeClaimAccess(Request $request, ClaimRequest $claim): void
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return;
        }

        $linkedEmp = $this->resolveUserEmployee($user);
        if ($linkedEmp && (int) $claim->employee_id === (int) $linkedEmp->id) {
            return;
        }

        $claim->loadMissing('employee');
        $rawRole = strtoupper(trim((string) $user->role));
        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null && $claim->employee && Entity::sameEntity($claim->employee->entity_id, $user->entity_id)) {
            return;
        }
        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null && $claim->employee && $claim->employee->department_id !== null && (int) $claim->employee->department_id === (int) $user->department_id) {
            return;
        }
        $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
        if (in_array((int) $claim->employee_id, $allowedIds, true)) {
            return;
        }

        abort(403, 'Access denied to this claim record.');
    }
}
