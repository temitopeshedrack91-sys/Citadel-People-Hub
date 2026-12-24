<?php

declare(strict_types=1);

/**
 * Citadel People Hub HR — Externalized Payroll Tax & Statutory Rule Configuration.
 *
 * Tax brackets, relief formulas, statutory rates, and rounding modes live here
 * (or in the `payroll_tax_rule_sets` table) rather than in the calculation engine.
 *
 * IMPORTANT: Any rule set with `verified_by_legal => false` MUST be reviewed and
 * signed off by Citadel's tax counsel / finance team before statutory remittance.
 */
return [
    'default_rule_set' => env('PAYROLL_DEFAULT_RULE_SET', 'ng_pita_legacy'),

    'rule_sets' => [
        /**
         * Nigeria Personal Income Tax Act (PITA 2011, as amended by Finance Act 2020)
         * + PenCom PRA 2014 (8% employee / 10% employer on Basic+Housing+Transport)
         * + NSITF (1% employer on Gross) + optional NHF (2.5% of Basic) & NHIS.
         *
         * NOTE: Confirm with Citadel tax counsel whether Citadel operates under PITA
         * or the Nigeria Tax Act 2025 for the 2026 tax year.
         */
        'ng_pita_legacy' => [
            'code' => 'NG-PITA-2020',
            'jurisdiction' => 'NG',
            'currency' => 'NGN',
            'effective_from' => '2021-01-01',
            'effective_to' => null,
            'rounding_mode' => 'half_up',
            'minimum_tax_rate' => '0.01',
            'relief_strategy' => 'ng_cra',
            'relief_params' => [
                'fixed_floor_annual' => '200000.00',
                'floor_percent' => '0.01',
                'variable_percent' => '0.20',
            ],
            'brackets' => [
                ['band_width_annual' => '300000.00', 'rate' => '0.07', 'label' => 'First ₦300,000 @ 7%'],
                ['band_width_annual' => '300000.00', 'rate' => '0.11', 'label' => 'Next ₦300,000 @ 11%'],
                ['band_width_annual' => '500000.00', 'rate' => '0.15', 'label' => 'Next ₦500,000 @ 15%'],
                ['band_width_annual' => '500000.00', 'rate' => '0.19', 'label' => 'Next ₦500,000 @ 19%'],
                ['band_width_annual' => '1600000.00', 'rate' => '0.21', 'label' => 'Next ₦1,600,000 @ 21%'],
                ['band_width_annual' => null, 'rate' => '0.24', 'label' => 'Above ₦3,200,000 @ 24%'],
            ],
            'statutory_rules' => [
                [
                    'code' => 'PENSION_EMP',
                    'name' => 'Employee Pension (8% BHT)',
                    'rate' => '0.08',
                    'base' => 'bht',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'pension',
                ],
                [
                    'code' => 'NHF',
                    'name' => 'National Housing Fund (2.5% Basic)',
                    'rate' => '0.025',
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'nhf',
                ],
                [
                    'code' => 'NHIS',
                    'name' => 'NHIS Employee Contribution',
                    'rate' => '0.05',
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'nhis',
                ],
                [
                    'code' => 'PENSION_ER',
                    'name' => 'Employer Pension (10% BHT)',
                    'rate' => '0.10',
                    'base' => 'bht',
                    'side' => 'employer',
                    'tax_deductible' => false,
                    'opt_in_flag' => 'pension',
                ],
                [
                    'code' => 'NSITF',
                    'name' => 'NSITF Employer Contribution (1% Gross)',
                    'rate' => '0.01',
                    'base' => 'gross',
                    'side' => 'employer',
                    'tax_deductible' => false,
                    'opt_in_flag' => 'nsitf',
                ],
            ],
            'verified_by_legal' => false,
            'notes' => 'Template based on PITA 2011 / Finance Act 2020 and Citadel December 2026 workbook. Confirm applicability vs Nigeria Tax Act 2025 before production filing.',
        ],

        /**
         * Nigeria Tax Act 2025 — Configurable Template (UNVERIFIED — supply gazetted brackets).
         * Demonstrates Rent Relief (replacing CRA) and updated progressive bands without code edits.
         */
        'ng_tax_act_2025_template' => [
            'code' => 'NG-NTA-2026-DRAFT',
            'jurisdiction' => 'NG',
            'currency' => 'NGN',
            'effective_from' => '2026-01-01',
            'effective_to' => null,
            'rounding_mode' => 'half_up',
            'minimum_tax_rate' => '0.00',
            'relief_strategy' => 'ng_rent_relief',
            'relief_params' => [
                'rent_percent' => '0.20',
                'rent_cap_annual' => '500000.00',
            ],
            'brackets' => [
                ['band_width_annual' => '800000.00', 'rate' => '0.00', 'label' => 'First ₦800,000 @ 0% (confirm gazette)'],
                ['band_width_annual' => '2200000.00', 'rate' => '0.15', 'label' => 'Next ₦2,200,000 @ 15% (confirm gazette)'],
                ['band_width_annual' => '9000000.00', 'rate' => '0.18', 'label' => 'Next ₦9,000,000 @ 18% (confirm gazette)'],
                ['band_width_annual' => '13000000.00', 'rate' => '0.21', 'label' => 'Next ₦13,000,000 @ 21% (confirm gazette)'],
                ['band_width_annual' => '25000000.00', 'rate' => '0.23', 'label' => 'Next ₦25,000,000 @ 23% (confirm gazette)'],
                ['band_width_annual' => null, 'rate' => '0.25', 'label' => 'Above ₦50,000,000 @ 25% (confirm gazette)'],
            ],
            'statutory_rules' => [
                [
                    'code' => 'PENSION_EMP',
                    'name' => 'Employee Pension (8% BHT)',
                    'rate' => '0.08',
                    'base' => 'bht',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'pension',
                ],
                [
                    'code' => 'NHF',
                    'name' => 'National Housing Fund (2.5% Basic)',
                    'rate' => '0.025',
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'nhf',
                ],
                [
                    'code' => 'NHIS',
                    'name' => 'NHIS Employee Contribution',
                    'rate' => '0.05',
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'nhis',
                ],
                [
                    'code' => 'PENSION_ER',
                    'name' => 'Employer Pension (10% BHT)',
                    'rate' => '0.10',
                    'base' => 'bht',
                    'side' => 'employer',
                    'tax_deductible' => false,
                    'opt_in_flag' => 'pension',
                ],
                [
                    'code' => 'NSITF',
                    'name' => 'NSITF Employer Contribution (1% Gross)',
                    'rate' => '0.01',
                    'base' => 'gross',
                    'side' => 'employer',
                    'tax_deductible' => false,
                    'opt_in_flag' => 'nsitf',
                ],
            ],
            'verified_by_legal' => false,
            'notes' => 'UNVERIFIED DRAFT: Confirm final gazetted Nigeria Tax Act 2025 brackets, Rent Relief cap, and NHF/NHIS treatment with legal/tax counsel before enabling in production.',
        ],
    ],
];
