<?php

namespace App\Services;

use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\PayrollTaxRuleSet;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * Authoritative DB-backed Payroll Tax & Statutory Rule Set repository (PAY-01 & PAY-02).
 *
 * Lazily hydrates configured default rule sets from config/payroll_rules.php into
 * `payroll_tax_rule_sets` so HR/Finance can manage statutory rates through authenticated
 * API endpoints with versioning, deterministic SHA-256 hashes, and Legal+Finance sign-off.
 */
class PayrollTaxRuleService
{
    /**
     * Ensure configured baseline rule sets exist in the database.
     */
    public function ensureSeeded(): void
    {
        $configured = (array) config('payroll_rules.rule_sets', []);
        foreach ($configured as $key => $raw) {
            if (! is_array($raw) || empty($raw['code'])) {
                continue;
            }
            $code = (string) $raw['code'];
            if (PayrollTaxRuleSet::query()->where('code', $code)->exists()) {
                continue;
            }
            $domain = TaxRuleSet::fromArray($raw);
            PayrollTaxRuleSet::query()->create([
                'id' => (string) Str::uuid(),
                'code' => $domain->code,
                'jurisdiction' => $domain->jurisdiction,
                'currency' => $domain->currency,
                'effective_from' => $domain->effectiveFrom->format('Y-m-d'),
                'effective_to' => $domain->effectiveTo?->format('Y-m-d'),
                'rounding_mode' => $domain->roundingMode->value,
                'rules_payload' => array_merge($raw, ['config_key' => $key]),
                'rule_hash' => $domain->ruleHash(),
                'verified_by_legal' => $domain->verifiedByLegal,
                'verified_by_finance' => false,
                'version' => 1,
                'notes' => $domain->notes,
            ]);
        }
    }

    /** @return Collection<int, PayrollTaxRuleSet> */
    public function listAll(): Collection
    {
        $this->ensureSeeded();

        return PayrollTaxRuleSet::query()
            ->orderBy('jurisdiction')
            ->orderBy('code')
            ->get();
    }

    /**
     * Resolve a DB-backed PayrollTaxRuleSet by exact code (e.g. 'NG-PITA-2020')
     * or config alias key (e.g. 'ng_pita_legacy').
     */
    public function findByCodeOrKey(?string $codeOrKey): ?PayrollTaxRuleSet
    {
        if ($codeOrKey === null || trim($codeOrKey) === '') {
            return null;
        }
        $this->ensureSeeded();
        $needle = trim($codeOrKey);

        $exact = PayrollTaxRuleSet::query()->where('code', $needle)->first();
        if ($exact !== null) {
            return $exact;
        }

        // Check config alias key (e.g. 'ng_pita_legacy' -> 'NG-PITA-2020')
        $mappedCode = config("payroll_rules.rule_sets.{$needle}.code");
        if (is_string($mappedCode) && $mappedCode !== '') {
            return PayrollTaxRuleSet::query()->where('code', $mappedCode)->first();
        }

        return PayrollTaxRuleSet::query()->whereRaw('LOWER(code) = ?', [strtolower($needle)])->first();
    }

    /**
     * Resolve the authoritative TaxRuleSet model for an employee/entity/run hierarchy:
     *   1. Explicit run override (`$explicitCode`)
     *   2. Employee-level override (`employees.tax_rule_set_code` for expatriates)
     *   3. Entity-level configured rule set (`entities.tax_rule_set_code`)
     */
    public function resolveForEmployee(Employee $employee, ?string $explicitCode = null): ?PayrollTaxRuleSet
    {
        $candidateCode = $explicitCode
            ?: $employee->tax_rule_set_code
            ?: $employee->entity?->tax_rule_set_code;

        if (! empty($candidateCode)) {
            $found = $this->findByCodeOrKey((string) $candidateCode);
            if ($found === null) {
                throw new InvalidArgumentException("Unknown statutory tax rule set '{$candidateCode}'.");
            }

            return $found;
        }

        return null;
    }

    /**
     * Persist or update a jurisdiction rule set in DB.
     * Modifying statutory parameters increments `version` and resets Legal & Finance verification.
     *
     * @param  array<string, mixed>  $data
     */
    public function upsertRuleSet(string $code, array $data): PayrollTaxRuleSet
    {
        $this->ensureSeeded();

        return DB::transaction(function () use ($code, $data): PayrollTaxRuleSet {
            $existing = $this->findByCodeOrKey($code);
            $resolvedCode = $existing?->code ?? strtoupper(trim($code));
            $basePayload = is_array($existing?->rules_payload) ? $existing->rules_payload : [];

            $mergedPayload = array_merge($basePayload, [
                'code' => $resolvedCode,
                'jurisdiction' => strtoupper(trim((string) ($data['jurisdiction'] ?? $existing?->jurisdiction ?? 'NG'))),
                'currency' => strtoupper(trim((string) ($data['currency'] ?? $existing?->currency ?? 'NGN'))),
                'effective_from' => (string) ($data['effective_from'] ?? $existing?->effective_from?->format('Y-m-d') ?? now()->toDateString()),
                'effective_to' => array_key_exists('effective_to', $data) ? $data['effective_to'] : $existing?->effective_to?->format('Y-m-d'),
                'rounding_mode' => (string) ($data['rounding_mode'] ?? $existing?->rounding_mode ?? 'half_up'),
                'minimum_tax_rate' => (string) ($data['minimum_tax_rate'] ?? ($basePayload['minimum_tax_rate'] ?? '0.01')),
                'relief_strategy' => (string) ($data['relief_strategy'] ?? ($basePayload['relief_strategy'] ?? TaxRuleSet::RELIEF_NG_CRA)),
                'relief_params' => is_array($data['relief_params'] ?? null) ? $data['relief_params'] : ($basePayload['relief_params'] ?? []),
                'brackets' => is_array($data['brackets'] ?? null) ? $data['brackets'] : ($basePayload['brackets'] ?? []),
                'statutory_rules' => is_array($data['statutory_rules'] ?? null) ? $data['statutory_rules'] : ($basePayload['statutory_rules'] ?? []),
                'notes' => (string) ($data['notes'] ?? $existing?->notes ?? ''),
            ]);

            // Validate by hydrating the domain TaxRuleSet
            $domain = TaxRuleSet::fromArray($mergedPayload);
            $newHash = $domain->ruleHash();

            if ($existing !== null) {
                $changed = $existing->rule_hash !== $newHash;
                $existing->update([
                    'jurisdiction' => $domain->jurisdiction,
                    'currency' => $domain->currency,
                    'effective_from' => $domain->effectiveFrom->format('Y-m-d'),
                    'effective_to' => $domain->effectiveTo?->format('Y-m-d'),
                    'rounding_mode' => $domain->roundingMode->value,
                    'rules_payload' => $mergedPayload,
                    'rule_hash' => $newHash,
                    'version' => $changed ? ((int) $existing->version) + 1 : (int) $existing->version,
                    // Reset verification flags whenever tax rules change
                    'verified_by_legal' => $changed ? false : $existing->verified_by_legal,
                    'verified_by_finance' => $changed ? false : $existing->verified_by_finance,
                    'verified_at' => $changed ? null : $existing->verified_at,
                    'notes' => $domain->notes,
                ]);

                return $existing->refresh();
            }

            return PayrollTaxRuleSet::query()->create([
                'id' => (string) Str::uuid(),
                'code' => $domain->code,
                'jurisdiction' => $domain->jurisdiction,
                'currency' => $domain->currency,
                'effective_from' => $domain->effectiveFrom->format('Y-m-d'),
                'effective_to' => $domain->effectiveTo?->format('Y-m-d'),
                'rounding_mode' => $domain->roundingMode->value,
                'rules_payload' => $mergedPayload,
                'rule_hash' => $newHash,
                'verified_by_legal' => false,
                'verified_by_finance' => false,
                'version' => 1,
                'notes' => $domain->notes,
            ]);
        });
    }

    /**
     * Mark a statutory rule set verified by Legal and/or Finance.
     */
    public function verifyRuleSet(
        string $code,
        bool $verifiedByLegal,
        bool $verifiedByFinance,
        int $actorUserId,
        ?string $notes = null,
    ): PayrollTaxRuleSet {
        $record = $this->findByCodeOrKey($code);
        if ($record === null) {
            throw new InvalidArgumentException("Tax rule set '{$code}' not found.");
        }

        $record->update([
            'verified_by_legal' => $verifiedByLegal,
            'verified_by_finance' => $verifiedByFinance,
            'verified_by_user_id' => $actorUserId,
            'verified_at' => ($verifiedByLegal && $verifiedByFinance) ? now() : null,
            'notes' => $notes !== null ? trim($notes) : $record->notes,
        ]);

        return $record->refresh();
    }

    /**
     * Resolve effective currency for an employee (employee override -> entity currency -> NGN).
     */
    public static function resolveEmployeeCurrency(Employee $employee): string
    {
        $raw = $employee->payroll_currency ?: $employee->entity?->currency ?: 'NGN';

        return strtoupper(trim((string) $raw)) ?: 'NGN';
    }
}
