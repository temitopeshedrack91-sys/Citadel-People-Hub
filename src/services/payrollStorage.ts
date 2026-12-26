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
