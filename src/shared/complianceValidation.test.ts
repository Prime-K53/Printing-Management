import { describe, expect, it } from 'vitest';
import {
  COMPLIANCE_SPEC_VERSION,
  validateComplianceConfig,
} from './complianceValidation';
import { DEFAULT_MASTER_SETTINGS } from './settingsSchema';

function makeValidConfig() {
  return {
    settings: {
      organization: {
        ...DEFAULT_MASTER_SETTINGS.organization,
        name: 'Prime Printing Ltd',
        legalName: 'Prime Printing & Stationery Limited',
        ein: 'TPIN-30948271',
        address: 'Plot 14, Kamuzu Procession Rd, Lilongwe',
        cityStateZip: 'Lilongwe, Malawi',
        phone: '+265 1 755 000',
        email: 'accounts@primeprinting.mw',
        website: 'https://primeprinting.mw',
      },
      chartOfAccounts: {
        ...DEFAULT_MASTER_SETTINGS.chartOfAccounts,
        defaultTaxPayableAccountCode: '2200',
      },
      paymentDetails: {
        ...DEFAULT_MASTER_SETTINGS.paymentDetails,
      },
      discountsTax: {
        ...DEFAULT_MASTER_SETTINGS.discountsTax,
        salesTaxRate: 16.5,
        defaultTaxCode: 'VAT16',
        taxCalculationMode: 'exclusive' as const,
      },
      pdfTemplates: {
        ...DEFAULT_MASTER_SETTINGS.pdfTemplates,
        defaultFooterText: 'Thank you for your business.',
      },
      privacy: {
        ...DEFAULT_MASTER_SETTINGS.privacy,
        financialRetentionYears: 7,
        auditRetentionYears: 7,
        communicationLogRetentionDays: 365,
        dataControllerEmail: 'privacy@primeprinting.mw',
        complianceSpecVersion: COMPLIANCE_SPEC_VERSION,
        ownerSignOffAt: '2026-12-05T10:00:00Z',
        ownerSignOffBy: 'Jane Phiri (Managing Director)',
        payrollBankClearingFormat: 'csv' as const,
      },
    },
    employees: [
      {
        id: 1,
        firstName: 'Alice',
        lastName: 'Banda',
        directDepositRouting: 'National Bank of Malawi',
        directDepositAccountMasked: '****4421',
        is_active: true,
      },
    ],
  };
}

describe('Versioned compliance configuration validator (P2 #9)', () => {
  it('evaluates a complete valid tenant fixture with zero failures and signed-off owner metadata', () => {
    const report = validateComplianceConfig(makeValidConfig());

    expect(report.specVersion).toBe(COMPLIANCE_SPEC_VERSION);
    expect(report.summary.failed).toBe(0);
    expect(report.overallStatus).toBe('warnings'); // bank clearing spec always reminds owner to confirm bank layout
    expect(report.ownerSignOff.status).toBe('signed_off');
    expect(report.ownerSignOff.signedOffBy).toBe('Jane Phiri (Managing Director)');
    expect(report.employeesMissingBankDetails).toEqual([]);
  });

  it('blocks when statutory financial/audit retention falls below 7 years or TPIN/address are missing', () => {
    const cfg = makeValidConfig();
    cfg.settings.organization.ein = '';
    cfg.settings.organization.address = '';
    cfg.settings.privacy.financialRetentionYears = 3;
    cfg.settings.privacy.auditRetentionYears = 5;
    cfg.settings.privacy.ownerSignOffAt = '';

    const report = validateComplianceConfig(cfg);
    expect(report.overallStatus).toBe('blocked');
    expect(report.ownerSignOff.status).toBe('pending_owner_signoff');
    const failedIds = report.checks.filter(c => c.status === 'fail').map(c => c.id);
    expect(failedIds).toContain('tax.tpin');
    expect(failedIds).toContain('retention.financial_years');
    expect(failedIds).toContain('retention.audit_years');
    expect(failedIds).toContain('branding.legal_identity');
  });

  it('flags active employees missing bank details before bank file generation', () => {
    const cfg = makeValidConfig();
    cfg.employees = [
      {
        id: 1,
        firstName: 'Alice',
        lastName: 'Banda',
        directDepositRouting: 'National Bank of Malawi',
        directDepositAccountMasked: '****4421',
        is_active: true,
      },
      {
        id: 2,
        firstName: 'Chisomo',
        lastName: 'Mwale',
        directDepositRouting: '',
        directDepositAccountMasked: '',
        is_active: true,
      },
      {
        id: 3,
        firstName: 'Inactive',
        lastName: 'Worker',
        directDepositRouting: '',
        directDepositAccountMasked: '',
        is_active: false,
      },
    ];

    const report = validateComplianceConfig(cfg);
    expect(report.overallStatus).toBe('blocked');
    expect(report.employeesMissingBankDetails).toEqual(['Chisomo Mwale']);
    expect(report.checks.find(c => c.id === 'payroll.employee_bank_details')?.status).toBe('fail');
  });

  it('marks owner sign-off pending if settings carry an outdated spec version', () => {
    const cfg = makeValidConfig();
    (cfg.settings.privacy as unknown as Record<string, unknown>).complianceSpecVersion = '2025.0-legacy';

    const report = validateComplianceConfig(cfg);
    expect(report.ownerSignOff.specMatchesCurrent).toBe(false);
    expect(report.ownerSignOff.status).toBe('pending_owner_signoff');
  });
});
