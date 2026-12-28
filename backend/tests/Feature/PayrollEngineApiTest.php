<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

final class PayrollEngineApiTest extends TestCase
{
    use RefreshDatabase;

    private User $hrAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->hrAdmin = User::create([
            'name' => 'Payroll Lead',
            'email' => 'payroll.lead@citadel.org',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'HR_STAFF',
        ]);
    }

    public function test_unauthenticated_and_employee_roles_are_blocked(): void
    {
        $this->getJson('/api/v1/payroll/engine/tax-rules')->assertUnauthorized();

        $employee = User::create([
            'name' => 'Regular Employee',
            'email' => 'staff@citadel.org',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'EMPLOYEE',
        ]);

        $this->actingAs($employee, 'sanctum')
            ->getJson('/api/v1/payroll/engine/tax-rules')
            ->assertForbidden();
    }

    public function test_tax_rules_endpoint_returns_configured_rule_sets(): void
    {
        $response = $this->actingAs($this->hrAdmin, 'sanctum')
            ->getJson('/api/v1/payroll/engine/tax-rules');

        $response->assertOk()
            ->assertJsonPath('default_rule_set', 'ng_pita_legacy')
            ->assertJsonCount(2, 'rule_sets');
    }

    public function test_calculate_preview_matches_citadel_workbook_and_rejects_bad_input(): void
    {
        // Valid preview matching Citadel December 2026 workbook
        $ok = $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson('/api/v1/payroll/engine/calculate-preview', [
                'tax_rule_set' => 'ng_pita_legacy',
                'period' => [
                    'code' => '2026-12',
                    'start_date' => '2026-12-01',
                    'end_date' => '2026-12-31',
                    'frequency' => 'monthly',
                    'proration_basis' => 'fixed_30',
                ],
                'employee' => [
                    'employee_id' => '101',
                    'employee_name' => 'Adaeze Okafor',
                    'role' => 'Faculty Lead',
                    'basic_salary' => '5.00',
                    'housing_allowance' => '6.00',
                    'transport_allowance' => '7.00',
                    'explicit_days_worked' => 30,
                    'override_paye_etr_percent' => '14.9071',
                ],
            ]);

        $ok->assertOk()
            ->assertJsonPath('data.total_gross', '18.00')
            ->assertJsonPath('data.employee_pension', '1.44')
            ->assertJsonPath('data.paye_tax', '2.68')
            ->assertJsonPath('data.net_pay', '13.88')
            ->assertJsonPath('data.employer_nsitf', '0.18');

        // Invalid input (negative basic + 45 days worked) rejected with HTTP 422
        $bad = $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson('/api/v1/payroll/engine/calculate-preview', [
                'period' => [
                    'code' => '2026-12',
                    'start_date' => '2026-12-01',
                    'end_date' => '2026-12-31',
                ],
                'employee' => [
                    'employee_id' => '101',
                    'basic_salary' => '-500.00',
                    'explicit_days_worked' => 45,
                ],
            ]);

        $bad->assertStatus(422)
            ->assertJsonStructure(['message', 'errors' => ['basic_salary', 'explicit_days_worked']]);
    }

    public function test_end_to_end_persisted_pay_run_lifecycle_immutability_adjustment_and_audit(): void
    {
        // 1. Create draft pay run
        $create = $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson('/api/v1/payroll/engine/runs', [
                'tax_rule_set' => 'ng_pita_legacy',
                'period' => [
                    'code' => '2026-12',
                    'start_date' => '2026-12-01',
                    'end_date' => '2026-12-31',
                    'frequency' => 'monthly',
                ],
                'employees' => [
                    [
                        'employee_id' => '201',
                        'employee_name' => 'Chinedu Eze',
                        'role' => 'Senior Lecturer',
                        'basic_salary' => '200000.00',
                        'housing_allowance' => '150000.00',
                        'transport_allowance' => '150000.00',
                        'statutory_flags' => ['pension' => true, 'nhf' => true, 'nhis' => false, 'nsitf' => true],
                    ],
                ],
            ]);

        $create->assertCreated()
            ->assertJsonPath('data.status', 'draft')
            ->assertJsonPath('data.totals.gross', '500000.00');

        $runId = $create->json('data.id');

        // 2. Submit for review
        $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/submit")
            ->assertOk()
            ->assertJsonPath('data.status', 'in_review');

        // 3. Out-of-order approval blocked (409)
        $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/approve", ['role' => 'finance_controller'])
            ->assertStatus(409);

        // 4. Ordered two-step approval -> approved (AUD-02: maker-checker requires distinct approver at step 2)
        $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/approve", ['role' => 'hr_manager', 'comment' => 'Headcount verified'])
            ->assertOk()
            ->assertJsonPath('data.status', 'in_review');

        // Same user cannot self-approve Step 2
        $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/approve", ['role' => 'finance_controller', 'comment' => 'Self-approve attempt'])
            ->assertForbidden();

        $financeController = User::create([
            'name' => 'Finance Controller',
            'email' => 'finance.controller@citadel.org',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'ADMIN',
        ]);

        $this->actingAs($financeController, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/approve", ['role' => 'finance_controller', 'comment' => 'Cashflow verified'])
            ->assertOk()
            ->assertJsonPath('data.status', 'approved');

        // 5. Unverified rule set blocks finalization (422) until Legal & Finance verify OR audited exception provided
        $this->actingAs($financeController, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/finalize")
            ->assertStatus(422);

        $finalized = $this->actingAs($financeController, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/finalize", [
                'allow_unverified_rule_exception' => true,
                'exception_reason' => 'Finance Controller authorized transitional PITA verification cycle.',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'finalized');

        $this->assertNotNull($finalized->json('data.lock_hash'));

        // 6. Attempt to reject finalized run -> blocked with 409
        $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/reject", ['reason' => 'Trying to reopen locked run'])
            ->assertStatus(409);

        // 7. Create auditable off-cycle adjustment run referencing finalized run
        $adj = $this->actingAs($this->hrAdmin, 'sanctum')
            ->postJson("/api/v1/payroll/engine/runs/{$runId}/adjustments", [
                'reason' => 'Backdated promotion differential for Dec 2026',
                'employees' => [
                    [
                        'employee_id' => '201',
                        'employee_name' => 'Chinedu Eze',
                        'role' => 'Senior Lecturer',
                        'basic_salary' => '200000.00',
                        'housing_allowance' => '150000.00',
                        'transport_allowance' => '150000.00',
                        'retro_adjustments' => [
                            [
                                'id' => 'RET-201',
                                'reason' => 'Promotion differential',
                                'gross_delta' => '50000.00',
                                'bht_delta' => '50000.00',
                                'taxable' => true,
                            ],
                        ],
                    ],
                ],
            ]);

        $adj->assertCreated()
            ->assertJsonPath('data.run_type', 'off_cycle_adjustment')
            ->assertJsonPath('data.parent_finalized_run_id', $runId)
            ->assertJsonPath('data.totals.gross', '50000.00');

        // 8. Verify append-only DatabaseAuditTrail persisted every transition
        $audit = $this->actingAs($this->hrAdmin, 'sanctum')
            ->getJson("/api/v1/payroll/engine/runs/{$runId}/audit-logs")
            ->assertOk();

        $actions = array_column($audit->json('data'), 'action');
        $this->assertSame([
            'created_draft',
            'submitted_for_review',
            'approved_step_1',
            'approved_step_2',
            'finalized_and_locked',
        ], $actions);
    }
}
