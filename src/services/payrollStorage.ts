/**
 * Isolated Payroll Persistence Adapter (`localStorage` backed)
 * ============================================================
 * All client-side payroll persistence (statutory rate settings and offline/local
 * state) is isolated behind this single module so swapping to a backend API
 * requires changing only the repository wiring in `src/services/dataService.ts`.
 */

import {
  DEFAULT_NIGERIAN_STATUTORY_RATES,
  type StatutoryRateSettings,
  validateStatutoryRates,
} from '../domain/payroll/statutoryCalculator';
import { isLaravelApiConfigured, requestLaravel } from './laravelClient';

export const PAYROLL_STORAGE_KEYS = {
  STATUTORY_RATES: 'citadel_payroll_statutory_rates_v1',
  RUN_OVERRIDES: 'citadel_payroll_run_overrides_v1',
} as const;

export interface CitadelSeedStaffProfile {
  staffId: string;
  fullName: string;
  entityCode: 'CGCC' | 'CSOG' | 'HOLDINGS';
  department: string;
  jobTitle: string;
  basicSalary: number;
  allowances: number;
  bankName: string;
  accountNumber: string;
}

/**
 * Canonical 10 Citadel staff profiles matching the live multi-entity roster
 * (preserving CGCC-000..007 and CSOG-001..002 entity/department codes).
 */
export const CITADEL_SEED_STAFF_PROFILES: CitadelSeedStaffProfile[] = [
  {
    staffId: 'CGCC-000',
    fullName: 'Pastor Tunde Bakare',
    entityCode: 'CGCC',
    department: 'Executive Office',
    jobTitle: 'Serving Overseer',
    basicSalary: 950_000,
    allowances: 650_000,
    bankName: 'Guaranty Trust Bank',
    accountNumber: '0112345600',
  },
  {
    staffId: 'CGCC-001',
    fullName: 'Dr. Bukola Adeleke',
    entityCode: 'CGCC',
    department: 'People, Culture & Change',
    jobTitle: 'Chief People Officer',
    basicSalary: 720_000,
    allowances: 480_000,
    bankName: 'Access Bank',
    accountNumber: '0045123401',
  },
  {
    staffId: 'CGCC-002',
    fullName: 'Engr. Femi Olatunji',
    entityCode: 'CGCC',
    department: 'ICT',
    jobTitle: 'Head of ICT & Infrastructure',
    basicSalary: 580_000,
    allowances: 360_000,
    bankName: 'Zenith Bank',
    accountNumber: '2008451202',
  },
  {
    staffId: 'CGCC-003',
    fullName: 'Nadia Safitri',
    entityCode: 'CGCC',
    department: 'ICT',
    jobTitle: 'Senior Systems Engineer',
    basicSalary: 460_000,
    allowances: 260_000,
    bankName: 'Guaranty Trust Bank',
    accountNumber: '0154982103',
  },
  {
    staffId: 'CGCC-004',
    fullName: 'Bayu Wirawan',
    entityCode: 'CGCC',
    department: 'ICT',
    jobTitle: 'Frontend Platform Engineer',
    basicSalary: 420_000,
    allowances: 230_000,
    bankName: 'First Bank of Nigeria',
    accountNumber: '3091245604',
  },
  {
    staffId: 'CGCC-005',
    fullName: 'Jonathan Tan',
    entityCode: 'CGCC',
    department: 'ICT',
    jobTitle: 'Backend Systems Lead',
    basicSalary: 480_000,
    allowances: 280_000,
    bankName: 'Stanbic IBTC',
    accountNumber: '0023891105',
  },
  {
    staffId: 'CGCC-006',
    fullName: 'Grace Okafor',
    entityCode: 'CGCC',
    department: 'People, Culture & Change',
    jobTitle: 'HR Operations Specialist',
    basicSalary: 320_000,
    allowances: 190_000,
    bankName: 'Access Bank',
    accountNumber: '0077234106',
  },
  {
    staffId: 'CGCC-007',
    fullName: 'Sussan Afuwape',
    entityCode: 'CGCC',
    department: 'People, Culture & Change',
    jobTitle: 'People & Culture Lead',
    basicSalary: 540_000,
    allowances: 340_000,
    bankName: 'Zenith Bank',
    accountNumber: '2098712307',
  },
  {
    staffId: 'CSOG-001',
    fullName: 'Omoaholo Omoakhalen',
    entityCode: 'CSOG',
    department: 'Academy & Programmes',
    jobTitle: 'Director of Programmes',
    basicSalary: 620_000,
    allowances: 390_000,
    bankName: 'Guaranty Trust Bank',
    accountNumber: '0188732108',
  },
  {
    staffId: 'CSOG-002',
    fullName: 'Adaobi Nwosu',
    entityCode: 'CSOG',
    department: 'Academy & Programmes',
    jobTitle: 'Academic Coordinator',
    basicSalary: 360_000,
    allowances: 210_000,
    bankName: 'United Bank for Africa',
    accountNumber: '1022984509',
  },
];

function getBrowserStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadStatutoryRates(): StatutoryRateSettings {
  const storage = getBrowserStorage();
  if (!storage) return { ...DEFAULT_NIGERIAN_STATUTORY_RATES };

  try {
    const raw = storage.getItem(PAYROLL_STORAGE_KEYS.STATUTORY_RATES);
    if (!raw) return { ...DEFAULT_NIGERIAN_STATUTORY_RATES };
    const parsed = JSON.parse(raw) as Partial<StatutoryRateSettings>;
    const merged: StatutoryRateSettings = {
      ...DEFAULT_NIGERIAN_STATUTORY_RATES,
      ...parsed,
      payeBrackets:
        Array.isArray(parsed.payeBrackets) && parsed.payeBrackets.length > 0
          ? parsed.payeBrackets
          : DEFAULT_NIGERIAN_STATUTORY_RATES.payeBrackets,
    };
    return validateStatutoryRates(merged).length === 0
      ? merged
      : { ...DEFAULT_NIGERIAN_STATUTORY_RATES };
  } catch {
    return { ...DEFAULT_NIGERIAN_STATUTORY_RATES };
  }
}

export function saveStatutoryRates(rates: StatutoryRateSettings): StatutoryRateSettings {
  const errors = validateStatutoryRates(rates);
  if (errors.length > 0) {
    throw new Error(errors[0]);
  }
  const toSave: StatutoryRateSettings = {
    ...rates,
    updatedAt: new Date().toISOString(),
  };
  const storage = getBrowserStorage();
  if (storage) {
    try {
      storage.setItem(PAYROLL_STORAGE_KEYS.STATUTORY_RATES, JSON.stringify(toSave));
    } catch {
      throw new Error('Unable to persist statutory rates to browser storage (quota exceeded or restricted).');
    }
  }
  return toSave;
}

export function resetStatutoryRates(): StatutoryRateSettings {
  const storage = getBrowserStorage();
  if (storage) {
    try {
      storage.removeItem(PAYROLL_STORAGE_KEYS.STATUTORY_RATES);
    } catch {
      // ignore
    }
  }
  return { ...DEFAULT_NIGERIAN_STATUTORY_RATES };
}

/**
 * PAY-01 / PAY-02: Load authoritative DB-backed statutory tax rule set from Laravel API
 * when backend is configured, falling back to local cache only in offline/demo mode.
 */
export async function syncStatutoryRatesFromServer(
  ruleCode = 'NG-PITA-2020'
): Promise<StatutoryRateSettings> {
  if (!isLaravelApiConfigured()) {
    return loadStatutoryRates();
  }
  try {
    const res = await requestLaravel<{ data: Array<{ code: string; rules_payload?: any }> }>(
      '/payroll/tax-rules'
    );
    const matched = (res.data || []).find(
      (r) => r.code.toUpperCase() === ruleCode.toUpperCase()
    ) || res.data?.[0];
    if (!matched?.rules_payload) {
      return loadStatutoryRates();
    }
    const payload = matched.rules_payload;
    const statutoryRules: Array<any> = Array.isArray(payload.statutory_rules) ? payload.statutory_rules : [];
    const empPension = statutoryRules.find((r) => r.code === 'PENSION_EMP');
    const erPension = statutoryRules.find((r) => r.code === 'PENSION_ER');
    const nhfRule = statutoryRules.find((r) => r.code === 'NHF');
    const brackets = Array.isArray(payload.brackets)
      ? payload.brackets.map((b: any) => ({
          limit: b.band_width_annual === null || b.band_width_annual === undefined ? null : Number(b.band_width_annual),
          ratePercent: Number((Number(b.rate || 0) * 100).toFixed(4)),
        }))
      : DEFAULT_NIGERIAN_STATUTORY_RATES.payeBrackets;

    const local = loadStatutoryRates();
    const hydrated: StatutoryRateSettings = {
      ...DEFAULT_NIGERIAN_STATUTORY_RATES,
      payeMode: local.payeMode || 'progressive',
      payeFlatRatePercent: local.payeFlatRatePercent ?? DEFAULT_NIGERIAN_STATUTORY_RATES.payeFlatRatePercent,
      standardWorkingDaysPerMonth:
        local.standardWorkingDaysPerMonth ?? DEFAULT_NIGERIAN_STATUTORY_RATES.standardWorkingDaysPerMonth,
      payeMinimumTaxPercent: Number((Number(payload.minimum_tax_rate ?? 0.01) * 100).toFixed(4)),
      payeBrackets: brackets.length > 0 ? brackets : DEFAULT_NIGERIAN_STATUTORY_RATES.payeBrackets,
      pensionEmployeePercent: empPension ? Number((Number(empPension.rate) * 100).toFixed(4)) : 8,
      pensionEmployerPercent: erPension ? Number((Number(erPension.rate) * 100).toFixed(4)) : 10,
      pensionBasis: empPension?.base === 'basic' ? 'basic_only' : 'basic_housing_transport',
      nhfEnabled: Boolean(nhfRule),
      nhfRatePercent: nhfRule ? Number((Number(nhfRule.rate) * 100).toFixed(4)) : 2.5,
    };
    return saveStatutoryRates(hydrated);
  } catch {
    return loadStatutoryRates();
  }
}

export interface TaxRuleVerificationRecord {
  code: string;
  jurisdiction: string;
  verified_by_legal: boolean;
  verified_by_finance: boolean;
  is_fully_verified: boolean;
  verified_at?: string | null;
  version?: number;
  notes?: string | null;
}

export async function fetchTaxRuleVerificationStatus(
  ruleCode = 'NG-PITA-2020'
): Promise<TaxRuleVerificationRecord | null> {
  if (!isLaravelApiConfigured()) return null;
  try {
    const res = await requestLaravel<{ data: Array<TaxRuleVerificationRecord> }>('/payroll/tax-rules');
    const matched =
      (res.data || []).find((r) => r.code.toUpperCase() === ruleCode.toUpperCase()) || res.data?.[0];
    return matched || null;
  } catch {
    return null;
  }
}

export async function verifyTaxRuleOnServer(
  ruleCode: string,
  payload: { verified_by_legal: boolean; verified_by_finance: boolean; notes?: string }
): Promise<TaxRuleVerificationRecord> {
  const res = await requestLaravel<{ data: TaxRuleVerificationRecord }>(
    `/payroll/tax-rules/${encodeURIComponent(ruleCode)}/verify`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

/**
 * PAY-01 / PAY-02: Persist statutory tax rates to the authoritative Laravel DB table
 * (`PUT /api/v1/payroll/tax-rules/{code}`) when connected to the backend.
 */
export async function persistStatutoryRatesToServer(
  rates: StatutoryRateSettings,
  ruleCode = 'NG-PITA-2020'
): Promise<StatutoryRateSettings> {
  const savedLocal = saveStatutoryRates(rates);
  if (!isLaravelApiConfigured()) {
    return savedLocal;
  }

  const statutoryRules = [
    {
      code: 'PENSION_EMP',
      name: `Employee Pension (${rates.pensionEmployeePercent}%)`,
      rate: Number((rates.pensionEmployeePercent / 100).toFixed(6)),
      base: rates.pensionBasis === 'basic_only' ? 'basic' : 'bht',
      side: 'employee',
      tax_deductible: true,
      opt_in_flag: 'pension',
    },
    {
      code: 'PENSION_ER',
      name: `Employer Pension (${rates.pensionEmployerPercent}%)`,
      rate: Number((rates.pensionEmployerPercent / 100).toFixed(6)),
      base: rates.pensionBasis === 'basic_only' ? 'basic' : 'bht',
      side: 'employer',
      tax_deductible: false,
      opt_in_flag: 'pension',
    },
    {
      code: 'NSITF',
      name: 'NSITF Employer Contribution (1% Gross)',
      rate: 0.01,
      base: 'gross',
      side: 'employer',
      tax_deductible: false,
      opt_in_flag: 'nsitf',
    },
  ];
  if (rates.nhfEnabled) {
    statutoryRules.push({
      code: 'NHF',
      name: `National Housing Fund (${rates.nhfRatePercent}% Basic)`,
      rate: Number((rates.nhfRatePercent / 100).toFixed(6)),
      base: 'basic',
      side: 'employee',
      tax_deductible: true,
      opt_in_flag: 'nhf',
    });
  }

  await requestLaravel(`/payroll/tax-rules/${encodeURIComponent(ruleCode)}`, {
    method: 'PUT',
    body: JSON.stringify({
      minimum_tax_rate: Number((rates.payeMinimumTaxPercent / 100).toFixed(6)),
      brackets: rates.payeBrackets.map((b) => ({
        band_width_annual: b.limit,
        rate: Number((b.ratePercent / 100).toFixed(6)),
        label: b.limit ? `Band up to ${b.limit}` : 'Top Band',
      })),
      statutory_rules: statutoryRules,
    }),
  });

  return savedLocal;
}

export function lookupStaffBankDetails(staffId?: string): {
  bankName: string;
  accountNumber: string;
} {
  const normalized = staffId ? staffId.replace(/\//g, '-').toLowerCase() : '';
  const match = CITADEL_SEED_STAFF_PROFILES.find(
    (s) => normalized && s.staffId.toLowerCase() === normalized
  );
  if (match) {
    return { bankName: match.bankName, accountNumber: match.accountNumber };
  }
  return { bankName: 'Guaranty Trust Bank', accountNumber: '0100000000' };
}
