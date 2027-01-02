<?php

/**
 * ============================================================
 * PROJECT: Citadel People Hub
 *
 * ORIGINAL AUTHOR: Vincent Agber
 * GITHUB: https://github.com/vincentagber
 * REPOSITORY: https://github.com/vincentagber/Citadel-People-Hub
 *
 * COPYRIGHT: © 2026 Vincent Agber
 * ALL RIGHTS RESERVED.
 *
 * This software is the intellectual property of Vincent Agber.
 *
 * Unauthorized reproduction, redistribution, or modification
 * of this software is prohibited except as expressly permitted
 * by the applicable licence or written authorization.
 *
 * For licensing and modification permissions, contact:
 * vincent.agber@citadel.org
 *
 * ============================================================
 */

use App\Http\Controllers\Api\AttendanceController;
use App\Http\Controllers\Api\AuditController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\ClaimController;
use App\Http\Controllers\Api\DashboardController;
use App\Http\Controllers\Api\DocumentController;
use App\Http\Controllers\Api\EmailController;
use App\Http\Controllers\Api\EmployeeController;
use App\Http\Controllers\Api\GovernanceController;
use App\Http\Controllers\Api\HolidayController;
use App\Http\Controllers\Api\HrmSettingController;
use App\Http\Controllers\Api\IdentityLinkController;
use App\Http\Controllers\Api\JobTitleController;
use App\Http\Controllers\Api\LeaveController;
use App\Http\Controllers\Api\LeaveWebhookController;
use App\Http\Controllers\Api\NotificationController;
use App\Http\Controllers\Api\PayrollEngineController;
use App\Http\Controllers\Api\OffboardingController;
use App\Http\Controllers\Api\OrganizationController;
use App\Http\Controllers\Api\OvertimeController;
use App\Http\Controllers\Api\PayGradeController;
use App\Http\Controllers\Api\PayrollController;
use App\Http\Controllers\Api\PerformanceController;
use App\Http\Controllers\Api\ProjectController;
use App\Http\Controllers\Api\RealtimeController;
use App\Http\Controllers\Api\RecruitmentPipelineController;
use App\Http\Controllers\Api\ReportController;
use App\Http\Controllers\Api\ShiftController;
use App\Http\Controllers\Api\TalentController;
use App\Http\Controllers\Api\TaskController;
use App\Http\Controllers\Api\TeamNoteController;
use App\Http\Controllers\Api\TimesheetController;
use App\Http\Controllers\Api\TrainingController;
use App\Http\Controllers\Api\UserAccessController;
use Illuminate\Support\Facades\Route;

Route::prefix('v1')->group(function () {
    Route::get('/health', fn () => response()->json(['status' => 'ok', 'service' => config('app.name')]));
    Route::post('/auth/login', [AuthController::class, 'login'])->middleware('throttle:login')->name('login');
    Route::post('/auth/register', [AuthController::class, 'register'])->middleware('throttle:login');
    Route::post('/auth/forgot-password', [AuthController::class, 'forgotPassword'])->middleware('throttle:login');
    Route::post('/auth/reset-password', [AuthController::class, 'resetPassword'])->middleware('throttle:login');
    // Stream endpoint authenticates via Bearer header or single-use X-Realtime-Ticket header.
    Route::get('/realtime/stream', [RealtimeController::class, 'stream'])->middleware('throttle:realtime');

    Route::middleware(['auth:sanctum', \App\Http\Middleware\EnsureActiveWorkspaceUser::class, 'throttle:api'])->group(function () {
        Route::get('/auth/user', [AuthController::class, 'me']);
        Route::patch('/auth/profile', [AuthController::class, 'updateProfile']);
        Route::post('/auth/logout', [AuthController::class, 'logout']);
        Route::get('/auth/registrations/pending', [AuthController::class, 'pendingRegistrations']);
        Route::post('/auth/registrations/{user}/approve', [AuthController::class, 'approveRegistration'])->middleware('throttle:mutations');
        Route::post('/auth/registrations/{user}/reject', [AuthController::class, 'rejectRegistration'])->middleware('throttle:mutations');
        Route::post('/auth/invitations', [AuthController::class, 'createInvitation'])->middleware('throttle:mutations');

        // Admin Access Control, Roles & Per-User Permissions Management (System Admin only)
        Route::prefix('admin')->group(function () {
            Route::get('/access-control/metadata', [UserAccessController::class, 'metadata']);
            Route::get('/users', [UserAccessController::class, 'index']);
            Route::post('/users', [UserAccessController::class, 'store'])->middleware('throttle:mutations');
            Route::patch('/users/{user}', [UserAccessController::class, 'update'])->middleware('throttle:mutations');
            Route::patch('/users/{user}/status', [UserAccessController::class, 'toggleStatus'])->middleware('throttle:mutations');
            Route::get('/invitations', [UserAccessController::class, 'invitations']);
        });

        Route::get('/entities', [OrganizationController::class, 'entities']);
        Route::post('/entities', [OrganizationController::class, 'createEntity'])->middleware('throttle:mutations');
        Route::get('/departments', [OrganizationController::class, 'departments']);
        Route::post('/departments', [OrganizationController::class, 'createDepartment'])->middleware('throttle:mutations');
        Route::patch('/departments/{department}', [OrganizationController::class, 'updateDepartment'])->middleware('throttle:mutations');

        Route::get('/dashboard/summary', [DashboardController::class, 'summary']);
        Route::get('/realtime/events', [RealtimeController::class, 'events']);
        Route::post('/realtime/ticket', [RealtimeController::class, 'issueTicket']);

        Route::apiResource('employees', EmployeeController::class)->except(['destroy']);
        Route::get('/employees/{employee}/hierarchy', [EmployeeController::class, 'hierarchy']);
        Route::post('/employees/{employee}/avatar', [EmployeeController::class, 'uploadAvatar'])->middleware('throttle:mutations');
        Route::delete('/employees/{employee}', [EmployeeController::class, 'destroy'])->middleware('throttle:mutations');

        // Public company Staff Directory & Reporting Hierarchy (non-sensitive work fields only)
        Route::get('/directory', [EmployeeController::class, 'directory']);
        Route::get('/directory/{employee}/hierarchy', [EmployeeController::class, 'directoryHierarchy']);

        Route::get('/leave-requests', [LeaveController::class, 'index']);
        Route::get('/employees/{employeeId}/leave-requests', [LeaveController::class, 'forEmployee']);
        Route::post('/leave-requests', [LeaveController::class, 'store'])->middleware('throttle:mutations');
        Route::get('/leave-requests/{leaveRequest}/attachment', [LeaveController::class, 'downloadAttachment']);
        Route::patch('/leave-requests/{leaveRequest}', [LeaveController::class, 'resubmit'])->middleware('throttle:mutations');
        Route::patch('/leave-requests/{leaveRequest}/resubmit', [LeaveController::class, 'resubmit'])->middleware('throttle:mutations');
        Route::patch('/leave-requests/{leaveRequest}/status', [LeaveController::class, 'updateStatus'])->middleware('throttle:mutations');
        Route::get('/leave/team-calendar', [LeaveController::class, 'teamCalendar']);
        Route::get('/leave/categories', [LeaveController::class, 'categories']);
        Route::post('/leave/policies', [LeaveController::class, 'storePolicy'])->middleware('throttle:mutations');
        Route::post('/leave/categories', [LeaveController::class, 'storeCategory'])->middleware('throttle:mutations');
        Route::patch('/leave/categories/{leaveCategory}', [LeaveController::class, 'updateCategory'])->middleware('throttle:mutations');
        Route::delete('/leave/categories/{leaveCategory}', [LeaveController::class, 'destroyCategory'])->middleware('throttle:mutations');
        Route::get('/leave-types', [LeaveController::class, 'categories']);
        Route::post('/leave-types', [LeaveController::class, 'storeCategory'])->middleware('throttle:mutations');
        Route::patch('/leave-types/{leaveCategory}', [LeaveController::class, 'updateCategory'])->middleware('throttle:mutations');
        Route::put('/leave-types/{leaveCategory}', [LeaveController::class, 'updateCategory'])->middleware('throttle:mutations');
        Route::delete('/leave-types/{leaveCategory}', [LeaveController::class, 'destroyCategory'])->middleware('throttle:mutations');
        Route::get('/leave/balances', [LeaveController::class, 'balances']);
        Route::get('/employees/{employeeId}/leave-balances', [LeaveController::class, 'balances']);
        Route::post('/leave/entitlements', [LeaveController::class, 'storeEntitlement'])->middleware('throttle:mutations');

        // Leave webhook endpoints (HR/Admin only)
        Route::get('/leave/webhooks', [LeaveWebhookController::class, 'index']);
        Route::post('/leave/webhooks', [LeaveWebhookController::class, 'store'])->middleware('throttle:mutations');
        Route::delete('/leave/webhooks/{webhookEndpoint}', [LeaveWebhookController::class, 'destroy'])->middleware('throttle:mutations');
        Route::get('/leave/webhooks/logs', [LeaveWebhookController::class, 'logs']);

        // Payroll Backend Endpoints
        Route::prefix('payroll')->group(function () {
            Route::get('/templates', [PayrollController::class, 'templates']);
            Route::post('/templates', [PayrollController::class, 'storeTemplate'])->middleware('throttle:mutations');

            Route::get('/assignments', [PayrollController::class, 'assignments']);
            Route::post('/assignments', [PayrollController::class, 'assignTemplate'])->middleware('throttle:mutations');

            Route::get('/runs', [PayrollController::class, 'runs']);
            Route::get('/monthly-summary', [PayrollController::class, 'monthlySummary']);
            Route::post('/runs', [PayrollController::class, 'generateRun'])->middleware('throttle:payroll');
            Route::get('/runs/{run}', [PayrollController::class, 'showRun']);
            Route::patch('/runs/{run}', [PayrollController::class, 'updateRun'])->middleware('throttle:mutations');
            Route::delete('/runs/{run}', [PayrollController::class, 'destroyRun'])->middleware('throttle:mutations');
            Route::post('/runs/{run}/items', [PayrollController::class, 'addRunItem'])->middleware('throttle:mutations');
            Route::patch('/runs/{run}/items/{item}', [PayrollController::class, 'updateRunItem'])->middleware('throttle:mutations');
            Route::delete('/runs/{run}/items/{item}', [PayrollController::class, 'removeRunItem'])->middleware('throttle:mutations');
            Route::post('/runs/{run}/submit', [PayrollController::class, 'submitRun'])->middleware('throttle:mutations');
            Route::post('/runs/{run}/approve', [PayrollController::class, 'approveRun'])->middleware('throttle:mutations');
            Route::post('/runs/{run}/reject', [PayrollController::class, 'rejectRun'])->middleware('throttle:mutations');
            Route::post('/runs/{run}/finalize', [PayrollController::class, 'finalizeRun'])->middleware('throttle:payroll');
            Route::post('/runs/{run}/adjustments', [PayrollController::class, 'createAdjustmentRun'])->middleware('throttle:payroll');

            Route::get('/payslips', [PayrollController::class, 'payslips']);
            Route::get('/payslips/{item}', [PayrollController::class, 'showPayslip']);
            Route::patch('/payslips/{item}/paid', [PayrollController::class, 'markPayslipPaid'])->middleware('throttle:mutations');

            Route::get('/loans', [PayrollController::class, 'loans']);
            Route::post('/loans', [PayrollController::class, 'storeLoan'])->middleware('throttle:mutations');
            Route::patch('/loans/{loan}/approve', [PayrollController::class, 'approveLoan'])->middleware('throttle:mutations');
            Route::post('/loans/{loan}/settle', [PayrollController::class, 'settleLoan'])->middleware('throttle:mutations');

            Route::get('/deductions', [PayrollController::class, 'deductions']);
            Route::post('/deductions', [PayrollController::class, 'storeDeduction'])->middleware('throttle:mutations');

            Route::get('/provident-funds', [PayrollController::class, 'providentFunds']);
            Route::post('/provident-funds', [PayrollController::class, 'storeProvidentFund'])->middleware('throttle:mutations');

            Route::get('/bonuses', [PayrollController::class, 'bonuses']);
            Route::post('/bonuses', [PayrollController::class, 'storeBonus'])->middleware('throttle:mutations');
            Route::delete('/bonuses/{bonus}', [PayrollController::class, 'destroyBonus'])->middleware('throttle:mutations');

            Route::get('/excel-templates', [PayrollController::class, 'excelTemplates']);
            Route::post('/excel-templates', [PayrollController::class, 'storeExcelTemplate'])->middleware('throttle:mutations');
            Route::get('/excel-templates/{template}', [PayrollController::class, 'showExcelTemplate']);
            Route::patch('/excel-templates/{template}', [PayrollController::class, 'updateExcelTemplate'])->middleware('throttle:mutations');
            Route::delete('/excel-templates/{template}', [PayrollController::class, 'destroyExcelTemplate'])->middleware('throttle:mutations');

            Route::get('/import-batches', [PayrollController::class, 'importBatches']);
            Route::get('/import-batches/{batch}', [PayrollController::class, 'showImportBatch']);
            Route::post('/import-batches/{batch}/process', [PayrollController::class, 'processImportBatch'])->middleware('throttle:payroll');
            Route::patch('/import-rows/{row}', [PayrollController::class, 'updateImportRow'])->middleware('throttle:mutations');
            Route::post('/excel-preview', [PayrollController::class, 'previewExcel'])->middleware('throttle:payroll');
            Route::post('/excel-import', [PayrollController::class, 'importExcel'])->middleware('throttle:payroll');

            Route::get('/adjustments', [PayrollController::class, 'adjustments']);
            Route::post('/adjustments', [PayrollController::class, 'storeAdjustment'])->middleware('throttle:mutations');
            Route::get('/penalty-rules', [PayrollController::class, 'penaltyRules']);
            Route::post('/penalty-rules', [PayrollController::class, 'storePenaltyRule'])->middleware('throttle:mutations');
            Route::patch('/penalty-rules/{rule}', [PayrollController::class, 'updatePenaltyRule'])->middleware('throttle:mutations');
            Route::delete('/penalty-rules/{rule}', [PayrollController::class, 'destroyPenaltyRule'])->middleware('throttle:mutations');
            Route::get('/proration-records', [PayrollController::class, 'prorationRecords']);
            Route::post('/proration-records', [PayrollController::class, 'storeProrationRecord'])->middleware('throttle:mutations');
            Route::get('/tax-rules', [PayrollController::class, 'taxRules']);
            Route::put('/tax-rules/{code}', [PayrollController::class, 'upsertTaxRule'])->middleware('throttle:mutations');
            Route::post('/tax-rules/{code}/verify', [PayrollController::class, 'verifyTaxRule'])->middleware('throttle:mutations');

            // Config-Driven Payroll Engine Endpoints (Gross-to-Net, Multi-Step Approval, Immutability & Audit)
            Route::prefix('engine')->group(function () {
                Route::get('/tax-rules', [PayrollEngineController::class, 'taxRules']);
                Route::post('/calculate-preview', [PayrollEngineController::class, 'calculatePreview']);
                Route::post('/runs', [PayrollEngineController::class, 'createRun'])->middleware('throttle:payroll');
                Route::get('/runs/{runId}', [PayrollEngineController::class, 'showRun']);
                Route::post('/runs/{runId}/submit', [PayrollEngineController::class, 'submitRun'])->middleware('throttle:mutations');
                Route::post('/runs/{runId}/approve', [PayrollEngineController::class, 'approveRun'])->middleware('throttle:mutations');
                Route::post('/runs/{runId}/reject', [PayrollEngineController::class, 'rejectRun'])->middleware('throttle:mutations');
                Route::post('/runs/{runId}/finalize', [PayrollEngineController::class, 'finalizeRun'])->middleware('throttle:payroll');
                Route::post('/runs/{runId}/adjustments', [PayrollEngineController::class, 'createAdjustmentRun'])->middleware('throttle:payroll');
                Route::get('/runs/{runId}/audit-logs', [PayrollEngineController::class, 'auditLogs']);
            });
        });

        // Projects & Tasks (Trellis)
        Route::apiResource('projects', ProjectController::class);
        Route::apiResource('tasks', TaskController::class);
        Route::patch('/tasks/{task}/status', [TaskController::class, 'updateStatus'])->middleware('throttle:mutations');
        Route::patch('/tasks/{task}/assignment', [TaskController::class, 'updateAssignment'])->middleware('throttle:mutations');
        Route::patch('/tasks/{task}/checklist', [TaskController::class, 'updateChecklist'])->middleware('throttle:mutations');
        Route::post('/tasks/{task}/comments', [TaskController::class, 'addComment'])->middleware('throttle:mutations');

        Route::get('/attendance', [AttendanceController::class, 'index']);
        Route::get('/attendance/today-summary', [AttendanceController::class, 'todaySummary']);
        Route::get('/attendance/biometric-punches', [AttendanceController::class, 'biometricPunches']);
        Route::post('/attendance/biometric-imports', [AttendanceController::class, 'importBiometricPunches'])->middleware('throttle:payroll');
        Route::post('/attendance/clock-in', [AttendanceController::class, 'clockIn'])->middleware('throttle:mutations');
        Route::post('/attendance/{attendanceRecord}/clock-out', [AttendanceController::class, 'clockOut'])->middleware('throttle:mutations');

        // Ported SalePro HR Modules: Shifts, Overtime, Holidays, and HRM Attendance Defaults
        Route::get('/shifts', [ShiftController::class, 'index']);
        Route::post('/shifts', [ShiftController::class, 'store'])->middleware('throttle:mutations');
        Route::patch('/shifts/{shift}', [ShiftController::class, 'update'])->middleware('throttle:mutations');
        Route::put('/shifts/{shift}', [ShiftController::class, 'update'])->middleware('throttle:mutations');
        Route::delete('/shifts/{shift}', [ShiftController::class, 'destroy'])->middleware('throttle:mutations');

        Route::get('/overtimes', [OvertimeController::class, 'index']);
        Route::post('/overtimes', [OvertimeController::class, 'store'])->middleware('throttle:mutations');
        Route::patch('/overtimes/{overtime}', [OvertimeController::class, 'update'])->middleware('throttle:mutations');
        Route::put('/overtimes/{overtime}', [OvertimeController::class, 'update'])->middleware('throttle:mutations');
        Route::delete('/overtimes/{overtime}', [OvertimeController::class, 'destroy'])->middleware('throttle:mutations');

        Route::get('/holidays', [HolidayController::class, 'index']);
        Route::get('/holidays/calendar/{year}/{month}', [HolidayController::class, 'myHoliday']);
        Route::post('/holidays', [HolidayController::class, 'store'])->middleware('throttle:mutations');
        Route::patch('/holidays/{holiday}', [HolidayController::class, 'update'])->middleware('throttle:mutations');
        Route::put('/holidays/{holiday}', [HolidayController::class, 'update'])->middleware('throttle:mutations');
        Route::post('/holidays/{holiday}/approve', [HolidayController::class, 'approve'])->middleware('throttle:mutations');
        Route::delete('/holidays/{holiday}', [HolidayController::class, 'destroy'])->middleware('throttle:mutations');

        Route::get('/hrm-settings', [HrmSettingController::class, 'show']);
        Route::post('/hrm-settings', [HrmSettingController::class, 'store'])->middleware('throttle:mutations');
        Route::put('/hrm-settings', [HrmSettingController::class, 'store'])->middleware('throttle:mutations');

        Route::get('/documents', [DocumentController::class, 'index']);
        Route::post('/documents', [DocumentController::class, 'store'])->middleware('throttle:mutations');
        Route::get('/documents/{document}/download', [DocumentController::class, 'download']);

        // Employee Documents
        Route::get('/employees/{employee}/documents', [DocumentController::class, 'forEmployee']);
        Route::post('/employees/{employee}/documents', [DocumentController::class, 'storeEmployeeDocument'])->middleware('throttle:mutations');
        Route::post('/employees/{employee}/documents/{document}/replace', [DocumentController::class, 'replaceEmployeeDocument'])->middleware('throttle:mutations');
        Route::delete('/employees/{employee}/documents/{document}', [DocumentController::class, 'deleteEmployeeDocument'])->middleware('throttle:mutations');
        Route::get('/employees/{employee}/documents/{document}/download', [DocumentController::class, 'downloadEmployeeDocument']);

        Route::get('/notifications', [NotificationController::class, 'index']);
        Route::patch('/notifications/{notification}/read', [NotificationController::class, 'markRead']);
        Route::post('/notifications/read-all', [NotificationController::class, 'markAllRead']);

        Route::get('/audit-logs', [AuditController::class, 'index']);

        Route::get('/identity-links', [IdentityLinkController::class, 'index']);
        Route::get('/identity-links/{identityLink}', [IdentityLinkController::class, 'show']);
        Route::post('/identity-links', [IdentityLinkController::class, 'store']);
        Route::delete('/identity-links/{identityLink}', [IdentityLinkController::class, 'revoke']);
        Route::get('/auth/identity', [IdentityLinkController::class, 'me']);

        Route::get('/onboarding-journeys', [TalentController::class, 'journeys']);
        Route::post('/onboarding-journeys', [TalentController::class, 'createJourney'])->middleware('throttle:mutations');
        Route::post('/onboarding-journeys/{journey}/tasks', [TalentController::class, 'createOnboardingTask'])->middleware('throttle:mutations');
        Route::patch('/onboarding-journeys/{journey}/tasks/reorder', [TalentController::class, 'reorderTasks']);
        Route::post('/onboarding-journeys/{journey}/tasks/{taskId}/reminder', [TalentController::class, 'remindTask']);
        Route::patch('/onboarding-journeys/{journey}/tasks/{taskId}', [TalentController::class, 'updateTask']);
        Route::post('/onboarding-journeys/{journey}/reminders', [TalentController::class, 'remindBulkTasks']);
        Route::post('/onboarding-journeys/{journey}/complete', [TalentController::class, 'completeJourney']);
        Route::post('/onboarding-journeys/{journey}/probation-decision', [TalentController::class, 'decideProbation'])->middleware('throttle:mutations');
        Route::patch('/onboarding-journeys/{journey}/documents/{documentId}', [TalentController::class, 'updateDocument']);
        Route::patch('/onboarding-journeys/{journey}/orientation/{itemId}', [TalentController::class, 'updateOrientation']);
        Route::get('/checklist-templates', [TalentController::class, 'checklistTemplates']);
        Route::post('/checklist-templates', [TalentController::class, 'createChecklistTemplate'])->middleware('throttle:mutations');
        Route::patch('/checklist-templates/{template}', [TalentController::class, 'updateChecklistTemplate'])->middleware('throttle:mutations');
        Route::delete('/checklist-templates/{template}', [TalentController::class, 'deleteChecklistTemplate'])->middleware('throttle:mutations');

        // 5-Stage Offboarding & Clearance Workflow
        Route::get('/offboarding/requests', [OffboardingController::class, 'index']);
        Route::post('/offboarding/requests', [OffboardingController::class, 'store'])->middleware('throttle:mutations');
        Route::post('/offboarding/requests/{offboardingRequest}/manager-endorse', [OffboardingController::class, 'managerEndorse']);
        Route::post('/offboarding/requests/{offboardingRequest}/verify-notice', [OffboardingController::class, 'verifyNotice']);
        Route::post('/offboarding/requests/{offboardingRequest}/schedule-interview', [OffboardingController::class, 'scheduleInterview']);
        Route::patch('/offboarding/requests/{offboardingRequest}/clearance', [OffboardingController::class, 'updateClearance']);
        Route::post('/offboarding/requests/{offboardingRequest}/finalize', [OffboardingController::class, 'finalize']);
        Route::get('/requisitions', [TalentController::class, 'requisitions']);
        Route::post('/requisitions', [TalentController::class, 'createRequisition'])->middleware('throttle:mutations');
        Route::patch('/requisitions/{requisition}/status', [TalentController::class, 'updateRequisitionStatus'])->middleware('throttle:mutations');

        // Organizational Classifications (Job Titles & Pay Grades)
        Route::apiResource('job-titles', JobTitleController::class);
        Route::apiResource('pay-grades', PayGradeController::class);

        // Timesheet Management & Workflow
        Route::get('/timesheets', [TimesheetController::class, 'index']);
        Route::get('/timesheets/{timesheet}', [TimesheetController::class, 'show']);
        Route::post('/timesheets', [TimesheetController::class, 'store'])->middleware('throttle:mutations');
        Route::post('/timesheets/{timesheet}/submit', [TimesheetController::class, 'submit'])->middleware('throttle:mutations');
        Route::post('/timesheets/{timesheet}/approve', [TimesheetController::class, 'approve'])->middleware('throttle:mutations');
        Route::post('/timesheets/{timesheet}/reject', [TimesheetController::class, 'reject'])->middleware('throttle:mutations');
        Route::post('/timesheets/{timesheet}/reset', [TimesheetController::class, 'reset'])->middleware('throttle:mutations');

        // Performance Reviews & KPIs
        Route::get('/performance/kpis', [PerformanceController::class, 'kpis']);
        Route::post('/performance/kpis', [PerformanceController::class, 'storeKpi'])->middleware('throttle:mutations');
        Route::patch('/performance/kpis/{kpi}', [PerformanceController::class, 'updateKpi'])->middleware('throttle:mutations');
        Route::delete('/performance/kpis/{kpi}', [PerformanceController::class, 'destroyKpi'])->middleware('throttle:mutations');
        Route::get('/performance/reviews', [PerformanceController::class, 'reviews']);
        Route::get('/performance/reviews/{performanceReview}', [PerformanceController::class, 'showReview']);
        Route::post('/performance/reviews', [PerformanceController::class, 'storeReview'])->middleware('throttle:mutations');
        Route::post('/performance/reviews/{performanceReview}/self-reflection', [PerformanceController::class, 'submitSelfReflection'])->middleware('throttle:mutations');
        Route::post('/performance/reviews/{performanceReview}/evaluate', [PerformanceController::class, 'evaluateReview'])->middleware('throttle:mutations');
        Route::post('/performance/reviews/{performanceReview}/return-for-calibration', [PerformanceController::class, 'returnForCalibration'])->middleware('throttle:mutations');
        Route::post('/performance/reviews/{performanceReview}/approve', [PerformanceController::class, 'approveReview'])->middleware('throttle:mutations');
        Route::post('/performance/reviews/{performanceReview}/recommend-action', [PerformanceController::class, 'recommendLifecycleAction'])->middleware('throttle:mutations');

        // Recruitment Pipeline & Candidate ATS
        Route::get('/recruitment/vacancies', [RecruitmentPipelineController::class, 'vacancies']);
        Route::post('/recruitment/vacancies', [RecruitmentPipelineController::class, 'storeVacancy'])->middleware('throttle:mutations');
        Route::patch('/recruitment/vacancies/{jobVacancy}', [RecruitmentPipelineController::class, 'updateVacancy'])->middleware('throttle:mutations');
        Route::get('/recruitment/candidates', [RecruitmentPipelineController::class, 'candidates']);
        Route::get('/recruitment/candidates/{candidate}', [RecruitmentPipelineController::class, 'showCandidate']);
        Route::post('/recruitment/candidates', [RecruitmentPipelineController::class, 'storeCandidate'])->middleware('throttle:mutations');
        Route::patch('/recruitment/candidates/{candidate}/status', [RecruitmentPipelineController::class, 'updateCandidateStatus'])->middleware('throttle:mutations');
        Route::post('/recruitment/candidates/{candidate}/interviews', [RecruitmentPipelineController::class, 'scheduleInterview'])->middleware('throttle:mutations');
        Route::patch('/recruitment/interviews/{candidateInterview}', [RecruitmentPipelineController::class, 'updateInterviewResult'])->middleware('throttle:mutations');

        // Corporate Training & Learning Management
        Route::get('/training/courses', [TrainingController::class, 'courses']);
        Route::post('/training/courses', [TrainingController::class, 'storeCourse'])->middleware('throttle:mutations');
        Route::patch('/training/courses/{trainingCourse}', [TrainingController::class, 'updateCourse'])->middleware('throttle:mutations');
        Route::get('/training/sessions', [TrainingController::class, 'sessions']);
        Route::post('/training/sessions', [TrainingController::class, 'storeSession'])->middleware('throttle:mutations');
        Route::patch('/training/sessions/{trainingSession}', [TrainingController::class, 'updateSession'])->middleware('throttle:mutations');
        Route::delete('/training/sessions/{trainingSession}', [TrainingController::class, 'destroySession'])->middleware('throttle:mutations');
        Route::post('/training/sessions/{trainingSession}/enroll', [TrainingController::class, 'enrollEmployee'])->middleware('throttle:mutations');
        Route::patch('/training/enrollments/{employeeTraining}', [TrainingController::class, 'updateEmployeeTraining'])->middleware('throttle:mutations');

        // Enterprise HR Analytics & Reporting
        Route::get('/reports/workforce', [ReportController::class, 'workforce']);
        Route::get('/reports/leave-utilization', [ReportController::class, 'leaveUtilization']);
        Route::get('/reports/attendance-summary', [ReportController::class, 'attendanceSummary']);
        Route::get('/reports/recruitment-summary', [ReportController::class, 'recruitmentSummary']);

        // Employee Claims & Expense Reimbursements (OrangeHRM Parity)
        Route::get('/claims/events', [ClaimController::class, 'events']);
        Route::post('/claims/events', [ClaimController::class, 'storeEvent'])->middleware('throttle:mutations');
        Route::get('/claims/expense-types', [ClaimController::class, 'expenseTypes']);
        Route::post('/claims/expense-types', [ClaimController::class, 'storeExpenseType'])->middleware('throttle:mutations');
        Route::get('/claims', [ClaimController::class, 'requests']);
        Route::get('/claims/requests', [ClaimController::class, 'requests']);
        Route::get('/claims/requests/{claimRequest}', [ClaimController::class, 'show']);
        Route::get('/claims/{claimRequest}', [ClaimController::class, 'show']);
        Route::post('/claims', [ClaimController::class, 'store'])->middleware('throttle:mutations');
        Route::post('/claims/requests', [ClaimController::class, 'store'])->middleware('throttle:mutations');
        Route::post('/claims/requests/{claimRequest}/expenses', [ClaimController::class, 'addExpense'])->middleware('throttle:mutations');
        Route::post('/claims/{claimRequest}/expenses', [ClaimController::class, 'addExpense'])->middleware('throttle:mutations');
        Route::delete('/claims/expenses/{claimExpense}', [ClaimController::class, 'deleteExpense'])->middleware('throttle:mutations');
        Route::delete('/claims/{claimRequest}/expenses/{claimExpense}', [ClaimController::class, 'deleteExpense'])->middleware('throttle:mutations');
        Route::delete('/claims/requests/{claimRequest}/expenses/{claimExpense}', [ClaimController::class, 'deleteExpense'])->middleware('throttle:mutations');
        Route::post('/claims/requests/{claimRequest}/action', [ClaimController::class, 'action'])->middleware('throttle:mutations');
        Route::post('/claims/{claimRequest}/action', [ClaimController::class, 'action'])->middleware('throttle:mutations');

        // Workbook Governance Workflows (Sheet 5 Profile Change Approvals & Sheet 14 Lifecycle Events)
        Route::get('/governance/profile-change-requests', [GovernanceController::class, 'indexProfileChanges']);
        Route::post('/governance/profile-change-requests', [GovernanceController::class, 'storeProfileChange'])->middleware('throttle:mutations');
        Route::patch('/governance/profile-change-requests/{profileChangeRequest}/review', [GovernanceController::class, 'reviewProfileChange'])->middleware('throttle:mutations');
        Route::get('/governance/lifecycle-events', [GovernanceController::class, 'indexLifecycleEvents']);
        Route::post('/governance/lifecycle-events', [GovernanceController::class, 'storeLifecycleEvent'])->middleware('throttle:mutations');
        Route::patch('/governance/lifecycle-events/{employeeLifecycleEvent}/approve', [GovernanceController::class, 'approveLifecycleEvent'])->middleware('throttle:mutations');

        // Shared Workspace Team Notes
        Route::get('/team-notes', [TeamNoteController::class, 'index']);
        Route::post('/team-notes', [TeamNoteController::class, 'store'])->middleware('throttle:mutations');
        Route::delete('/team-notes/{teamNote}', [TeamNoteController::class, 'destroy'])->middleware('throttle:mutations');

        // Transactional Email Delivery (SendByte Africa SMTP — HR/Admin only)
        Route::get('/mail/status', [EmailController::class, 'status']);
        Route::post('/mail/send', [EmailController::class, 'send'])->middleware('throttle:mutations');
        Route::post('/mail/test', [EmailController::class, 'sendTest'])->middleware('throttle:mutations');
    });
});
