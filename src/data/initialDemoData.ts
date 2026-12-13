import type {
  AuditLog,
  BankTransaction,
  Bill,
  CompanyProfile,
  Customer,
  Employee,
  Estimate,
  ExamPaper,
  InventoryItem,
  Invoice,
  PayrollRun,
  PrintingContract,
  QuickPrintJob,
  Vendor,
} from '../types/accounting';

export const INITIAL_COMPANY_PROFILE: CompanyProfile = {
  name: 'Prime Educational Press Ltd',
  legalName: 'Prime Educational Press Limited',
  ein: 'TPIN-1004829104',
  address: 'Plot 4280 Industrial Road',
  cityStateZip: 'Lilongwe, MW',
  phone: '+265 1 755 400',
  email: 'accounts@primepress.mw',
  website: 'https://primepress.mw',
  fiscalYearStartMonth: 1,
  accountingMethod: 'accrual',
  currency: 'MWK',
  defaultBankAccountId: '1010',
  salesTaxRate: 16.5,
  extraTypingFinishingPerPage: 25,
  manualSellingPricePerSheet: 150,
  theme: 'light',
  isServerEdition: true,
  serverAddress: 'http://localhost:5282',
  currentUserRole: 'Administrator',
};

export const INITIAL_CUSTOMERS: Customer[] = [];
export const INITIAL_VENDORS: Vendor[] = [];
export const INITIAL_INVENTORY_ITEMS: InventoryItem[] = [];
export const INITIAL_EXAM_PAPERS: ExamPaper[] = [];
export const INITIAL_PRINTING_CONTRACTS: PrintingContract[] = [];
export const INITIAL_QUICK_PRINT_JOBS: QuickPrintJob[] = [];
export const INITIAL_INVOICES: Invoice[] = [];
export const INITIAL_ESTIMATES: Estimate[] = [];
export const INITIAL_BILLS: Bill[] = [];
export const INITIAL_EMPLOYEES: Employee[] = [];
export const INITIAL_PAYROLL_RUNS: PayrollRun[] = [];
export const INITIAL_BANK_TRANSACTIONS: BankTransaction[] = [];
export const INITIAL_AUDIT_LOGS: AuditLog[] = [];
