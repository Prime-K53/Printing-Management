import type { MasterSettingsBundle } from './settingsSchema';

/**
 * Versioned statutory & operational compliance validator (P2 #9).
 *
 * Evaluates company settings and payroll employee bank readiness against a
 * versioned Malawi statutory baseline (`COMPLIANCE_SPEC_VERSION`) and surfaces
 * explicit business-owner sign-off status for external clearing/tax specs.
 */
export const COMPLIANCE_SPEC_VERSION = '2026.1-mw-baseline' as const;

export type CompliancePillar =
  | 'tax'
  | 'payroll_bank'
  | 'retention'
  | 'branding_documents';

export type ComplianceCheckStatus = 'pass' | 'warning' | 'fail';

export interface ComplianceCheckResult {
  id: string;
  pillar: CompliancePillar;
  title: string;
  status: ComplianceCheckStatus;
  message: string;
  remediation: string;
  requiresOwnerSignOff?: boolean;
}

export interface ComplianceEmployeeBankRecord {
  id: string | number;
  name?: string;
  firstName?: string;
  lastName?: string;
  directDepositRouting?: string;
  directDepositAccountMasked?: string;
  bank_name?: string;
  bank_account_number?: string;
  status?: string;
  is_active?: boolean;
}

export interface ComplianceValidationInput {
  settings: Pick<
    MasterSettingsBundle,
    'organization' | 'chartOfAccounts' | 'paymentDetails' | 'discountsTax' | 'pdfTemplates' | 'privacy'
  >;
  employees?: ComplianceEmployeeBankRecord[];
}

export interface ComplianceValidationReport {
  specVersion: string;
  overallStatus: 'ready' | 'warnings' | 'blocked';
  checks: ComplianceCheckResult[];
  employeesMissingBankDetails: string[];
  summary: {
    passed: number;
    warnings: number;
    failed: number;
    total: number;
  };
  ownerSignOff: {
    status: 'signed_off' | 'pending_owner_signoff';
    signedOffAt: string | null;
    signedOffBy: string | null;
    specMatchesCurrent: boolean;
    requiredNotice: string;
  };
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function employeeDisplayName(emp: ComplianceEmployeeBankRecord): string {
  const combined = [emp.firstName, emp.lastName].filter(Boolean).join(' ').trim();
  return emp.name?.trim() || combined || `Employee #${emp.id}`;
}

export function validateComplianceConfig(
  input: ComplianceValidationInput
): ComplianceValidationReport {
  const { settings, employees } = input;
  const org = settings.organization;
  const coa = settings.chartOfAccounts;
  const tax = settings.discountsTax;
  const pay = settings.paymentDetails;
  const pdf = settings.pdfTemplates;
  const priv = settings.privacy;

  const checks: ComplianceCheckResult[] = [];

  // 1. Tax & MRA TPIN checks
  const tpin = String(org.ein || '').trim();
  if (!tpin) {
    checks.push({
      id: 'tax.tpin',
      pillar: 'tax',
      title: 'Taxpayer Identification Number (TPIN / Tax ID)',
      status: 'fail',
      message: 'Company TPIN / Tax ID is missing from Organization Profile.',
      remediation: 'Enter your registered TPIN under 01 · Organization Profile before filing or issuing statutory invoices.',
    });
  } else if (tpin.length < 6) {
    checks.push({
      id: 'tax.tpin',
      pillar: 'tax',
      title: 'Taxpayer Identification Number (TPIN / Tax ID)',
      status: 'warning',
      message: `TPIN "${tpin}" looks shorter than standard Malawi TPIN formats.`,
      remediation: 'Verify the company TPIN against your MRA registration certificate.',
      requiresOwnerSignOff: true,
    });
  } else {
    checks.push({
      id: 'tax.tpin',
      pillar: 'tax',
      title: 'Taxpayer Identification Number (TPIN / Tax ID)',
      status: 'pass',
      message: `Company TPIN (${tpin}) is configured.`,
      remediation: '',
    });
  }

  const taxPayableCode = String(coa.defaultTaxPayableAccountCode || '').trim();
  checks.push({
    id: 'tax.payable_account',
    pillar: 'tax',
    title: 'Default VAT / Tax Payable GL Account',
    status: taxPayableCode ? 'pass' : 'fail',
    message: taxPayableCode
      ? `Tax liabilities map to GL account ${taxPayableCode}.`
      : 'Default Tax Payable GL account code is unset.',
    remediation: taxPayableCode ? '' : 'Configure Default Tax Payable account code in 02 · Chart of Accounts.',
  });

  if (tax.salesTaxRate < 0 || tax.salesTaxRate > 100) {
    checks.push({
      id: 'tax.rate_code',
      pillar: 'tax',
      title: 'Statutory VAT Rate & Default Tax Code',
      status: 'fail',
      message: `Configured tax rate (${tax.salesTaxRate}%) is outside valid bounds (0–100%).`,
      remediation: 'Correct the statutory sales/VAT rate in 03 · Discounts & Tax Rules.',
    });
  } else if (tax.salesTaxRate > 0 && !String(tax.defaultTaxCode || '').trim()) {
    checks.push({
      id: 'tax.rate_code',
      pillar: 'tax',
      title: 'Statutory VAT Rate & Default Tax Code',
      status: 'warning',
      message: `Sales tax rate is ${tax.salesTaxRate}%, but no default tax code is selected.`,
      remediation: 'Assign a default tax code in 03 · Discounts & Tax Rules for itemized VAT reporting.',
      requiresOwnerSignOff: true,
    });
  } else if (tax.salesTaxRate === 0) {
    checks.push({
      id: 'tax.rate_code',
      pillar: 'tax',
      title: 'Statutory VAT Rate & Default Tax Code',
      status: 'warning',
      message: 'Default sales tax rate is 0% (confirm VAT-exempt/non-registered threshold with tax adviser).',
      remediation: 'Confirm zero-rate VAT status with qualified accountant / MRA rules or set standard rate.',
      requiresOwnerSignOff: true,
    });
  } else {
    checks.push({
      id: 'tax.rate_code',
      pillar: 'tax',
      title: 'Statutory VAT Rate & Default Tax Code',
      status: 'pass',
      message: `Sales tax rate ${tax.salesTaxRate}% (${tax.taxCalculationMode}) with tax code "${tax.defaultTaxCode}".`,
      remediation: '',
    });
  }

  // 2. Payroll Bank File Format & Employee Bank Completeness
  const bankFormat = priv.payrollBankClearingFormat === 'txt' ? 'txt' : 'csv';
  checks.push({
    id: 'payroll.bank_format',
    pillar: 'payroll_bank',
    title: 'Payroll Bank Clearing File Format',
    status: 'warning',
    message: `Bank export uses standard ${bankFormat.toUpperCase()} layout (employee_name, bank_name, account_name, account_number, net_pay, currency).`,
    remediation: 'Verify delimiter and column order against your commercial bank upload specification (e.g. National Bank / Standard Bank / FDH / NBS) and record owner sign-off.',
    requiresOwnerSignOff: true,
  });

  const employeesMissingBankDetails: string[] = [];
  if (Array.isArray(employees) && employees.length > 0) {
    const activeEmployees = employees.filter(
      e => e.is_active !== false && e.status !== 'terminated' && e.status !== 'inactive'
    );
    for (const emp of activeEmployees) {
      const routing = String(emp.directDepositRouting || emp.bank_name || '').trim();
      const acct = String(emp.directDepositAccountMasked || emp.bank_account_number || '').trim();
      if (!routing || !acct || acct === '****' || acct === 'N/A') {
        employeesMissingBankDetails.push(employeeDisplayName(emp));
      }
    }
    checks.push({
      id: 'payroll.employee_bank_details',
      pillar: 'payroll_bank',
      title: 'Employee Bank & Account Readiness',
      status: employeesMissingBankDetails.length === 0 ? 'pass' : 'fail',
      message:
        employeesMissingBankDetails.length === 0
          ? `All ${activeEmployees.length} active employees have bank routing and account details.`
          : `${employeesMissingBankDetails.length} active employee(s) missing bank or account details: ${employeesMissingBankDetails.slice(0, 4).join(', ')}${employeesMissingBankDetails.length > 4 ? '…' : ''}.`,
      remediation:
        employeesMissingBankDetails.length === 0
          ? ''
          : 'Populate bank name and account number in the Payroll Employee Directory before generating a bank disbursement file.',
    });
  }

  // 3. Statutory Record Retention & Data Controller
  checks.push({
    id: 'retention.financial_years',
    pillar: 'retention',
    title: 'Financial Ledger Retention Minimum (≥ 7 Years)',
    status: priv.financialRetentionYears >= 7 ? 'pass' : 'fail',
    message:
      priv.financialRetentionYears >= 7
        ? `Financial retention policy is ${priv.financialRetentionYears} years (meets 7-year statutory baseline).`
        : `Financial retention (${priv.financialRetentionYears} yrs) is below the 7-year statutory minimum.`,
    remediation:
      priv.financialRetentionYears >= 7
        ? ''
        : 'Increase Financial Record Retention to at least 7 years in 09 · Privacy & Compliance.',
  });

  checks.push({
    id: 'retention.audit_years',
    pillar: 'retention',
    title: 'Immutable Audit Trail Retention (≥ 7 Years)',
    status: priv.auditRetentionYears >= 7 ? 'pass' : 'fail',
    message:
      priv.auditRetentionYears >= 7
        ? `Audit trail retention policy is ${priv.auditRetentionYears} years.`
        : `Audit retention (${priv.auditRetentionYears} yrs) is below the 7-year statutory baseline.`,
    remediation:
      priv.auditRetentionYears >= 7
        ? ''
        : 'Set Audit Trail Retention to at least 7 years in 09 · Privacy & Compliance.',
  });

  checks.push({
    id: 'retention.comms_days',
    pillar: 'retention',
    title: 'Customer Messaging & Consent Log Retention',
    status: priv.communicationLogRetentionDays >= 90 ? 'pass' : 'warning',
    message:
      priv.communicationLogRetentionDays >= 90
        ? `Messaging & consent evidence retained for ${priv.communicationLogRetentionDays} days.`
        : `Messaging retention (${priv.communicationLogRetentionDays} days) is under 90 days; consent dispute evidence may purge early.`,
    remediation:
      priv.communicationLogRetentionDays >= 90
        ? ''
        : 'Set Comms Log Retention to at least 90 days (365 recommended) in 09 · Privacy & Compliance.',
    requiresOwnerSignOff: priv.communicationLogRetentionDays < 90,
  });

  const controllerEmail = String(priv.dataControllerEmail || '').trim();
  const validControllerEmail = Boolean(controllerEmail && SIMPLE_EMAIL_RE.test(controllerEmail));
  checks.push({
    id: 'retention.controller_email',
    pillar: 'retention',
    title: 'Designated Data Controller Contact',
    status: validControllerEmail ? 'pass' : 'warning',
    message: validControllerEmail
      ? `Data controller contact configured (${controllerEmail}).`
      : 'Data controller email is missing or invalid.',
    remediation: validControllerEmail
      ? ''
      : 'Set a valid Data Controller Contact Email in 09 · Privacy & Compliance for privacy inquiries.',
  });

  // 4. Statutory Document & Invoice Branding
  const legalName = String(org.legalName || org.name || '').trim();
  const address = String(org.address || '').trim();
  checks.push({
    id: 'branding.legal_identity',
    pillar: 'branding_documents',
    title: 'Legal Entity Name & Physical Address on Documents',
    status: legalName && address ? 'pass' : 'fail',
    message:
      legalName && address
        ? `Statutory documents identify "${legalName}" at configured business address.`
        : 'Legal company name or physical address is missing for statutory tax invoices/receipts.',
    remediation:
      legalName && address
        ? ''
        : 'Complete Legal Name and Physical Address in 01 · Organization Profile.',
  });

  const hasFooterOrInstructions = Boolean(
    String(pdf.defaultFooterText || '').trim() ||
      String(pay.defaultPaymentInstructions || '').trim()
  );
  checks.push({
    id: 'branding.payment_footer',
    pillar: 'branding_documents',
    title: 'Invoice Payment Instructions & Statutory Footer',
    status: hasFooterOrInstructions ? 'pass' : 'warning',
    message: hasFooterOrInstructions
      ? 'Payment instructions / document footer text is configured.'
      : 'Both PDF default footer text and payment instructions are blank.',
    remediation: hasFooterOrInstructions
      ? ''
      : 'Add payment instructions or footer notes under 02 · Payment Details or 07 · PDF & Print Templates.',
  });

  const passed = checks.filter(c => c.status === 'pass').length;
  const warnings = checks.filter(c => c.status === 'warning').length;
  const failed = checks.filter(c => c.status === 'fail').length;
  const overallStatus = failed > 0 ? 'blocked' : warnings > 0 ? 'warnings' : 'ready';

  const signedOffAt = String(priv.ownerSignOffAt || '').trim() || null;
  const signedOffBy = String(priv.ownerSignOffBy || '').trim() || null;
  const specMatchesCurrent =
    !priv.complianceSpecVersion || priv.complianceSpecVersion === COMPLIANCE_SPEC_VERSION;
  const signedOff = Boolean(signedOffAt && signedOffBy && specMatchesCurrent);

  return {
    specVersion: COMPLIANCE_SPEC_VERSION,
    overallStatus,
    checks,
    employeesMissingBankDetails,
    summary: {
      passed,
      warnings,
      failed,
      total: checks.length,
    },
    ownerSignOff: {
      status: signedOff ? 'signed_off' : 'pending_owner_signoff',
      signedOffAt,
      signedOffBy,
      specMatchesCurrent,
      requiredNotice:
        'Default rules reflect the Malawi MRA/Companies Act baseline spec. External clearing bank formats, tax filing rates, and statutory retention limits must be formally signed off by the business owner.',
    },
  };
}
