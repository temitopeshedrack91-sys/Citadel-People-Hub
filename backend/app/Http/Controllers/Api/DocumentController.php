<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\HubDocument;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\Rule;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * Document & Institutional Policy Controller
 *
 * Manages institutional documents, organizational governance policies, and
 * employee compliance documentation with strict departmental and entity-scoped RBAC.
 */
class DocumentController extends Controller
{
    /**
     * Retrieve a filtered collection of institutional documents accessible to the authenticated user.
     *
     * Non-HR roles are strictly filtered according to entity and department scopes,
     * while sensitive and PCCM-restricted documents are withheld.
     *
     * @param  Request  $request  Query filters: category, accessLevel, employeeId.
     * @return JsonResponse JSON array of accessible document records.
     */
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $query = HubDocument::query()
            ->when($request->filled('category'), fn ($query) => $query->where('category', $request->category))
            ->when($request->filled('accessLevel'), fn ($query) => $query->where('access_level', $request->accessLevel))
            ->when($request->filled('employeeId'), fn ($query) => $query->where('employee_id', $request->employeeId));

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            $viewableEmployeeIds = $this->viewableEmployeeIds($user, $selfEmployee);

            $query->where('is_sensitive', false)
                ->whereNotIn('access_level', ['Restricted_PCCM_Only', 'PCCM_Only'])
                ->where(function ($scope) use ($viewableEmployeeIds, $user, $selfEmployee) {
                    if ($viewableEmployeeIds !== []) {
                        $scope->whereIn('employee_id', $viewableEmployeeIds);
                    }

                    $scope->orWhere(function ($orgQuery) use ($user, $selfEmployee) {
                        $orgQuery->whereNull('employee_id');

                        $entityId = $user->entity_id ?? $selfEmployee?->entity_id;
                        $entityMatches = $entityId !== null ? Entity::matchingEntityIds($entityId) : [];
                        $entityAliases = array_values(array_unique(array_filter(array_map(
                            fn ($v) => strtolower(trim((string) $v)),
                            array_merge(
                                $entityMatches,
                                [$user->entity?->name, $user->entity?->short_code, $selfEmployee?->entity?->name, $selfEmployee?->entity?->short_code]
                            )
                        ))));

                        $orgQuery->where(function ($entityScope) use ($entityAliases) {
                            $entityScope->whereNull('entity_scope')
                                ->orWhereRaw("LOWER(TRIM(COALESCE(entity_scope, ''))) IN ('', 'all citadel entities', 'all entities', 'all')");
                            if ($entityAliases !== []) {
                                $placeholders = implode(', ', array_fill(0, count($entityAliases), '?'));
                                $entityScope->orWhereRaw("LOWER(TRIM(entity_scope)) IN ({$placeholders})", $entityAliases);
                            }
                        });

                        $dept = $user->department ?? $selfEmployee?->department;
                        $deptAliases = array_values(array_unique(array_filter(array_map(
                            fn ($v) => strtolower(trim((string) $v)),
                            [$dept?->name, $dept?->code]
                        ))));

                        $orgQuery->where(function ($deptScope) use ($deptAliases) {
                            $deptScope->where('access_level', '!=', 'Departmental');
                            if ($deptAliases !== []) {
                                $placeholders = implode(', ', array_fill(0, count($deptAliases), '?'));
                                $deptScope->orWhere(function ($inner) use ($placeholders, $deptAliases) {
                                    $inner->where('access_level', 'Departmental')
                                        ->whereNotNull('department_scope')
                                        ->whereRaw("LOWER(TRIM(department_scope)) IN ({$placeholders})", $deptAliases);
                                });
                            }
                        });
                    });
                });
        }

        $documents = $query
            ->with(['uploadedBy:id,name', 'employee:id,staff_id,full_name'])
<<<<<<< HEAD
            ->orderByDesc('created_at')->get()
=======
            ->orderByDesc('created_at')
            ->limit(500)
            ->get()
>>>>>>> origin/main
            ->filter(fn (HubDocument $document) => $this->canAccess($request, $document))
            ->take(500)
            ->values()
            ->map(fn (HubDocument $document) => $this->present($document));

        return response()->json(['data' => $documents]);
    }

    /**
     * List compliance and onboarding documents belonging to a specific employee.
     *
     * Requires HR, business head/department head over that employee, or the employee themselves.
     */
    public function forEmployee(Request $request, Employee $employee): JsonResponse
    {
        abort_unless($this->canViewEmployeeDocuments($request, $employee), 403);

<<<<<<< HEAD
        $user = $request->user();
        $canViewSensitive = RoleAuthorization::isGlobalHrOrAdmin($user);

        $documents = HubDocument::query()
            ->where('employee_id', $employee->id)
            ->when(! $canViewSensitive, function ($query) {
                $query->where('is_sensitive', false)
                    ->whereNotIn('access_level', ['Restricted_PCCM_Only', 'PCCM_Only']);
            })
            ->when($request->filled('category'), fn ($query) => $query->where('category', $request->category))
=======
        $query = HubDocument::query()
            ->where('employee_id', $employee->id)
            ->when($request->filled('category'), fn ($query) => $query->where('category', $request->category));

        if (! RoleAuthorization::isGlobalHrOrAdmin($request->user())) {
            $query->where('is_sensitive', false)
                ->whereNotIn('access_level', ['Restricted_PCCM_Only', 'PCCM_Only']);
        }

        $documents = $query
>>>>>>> origin/main
            ->with(['uploadedBy:id,name'])
            ->orderByDesc('created_at')
            ->get()
            ->map(fn (HubDocument $document) => $this->present($document));

        return response()->json(['data' => $documents]);
    }

    /**
     * Upload an institutional policy or general managed document.
     *
     * Restricted to HR staff members. Enforces 20MB file limit and MIME allowlist.
     *
     * @param  Request  $request  Validated multipart request (file, title, category, accessLevel).
     * @return JsonResponse Created document representation.
     */
    public function store(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR staff can upload managed documents.');
        $data = $request->validate([
            'file' => ['required', 'file', 'max:20480', 'mimes:pdf,doc,docx,xls,xlsx,ppt,pptx,png,jpg,jpeg'],
            'title' => ['required', 'string', 'max:180'],
            'description' => ['nullable', 'string', 'max:2000'],
            'category' => ['required', Rule::in(['Company Policy', 'Employee Contract', 'Identification', 'Academic & Professional', 'Medical & HMO', 'Performance Appraisal', 'PCCM Form / Template'])],
            'accessLevel' => ['required', Rule::in(['Public', 'Departmental', 'Restricted_PCCM_Only', 'PCCM_Only'])],
            'entityScope' => ['nullable', 'string', 'max:180'],
            'departmentScope' => ['required_if:accessLevel,Departmental', 'nullable', 'string', 'max:180'],
            'version' => ['nullable', 'string', 'max:30'],
            'isSensitive' => ['sometimes', 'boolean'],
        ]);

        $file = $data['file'];
        $disk = config('filesystems.default');
        $path = $file->store('hub-documents', $disk);
        if ($path === false) {
            throw new \RuntimeException('The uploaded document could not be stored.');
        }
        try {
            $document = DB::transaction(function () use ($data, $file, $path, $request) {
                $document = HubDocument::create([
                    'title' => $data['title'],
                    'description' => $data['description'] ?? null,
                    'file_name' => $file->getClientOriginalName(),
                    'file_size' => $file->getSize(),
                    'file_type' => $file->getClientMimeType(),
                    'category' => $data['category'],
                    'access_level' => $data['accessLevel'],
                    'entity_scope' => $data['entityScope'] ?? null,
                    'department_scope' => $data['departmentScope'] ?? null,
                    'uploaded_by' => $request->user()->id,
                    'version' => $data['version'] ?? '1.0',
                    'storage_path' => $path,
                    'is_sensitive' => $data['isSensitive'] ?? false,
                ]);
                AuditLogger::record($request, 'Documents & Policies', 'Uploaded document', $document->id, $document->title, null, $document->category);
                RealtimeEventService::publish('documents', 'INSERT', $document->id, ['category' => $document->category], (int) $request->user()->id);

                return $document;
            });
        } catch (Throwable $exception) {
            Storage::disk($disk)->delete($path);
            throw $exception;
        }

        return response()->json(['data' => $this->present($document)], 201);
    }

    /**
     * Upload an individual compliance document (certificate, ID, resume) for an employee.
     *
     * @return JsonResponse Created employee document record.
     */
    public function storeEmployeeDocument(Request $request, Employee $employee): JsonResponse
    {
        abort_unless($this->canManageEmployeeDocuments($request, $employee), 403);

        $data = $request->validate([
            'file' => ['required', 'file', 'max:20480', 'mimes:pdf,jpg,jpeg,png'],
            'title' => ['required', 'string', 'max:180'],
            'description' => ['nullable', 'string', 'max:2000'],
            'category' => ['required', Rule::in([
                'Educational Certificate',
                'Professional Certification',
                'CV/Resume',
                'National Identification',
                'Employment Letter',
                'Previous Employment Document',
                'Medical Fitness Certificate',
                'Other Supporting Document',
            ])],
            'issueDate' => ['nullable', 'date_format:Y-m-d'],
            'expiryDate' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:issueDate'],
            'version' => ['nullable', 'string', 'max:30'],
            'isSensitive' => ['sometimes', 'boolean'],
        ]);

        $file = $data['file'];
        $disk = config('filesystems.default');
        $path = $file->store('employee-documents/'.$employee->id, $disk);
        if ($path === false) {
            throw new \RuntimeException('The uploaded document could not be stored.');
        }

        $isSensitive = RoleAuthorization::isGlobalHrOrAdmin($request->user())
            ? (bool) ($data['isSensitive'] ?? false)
            : false;

        try {
            $document = DB::transaction(function () use ($data, $file, $path, $request, $employee, $isSensitive) {
                $document = HubDocument::create([
                    'employee_id' => $employee->id,
                    'title' => $data['title'],
                    'description' => $data['description'] ?? null,
                    'file_name' => $file->getClientOriginalName(),
                    'file_size' => $file->getSize(),
                    'file_type' => $file->getClientMimeType(),
                    'category' => $data['category'],
                    'access_level' => 'Departmental',
                    'entity_scope' => $employee->entity?->name ?? null,
                    'department_scope' => $employee->department?->name ?? null,
                    'uploaded_by' => $request->user()->id,
                    'version' => $data['version'] ?? '1.0',
                    'version_number' => 1,
                    'issue_date' => $data['issueDate'] ?? null,
                    'expiry_date' => $data['expiryDate'] ?? null,
                    'storage_path' => $path,
                    'is_sensitive' => $isSensitive,
                ]);
                AuditLogger::record($request, 'Employee Documents', 'Uploaded employee document', $document->id, $document->title, null, $document->category);
                RealtimeEventService::publish('documents', 'INSERT', $document->id, ['employeeId' => $employee->id], (int) $request->user()->id);

                return $document;
            });
        } catch (Throwable $exception) {
            Storage::disk($disk)->delete($path);
            throw $exception;
        }

        return response()->json(['data' => $this->present($document)], 201);
    }

    /**
     * Replace an existing employee document with an updated version, retaining audit continuity.
     *
     * @return JsonResponse Updated document details.
     */
    public function replaceEmployeeDocument(Request $request, Employee $employee, HubDocument $document): JsonResponse
    {
        abort_unless($document->employee_id === $employee->id, 404);
        abort_unless($this->canManageEmployeeDocuments($request, $employee), 403);
        abort_unless($this->canReplaceDocument($request, $document), 403);

        $data = $request->validate([
            'file' => ['required', 'file', 'max:20480', 'mimes:pdf,jpg,jpeg,png'],
            'title' => ['required', 'string', 'max:180'],
            'description' => ['nullable', 'string', 'max:2000'],
            'category' => ['required', Rule::in([
                'Educational Certificate',
                'Professional Certification',
                'CV/Resume',
                'National Identification',
                'Employment Letter',
                'Previous Employment Document',
                'Medical Fitness Certificate',
                'Other Supporting Document',
            ])],
            'issueDate' => ['nullable', 'date_format:Y-m-d'],
            'expiryDate' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:issueDate'],
            'version' => ['nullable', 'string', 'max:30'],
            'isSensitive' => ['sometimes', 'boolean'],
        ]);

        $file = $data['file'];
        $disk = config('filesystems.default');
        $path = $file->store('employee-documents/'.$employee->id, $disk);
        if ($path === false) {
            throw new \RuntimeException('The uploaded document could not be stored.');
        }

<<<<<<< HEAD
        try {
            $oldStoragePath = $document->storage_path;
            $newDocument = DB::transaction(function () use ($data, $file, $path, $disk, $oldStoragePath, $request, $employee, $document) {
=======
        $oldPath = $document->storage_path;
        $isSensitive = RoleAuthorization::isGlobalHrOrAdmin($request->user())
            ? (bool) ($data['isSensitive'] ?? $document->is_sensitive)
            : false;

        try {
            $newDocument = DB::transaction(function () use ($data, $file, $path, $request, $employee, $document, $isSensitive) {
>>>>>>> origin/main
                $newDocument = HubDocument::create([
                    'employee_id' => $employee->id,
                    'title' => $data['title'],
                    'description' => $data['description'] ?? null,
                    'file_name' => $file->getClientOriginalName(),
                    'file_size' => $file->getSize(),
                    'file_type' => $file->getClientMimeType(),
                    'category' => $data['category'],
                    'access_level' => 'Departmental',
                    'entity_scope' => $employee->entity?->name ?? null,
                    'department_scope' => $employee->department?->name ?? null,
                    'uploaded_by' => $request->user()->id,
                    'version' => $data['version'] ?? ($document->version_number + 1).'.0',
                    'version_number' => $document->version_number + 1,
                    'previous_version_id' => $document->id,
                    'issue_date' => $data['issueDate'] ?? null,
                    'expiry_date' => $data['expiryDate'] ?? null,
                    'storage_path' => $path,
                    'is_sensitive' => $isSensitive,
                ]);
                AuditLogger::record($request, 'Employee Documents', 'Replaced employee document', $newDocument->id, $newDocument->title, $document->file_name, $newDocument->category);
                RealtimeEventService::publish('documents', 'UPDATE', $newDocument->id, ['employeeId' => $employee->id], (int) $request->user()->id);

                if ($oldStoragePath !== '' && $oldStoragePath !== $path) {
                    DB::afterCommit(function () use ($disk, $oldStoragePath): void {
                        Storage::disk($disk)->delete($oldStoragePath);
                    });
                }

                return $newDocument;
            });
        } catch (Throwable $exception) {
            Storage::disk($disk)->delete($path);
            throw $exception;
        }

        if ($oldPath && $oldPath !== $path) {
            Storage::disk($disk)->delete($oldPath);
        }

        return response()->json(['data' => $this->present($newDocument)]);
    }

    /**
     * Delete an employee document from disk and database record.
     *
     * @return JsonResponse Confirmation response.
     */
    public function deleteEmployeeDocument(Request $request, Employee $employee, HubDocument $document): JsonResponse
    {
        abort_unless($document->employee_id === $employee->id, 404);
        abort_unless($this->canManageEmployeeDocuments($request, $employee), 403);
        abort_unless($this->canDeleteDocument($request, $document), 403);

        $disk = config('filesystems.default');
        $path = $document->storage_path;

        DB::transaction(function () use ($request, $document) {
            $title = $document->title;
            $category = $document->category;
            $fileName = $document->file_name;
            $document->delete();
            AuditLogger::record($request, 'Employee Documents', 'Deleted employee document', $document->id, $title, $fileName, $category);
            RealtimeEventService::publish('documents', 'DELETE', $document->id, ['employeeId' => $document->employee_id], (int) $request->user()->id);
        });

        if ($path) {
            Storage::disk($disk)->delete($path);
        }

        return response()->json(['message' => 'Document deleted successfully.']);
    }

    /**
     * Stream an institutional policy or general managed document file to the client.
     */
    public function download(Request $request, HubDocument $document): StreamedResponse
    {
        abort_unless($this->canAccess($request, $document), 404);
        abort_unless(Storage::disk(config('filesystems.default'))->exists($document->storage_path), 404);

        AuditLogger::record($request, 'Documents & Policies', 'Downloaded document', $document->id, $document->title, null, $document->category);

        return Storage::disk(config('filesystems.default'))->download($document->storage_path, $document->file_name);
    }

    /**
     * Stream a secured employee compliance document file to the client.
     */
    public function downloadEmployeeDocument(Request $request, Employee $employee, HubDocument $document): StreamedResponse
    {
        abort_unless($document->employee_id === $employee->id, 404);
        abort_unless($this->canAccessEmployeeDocument($request, $employee, $document), 403);
        abort_unless(Storage::disk(config('filesystems.default'))->exists($document->storage_path), 404);

        AuditLogger::record($request, 'Employee Documents', 'Downloaded employee document', $document->id, $document->title, null, $document->category);

        return Storage::disk(config('filesystems.default'))->download($document->storage_path, $document->file_name);
    }

    private function canAccess(Request $request, HubDocument $document): bool
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $isUnlinkedAdmin = $user->entity_id === null
                && $user->department_id === null
                && $user->staff_id === null;
            if ($isUnlinkedAdmin && ($document->employee_id !== null || $document->entity_scope !== null || $document->department_scope !== null)) {
                return false;
            }
            return true;
        }
        if ($document->is_sensitive || in_array($document->access_level, ['Restricted_PCCM_Only', 'PCCM_Only'], true)) {
            return false;
        }
        // Individual employee compliance documents must strictly follow employee-document ownership/scoping
        if ($document->employee_id !== null) {
            $employee = $document->employee ?? Employee::query()->find($document->employee_id);
            if (! $employee) {
                return false;
            }

            return $this->canAccessEmployeeDocument($request, $employee, $document);
        }
        $normalizedScope = strtolower(trim((string) ($document->entity_scope ?? '')));
        $isOrgWide = $normalizedScope === ''
            || $normalizedScope === 'all citadel entities'
            || $normalizedScope === 'all entities'
            || $normalizedScope === 'all';
        if (! $isOrgWide) {
            $userEntityName = strtolower(trim((string) ($user->entity?->name ?? '')));
            $userEntityShort = strtolower(trim((string) ($user->entity?->short_code ?? '')));
            $matchesEntity = Entity::sameEntity($user->entity_id, (string) $document->entity_scope)
                || ($userEntityName !== '' && $userEntityName === $normalizedScope)
                || ($userEntityShort !== '' && $userEntityShort === $normalizedScope);

            if (! $matchesEntity) {
                return false;
            }
        }
        if ($document->access_level === 'Departmental') {
            $normalizedDeptScope = strtolower(trim((string) ($document->department_scope ?? '')));
            $userDeptName = strtolower(trim((string) ($user->department?->name ?? '')));
            $userDeptCode = strtolower(trim((string) ($user->department?->code ?? '')));
            if ($normalizedDeptScope === '' || ! $user->department || ($normalizedDeptScope !== $userDeptName && $normalizedDeptScope !== $userDeptCode)) {
                return false;
            }
        }

        return true;
    }

    private function canViewEmployeeDocuments(Request $request, Employee $employee): bool
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $role = RoleAuthorization::canonical($user->role);
        if ($role === null || $role === 'VIEWER') {
            return false;
        }

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            return Entity::sameEntity($employee->entity_id, $user->entity_id);
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return $employee->department_id !== null && (int) $employee->department_id === (int) $user->department_id;
        }

        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        if ($selfEmployee !== null && (int) $employee->id === (int) $selfEmployee->id) {
            return true;
        }

        if (RoleAuthorization::isSupervisor($user)) {
            $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];

            return in_array((int) $employee->id, $allowedIds, true);
        }

        return false;
    }

    private function canManageEmployeeDocuments(Request $request, Employee $employee): bool
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $role = RoleAuthorization::canonical($user->role);
        if ($role === null || $role === 'VIEWER') {
            return false;
        }

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            return Entity::sameEntity($employee->entity_id, $user->entity_id);
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return $employee->department_id !== null && (int) $employee->department_id === (int) $user->department_id;
        }

        if (in_array($role, ['EMPLOYEE', 'MANAGER'], true)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user);

            return $selfEmployee !== null && (int) $employee->id === (int) $selfEmployee->id;
        }

        return false;
    }

    private function canReplaceDocument(Request $request, HubDocument $document): bool
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $role = RoleAuthorization::canonical($user->role);

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            return true;
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return true;
        }

        if (in_array($role, ['EMPLOYEE', 'MANAGER'], true)) {
            return (string) $document->uploaded_by === (string) $user->id;
        }

        return false;
    }

    private function canDeleteDocument(Request $request, HubDocument $document): bool
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return true;
        }

        $rawRole = strtoupper(trim((string) $user->role));
        $role = RoleAuthorization::canonical($user->role);

        if ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
            return true;
        }

        if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
            return true;
        }

        if (in_array($role, ['EMPLOYEE', 'MANAGER'], true)) {
            return (string) $document->uploaded_by === (string) $user->id;
        }

        return false;
    }

    private function canAccessEmployeeDocument(Request $request, Employee $employee, HubDocument $document): bool
    {
<<<<<<< HEAD
        if (! $this->canViewEmployeeDocuments($request, $employee)) {
            return false;
        }

        if ($document->is_sensitive || in_array($document->access_level, ['Restricted_PCCM_Only', 'PCCM_Only'], true)) {
            $user = $request->user();
            return RoleAuthorization::isGlobalHrOrAdmin($user);
        }

        return true;
=======
        if (! RoleAuthorization::isGlobalHrOrAdmin($request->user())
            && ($document->is_sensitive || in_array($document->access_level, ['Restricted_PCCM_Only', 'PCCM_Only'], true))) {
            return false;
        }

        return $this->canViewEmployeeDocuments($request, $employee);
>>>>>>> origin/main
    }

    /** @return array<int, int> */
    private function viewableEmployeeIds(\App\Models\User $user, ?Employee $selfEmployee): array
    {
        $role = RoleAuthorization::canonical($user->role);
        if ($role === null || $role === 'VIEWER') {
            return [];
        }

        $rawRole = strtoupper(trim((string) $user->role));
        if ($rawRole === 'BUSINESS_HEAD') {
            $entityId = $user->entity_id ?? $selfEmployee?->entity_id;
            $matches = $entityId !== null ? Entity::matchingEntityIds($entityId) : [];

            return $matches === []
                ? []
                : Employee::query()->whereIn('entity_id', $matches)->pluck('id')->map(fn ($id) => (int) $id)->all();
        }

        if ($rawRole === 'DEPARTMENT_HEAD') {
            $deptId = $user->department_id ?? $selfEmployee?->department_id;

            return $deptId === null
                ? []
                : Employee::query()->where('department_id', $deptId)->pluck('id')->map(fn ($id) => (int) $id)->all();
        }

        if (RoleAuthorization::isSupervisor($user)) {
            return RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
        }

        return $selfEmployee !== null ? [(int) $selfEmployee->id] : [];
    }

    private function present(HubDocument $document): array
    {
        return [
            'id' => $document->id,
            'employeeId' => $document->employee_id,
            'employeeStaffId' => $document->employee?->staff_id,
            'employeeName' => $document->employee?->full_name,
            'title' => $document->title,
            'description' => $document->description,
            'fileName' => $document->file_name,
            'fileSize' => (string) $document->file_size,
            'fileType' => $document->file_type,
            'category' => $document->category,
            'accessLevel' => $document->access_level,
            'entityScope' => $document->entity_scope,
            'departmentScope' => $document->department_scope,
            'uploadedBy' => $document->uploadedBy?->name ?? 'Staff',
            'uploadedById' => $document->uploaded_by,
            'uploadedDate' => $document->created_at?->toISOString(),
            'version' => $document->version,
            'versionNumber' => $document->version_number,
            'previousVersionId' => $document->previous_version_id,
            'issueDate' => $document->issue_date?->format('Y-m-d'),
            'expiryDate' => $document->expiry_date?->format('Y-m-d'),
            'downloadUrl' => $document->employee_id
                ? url("/api/v1/employees/{$document->employee_id}/documents/{$document->id}/download")
                : url("/api/v1/documents/{$document->id}/download"),
            'isSensitive' => $document->is_sensitive,
        ];
    }
}
